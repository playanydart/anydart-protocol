// SPDX-License-Identifier: Apache-2.0
// Tests: self-contained X01 scoring, Crockford code folding, device-flow rig pairing,
// pre-fault schema validation of EVERY mock hub HTTP response and NDJSON stream event against
// closedSchemaDocument(), and explicit assertions for deliberate fault probes.

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { calls, closedSchemaDocument, errors as ERROR_CATALOGUE, schemaNames } from '../lib/match-api/index.mjs';
import { decomposeQuickTotal } from '../lib/quick-total.mjs';
import { validateSchema } from '../lib/match-client/schema-check.mjs';
import { createState, scoreVisit, x01Module } from '../lib/match-client/x01.mjs';
import { checkLog } from '../lib/match-client/checker.mjs';
import { createMockHub, foldCode } from '../lib/match-client/mock-hub.mjs';

const CLOSED_SCHEMA = closedSchemaDocument();
const CALL_BY_ID = new Map(calls.map((c) => [c.id, c]));

/** Asserts every error body uses a protocol §6 catalogue code, matching HTTP status, and valid not_now reason. */
function assertCatalogueError(status, payload) {
  assert.ok(payload?.error && typeof payload.error.code === 'string', `expected ErrorBody, got ${JSON.stringify(payload)}`);
  const entry = ERROR_CATALOGUE.codes[payload.error.code];
  assert.ok(entry, `error.code "${payload.error.code}" is not in protocol §6 error catalogue`);
  assert.equal(status, entry.status, `HTTP status ${status} does not match catalogue status ${entry.status} for ${payload.error.code}`);
  if (payload.error.code === 'not_now') {
    assert.ok(ERROR_CATALOGUE.reasons[payload.error.reason], `not_now reason "${payload.error.reason}" not in protocol §6 catalogue`);
  }
}

/** @param {string} callId @param {number} status @param {unknown} payload */
function assertResponseSchema(callId, status, payload) {
  const call = CALL_BY_ID.get(callId);
  assert.ok(call, `unknown callId ${callId}`);
  const names = schemaNames(call);
  const defName = status >= 400 ? 'ErrorBody' : names.responses[String(status)];
  assert.ok(defName, `no response schema for ${callId} ${status}`);
  const errs = validateSchema(payload, CLOSED_SCHEMA.$defs[defName], { path: `${callId}:${status}` });
  assert.deepEqual(errs, [], `${callId} ${status} failed closed schema:\n${errs.join('\n')}`);
  if (status >= 400 && !callId.startsWith('oauth.')) assertCatalogueError(status, payload);
}

/** @param {'MatchStreamEvent' | 'AccountStreamEvent'} defName @param {unknown} ev */
function assertEventSchema(defName, ev) {
  const errs = validateSchema(ev, CLOSED_SCHEMA.$defs[defName], { path: `${defName}:${ev?.type}` });
  assert.deepEqual(errs, [], `${defName} (${ev?.type}) failed closed schema:\n${errs.join('\n')}`);
}

/** @param {string} baseUrl @param {string} path @param {Record<string, string>} headers @param {number} wantCount */
function readNdjsonEvents(baseUrl, path, headers, wantCount) {
  return new Promise((resolve, reject) => {
    const req = http.get(`${baseUrl}${path}`, { headers }, (res) => {
      let buf = '';
      /** @type {any[]} */
      const events = [];
      const timer = setTimeout(() => { req.destroy(); resolve({ status: res.statusCode, events }); }, 1500);
      res.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        let idx;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line) continue;
          events.push(JSON.parse(line));
          if (events.length >= wantCount) {
            clearTimeout(timer);
            req.destroy();
            resolve({ status: res.statusCode, events });
            return;
          }
        }
      });
      res.on('end', () => { clearTimeout(timer); resolve({ status: res.statusCode, events }); });
    });
    req.on('error', (err) => {
      if (err.code === 'ECONNRESET') return;
      reject(err);
    });
  });
}

const scoreOf = (seg, ring, mult, label) => ({ segment: seg, ring, multiplier: mult, total: seg * mult, label });
const T20 = scoreOf(20, 'triple', 3, 'T20');
const T19 = scoreOf(19, 'triple', 3, 'T19');
const D12 = scoreOf(12, 'double', 2, 'D12');
const D20 = scoreOf(20, 'double', 2, 'D20');
const S20 = scoreOf(20, 'single', 1, 'S20');
const S1 = scoreOf(1, 'single', 1, 'S1');

test('x01.mjs: 501 scoring, bust, double-out checkout, exact leg finish, and quick-total decomposition', () => {
  const st0 = createState([{ id: 'p1' }, { id: 'p2' }], { startScore: 501, inMode: 'single', outMode: 'double', bull: 'split' });
  const v1 = scoreVisit(st0, 'p1', [
    { id: 'd1', score: T20 }, { id: 'd2', score: T20 }, { id: 'd3', score: T20 },
  ]);
  assert.equal(v1.total, 180);
  assert.equal(v1.outcome, 'complete');
  assert.equal(v1.state.scores.p1, 321);

  const v2 = scoreVisit(v1.state, 'p1', [
    { id: 'd4', score: T20 }, { id: 'd5', score: T20 }, { id: 'd6', score: T20 },
  ]);
  assert.equal(v2.state.scores.p1, 141);

  // Bust (leaves 1 or <0 or finishes on non-double)
  const bustState = createState([{ id: 'p1' }], { startScore: 20, inMode: 'single', outMode: 'double' });
  const vBust = scoreVisit(bustState, 'p1', [{ id: 'b1', score: S20 }]);
  assert.equal(vBust.bust, true);
  assert.equal(vBust.total, 0);
  assert.equal(vBust.state.scores.p1, 20);

  // Exact double-out 141 checkout (T20, T19, D12)
  const vCo = scoreVisit(v2.state, 'p1', [
    { id: 'd7', score: T20 }, { id: 'd8', score: T19 }, { id: 'd9', score: D12 },
  ]);
  assert.equal(vCo.checkout, true);
  assert.equal(vCo.total, 141);
  assert.equal(vCo.state.scores.p1, 0);
  assert.equal(vCo.state.winner, 'p1');

  // Direct quick-total.mjs compatibility
  const dec = decomposeQuickTotal(x01Module, st0, { points: 140, darts_used: 3, checkout: false, bust: false }, { bull: 'split' });
  assert.equal(dec.ok, true);
  assert.equal(dec.darts.reduce((s, d) => s + d.total, 0), 140);
  const bad = decomposeQuickTotal(x01Module, st0, { points: 179, darts_used: 3, checkout: false, bust: false }, { bull: 'split' });
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.darts_at_double_allowed, []);

  // rejected keeps place with counts=false (does not score or consume slot); fell_out & missed score 0
  const stStates = createState([{ id: 'p1' }], { startScore: 501, inMode: 'single', outMode: 'double' });
  const vStates = scoreVisit(stStates, 'p1', [
    { id: 'r1', state: 'rejected', score: T20 },
    { id: 'f1', state: 'fell_out', score: T20 },
    { id: 'm1', state: 'missed', score: T20 },
    { id: 'k1', state: 'in_board', score: T20 },
  ]);
  assert.deepEqual(vStates.dartCounts, [false, true, true, true]);
  assert.equal(vStates.total, 60);
  assert.equal(vStates.state.scores.p1, 441);
  assert.equal(vStates.outcome, 'complete');
});

test('Crockford base-32 code folding normalizes spaces, dashes, case, O->0, I/L->1', () => {
  assert.equal(foldCode('test-01'), 'TEST01');
  assert.equal(foldCode(' tEsT oI '), 'TEST01');
  assert.equal(foldCode('test0l'), 'TEST01');
  assert.equal(foldCode('test-02'), 'TEST02');
  assert.equal(foldCode('test-05'), 'TEST05');
});

test('device-flow rig pairing sequence validates against closed schemas and revokes cleanly', async () => {
  const hub = createMockHub({ deviceApproveAfterPolls: 1 });
  const { url } = await hub.start();
  try {
    const baseHdr = { 'user-agent': 'rig-client/1.0', 'anydart-client': 'rig-client/1.0' };

    // CORS preflight + Access-Control-Expose-Headers: Retry-After
    const pre = await fetch(`${url}/api/v0`, { method: 'OPTIONS' });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get('access-control-allow-origin'), '*');
    assert.equal(pre.headers.get('access-control-expose-headers'), 'Retry-After');

    // Meta + OAuth discovery
    for (const [path, callId] of [
      ['/healthz', 'meta.healthz'],
      ['/version', 'meta.version'],
      ['/api/v0', 'meta.api'],
      ['/.well-known/oauth-authorization-server', 'oauth.metadata'],
    ]) {
      const r = await fetch(`${url}${path}`, { headers: baseHdr });
      assert.equal(r.status, 200);
      assertResponseSchema(callId, 200, await r.json());
    }

    // POST /oauth/device -> poll pending -> poll approved -> GET /account -> GET /account/follows -> PATCH /device -> DELETE /token
    const devRes = await fetch(`${url}/oauth/device`, {
      method: 'POST', headers: { ...baseHdr, 'content-type': 'application/json' },
      body: JSON.stringify({ client_id: 'rig-client', scope: 'match:play match:read challenge:write profile:read board:device' }),
    });
    assert.equal(devRes.status, 200);
    const devBody = await devRes.json();
    assertResponseSchema('oauth.device.start', 200, devBody);

    const poll1 = await fetch(`${url}/oauth/token`, {
      method: 'POST', headers: { ...baseHdr, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: devBody.device_code }).toString(),
    });
    assert.equal(poll1.status, 400);
    assert.equal((await poll1.json()).error, 'authorization_pending');

    const poll2 = await fetch(`${url}/oauth/token`, {
      method: 'POST', headers: { ...baseHdr, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: devBody.device_code }).toString(),
    });
    assert.equal(poll2.status, 200);
    const tokBody = await poll2.json();
    assertResponseSchema('oauth.token', 200, tokBody);

    const authHdr = { ...baseHdr, authorization: `Bearer ${tokBody.access_token}` };
    const accRes = await fetch(`${url}/api/v0/account`, { headers: authHdr });
    assert.equal(accRes.status, 200);
    assertResponseSchema('account.get', 200, await accRes.json());

    const folRes = await fetch(`${url}/api/v0/account/follows`, { headers: authHdr });
    assert.equal(folRes.status, 200);
    assertResponseSchema('account.follows.get', 200, await folRes.json());

    const patRes = await fetch(`${url}/api/v0/device`, {
      method: 'PATCH', headers: { ...authHdr, 'content-type': 'application/json', 'idempotency-key': 'dev-patch-1' },
      body: JSON.stringify({ name: 'Garage Rig' }),
    });
    assert.equal(patRes.status, 200);
    assertResponseSchema('device.patch', 200, await patRes.json());

    // Account stream emits valid hello
    const acctStream = await readNdjsonEvents(url, '/api/v0/stream/events', authHdr, 1);
    assert.equal(acctStream.status, 200);
    assert.equal(acctStream.events.length, 1);
    assertEventSchema('AccountStreamEvent', acctStream.events[0]);

    const delRes = await fetch(`${url}/api/v0/token`, { method: 'DELETE', headers: authHdr });
    assert.equal(delRes.status, 200);
    assertResponseSchema('token.delete', 200, await delRes.json());

    // Revoked device token is now rejected with 401
    const afterRevoke = await fetch(`${url}/api/v0/account`, { headers: authHdr });
    assert.equal(afterRevoke.status, 401);
    assertResponseSchema('account.get', 401, await afterRevoke.json());
  } finally {
    await hub.stop();
  }
});

test('full match lifecycle: every HTTP response and stream event validates against closedSchemaDocument()', async () => {
  const hub = createMockHub();
  const { url, token } = await hub.start();
  let k = 0;
  const nextKey = () => `k-${++k}`;
  const hdr = (withKey = false) => ({
    authorization: `Bearer ${token}`,
    'user-agent': 'test-client/1.0',
    'anydart-client': 'test-client/1.0',
    'content-type': 'application/json',
    ...(withKey ? { 'idempotency-key': nextKey() } : {}),
  });

  try {
    // Challenge list, get (with Crockford folding), accept TEST01
    const listRes = await fetch(`${url}/api/v0/challenge`, { headers: hdr() });
    assertResponseSchema('challenge.list', 200, await listRes.json());

    const getCh = await fetch(`${url}/api/v0/challenge/test-oI`, { headers: hdr() });
    assert.equal(getCh.status, 200);
    assertResponseSchema('challenge.get', 200, await getCh.json());

    const accRes = await fetch(`${url}/api/v0/challenge/TEST01/accept`, {
      method: 'POST', headers: hdr(true), body: JSON.stringify({ board_format: 'steel' }),
    });
    assert.equal(accRes.status, 200);
    const acc = await accRes.json();
    assertResponseSchema('challenge.accept', 200, acc);
    const mid = acc.match.id;

    // Claim auto seat + ready -> waiting_clear turn
    const claimRes = await fetch(`${url}/api/v0/match/${mid}/seat/claim`, {
      method: 'POST', headers: hdr(true),
      body: JSON.stringify({
        input: 'auto', board_format: 'steel',
        scorer: { kind: 'camera_fixed', vendor: 'test', model: 'sim', version: '1.0', board_type: 'steel', mode: 'sim' },
      }),
    });
    assert.equal(claimRes.status, 200);
    assertResponseSchema('match.seat.claim', 200, await claimRes.json());

    const rdyRes = await fetch(`${url}/api/v0/match/${mid}/ready`, {
      method: 'POST', headers: hdr(true), body: JSON.stringify({}),
    });
    assert.equal(rdyRes.status, 200);
    assertResponseSchema('match.ready', 200, await rdyRes.json());

    // Visit write while waiting_clear -> 202 { stray: true }
    const raceRes = await fetch(`${url}/api/v0/match/${mid}/visit/1/darts`, {
      method: 'PUT', headers: hdr(true),
      body: JSON.stringify({ rev: 1, darts: [{ id: 'race-1', state: 'in_board', score: S1, source: 'auto' }] }),
    });
    assert.equal(raceRes.status, 202);
    assertResponseSchema('match.visit.darts', 202, await raceRes.json());

    // PUT /board clears waiting_clear -> open
    const brdRes = await fetch(`${url}/api/v0/match/${mid}/board`, {
      method: 'PUT', headers: hdr(true),
      body: JSON.stringify({ darts_in_board: 0, ready: true }),
    });
    assert.equal(brdRes.status, 200);
    assertResponseSchema('match.board', 200, await brdRes.json());

    // PUT /visit/1/darts (180) + stale rev check + close
    const d1Res = await fetch(`${url}/api/v0/match/${mid}/visit/1/darts`, {
      method: 'PUT', headers: hdr(true),
      body: JSON.stringify({
        rev: 1,
        darts: [
          { id: 'v1-1', state: 'in_board', score: T20, source: 'auto' },
          { id: 'v1-2', state: 'in_board', score: T20, source: 'auto' },
          { id: 'v1-3', state: 'in_board', score: T20, source: 'auto' },
        ],
      }),
    });
    assert.equal(d1Res.status, 200);
    assertResponseSchema('match.visit.darts', 200, await d1Res.json());

    const staleRes = await fetch(`${url}/api/v0/match/${mid}/visit/1/darts`, {
      method: 'PUT', headers: hdr(true),
      body: JSON.stringify({ rev: 1, darts: [{ id: 'v1-1', state: 'in_board', score: T20, source: 'auto' }] }),
    });
    assert.equal(staleRes.status, 200);
    const staleBody = await staleRes.json();
    assert.equal(staleBody.stale, true);
    assertResponseSchema('match.visit.darts', 200, staleBody);

    const cl1 = await fetch(`${url}/api/v0/match/${mid}/visit/1/close`, {
      method: 'POST', headers: hdr(true), body: JSON.stringify({ closed_by: 'takeout' }),
    });
    assert.equal(cl1.status, 200);
    assertResponseSchema('match.visit.close', 200, await cl1.json());

    // Stray during opponent turn + opponent visit 2
    const stRes = await fetch(`${url}/api/v0/match/${mid}/stray`, {
      method: 'POST', headers: hdr(true),
      body: JSON.stringify({ darts: [{ id: 'stray-1', state: 'in_board', score: S1, source: 'auto' }] }),
    });
    assert.equal(stRes.status, 200);
    assertResponseSchema('match.stray', 200, await stRes.json());

    hub.playOpponentVisit(mid, [{ id: 'p2-1', state: 'in_board', score: S20, source: 'entered' }]);

    // Override waiting_clear + quick-total impossible_total (422) + valid quick-total (180) + close
    const ovr = await fetch(`${url}/api/v0/match/${mid}/board`, {
      method: 'PUT', headers: hdr(true),
      body: JSON.stringify({ darts_in_board: 1, ready: true, override: true }),
    });
    assertResponseSchema('match.board', 200, await ovr.json());

    const badTot = await fetch(`${url}/api/v0/match/${mid}/visit/3/total`, {
      method: 'POST', headers: hdr(true),
      body: JSON.stringify({ points: 179, darts_used: 3, checkout: false, bust: false }),
    });
    assert.equal(badTot.status, 422);
    const badTotBody = await badTot.json();
    assert.equal(badTotBody.error.code, 'impossible_total');
    assertResponseSchema('match.visit.total', 422, badTotBody);

    const okTot = await fetch(`${url}/api/v0/match/${mid}/visit/3/total`, {
      method: 'POST', headers: hdr(true),
      body: JSON.stringify({ points: 180, darts_used: 3, checkout: false, bust: false }),
    });
    assert.equal(okTot.status, 200);
    assertResponseSchema('match.visit.total', 200, await okTot.json());

    const cl3 = await fetch(`${url}/api/v0/match/${mid}/visit/3/close`, {
      method: 'POST', headers: hdr(true), body: JSON.stringify({ closed_by: 'manual' }),
    });
    assertResponseSchema('match.visit.close', 200, await cl3.json());

    // GET match/{id} and match/{id}/log and stream match_full + resumed
    const getM = await fetch(`${url}/api/v0/match/${mid}`, { headers: hdr() });
    assert.equal(getM.status, 200);
    assertResponseSchema('match.get', 200, await getM.json());

    const logRes = await fetch(`${url}/api/v0/match/${mid}/log`, { headers: hdr() });
    assert.equal(logRes.status, 200);
    const logEvents = (await logRes.text()).trim().split('\n').map((l) => JSON.parse(l));
    assert.ok(logEvents.length >= 10);
    for (const ev of logEvents) assertEventSchema('MatchStreamEvent', ev);

    const fullStream = await readNdjsonEvents(url, `/api/v0/match/${mid}/stream`, hdr(), 5);
    assert.equal(fullStream.events[0].type, 'match_full');
    assert.deepEqual(fullStream.events.slice(1, 5).map((e) => `${e.type}:${e.data.seat}`), [
      'presence:p1', 'presence:p2', 'board_status:p1', 'board_status:p2',
    ]);
    for (const ev of fullStream.events) assertEventSchema('MatchStreamEvent', ev);

    // resume from older seq answers last_seq === since and replays consecutive events
    const lastSeq = fullStream.events[0].data.last_seq;
    const oldSince = Math.max(1, lastSeq - 3);
    const resStream = await readNdjsonEvents(url, `/api/v0/match/${mid}/stream?since=${oldSince}`, hdr(), 5 + (lastSeq - oldSince));
    assert.equal(resStream.events[0].type, 'resumed');
    assert.equal(resStream.events[0].data.last_seq, oldSince);
    const replayedSeqs = resStream.events.slice(5).map((e) => e.seq);
    assert.deepEqual(replayedSeqs, Array.from({ length: lastSeq - oldSince }, (_, i) => oldSince + i + 1));
    for (const ev of resStream.events) assertEventSchema('MatchStreamEvent', ev);

    // ?since= beyond last_seq answers match_full with reset: true
    const beyond = await readNdjsonEvents(url, `/api/v0/match/${mid}/stream?since=999`, hdr(), 5);
    assert.equal(beyond.events[0].type, 'match_full');
    assert.equal(beyond.events[0].data.reset, true);
    for (const ev of beyond.events) assertEventSchema('MatchStreamEvent', ev);
  } finally {
    await hub.stop();
  }
});

test('remaining §6 routes, amends ({total} & {darts}), idempotency snapshot, malformed M3 checks, state guards, checkout & two-token M12', async () => {
  const hub = createMockHub({ autoAcceptCreated: false });
  const { url, token } = await hub.start();
  let k = 0;
  const hdr = (withKey = false, tok = token) => ({
    authorization: `Bearer ${tok}`,
    'user-agent': 'full-route-test/1.0',
    'anydart-client': 'full-route-test/1.0',
    'content-type': 'application/json',
    ...(withKey ? { 'idempotency-key': `rk-${++k}` } : {}),
  });

  try {
    // 1) POST /oauth/revoke
    const revRes = await fetch(`${url}/oauth/revoke`, {
      method: 'POST', headers: { 'user-agent': 'full-route-test/1.0', 'content-type': 'application/x-www-form-urlencoded' },
      body: 'token=unused_tok_123456',
    });
    assert.equal(revRes.status, 200);
    assertResponseSchema('oauth.revoke', 200, await revRes.json());

    // 2) unsupported rules (cricket / legs_to_win: 2) -> 422 rules_invalid
    const badGame = await fetch(`${url}/api/v0/challenge`, {
      method: 'POST', headers: hdr(true), body: JSON.stringify({ rules: { game: 'cricket' }, board_format: 'steel' }),
    });
    assert.equal(badGame.status, 422);
    assert.equal((await badGame.json()).error.code, 'rules_invalid');

    const badLegs = await fetch(`${url}/api/v0/challenge`, {
      method: 'POST', headers: hdr(true),
      body: JSON.stringify({ rules: { game: 'x01', format: { sets_to_win: 1, legs_to_win: 2 } }, board_format: 'steel' }),
    });
    assert.equal(badLegs.status, 422);
    assert.equal((await badLegs.json()).error.code, 'rules_invalid');

    // 3) Challenge create -> decline & create -> cancel + account stream events
    const acctReq = readNdjsonEvents(url, '/api/v0/stream/events', hdr(), 5);
    await new Promise((r) => setTimeout(r, 40));

    const ch1 = await (await fetch(`${url}/api/v0/challenge`, {
      method: 'POST', headers: hdr(true), body: JSON.stringify({ rules: { game: 'x01', start: 501 }, board_format: 'steel' }),
    })).json();
    assertResponseSchema('challenge.create', 200, ch1);
    const dec1 = await (await fetch(`${url}/api/v0/challenge/${ch1.code}/decline`, {
      method: 'POST', headers: hdr(true), body: JSON.stringify({}),
    })).json();
    assertResponseSchema('challenge.decline', 200, dec1);

    const ch2 = await (await fetch(`${url}/api/v0/challenge`, {
      method: 'POST', headers: hdr(true), body: JSON.stringify({ rules: { game: 'x01', start: 501 }, board_format: 'steel' }),
    })).json();
    const can2 = await (await fetch(`${url}/api/v0/challenge/${ch2.code}/cancel`, {
      method: 'POST', headers: hdr(true), body: JSON.stringify({}),
    })).json();
    assertResponseSchema('challenge.cancel', 200, can2);

    const acctEvents = await acctReq;
    assert.deepEqual(acctEvents.events.map((e) => e.type), ['hello', 'challenge', 'challenge_updated', 'challenge', 'challenge_updated']);
    for (const ev of acctEvents.events) assertEventSchema('AccountStreamEvent', ev);

    // 4) Abort before first closed visit -> 200; resign on finished match -> 409 match_finished; rematch after abort -> 409 rematch_closed
    const accAbort = await (await fetch(`${url}/api/v0/challenge/TEST02/accept`, {
      method: 'POST', headers: hdr(true), body: JSON.stringify({ board_format: 'steel' }),
    })).json();
    const abMid = accAbort.match.id;
    const abRes = await fetch(`${url}/api/v0/match/${abMid}/abort`, { method: 'POST', headers: hdr(true), body: JSON.stringify({}) });
    assert.equal(abRes.status, 200);
    assertResponseSchema('match.abort', 200, await abRes.json());

    const resFin = await fetch(`${url}/api/v0/match/${abMid}/resign`, { method: 'POST', headers: hdr(true), body: JSON.stringify({}) });
    assert.equal(resFin.status, 409);
    const resFinBody = await resFin.json();
    assert.equal(resFinBody.error.reason, 'match_finished');
    assertResponseSchema('match.resign', 409, resFinBody);

    const remAbort = await fetch(`${url}/api/v0/match/${abMid}/rematch`, { method: 'POST', headers: hdr(true), body: JSON.stringify({}) });
    assert.equal(remAbort.status, 409);
    assert.equal((await remAbort.json()).error.reason, 'rematch_closed');

    // 5) Play TEST01 manual match: POST /presence, POST /dart, POST /dart/{id}, idempotent replay snapshot,
    //    amend ({total} then {darts}), send-back + cancel, amend/{id}/accept, abort_too_late, full checkout + rematch
    const accMain = await (await fetch(`${url}/api/v0/challenge/TEST01/accept`, {
      method: 'POST', headers: hdr(true), body: JSON.stringify({ board_format: 'steel' }),
    })).json();
    const mid = accMain.match.id;
    await fetch(`${url}/api/v0/match/${mid}/seat/claim`, {
      method: 'POST', headers: hdr(true), body: JSON.stringify({ input: 'manual', board_format: 'steel' }),
    });
    await fetch(`${url}/api/v0/match/${mid}/ready`, { method: 'POST', headers: hdr(true), body: JSON.stringify({}) });

    const presRes = await fetch(`${url}/api/v0/match/${mid}/presence`, {
      method: 'POST', headers: hdr(true), body: JSON.stringify({ state: 'away' }),
    });
    assert.equal(presRes.status, 200);
    assertResponseSchema('match.presence', 200, await presRes.json());

    // idempotency replay returns stored rev-1 snapshot even after rev 2 updates open_visit
    const beforeDartView = await (await fetch(`${url}/api/v0/match/${mid}`, { headers: hdr() })).json();
    assert.equal(beforeDartView.can_abort, true);
    const snapKey = 'idemp-snap-1';
    const put1 = await (await fetch(`${url}/api/v0/match/${mid}/visit/1/darts`, {
      method: 'PUT', headers: { ...hdr(), 'idempotency-key': snapKey },
      body: JSON.stringify({ rev: 1, darts: [{ id: 'd1', state: 'in_board', score: T20, source: 'entered' }] }),
    })).json();
    assert.equal(put1.visit.rev, 1);
    assert.equal(put1.visit.darts.length, 1);
    // Abort is refused immediately after dart 1 (even before Visit 1 closes) and can_abort flips false.
    const afterDartView = await (await fetch(`${url}/api/v0/match/${mid}`, { headers: hdr() })).json();
    assert.equal(afterDartView.can_abort, false);
    const earlyLateAb = await fetch(`${url}/api/v0/match/${mid}/abort`, { method: 'POST', headers: hdr(true), body: JSON.stringify({}) });
    assert.equal(earlyLateAb.status, 409);
    assert.equal((await earlyLateAb.json()).error.reason, 'abort_too_late');

    const postD2 = await (await fetch(`${url}/api/v0/match/${mid}/visit/1/dart`, {
      method: 'POST', headers: hdr(true),
      body: JSON.stringify({ dart: { id: 'd2', state: 'in_board', score: S20, source: 'entered' } }),
    })).json();
    assertResponseSchema('match.visit.dart', 200, postD2);
    assert.equal(postD2.visit.rev, 2);

    const replay1 = await (await fetch(`${url}/api/v0/match/${mid}/visit/1/darts`, {
      method: 'PUT', headers: { ...hdr(), 'idempotency-key': snapKey },
      body: JSON.stringify({ rev: 1, darts: [{ id: 'd1', state: 'in_board', score: T20, source: 'entered' }] }),
    })).json();
    assert.equal(replay1.visit.rev, 1, 'idempotency replay must return stored snapshot, not live rev 2');
    assert.equal(replay1.visit.darts.length, 1);

    // POST /visit/1/dart/{id} update S20 -> T20 + add 3rd T20 -> 180, close
    const updD2 = await (await fetch(`${url}/api/v0/match/${mid}/visit/1/dart/d2`, {
      method: 'POST', headers: hdr(true),
      body: JSON.stringify({ dart: { id: 'd2', state: 'in_board', score: T20, source: 'corrected', corrected_from: S20 } }),
    })).json();
    assertResponseSchema('match.visit.dart_update', 200, updD2);
    await fetch(`${url}/api/v0/match/${mid}/visit/1/dart`, {
      method: 'POST', headers: hdr(true),
      body: JSON.stringify({ dart: { id: 'd3', state: 'in_board', score: T20, source: 'entered' } }),
    });
    await fetch(`${url}/api/v0/match/${mid}/visit/1/close`, {
      method: 'POST', headers: hdr(true), body: JSON.stringify({ closed_by: 'manual' }),
    });

    // abort after closed visit -> 409 abort_too_late; missing visit send-back -> 404; open visit send-back -> 409 visit_not_closed
    const lateAb = await fetch(`${url}/api/v0/match/${mid}/abort`, { method: 'POST', headers: hdr(true), body: JSON.stringify({}) });
    assert.equal(lateAb.status, 409);
    const lateAbBody = await lateAb.json();
    assertResponseSchema('match.abort', 409, lateAbBody);
    assert.equal(lateAbBody.error.reason, 'abort_too_late');
    const missingSb = await fetch(`${url}/api/v0/match/${mid}/visit/99/send-back`, { method: 'POST', headers: hdr(true), body: JSON.stringify({}) });
    assert.equal(missingSb.status, 404);
    assertResponseSchema('match.visit.send_back', 404, await missingSb.json());
    const openSb = await fetch(`${url}/api/v0/match/${mid}/visit/2/send-back`, { method: 'POST', headers: hdr(true), body: JSON.stringify({}) });
    assert.equal(openSb.status, 409);
    const openSbBody = await openSb.json();
    assertResponseSchema('match.visit.send_back', 409, openSbBody);
    assert.equal(openSbBody.error.reason, 'visit_not_closed');

    // amend with { total } (100) then amend back with { darts } (180, clearing entered_total)
    const amTot = await fetch(`${url}/api/v0/match/${mid}/visit/1/amend`, {
      method: 'POST', headers: hdr(true),
      body: JSON.stringify({ total: { points: 100, darts_used: 3, checkout: false, bust: false } }),
    });
    assert.equal(amTot.status, 200);
    const amTotBody = await amTot.json();
    assertResponseSchema('match.visit.amend', 200, amTotBody);
    assert.equal(amTotBody.visit.total, 100);
    assert.equal(amTotBody.visit.input, 'quick_total');
    assert.equal(amTotBody.visit.entered_total.points, 100);

    const amDarts = await fetch(`${url}/api/v0/match/${mid}/visit/1/amend`, {
      method: 'POST', headers: hdr(true),
      body: JSON.stringify({
        darts: [
          { id: 'v1a-1', state: 'in_board', score: T20, source: 'corrected', corrected_from: S20 },
          { id: 'v1a-2', state: 'in_board', score: T20, source: 'corrected', corrected_from: S20 },
          { id: 'v1a-3', state: 'in_board', score: T20, source: 'corrected', corrected_from: S20 },
        ],
      }),
    });
    assert.equal(amDarts.status, 200);
    const amDartsBody = await amDarts.json();
    assertResponseSchema('match.visit.amend', 200, amDartsBody);
    assert.equal(amDartsBody.visit.total, 180);
    assert.equal(amDartsBody.visit.entered_total, null);

    // Opponent visit 2 -> send-back -> /keep on own send-back -> 409 seat_not_yours; amend while send-back pending -> 409 amend_pending; then cancel
    hub.playOpponentVisit(mid, [{ id: 'p2-v2', state: 'in_board', score: S20, source: 'entered' }]);
    const sb2 = await fetch(`${url}/api/v0/match/${mid}/visit/2/send-back`, { method: 'POST', headers: hdr(true), body: JSON.stringify({}) });
    assert.equal(sb2.status, 202);
    const sb2Body = await sb2.json();
    assertResponseSchema('match.visit.send_back', 202, sb2Body);

    const badKeep = await fetch(`${url}/api/v0/match/${mid}/send-back/${sb2Body.send_back_id}/keep`, {
      method: 'POST', headers: hdr(true), body: JSON.stringify({}),
    });
    assert.equal(badKeep.status, 409);
    const badKeepBody = await badKeep.json();
    assertResponseSchema('match.send_back.keep', 409, badKeepBody);
    assert.equal(badKeepBody.error.reason, 'seat_not_yours');

    const amWhileSb = await fetch(`${url}/api/v0/match/${mid}/visit/1/amend`, {
      method: 'POST', headers: hdr(true),
      body: JSON.stringify({ total: { points: 140, darts_used: 3, checkout: false, bust: false } }),
    });
    assert.equal(amWhileSb.status, 409);
    const amWhileSbBody = await amWhileSb.json();
    assertResponseSchema('match.visit.amend', 409, amWhileSbBody);
    assert.equal(amWhileSbBody.error.reason, 'amend_pending');

    const sbCancel = await fetch(`${url}/api/v0/match/${mid}/send-back/${sb2Body.send_back_id}/cancel`, {
      method: 'POST', headers: hdr(true), body: JSON.stringify({}),
    });
    assert.equal(sbCancel.status, 200);
    assertResponseSchema('match.send_back.cancel', 200, await sbCancel.json());

    // sending back visit 2 again -> 409 already_sent_back
    const sb2Again = await fetch(`${url}/api/v0/match/${mid}/visit/2/send-back`, { method: 'POST', headers: hdr(true), body: JSON.stringify({}) });
    assert.equal(sb2Again.status, 409);
    const sb2AgainBody = await sb2Again.json();
    assertResponseSchema('match.visit.send_back', 409, sb2AgainBody);
    assert.equal(sb2AgainBody.error.reason, 'already_sent_back');

    // send-back/{id}/keep (when p2 sent back p1's visit) + amend/{id}/accept, decline, cancel + claim_too_early
    const mObj = hub.matches.get(mid);
    mObj.sent_back = { send_back_id: 9, visit_no: 1, seat: 'p1', by: 'p2', lapses_at: new Date(Date.now() + 60000).toISOString() };
    const sbKeep = await fetch(`${url}/api/v0/match/${mid}/send-back/9/keep`, { method: 'POST', headers: hdr(true), body: JSON.stringify({}) });
    assert.equal(sbKeep.status, 200);
    const sbKeepBody = await sbKeep.json();
    assertResponseSchema('match.send_back.keep', 200, sbKeepBody);
    assert.equal(sbKeepBody.outcome, 'kept');

    mObj.pending_amend = { amend_id: 1, visit_no: 2, by: 'p2', lapses_at: new Date(Date.now() + 60000).toISOString() };
    const amAcc = await fetch(`${url}/api/v0/match/${mid}/amend/1/accept`, { method: 'POST', headers: hdr(true), body: JSON.stringify({}) });
    assert.equal(amAcc.status, 200);
    assertResponseSchema('match.amend.accept', 200, await amAcc.json());

    mObj.pending_amend = { amend_id: 2, visit_no: 2, by: 'p2', lapses_at: new Date(Date.now() + 60000).toISOString() };
    const amDec = await fetch(`${url}/api/v0/match/${mid}/amend/2/decline`, { method: 'POST', headers: hdr(true), body: JSON.stringify({}) });
    assert.equal(amDec.status, 200);
    const amDecBody = await amDec.json();
    assertResponseSchema('match.amend.decline', 200, amDecBody);
    assert.equal(amDecBody.outcome, 'declined');

    mObj.pending_amend = { amend_id: 3, visit_no: 1, by: 'p1', lapses_at: new Date(Date.now() + 60000).toISOString() };
    const amCan = await fetch(`${url}/api/v0/match/${mid}/amend/3/cancel`, { method: 'POST', headers: hdr(true), body: JSON.stringify({}) });
    assert.equal(amCan.status, 200);
    const amCanBody = await amCan.json();
    assertResponseSchema('match.amend.cancel', 200, amCanBody);
    assert.equal(amCanBody.outcome, 'cancelled');

    const earlyClaim = await fetch(`${url}/api/v0/match/${mid}/claim`, { method: 'POST', headers: hdr(true), body: JSON.stringify({}) });
    assert.equal(earlyClaim.status, 409);
    const earlyClaimBody = await earlyClaim.json();
    assertResponseSchema('match.claim', 409, earlyClaimBody);
    assert.equal(earlyClaimBody.error.reason, 'claim_too_early');

    // Close visit 3 + p2 visit 4 -> verify later_dart_stored on older amend (visit 1) and older send-back (visit 2)
    await fetch(`${url}/api/v0/match/${mid}/visit/3/total`, {
      method: 'POST', headers: hdr(true), body: JSON.stringify({ points: 180, darts_used: 3, checkout: false, bust: false }),
    });
    await fetch(`${url}/api/v0/match/${mid}/visit/3/close`, { method: 'POST', headers: hdr(true), body: JSON.stringify({ closed_by: 'manual' }) });
    hub.playOpponentVisit(mid, [{ id: 'p2-v4', state: 'in_board', score: S20, source: 'entered' }]);

    const oldAm = await fetch(`${url}/api/v0/match/${mid}/visit/1/amend`, {
      method: 'POST', headers: hdr(true), body: JSON.stringify({ total: { points: 100, darts_used: 3, checkout: false, bust: false } }),
    });
    assert.equal(oldAm.status, 409);
    const oldAmBody = await oldAm.json();
    assertResponseSchema('match.visit.amend', 409, oldAmBody);
    assert.equal(oldAmBody.error.reason, 'later_dart_stored');

    const oldSb = await fetch(`${url}/api/v0/match/${mid}/visit/2/send-back`, { method: 'POST', headers: hdr(true), body: JSON.stringify({}) });
    assert.equal(oldSb.status, 409);
    const oldSbBody = await oldSb.json();
    assertResponseSchema('match.visit.send_back', 409, oldSbBody);
    assert.equal(oldSbBody.error.reason, 'later_dart_stored');

    await fetch(`${url}/api/v0/match/${mid}/visit/5/total`, {
      method: 'POST', headers: hdr(true), body: JSON.stringify({ points: 141, darts_used: 3, checkout: true, bust: false, darts_at_double: 1 }),
    });
    await fetch(`${url}/api/v0/match/${mid}/visit/5/close`, { method: 'POST', headers: hdr(true), body: JSON.stringify({ closed_by: 'manual' }) });
    const finLog = (await (await fetch(`${url}/api/v0/match/${mid}/log`, { headers: hdr() })).text()).trim().split('\n').map((l) => JSON.parse(l));
    assert.ok(finLog.some((e) => e.type === 'leg_won' && e.data.winner === 'p1'));
    assert.ok(finLog.some((e) => e.type === 'match_finished' && e.data.winner === 'p1'));
    for (const ev of finLog) assertEventSchema('MatchStreamEvent', ev);

    const remOk = await fetch(`${url}/api/v0/match/${mid}/rematch`, { method: 'POST', headers: hdr(true), body: JSON.stringify({}) });
    assert.equal(remOk.status, 200);
    assertResponseSchema('match.rematch', 200, await remOk.json());

    // 6) malformed dart, bad rev, bad % escape -> 400/422 AND checker records M3 failure (no 500!)
    const accBad = await (await fetch(`${url}/api/v0/challenge/TEST03/accept`, {
      method: 'POST', headers: hdr(true), body: JSON.stringify({ board_format: 'steel' }),
    })).json();
    const bMid = accBad.match.id;
    await fetch(`${url}/api/v0/match/${bMid}/seat/claim`, {
      method: 'POST', headers: hdr(true), body: JSON.stringify({ input: 'manual', board_format: 'steel' }),
    });
    await fetch(`${url}/api/v0/match/${bMid}/ready`, { method: 'POST', headers: hdr(true), body: JSON.stringify({}) });
    const badDart = await fetch(`${url}/api/v0/match/${bMid}/visit/1/darts`, {
      method: 'PUT', headers: hdr(true), body: JSON.stringify({ rev: 1, darts: [{ id: 'no-score', state: 'in_board', source: 'entered' }] }),
    });
    assert.equal(badDart.status, 422);
    const badRev = await fetch(`${url}/api/v0/match/${bMid}/visit/1/darts`, {
      method: 'PUT', headers: hdr(true), body: JSON.stringify({ rev: 'x', darts: [] }),
    });
    assert.equal(badRev.status, 422);
    const badEsc = await fetch(`${url}/api/v0/challenge/%E0%A4%A`, { headers: hdr() });
    assert.equal(badEsc.status, 400);
    const badEscBody = await badEsc.json();
    assertResponseSchema('challenge.get', 400, badEscBody);
    assert.equal(badEscBody.error.code, 'bad_request');

    // protocol §6 error codes & statuses for malformed JSON, wrong CT, >16384B body, >9 darts, invalid rules
    const badJson = await fetch(`${url}/api/v0/match/${bMid}/visit/1/darts`, {
      method: 'PUT', headers: hdr(true), body: '{not json',
    });
    assert.equal(badJson.status, 400);
    const badJsonBody = await badJson.json();
    assertResponseSchema('match.visit.darts', 400, badJsonBody);
    assert.equal(badJsonBody.error.code, 'bad_request');

    const badCt = await fetch(`${url}/api/v0/match/${bMid}/visit/1/darts`, {
      method: 'PUT', headers: { ...hdr(true), 'content-type': 'text/plain' }, body: 'plain text',
    });
    assert.equal(badCt.status, 400);
    const badCtBody = await badCt.json();
    assertResponseSchema('match.visit.darts', 400, badCtBody);
    assert.equal(badCtBody.error.code, 'bad_request');

    const tooBig = await fetch(`${url}/api/v0/match/${bMid}/visit/1/darts`, {
      method: 'PUT', headers: hdr(true), body: JSON.stringify({ rev: 1, darts: [], pad: 'a'.repeat(17000) }),
    });
    assert.equal(tooBig.status, 413);
    const tooBigBody = await tooBig.json();
    assertResponseSchema('match.visit.darts', 413, tooBigBody);
    assert.equal(tooBigBody.error.code, 'too_large');

    const tenDarts = Array.from({ length: 10 }, (_, i) => ({ id: `ten-${i}`, state: 'in_board', score: S20, source: 'entered' }));
    const tooMany = await fetch(`${url}/api/v0/match/${bMid}/visit/1/darts`, {
      method: 'PUT', headers: hdr(true), body: JSON.stringify({ rev: 1, darts: tenDarts }),
    });
    assert.equal(tooMany.status, 422);
    const tooManyBody = await tooMany.json();
    assertResponseSchema('match.visit.darts', 422, tooManyBody);
    assert.equal(tooManyBody.error.code, 'too_many_darts');

    const badStart = await fetch(`${url}/api/v0/challenge`, {
      method: 'POST', headers: hdr(true), body: JSON.stringify({ rules: { game: 'x01', start: 999 }, board_format: 'steel' }),
    });
    assert.equal(badStart.status, 422);
    const badStartBody = await badStart.json();
    assertResponseSchema('challenge.create', 422, badStartBody);
    assert.equal(badStartBody.error.code, 'rules_invalid');

    const unknownGame = await fetch(`${url}/api/v0/challenge`, {
      method: 'POST', headers: hdr(true), body: JSON.stringify({ rules: { game: 'snooker' }, board_format: 'steel' }),
    });
    assert.equal(unknownGame.status, 422);
    const unknownGameBody = await unknownGame.json();
    assertResponseSchema('challenge.create', 422, unknownGameBody);
    assert.equal(unknownGameBody.error.code, 'rules_invalid');

    // resign (200) and claim (200 via allowClaim) + account stream match_started / match_finished
    const acctLiveReq = readNdjsonEvents(url, '/api/v0/stream/events', hdr(), 4);
    await new Promise((r) => setTimeout(r, 40));

    const resignRes = await fetch(`${url}/api/v0/match/${bMid}/resign`, { method: 'POST', headers: hdr(true), body: JSON.stringify({}) });
    assert.equal(resignRes.status, 200);
    const resignBody = await resignRes.json();
    assertResponseSchema('match.resign', 200, resignBody);
    assert.equal(resignBody.match.result.result, 'resign');
    assert.equal(resignBody.match.result.winner, 'p2');

    const accClaim = await (await fetch(`${url}/api/v0/challenge/TEST04/accept`, {
      method: 'POST', headers: hdr(true), body: JSON.stringify({ board_format: 'steel' }),
    })).json();
    const cMid = accClaim.match.id;
    await fetch(`${url}/api/v0/match/${cMid}/seat/claim`, {
      method: 'POST', headers: hdr(true), body: JSON.stringify({ input: 'manual', board_format: 'steel' }),
    });
    await fetch(`${url}/api/v0/match/${cMid}/ready`, { method: 'POST', headers: hdr(true), body: JSON.stringify({}) });
    hub.allowClaim(cMid, true);
    const claimRes = await fetch(`${url}/api/v0/match/${cMid}/claim`, { method: 'POST', headers: hdr(true), body: JSON.stringify({}) });
    assert.equal(claimRes.status, 200);
    const claimBody = await claimRes.json();
    assertResponseSchema('match.claim', 200, claimBody);
    assert.equal(claimBody.match.result.result, 'claim');
    assert.equal(claimBody.match.result.winner, 'p1');

    const acctLive = await acctLiveReq;
    const liveTypes = acctLive.events.map((e) => e.type);
    assert.ok(liveTypes.includes('match_started'), `expected match_started on account stream, got ${liveTypes}`);
    assert.ok(liveTypes.includes('match_finished'), `expected match_finished on account stream, got ${liveTypes}`);
    for (const ev of acctLive.events) assertEventSchema('AccountStreamEvent', ev);

    assert.equal(hub.checker.report({ mode: 'live' }).rules.M3.status, 'fail');

    // 7) two tokens — revoking token A's stream charges M12 to A, not B
    const hub2 = createMockHub();
    const h2 = await hub2.start();
    const tokA = h2.token;
    const tokB = 'adt_second_token_isolated_123456';
    hub2.validTokens.add(tokB);
    try {
      const m2 = (await (await fetch(`${h2.url}/api/v0/challenge/TEST02/accept`, {
        method: 'POST', headers: hdr(true, tokA), body: JSON.stringify({ board_format: 'steel' }),
      })).json()).match.id;
      const sReq = readNdjsonEvents(h2.url, `/api/v0/match/${m2}/stream`, hdr(false, tokA), 6);
      await new Promise((r) => setTimeout(r, 40));
      // Token B hits /account before stream A is revoked
      await fetch(`${h2.url}/api/v0/account`, { headers: hdr(false, tokB) });
      hub2.injectGoingAway(m2, 'revoked', false);
      await sReq;
      // Token B calls match read -> MUST NOT fail M12 (A was revoked, not B)
      await fetch(`${h2.url}/api/v0/match/${m2}`, { headers: hdr(false, tokB) });
      assert.equal(hub2.checker.report({ mode: 'live' }).rules.M12.status, 'pass');
      // Token A calls match read -> MUST fail M12
      await fetch(`${h2.url}/api/v0/match/${m2}`, { headers: hdr(false, tokA) });
      assert.equal(hub2.checker.report({ mode: 'live' }).rules.M12.status, 'fail');
    } finally {
      await hub2.stop();
    }
  } finally {
    await hub.stop();
  }
});

test('amending a visit into a checkout ({darts} and {total}) voids open visit and ends the match', async () => {
  const S12 = scoreOf(12, 'single', 1, 'S12');
  for (const mode of ['darts', 'total']) {
    const hub = createMockHub();
    const { url, token } = await hub.start();
    let k = 0;
    const hdr = () => ({
      authorization: `Bearer ${token}`,
      'user-agent': 'amend-checkout/1.0',
      'content-type': 'application/json',
      'idempotency-key': `ac-${++k}`,
    });
    try {
      const mid = (await (await fetch(`${url}/api/v0/challenge/TEST01/accept`, {
        method: 'POST', headers: hdr(), body: JSON.stringify({ board_format: 'steel' }),
      })).json()).match.id;
      await fetch(`${url}/api/v0/match/${mid}/seat/claim`, {
        method: 'POST', headers: hdr(), body: JSON.stringify({ input: 'manual', board_format: 'steel' }),
      });
      await fetch(`${url}/api/v0/match/${mid}/ready`, { method: 'POST', headers: hdr(), body: JSON.stringify({}) });

      // Visit 1: 180 -> 321; p2 visit 2; visit 3: 180 -> 141; p2 visit 4
      await fetch(`${url}/api/v0/match/${mid}/visit/1/total`, { method: 'POST', headers: hdr(), body: JSON.stringify({ points: 180, darts_used: 3, checkout: false, bust: false }) });
      await fetch(`${url}/api/v0/match/${mid}/visit/1/close`, { method: 'POST', headers: hdr(), body: JSON.stringify({ closed_by: 'manual' }) });
      hub.playOpponentVisit(mid, [{ id: 'p2-2', state: 'in_board', score: S20, source: 'entered' }]);
      await fetch(`${url}/api/v0/match/${mid}/visit/3/total`, { method: 'POST', headers: hdr(), body: JSON.stringify({ points: 180, darts_used: 3, checkout: false, bust: false }) });
      await fetch(`${url}/api/v0/match/${mid}/visit/3/close`, { method: 'POST', headers: hdr(), body: JSON.stringify({ closed_by: 'manual' }) });
      hub.playOpponentVisit(mid, [{ id: 'p2-4', state: 'in_board', score: S20, source: 'entered' }]);

      // Visit 5: T20, T19, S12 (129, leaving 12) -> closed; visit 6 opens for p2
      await fetch(`${url}/api/v0/match/${mid}/visit/5/darts`, {
        method: 'PUT', headers: hdr(),
        body: JSON.stringify({
          rev: 1,
          darts: [
            { id: 'v5-1', state: 'in_board', score: T20, source: 'entered' },
            { id: 'v5-2', state: 'in_board', score: T19, source: 'entered' },
            { id: 'v5-3', state: 'in_board', score: S12, source: 'entered' },
          ],
        }),
      });
      await fetch(`${url}/api/v0/match/${mid}/visit/5/close`, { method: 'POST', headers: hdr(), body: JSON.stringify({ closed_by: 'manual' }) });

      const payload = mode === 'darts'
        ? {
            darts: [
              { id: 'v5-1', state: 'in_board', score: T20, source: 'entered' },
              { id: 'v5-2', state: 'in_board', score: T19, source: 'entered' },
              { id: 'v5-3', state: 'in_board', score: D12, source: 'corrected', corrected_from: S12 },
            ],
          }
        : { total: { points: 141, darts_used: 3, checkout: true, bust: false, darts_at_double: 1 } };

      const amRes = await fetch(`${url}/api/v0/match/${mid}/visit/5/amend`, {
        method: 'POST', headers: hdr(), body: JSON.stringify(payload),
      });
      assert.equal(amRes.status, 200, `${mode}: amend into checkout status`);
      const amBody = await amRes.json();
      assertResponseSchema('match.visit.amend', 200, amBody);
      assert.equal(amBody.visit.outcome, 'checkout');

      const m = hub.matches.get(mid);
      assert.equal(m.status, 'finished', `${mode}: match must be finished`);
      assert.equal(m.open_visit, null, `${mode}: open visit must be voided`);
      assert.equal(m.result?.winner, 'p1', `${mode}: winner must be p1`);

      const logEvs = (await (await fetch(`${url}/api/v0/match/${mid}/log`, { headers: hdr() })).text())
        .trim().split('\n').map((l) => JSON.parse(l));
      for (const ev of logEvs) assertEventSchema('MatchStreamEvent', ev);
      const tail = logEvs.slice(-3).map((e) => e.type);
      assert.deepEqual(tail, ['visit_amended', 'leg_won', 'match_finished'], `${mode}: event order`);

      // Subsequent write must be refused with 409 match_finished
      const afterRes = await fetch(`${url}/api/v0/match/${mid}/visit/6/darts`, {
        method: 'PUT', headers: hdr(), body: JSON.stringify({ rev: 1, darts: [] }),
      });
      assert.equal(afterRes.status, 409);
      const afterBody = await afterRes.json();
      assertResponseSchema('match.visit.darts', 409, afterBody);
      assert.equal(afterBody.error.reason, 'match_finished');
    } finally {
      await hub.stop();
    }
  }
});

test('deliberate fault probes (_conformance_extra, x_conformance_probe, 502 text/html) differ ONLY in intended way', async () => {
  let inject502 = true;
  const hub = createMockHub({
    onBeforeRoute: ({ method, pathname, res }) => {
      if (inject502 && method === 'GET' && pathname === '/api/v0') {
        inject502 = false;
        res.writeHead(502, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<html><body>Bad Gateway</body></html>');
        return true;
      }
      return false;
    },
    onStreamOpen: () => ({ extraField: { _conformance_extra: true } }),
  });
  const { url, token } = await hub.start();
  const hdr = { authorization: `Bearer ${token}`, 'user-agent': 'probe-test/1.0', 'content-type': 'application/json' };
  try {
    // 1) 502 text/html non-JSON probe
    const r502 = await fetch(`${url}/api/v0`, { headers: hdr });
    assert.equal(r502.status, 502);
    assert.ok(r502.headers.get('content-type')?.includes('text/html'));
    assert.ok((await r502.text()).includes('Bad Gateway'));

    // Next attempt returns valid JSON
    const r200 = await fetch(`${url}/api/v0`, { headers: hdr });
    assert.equal(r200.status, 200);
    assertResponseSchema('meta.api', 200, await r200.json());

    // 2) _conformance_extra on match_full: fails closed schema ONLY on _conformance_extra; removing it passes 100%
    const acc = await (await fetch(`${url}/api/v0/challenge/TEST01/accept`, {
      method: 'POST', headers: { ...hdr, 'idempotency-key': 'k-probe-1' }, body: JSON.stringify({ board_format: 'steel' }),
    })).json();
    const mid = acc.match.id;
    const stream = await readNdjsonEvents(url, `/api/v0/match/${mid}/stream`, hdr, 1);
    const fullEv = stream.events[0];
    assert.equal(fullEv.data._conformance_extra, true);
    const rawErrs = validateSchema(fullEv, CLOSED_SCHEMA.$defs.EventMatchFull);
    assert.equal(rawErrs.length, 1);
    assert.ok(rawErrs[0].includes('_conformance_extra'));
    const { _conformance_extra: _drop, ...cleanData } = fullEv.data;
    assertEventSchema('MatchStreamEvent', { ...fullEv, data: cleanData });

    // 3) x_conformance_probe unknown event type: rejected by closed MatchStreamEvent union ONLY as unknown event type
    const unknownEv = hub.emitMatchEvent(hub.matches.get(mid), 'x_conformance_probe', { probe: true }, { durable: false });
    assert.equal(unknownEv.type, 'x_conformance_probe');
    assert.equal(unknownEv.seq, null);
    assert.ok(validateSchema(unknownEv, CLOSED_SCHEMA.$defs.MatchStreamEvent).length > 0);
  } finally {
    await hub.stop();
  }
});

test('M9 over real sockets: the next stream opened before the close of the stream that got the seq gap is no disconnect; dropping the new stream is', async () => {
  const hub = createMockHub();
  const { url, token } = await hub.start();
  const hdr = { authorization: `Bearer ${token}`, 'user-agent': 'probe-test/1.0', 'anydart-client': 'probe-test/1.0', 'content-type': 'application/json' };
  /** Opens a match stream and keeps it open. @param {string} path */
  const openStream = (path) => {
    /** @type {any[]} */
    const events = [];
    /** @type {Array<() => void>} */
    const waiting = [];
    const req = http.get(`${url}${path}`, { headers: hdr, agent: false }, (res) => {
      let buf = '';
      res.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        let idx;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (line) events.push(JSON.parse(line));
        }
        for (const wake of waiting.splice(0)) wake();
      });
      res.on('error', () => {});
    });
    req.on('error', () => {});
    /** @param {(ev: any) => boolean} pred */
    const until = async (pred) => {
      const end = Date.now() + 5000;
      for (;;) {
        const hit = events.find(pred);
        if (hit) return hit;
        if (Date.now() > end) throw new Error(`stream ${path}: no such line within 5 s`);
        await new Promise((resolve) => { const t = setTimeout(resolve, 100); waiting.push(() => { clearTimeout(t); resolve(undefined); }); });
      }
    };
    return { req, until };
  };
  /** @param {() => boolean} fn */
  const settled = async (fn) => {
    const end = Date.now() + 5000;
    while (!fn()) {
      if (Date.now() > end) throw new Error('the hub did not see the stream close within 5 s');
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };
  try {
    const acc = await (await fetch(`${url}/api/v0/challenge/TEST01/accept`, {
      method: 'POST', headers: { ...hdr, 'idempotency-key': 'k-m9-order-1' }, body: JSON.stringify({ board_format: 'steel' }),
    })).json();
    const mid = acc.match.id;
    const m = hub.matches.get(mid);
    const path = `/api/v0/match/${mid}/stream`;

    const s1 = openStream(path);
    await s1.until((ev) => ev.type === 'match_full');
    hub.emitMatchEvent(m, 'hidden', null, { durable: true });
    hub.emitMatchEvent(m, 'x_conformance_probe', { probe: true }, { durable: false });
    await s1.until((ev) => ev.type === 'x_conformance_probe');

    // The gap line. A client has to drop this stream and open one without since (M11). Here the new stream is open
    // before the old socket is closed: the order in which a busy hub process handles the two sockets of a client that
    // closes and reopens at once.
    const gapLine = hub.injectSeqGap(mid);
    await s1.until((ev) => ev.seq === gapLine.seq);
    const s2 = openStream(path);
    await s2.until((ev) => ev.type === 'match_full');
    assert.equal(m.streams.size, 2);
    s1.req.destroy();
    await settled(() => m.streams.size === 1);
    const rep = hub.checker.report({ mode: 'live' });
    assert.equal(rep.rules.M9.status, 'pass', JSON.stringify(rep.rules.M9));
    assert.equal(rep.rules.M11.status, 'pass');
    assert.equal(checkLog(hub.checker.logNdjson()).rules.M11.status, 'pass');

    // The new stream got no gap: dropping it right after the hidden gap line is the disconnect M9 is about.
    s2.req.destroy();
    await settled(() => m.streams.size === 0);
    const repBad = hub.checker.report({ mode: 'live' });
    assert.equal(repBad.rules.M9.status, 'fail');
    assert.ok(repBad.rules.M9.errors.some((e) => e.includes('client disconnected stream')));
  } finally {
    await hub.stop();
  }
});
