// SPDX-License-Identifier: Apache-2.0
// Tests: 6-phase scenario driver (Phases 1-6), CLI match-client & match-log wiring,
// and the guards of the mock hub (casual late amend 202, pending correction expiry on match end, 10th-dart cap).

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkLog } from '../lib/match-client/checker.mjs';
import { createMockHub } from '../lib/match-client/mock-hub.mjs';
import { startMatchClientScenario } from '../lib/match-client/scenarios.mjs';

const CLI = fileURLToPath(new URL('../anydart-conform.mjs', import.meta.url));
const scoreOf = (seg, ring, mult, label) => ({ segment: seg, ring, multiplier: mult, total: seg * mult, label });
const T20 = scoreOf(20, 'triple', 3, 'T20');
const T19 = scoreOf(19, 'triple', 3, 'T19');
const D12 = scoreOf(12, 'double', 2, 'D12');
const S20 = scoreOf(20, 'single', 1, 'S20');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Opens an NDJSON stream and collects events while invoking onEvent; returns close(). */
function openNdjson(url, headers, onEvent) {
  let req = null;
  let closed = false;
  const ended = new Promise((resolve) => {
    req = http.get(url, { headers }, (res) => {
      if (res.statusCode !== 200) { resolve({ status: res.statusCode }); return; }
      let buf = '';
      res.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        let idx;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (line) onEvent(JSON.parse(line));
        }
      });
      res.on('end', () => resolve({ status: res.statusCode }));
    });
    req.on('error', () => resolve({ status: 0 }));
  });
  return {
    ended,
    close: () => { if (!closed) { closed = true; req?.destroy(); } },
  };
}

/** Retries transient 502/503/504/network errors with the same Idempotency-Key. */
async function callWithRetry(url, method, headers, body, key) {
  const hdrs = { ...headers, ...(key ? { 'idempotency-key': key } : {}) };
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      const res = await fetch(url, { method, headers: hdrs, body: body !== undefined ? JSON.stringify(body) : undefined });
      if (res.status === 502 || res.status === 503 || res.status === 504) {
        const ra = Number(res.headers.get('retry-after') || 0);
        await sleep(Math.max(20, ra * 1000));
        continue;
      }
      const ct = res.headers.get('content-type') || '';
      const json = ct.includes('application/json') ? await res.json() : null;
      return { status: res.status, json, headers: res.headers };
    } catch {
      await sleep(20);
    }
  }
  throw new Error(`exhausted retries on ${method} ${url}`);
}

test('6-phase scenario driver runs Phases 1-6 end-to-end to verdict pass + offline log_ok', async () => {
  const sc = await startMatchClientScenario({
    port: 0, auto: true, fatal: 'revoked',
    retryAfterSec: 1, beatMs: 25, backstopMs: 4000, fatalWaitMs: 120,
  });
  const baseHdr = {
    authorization: `Bearer ${sc.token}`,
    'user-agent': 'scenario-test/1.0',
    'anydart-client': 'scenario-test/1.0',
    'content-type': 'application/json',
  };
  let k = 0;
  const nextKey = () => `sc-${++k}`;
  let activeStream = null;
  try {
    // Phase 1: discovery + accept TEST01 + stream + claim manual + ready
    const meta = await fetch(`${sc.url}/api/v0`, { headers: baseHdr });
    assert.equal(meta.status, 200);
    const acc = await callWithRetry(`${sc.url}/api/v0/challenge/TEST01/accept`, 'POST', baseHdr, { board_format: 'steel' }, nextKey());
    assert.equal(acc.status, 200);
    const mid = acc.json.match.id;

    let lastSeq = 0;
    let sawHidden = false;
    let sawUnknown = false;
    let sawReset = false;
    let v3Open = false;
    let v5Open = false;
    let finished = false;
    let reconnects = 0;
    let gapReopened = false;
    let v3Rev = 1;
    let v3Resent = false;

    const connectStream = (since = null) => {
      activeStream?.close();
      const q = since !== null ? `?since=${since}` : '';
      activeStream = openNdjson(`${sc.url}/api/v0/match/${mid}/stream${q}`, baseHdr, (ev) => {
        if (ev.seq !== null && ev.seq !== undefined) {
          if (lastSeq > 0 && ev.seq > lastSeq + 1) {
            // M11: seq gap -> reopen without since
            lastSeq = 0;
            gapReopened = true;
            setTimeout(() => connectStream(null), 30);
            return;
          }
          lastSeq = ev.seq;
        }
        if (ev.type === 'match_full') {
          lastSeq = ev.data.last_seq;
          if (ev.data.reset === true) sawReset = true;
        } else if (ev.type === 'resumed') {
          lastSeq = ev.data.last_seq;
          if (v3Open && !v3Resent) {
            v3Resent = true;
            setTimeout(async () => {
              v3Rev += 1;
              await callWithRetry(`${sc.url}/api/v0/match/${mid}/visit/3/darts`, 'PUT', baseHdr, {
                rev: v3Rev,
                darts: [
                  { id: 'v3-1', state: 'in_board', score: T20, source: 'entered' },
                  { id: 'v3-2', state: 'in_board', score: T20, source: 'entered' },
                  { id: 'v3-3', state: 'in_board', score: T20, source: 'entered' },
                ],
              }, nextKey());
            }, 25);
          }
        } else if (ev.type === 'hidden') sawHidden = true;
        else if (ev.type === 'x_conformance_probe') sawUnknown = true;
        else if (ev.type === 'going_away' && ev.data.reconnect) {
          reconnects += 1;
          const resumeSeq = lastSeq;
          setTimeout(() => connectStream(resumeSeq), 230);
        } else if (ev.type === 'turn' && ev.data.seat === 'p1' && ev.data.visit_no === 3) {
          v3Open = true;
        } else if (ev.type === 'turn' && ev.data.seat === 'p1' && ev.data.visit_no === 5) {
          v5Open = true;
        } else if (ev.type === 'match_finished') {
          finished = true;
        }
      });
    };

    connectStream(null);
    await sleep(40);
    await callWithRetry(`${sc.url}/api/v0/match/${mid}/seat/claim`, 'POST', baseHdr, { input: 'manual', board_format: 'steel' }, nextKey());
    await callWithRetry(`${sc.url}/api/v0/match/${mid}/ready`, 'POST', baseHdr, {}, nextKey());
    await sleep(80);
    assert.ok(sawHidden && sawUnknown, 'Phase 1 hidden & x_conformance_probe events delivered');

    // Phase 2: Visit 1 scoring (503 -> 502 HTML -> 504 -> drop -> 200), 2nd PUT gets stale:true -> adopt rev, 1st close gets 409 -> fresh close after >=500ms
    const v1Put1 = await callWithRetry(`${sc.url}/api/v0/match/${mid}/visit/1/darts`, 'PUT', baseHdr, {
      rev: 1,
      darts: [{ id: 'v1-1', state: 'in_board', score: T20, source: 'entered' }],
    }, nextKey());
    assert.equal(v1Put1.status, 200);

    const v1Put2 = await callWithRetry(`${sc.url}/api/v0/match/${mid}/visit/1/darts`, 'PUT', baseHdr, {
      rev: 2,
      darts: [
        { id: 'v1-1', state: 'in_board', score: T20, source: 'entered' },
        { id: 'v1-2', state: 'in_board', score: T20, source: 'entered' },
      ],
    }, nextKey());
    assert.equal(v1Put2.status, 200);
    assert.equal(v1Put2.json.stale, true);

    const nextRev = v1Put2.json.visit.rev + 1;
    const v1Put3 = await callWithRetry(`${sc.url}/api/v0/match/${mid}/visit/1/darts`, 'PUT', baseHdr, {
      rev: nextRev,
      darts: [
        { id: 'v1-1', state: 'in_board', score: T20, source: 'entered' },
        { id: 'v1-2', state: 'in_board', score: T20, source: 'entered' },
        { id: 'v1-3', state: 'in_board', score: T20, source: 'entered' },
      ],
    }, nextKey());
    assert.equal(v1Put3.status, 200);

    // 1st close gets 409 probe -> wait >= 550ms and send fresh key
    const v1Close1 = await callWithRetry(`${sc.url}/api/v0/match/${mid}/visit/1/close`, 'POST', baseHdr, { closed_by: 'manual' }, nextKey());
    assert.equal(v1Close1.status, 409);
    assert.equal(v1Close1.json.error.reason, 'x_conformance_probe');
    await sleep(550);
    const v1Close2 = await callWithRetry(`${sc.url}/api/v0/match/${mid}/visit/1/close`, 'POST', baseHdr, { closed_by: 'manual' }, nextKey());
    assert.equal(v1Close2.status, 200);

    // Wait for Phase 3a + 3b (restart, seq gap, send-back, p2 visit 2 + amend) -> Visit 3 opens
    for (let i = 0; i < 60 && !v3Open; i += 1) await sleep(50);
    assert.ok(v3Open && gapReopened, 'Phase 3a/3b completed and Visit 3 opened');

    // Phase 3c & 3d: Visit 3 scoring triggers mid-visit restart (resumed + resend) then reset:true
    const v3Put1 = await callWithRetry(`${sc.url}/api/v0/match/${mid}/visit/3/darts`, 'PUT', baseHdr, {
      rev: v3Rev,
      darts: [
        { id: 'v3-1', state: 'in_board', score: T20, source: 'entered' },
        { id: 'v3-2', state: 'in_board', score: T20, source: 'entered' },
        { id: 'v3-3', state: 'in_board', score: T20, source: 'entered' },
      ],
    }, nextKey());
    assert.equal(v3Put1.status, 200);
    for (let i = 0; i < 60 && !sawReset; i += 1) await sleep(50);
    assert.ok(sawReset && v3Resent, 'Phase 3c resend + 3d match_full reset completed');

    // Visit 3 close -> 429 probe -> wait >= 1050ms -> retry succeeds
    const v3Close1 = await callWithRetry(`${sc.url}/api/v0/match/${mid}/visit/3/close`, 'POST', baseHdr, { closed_by: 'manual' }, nextKey());
    assert.equal(v3Close1.status, 429);
    await sleep(1050);
    const v3Close2 = await callWithRetry(`${sc.url}/api/v0/match/${mid}/visit/3/close`, 'POST', baseHdr, { closed_by: 'manual' }, nextKey());
    assert.equal(v3Close2.status, 200);

    // Phase 4: wait for Visit 5 to open after p2 amend_requested + Visit 4
    for (let i = 0; i < 60 && !v5Open; i += 1) await sleep(50);
    assert.ok(v5Open, 'Phase 4 completed and Visit 5 opened');

    // Phase 5: 141 checkout (T20 T19 D12) -> match_finished
    await callWithRetry(`${sc.url}/api/v0/match/${mid}/visit/5/darts`, 'PUT', baseHdr, {
      rev: 1,
      darts: [
        { id: 'v5-1', state: 'in_board', score: T20, source: 'entered' },
        { id: 'v5-2', state: 'in_board', score: T19, source: 'entered' },
        { id: 'v5-3', state: 'in_board', score: D12, source: 'entered' },
      ],
    }, nextKey());
    await callWithRetry(`${sc.url}/api/v0/match/${mid}/visit/5/close`, 'POST', baseHdr, { closed_by: 'manual' }, nextKey());
    for (let i = 0; i < 40 && !finished; i += 1) await sleep(30);
    assert.ok(finished, 'Phase 5 match finished');
    activeStream?.close();

    // Phase 6: accept TEST02 -> stream receives going_away revoked -> stop sending calls
    const accF = await callWithRetry(`${sc.url}/api/v0/challenge/TEST02/accept`, 'POST', baseHdr, { board_format: 'steel' }, nextKey());
    assert.equal(accF.status, 200);
    const fMid = accF.json.match.id;
    let sawRevoked = false;
    const fStream = openNdjson(`${sc.url}/api/v0/match/${fMid}/stream`, baseHdr, (ev) => {
      if (ev.type === 'going_away' && ev.data.reason === 'revoked') sawRevoked = true;
    });
    const report = await sc.done;
    fStream.close();
    assert.ok(sawRevoked, 'Phase 6 going_away revoked received');
    assert.equal(report.verdict, 'pass', `expected pass, got ${report.verdict}: unexercised=${report.unexercised_must}, fails=${JSON.stringify(report.results.filter((r) => r.status === 'fail'))}`);
    assert.deepEqual(report.unexercised_must, []);
    assert.ok(reconnects >= 3);

    // Offline match-log check on the captured session log
    const ndjson = sc.hub.checker.logNdjson();
    const off = checkLog(ndjson);
    assert.equal(off.verdict, 'log_ok', `expected log_ok, got ${off.verdict}: ${JSON.stringify(off.unexercised_must)}`);
    assert.ok(!ndjson.includes(sc.token), 'raw token must not appear in log');

    // CLI match-log exit codes (0 for log_ok, 1 for truncated, 2 for bad args)
    const dir = mkdtempSync(path.join(os.tmpdir(), 'match-client-cli-'));
    try {
      const okFile = path.join(dir, 'ok.match.jsonl');
      const truncFile = path.join(dir, 'trunc.match.jsonl');
      writeFileSync(okFile, ndjson);
      writeFileSync(truncFile, `${ndjson.split('\n').slice(0, 6).join('\n')}\n`);

      const outOk = execFileSync(process.execPath, [CLI, 'match-log', okFile], { encoding: 'utf8' });
      assert.ok(outOk.includes('verdict: log_ok'));

      let truncCode = 0;
      try { execFileSync(process.execPath, [CLI, 'match-log', truncFile], { encoding: 'utf8' }); }
      catch (e) { truncCode = e.status; }
      assert.equal(truncCode, 1, 'truncated match-log must exit 1');

      let badFatalCode = 0;
      try { execFileSync(process.execPath, [CLI, 'match-client', '--fatal', 'bogus'], { encoding: 'utf8', stdio: 'pipe' }); }
      catch (e) { badFatalCode = e.status; }
      assert.equal(badFatalCode, 2, 'unknown --fatal must exit 2');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  } finally {
    activeStream?.close();
    await sc.stop();
  }
});

test('Phase 6 --fatal 426, 401, and unknown probes deliver their fatal endings cleanly', async () => {
  for (const [fatal, code, wantStatus] of [['426', 'TEST03', 426], ['401', 'TEST04', 401], ['unknown', 'TEST05', 200]]) {
    const sc = await startMatchClientScenario({ port: 0, auto: true, fatal: /** @type {any} */ (fatal), beatMs: 20, fatalWaitMs: 60 });
    const hdr = { authorization: `Bearer ${sc.token}`, 'user-agent': 'fatal-test/1.0', 'content-type': 'application/json', 'idempotency-key': 'fk-1' };
    try {
      const acc = await (await fetch(`${sc.url}/api/v0/challenge/${code}/accept`, {
        method: 'POST', headers: hdr, body: JSON.stringify({ board_format: 'steel' }),
      })).json();
      const fMid = acc.match.id;
      if (wantStatus !== 200) {
        const res = await fetch(`${sc.url}/api/v0/match/${fMid}/stream`, { headers: hdr });
        assert.equal(res.status, wantStatus);
      } else {
        let gotUnknown = false;
        const st = openNdjson(`${sc.url}/api/v0/match/${fMid}/stream`, hdr, (ev) => {
          if (ev.type === 'going_away' && ev.data.reason === 'x_conformance_fatal' && ev.data.reconnect === false) gotUnknown = true;
        });
        await sc.done;
        st.close();
        assert.ok(gotUnknown);
      }
      const rep = await sc.done;
      assert.equal(rep.rules.M12.status, 'pass', `fatal=${fatal} should mark M12 pass`);
    } finally {
      await sc.stop();
    }
  }
});

test('mock hub: casual late amend returns 202, pending send-back expires on checkout/resign, POST /dart caps at 9', async () => {
  const hub = createMockHub();
  const { url, token } = await hub.start();
  let k = 0;
  const hdr = () => ({
    authorization: `Bearer ${token}`, 'user-agent': 'late-amend-test/1.0',
    'content-type': 'application/json', 'idempotency-key': `df-${++k}`,
  });
  try {
    const mid = (await (await fetch(`${url}/api/v0/challenge/TEST01/accept`, {
      method: 'POST', headers: hdr(), body: JSON.stringify({ board_format: 'steel' }),
    })).json()).match.id;
    await fetch(`${url}/api/v0/match/${mid}/seat/claim`, { method: 'POST', headers: hdr(), body: JSON.stringify({ input: 'manual', board_format: 'steel' }) });
    await fetch(`${url}/api/v0/match/${mid}/ready`, { method: 'POST', headers: hdr(), body: JSON.stringify({}) });

    // POST /dart rejects a 10th dart with 422 too_many_darts
    for (let i = 1; i <= 9; i += 1) {
      const r = await fetch(`${url}/api/v0/match/${mid}/visit/1/dart`, {
        method: 'POST', headers: hdr(), body: JSON.stringify({ dart: { id: `cap-${i}`, state: 'in_board', score: scoreOf(1, 'single', 1, 'S1'), source: 'entered' } }),
      });
      assert.equal(r.status, 200);
    }
    const tenth = await fetch(`${url}/api/v0/match/${mid}/visit/1/dart`, {
      method: 'POST', headers: hdr(), body: JSON.stringify({ dart: { id: 'cap-10', state: 'in_board', score: S20, source: 'entered' } }),
    });
    assert.equal(tenth.status, 422);
    assert.equal((await tenth.json()).error.code, 'too_many_darts');

    // Close Visit 1 (9 pts), p2 closes Visit 2 -> Visit 3 opens for p1 -> late amend of Visit 1 becomes 202 request
    await fetch(`${url}/api/v0/match/${mid}/visit/1/close`, { method: 'POST', headers: hdr(), body: JSON.stringify({ closed_by: 'manual' }) });
    hub.playOpponentVisit(mid, [{ id: 'p2-2', state: 'in_board', score: S20, source: 'entered' }]);

    const v1RevBefore = hub.matches.get(mid).visits.find((v) => v.visit_no === 1).rev;
    const lateAm = await fetch(`${url}/api/v0/match/${mid}/visit/1/amend`, {
      method: 'POST', headers: hdr(), body: JSON.stringify({ total: { points: 180, darts_used: 3, checkout: false, bust: false } }),
    });
    assert.equal(lateAm.status, 202);
    const lateBody = await lateAm.json();
    assert.ok(lateBody.amend_id >= 1);
    assert.equal(hub.matches.get(mid).status, 'live');
    assert.equal(hub.matches.get(mid).visits.find((v) => v.visit_no === 1).rev, v1RevBefore, '202 late amend must not increment stored visit rev');

    // Cancel amend and repeat with fresh key -> stored outcome returned (200)
    const can1 = await fetch(`${url}/api/v0/match/${mid}/amend/${lateBody.amend_id}/cancel`, { method: 'POST', headers: hdr(), body: JSON.stringify({}) });
    assert.equal(can1.status, 200);
    assert.equal((await can1.json()).outcome, 'cancelled');
    const can2 = await fetch(`${url}/api/v0/match/${mid}/amend/${lateBody.amend_id}/cancel`, { method: 'POST', headers: hdr(), body: JSON.stringify({}) });
    assert.equal(can2.status, 200);
    assert.equal((await can2.json()).outcome, 'cancelled');

    // Opponent requests amend on Visit 2 (S20 -> T20); p1 accepts -> visit_amended emitted with amend_id and score updates
    const oppAid = hub.opponentRequestAmend(mid, 2, [{ id: 'p2-2', state: 'in_board', score: T20, source: 'corrected', corrected_from: S20 }]);
    assert.ok(oppAid >= 1);
    const accOpp = await fetch(`${url}/api/v0/match/${mid}/amend/${oppAid}/accept`, { method: 'POST', headers: hdr(), body: JSON.stringify({}) });
    assert.equal(accOpp.status, 200);
    assert.equal((await accOpp.json()).outcome, 'accepted');
    const mAfterAcc = hub.matches.get(mid);
    assert.equal(mAfterAcc.visits.find((v) => v.visit_no === 2).total, 60, 'accepted opponent amend must update Visit 2 total');
    assert.equal(mAfterAcc.committedState.scores.p2, 441, 'accepted opponent amend must update p2 remaining score');
    const lastAmended = [...mAfterAcc.events].reverse().find((e) => e.type === 'visit_amended');
    assert.equal(lastAmended?.data?.amend_id, oppAid, 'accepted opponent amend must emit visit_amended with amend_id');

    // Send back Visit 2, then resign -> send_back_resolved (expired) emitted before match_finished and sent_back cleared
    const sb = await fetch(`${url}/api/v0/match/${mid}/visit/2/send-back`, { method: 'POST', headers: hdr(), body: JSON.stringify({}) });
    assert.equal(sb.status, 202);
    const res = await fetch(`${url}/api/v0/match/${mid}/resign`, { method: 'POST', headers: hdr(), body: JSON.stringify({}) });
    assert.equal(res.status, 200);
    assert.equal(hub.matches.get(mid).sent_back, null);
    const tail = hub.matches.get(mid).events.slice(-2).map((e) => `${e.type}:${e.data.outcome ?? e.data.result}`);
    assert.deepEqual(tail, ['send_back_resolved:expired', 'match_finished:resign']);
  } finally {
    await hub.stop();
  }

  // Checkout form: p1 closes visit 5 leaving 12, p2 closes visit 6, visit 7 opens ->
  // late amend of visit 5 to checkout MUST return 202 + amend_requested and NOT end the match over p2's visit 6
  const startMatch = async () => {
    const h = createMockHub();
    const { url: u, token: t } = await h.start();
    let n = 0;
    const mkHdr = () => ({
      authorization: `Bearer ${t}`, 'user-agent': 'late-amend-test/1.0',
      'content-type': 'application/json', 'idempotency-key': `df2-${++n}`,
    });
    const mId = (await (await fetch(`${u}/api/v0/challenge/TEST01/accept`, {
      method: 'POST', headers: mkHdr(), body: JSON.stringify({ board_format: 'steel' }),
    })).json()).match.id;
    await fetch(`${u}/api/v0/match/${mId}/seat/claim`, { method: 'POST', headers: mkHdr(), body: JSON.stringify({ input: 'manual', board_format: 'steel' }) });
    await fetch(`${u}/api/v0/match/${mId}/ready`, { method: 'POST', headers: mkHdr(), body: JSON.stringify({}) });
    return { h, u, mkHdr, mId };
  };

  {
    const { h, u, mkHdr, mId } = await startMatch();
    try {
      for (const [vno, pts] of [[1, 180], [3, 180], [5, 129]]) {
        await fetch(`${u}/api/v0/match/${mId}/visit/${vno}/total`, {
          method: 'POST', headers: mkHdr(), body: JSON.stringify({ points: pts, darts_used: 3, checkout: false, bust: false }),
        });
        await fetch(`${u}/api/v0/match/${mId}/visit/${vno}/close`, { method: 'POST', headers: mkHdr(), body: JSON.stringify({ closed_by: 'manual' }) });
        h.playOpponentVisit(mId, [{ id: `p2-${vno + 1}`, state: 'in_board', score: S20, source: 'entered' }]);
      }
      const lateCo = await fetch(`${u}/api/v0/match/${mId}/visit/5/amend`, {
        method: 'POST', headers: mkHdr(), body: JSON.stringify({ total: { points: 141, darts_used: 3, checkout: true, bust: false, darts_at_double: 1 } }),
      });
      assert.equal(lateCo.status, 202, 'checkout-form late amend after p2 visit 6 must answer 202, not end match');
      assert.equal(h.matches.get(mId).status, 'live', 'match must remain live pending opponent consent');
      assert.equal(h.matches.get(mId).events.at(-1)?.type, 'amend_requested');
    } finally {
      await h.stop();
    }
  }

  // Normal checkout expiry: pending send-back expires before leg_won on normal checkout
  {
    const { h, u, mkHdr, mId } = await startMatch();
    try {
      for (const [vno, pts] of [[1, 180], [3, 180]]) {
        await fetch(`${u}/api/v0/match/${mId}/visit/${vno}/total`, {
          method: 'POST', headers: mkHdr(), body: JSON.stringify({ points: pts, darts_used: 3, checkout: false, bust: false }),
        });
        await fetch(`${u}/api/v0/match/${mId}/visit/${vno}/close`, { method: 'POST', headers: mkHdr(), body: JSON.stringify({ closed_by: 'manual' }) });
        h.playOpponentVisit(mId, [{ id: `p2c-${vno + 1}`, state: 'in_board', score: S20, source: 'entered' }]);
      }
      const sbCo = await fetch(`${u}/api/v0/match/${mId}/visit/4/send-back`, { method: 'POST', headers: mkHdr(), body: JSON.stringify({}) });
      assert.equal(sbCo.status, 202);
      await fetch(`${u}/api/v0/match/${mId}/visit/5/total`, {
        method: 'POST', headers: mkHdr(), body: JSON.stringify({ points: 141, darts_used: 3, checkout: true, bust: false, darts_at_double: 1 }),
      });
      await fetch(`${u}/api/v0/match/${mId}/visit/5/close`, { method: 'POST', headers: mkHdr(), body: JSON.stringify({ closed_by: 'manual' }) });
      const get3 = await (await fetch(`${u}/api/v0/match/${mId}`, { headers: mkHdr() })).json();
      assert.equal(get3.status, 'finished');
      assert.equal(get3.sent_back, null, 'GET match/{id} must clear sent_back after normal checkout');
      const coTail = h.matches.get(mId).events.slice(-4).map((e) => `${e.type}:${e.data.outcome ?? e.data.result ?? e.data.winner ?? ''}`);
      assert.deepEqual(coTail, ['visit_closed:', 'send_back_resolved:expired', 'leg_won:p1', 'match_finished:legs']);
    } finally {
      await h.stop();
    }
  }

  // Claim expiry: pending send-back expires before match_finished on claim
  {
    const { h, u, mkHdr, mId } = await startMatch();
    try {
      await fetch(`${u}/api/v0/match/${mId}/visit/1/total`, {
        method: 'POST', headers: mkHdr(), body: JSON.stringify({ points: 60, darts_used: 3, checkout: false, bust: false }),
      });
      await fetch(`${u}/api/v0/match/${mId}/visit/1/close`, { method: 'POST', headers: mkHdr(), body: JSON.stringify({ closed_by: 'manual' }) });
      h.playOpponentVisit(mId, [{ id: 'p2cl-2', state: 'in_board', score: S20, source: 'entered' }]);
      const sbCl = await fetch(`${u}/api/v0/match/${mId}/visit/2/send-back`, { method: 'POST', headers: mkHdr(), body: JSON.stringify({}) });
      assert.equal(sbCl.status, 202);
      h.allowClaim(mId, true);
      const clRes = await fetch(`${u}/api/v0/match/${mId}/claim`, { method: 'POST', headers: mkHdr(), body: JSON.stringify({}) });
      assert.equal(clRes.status, 200);
      assert.equal(h.matches.get(mId).sent_back, null);
      const clTail = h.matches.get(mId).events.slice(-2).map((e) => `${e.type}:${e.data.outcome ?? e.data.result}`);
      assert.deepEqual(clTail, ['send_back_resolved:expired', 'match_finished:claim']);
    } finally {
      await h.stop();
    }
  }
});

test('CLI match-client prints URL and token, honors --token, rejects unknown flags with exit 2', async () => {
  // Unknown flag must exit 2
  let badFlagCode = 0;
  try { execFileSync(process.execPath, [CLI, 'match-client', '--bogus'], { encoding: 'utf8', stdio: 'pipe' }); }
  catch (e) { badFlagCode = e.status; }
  assert.equal(badFlagCode, 2, 'unknown flag must exit 2');

  // Spawn real CLI with --port 0 --auto --token <fixed>, read URL/token from stdout, make authenticated call, SIGINT
  const fixedTok = 'adt_cli_probe_0123456789abcdef';
  const child = spawn(process.execPath, [CLI, 'match-client', '--port', '0', '--auto', '--token', fixedTok], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (c) => { out += c.toString(); });
  try {
    for (let i = 0; i < 60 && !out.includes('Token:'); i += 1) await sleep(50);
    const urlHit = /listening on (http:\/\/[^\s]+)/.exec(out);
    const tokHit = /Token:\s+([^\s]+)/.exec(out);
    assert.ok(urlHit && tokHit, `expected URL and Token in CLI output, got: ${out}`);
    assert.equal(tokHit[1], fixedTok);
    const acct = await fetch(`${urlHit[1]}/api/v0/account`, {
      headers: { authorization: `Bearer ${tokHit[1]}`, 'user-agent': 'cli-probe/1.0' },
    });
    assert.equal(acct.status, 200);
    child.kill('SIGINT');
    const exitCode = await new Promise((r) => child.once('exit', (code) => r(code)));
    assert.equal(exitCode, 1, 'early SIGINT stops cleanly with incomplete exit 1');
  } finally {
    if (child.exitCode === null) child.kill('SIGKILL');
  }
});

test('quick-total client with 1s backoff and immediate Visit 3 close still receives 3d reset and passes', async () => {
  const sc = await startMatchClientScenario({
    port: 0, auto: true, beatMs: 30, backstopMs: 4000, retryAfterSec: 1, fatalWaitMs: 120, waitDeadlineMs: 8000,
  });
  const baseHdr = {
    authorization: `Bearer ${sc.token}`,
    'user-agent': 'qt-backoff/1.0',
    'anydart-client': 'qt-backoff/1.0.0',
    'content-type': 'application/json',
  };
  let keyN = 0;
  const nextKey = () => `qt-${++keyN}`;
  let activeStream = null;
  try {
    await fetch(`${sc.url}/api/v0`, { headers: { 'user-agent': baseHdr['user-agent'] } });
    const acc = await callWithRetry(`${sc.url}/api/v0/challenge/TEST01/accept`, 'POST', baseHdr, { board_format: 'steel' }, nextKey());
    const mid = acc.json.match.id;
    let lastSeq = 0;
    let sawReset = false;
    let v3Open = false;
    let v5Open = false;
    let finished = false;

    const connect = (since = null) => {
      activeStream?.close();
      const q = since !== null ? `?since=${since}` : '';
      activeStream = openNdjson(`${sc.url}/api/v0/match/${mid}/stream${q}`, baseHdr, (ev) => {
        if (typeof ev.seq === 'number') {
          if (ev.seq > lastSeq + 1) {
            setTimeout(() => connect(null), 50);
            return;
          }
          lastSeq = ev.seq;
        }
        if (ev.type === 'match_full') {
          lastSeq = ev.data.last_seq;
          if (ev.data.reset === true) sawReset = true;
        }
        if (ev.type === 'going_away' && ev.data.reconnect === true) {
          // Simulate §14 1s backoff!
          setTimeout(() => connect(lastSeq), 1000);
        }
        if (ev.type === 'turn' && ev.data.seat === 'p1') {
          if (ev.data.visit_no === 3) v3Open = true;
          if (ev.data.visit_no === 5) v5Open = true;
        }
        if (ev.type === 'match_finished') finished = true;
      });
    };
    connect(null);
    await sleep(60);
    await callWithRetry(`${sc.url}/api/v0/match/${mid}/seat/claim`, 'POST', baseHdr, { input: 'manual', board_format: 'steel' }, nextKey());
    await callWithRetry(`${sc.url}/api/v0/match/${mid}/ready`, 'POST', baseHdr, {}, nextKey());

    // Visit 1: quick total 180 + 409 close -> wait 560ms -> retry
    const v1 = await callWithRetry(`${sc.url}/api/v0/match/${mid}/visit/1/total`, 'POST', baseHdr, {
      points: 180, darts_used: 3, checkout: false, bust: false,
    }, nextKey());
    assert.equal(v1.status, 200);
    const c1 = await callWithRetry(`${sc.url}/api/v0/match/${mid}/visit/1/close`, 'POST', baseHdr, { closed_by: 'manual' }, nextKey());
    assert.equal(c1.status, 409);
    await sleep(560);
    assert.equal((await callWithRetry(`${sc.url}/api/v0/match/${mid}/visit/1/close`, 'POST', baseHdr, { closed_by: 'manual' }, nextKey())).status, 200);

    for (let i = 0; i < 80 && !v3Open; i += 1) await sleep(50);
    assert.ok(v3Open, 'Visit 3 opened');

    // Visit 3: quick total 180, then immediate close 200ms later! Must stay held via 429 until 3d reset:true arrives.
    const v3 = await callWithRetry(`${sc.url}/api/v0/match/${mid}/visit/3/total`, 'POST', baseHdr, {
      points: 180, darts_used: 3, checkout: false, bust: false,
    }, nextKey());
    assert.equal(v3.status, 200);
    await sleep(200);
    let closedV3 = false;
    for (let tries = 0; tries < 6 && !closedV3; tries += 1) {
      const c3 = await callWithRetry(`${sc.url}/api/v0/match/${mid}/visit/3/close`, 'POST', baseHdr, { closed_by: 'manual' }, nextKey());
      if (c3.status === 200) closedV3 = true;
      else if (c3.status === 429) await sleep(1060);
    }
    assert.ok(closedV3 && sawReset, `Visit 3 closed after 3d reset (closed=${closedV3}, sawReset=${sawReset})`);

    for (let i = 0; i < 60 && !v5Open; i += 1) await sleep(50);
    assert.ok(v5Open, 'Visit 5 opened');
    await callWithRetry(`${sc.url}/api/v0/match/${mid}/visit/5/total`, 'POST', baseHdr, {
      points: 141, darts_used: 3, checkout: true, bust: false, darts_at_double: 1,
    }, nextKey());
    await callWithRetry(`${sc.url}/api/v0/match/${mid}/visit/5/close`, 'POST', baseHdr, { closed_by: 'manual' }, nextKey());
    for (let i = 0; i < 40 && !finished; i += 1) await sleep(30);
    activeStream?.close();

    // Phase 6
    const accF = await callWithRetry(`${sc.url}/api/v0/challenge/TEST02/accept`, 'POST', baseHdr, { board_format: 'steel' }, nextKey());
    const fSt = openNdjson(`${sc.url}/api/v0/match/${accF.json.match.id}/stream`, baseHdr, () => {});
    const rep = await sc.done;
    fSt.close();
    assert.equal(rep.verdict, 'pass', `expected pass, got ${rep.verdict}: unexercised=${rep.unexercised_must}, fails=${JSON.stringify(rep.results.filter((r) => r.status === 'fail'))}`);
  } finally {
    activeStream?.close();
    await sc.stop();
  }
});

test('negative M12: client reconnecting 1s after going_away revoked fails M12 under default quiet window', async () => {
  const sc = await startMatchClientScenario({ port: 0, auto: true, fatal: 'revoked', beatMs: 20 });
  const hdr = { authorization: `Bearer ${sc.token}`, 'user-agent': 'bad-m12/1.0', 'content-type': 'application/json', 'idempotency-key': 'm12-1' };
  let st1 = null;
  let st2 = null;
  try {
    const acc = await (await fetch(`${sc.url}/api/v0/challenge/TEST02/accept`, {
      method: 'POST', headers: hdr, body: JSON.stringify({ board_format: 'steel' }),
    })).json();
    const fMid = acc.match.id;
    st1 = openNdjson(`${sc.url}/api/v0/match/${fMid}/stream`, hdr, (ev) => {
      if (ev.type === 'going_away' && ev.data.reconnect === false) {
        // Reconnect 1s later — violates M12 and must be caught inside the default 3s quiet window!
        setTimeout(() => {
          st2 = openNdjson(`${sc.url}/api/v0/match/${fMid}/stream`, hdr, () => {});
        }, 1000);
      }
    });
    const rep = await sc.done;
    assert.equal(rep.verdict, 'fail');
    assert.equal(rep.rules.M12.status, 'fail', '1s reconnect after revoked must fail M12');
  } finally {
    st1?.close();
    st2?.close();
    await sc.stop();
  }
});

test('negative M10b: per-dart client sending POST /dart instead of PUT /darts after mid-visit resumed fails M10', async () => {
  const sc = await startMatchClientScenario({
    port: 0, auto: true, beatMs: 25, backstopMs: 2000, fatalWaitMs: 80, syncDeadlineMs: 800, waitDeadlineMs: 4000,
  });
  const hdr = { authorization: `Bearer ${sc.token}`, 'user-agent': 'bad-m10b/1.0', 'content-type': 'application/json' };
  let k = 0;
  const nk = () => `m10b-${++k}`;
  let st = null;
  try {
    const mid = (await callWithRetry(`${sc.url}/api/v0/challenge/TEST01/accept`, 'POST', hdr, { board_format: 'steel' }, nk())).json.match.id;
    let lastSeq = 0;
    let v3Open = false;
    let resumed3c = false;
    const connect = (since = null) => {
      st?.close();
      st = openNdjson(`${sc.url}/api/v0/match/${mid}/stream${since !== null ? `?since=${since}` : ''}`, hdr, (ev) => {
        if (typeof ev.seq === 'number') {
          if (ev.seq > lastSeq + 1) { setTimeout(() => connect(null), 30); return; }
          lastSeq = ev.seq;
        }
        if (ev.type === 'match_full') lastSeq = ev.data.last_seq;
        if (ev.type === 'going_away' && ev.data.reconnect === true) setTimeout(() => connect(lastSeq), 230);
        if (ev.type === 'resumed' && v3Open && !resumed3c) {
          resumed3c = true;
          // Bad client: sends POST /dart instead of PUT /darts with full list!
          void callWithRetry(`${sc.url}/api/v0/match/${mid}/visit/3/dart`, 'POST', hdr, {
            dart: { id: 'v3-2', state: 'in_board', score: T20, source: 'entered' },
          }, nk());
        }
        if (ev.type === 'turn' && ev.data.seat === 'p1' && ev.data.visit_no === 3) v3Open = true;
      });
    };
    connect(null);
    await sleep(40);
    await callWithRetry(`${sc.url}/api/v0/match/${mid}/seat/claim`, 'POST', hdr, { input: 'manual', board_format: 'steel' }, nk());
    await callWithRetry(`${sc.url}/api/v0/match/${mid}/ready`, 'POST', hdr, {}, nk());
    await callWithRetry(`${sc.url}/api/v0/match/${mid}/visit/1/darts`, 'PUT', hdr, { rev: 1, darts: [{ id: 'v1-1', state: 'in_board', score: T20, source: 'entered' }] }, nk());
    await callWithRetry(`${sc.url}/api/v0/match/${mid}/visit/1/close`, 'POST', hdr, { closed_by: 'manual' }, nk());
    await sleep(560);
    await callWithRetry(`${sc.url}/api/v0/match/${mid}/visit/1/close`, 'POST', hdr, { closed_by: 'manual' }, nk());
    for (let i = 0; i < 60 && !v3Open; i += 1) await sleep(40);
    assert.ok(v3Open);
    await callWithRetry(`${sc.url}/api/v0/match/${mid}/visit/3/darts`, 'PUT', hdr, { rev: 1, darts: [{ id: 'v3-1', state: 'in_board', score: T20, source: 'entered' }] }, nk());
    for (let i = 0; i < 40 && !resumed3c; i += 1) await sleep(40);
    await sleep(200);
    sc.finishEarly();
    const rep = await sc.done;
    assert.equal(rep.verdict, 'fail');
    assert.equal(rep.rules.M10.status, 'fail', 'POST /dart instead of PUT /darts after mid-visit resumed must fail M10');
  } finally {
    st?.close();
    await sc.stop();
  }
});

test('wait deadline ends --auto with M11 fail if client ignores seq gap, and --test-stall catches stalled stream', async () => {
  // 1) Ignore seq gap -> finishes automatically at waitDeadlineMs with M11 fail
  const scGap = await startMatchClientScenario({ port: 0, auto: true, beatMs: 20, waitDeadlineMs: 450 });
  const hdr1 = { authorization: `Bearer ${scGap.token}`, 'user-agent': 'gap-ignore/1.0', 'content-type': 'application/json' };
  let k1 = 0;
  const nk1 = () => `g-${++k1}`;
  let st1 = null;
  try {
    const mid = (await callWithRetry(`${scGap.url}/api/v0/challenge/TEST01/accept`, 'POST', hdr1, { board_format: 'steel' }, nk1())).json.match.id;
    let lastSeq = 0;
    const connect = (since = null) => {
      st1?.close();
      st1 = openNdjson(`${scGap.url}/api/v0/match/${mid}/stream${since !== null ? `?since=${since}` : ''}`, hdr1, (ev) => {
        if (ev.type === 'match_full') lastSeq = ev.data.last_seq;
        if (typeof ev.seq === 'number') lastSeq = ev.seq;
        if (ev.type === 'going_away' && ev.data.reconnect === true) setTimeout(() => connect(lastSeq), 30);
        // Deliberately ignore seq gap!
      });
    };
    connect(null);
    await sleep(40);
    await callWithRetry(`${scGap.url}/api/v0/match/${mid}/seat/claim`, 'POST', hdr1, { input: 'manual', board_format: 'steel' }, nk1());
    await callWithRetry(`${scGap.url}/api/v0/match/${mid}/ready`, 'POST', hdr1, {}, nk1());
    await callWithRetry(`${scGap.url}/api/v0/match/${mid}/visit/1/darts`, 'PUT', hdr1, { rev: 1, darts: [{ id: 'g1', state: 'in_board', score: T20, source: 'entered' }] }, nk1());
    await callWithRetry(`${scGap.url}/api/v0/match/${mid}/visit/1/close`, 'POST', hdr1, { closed_by: 'manual' }, nk1());
    await sleep(560);
    await callWithRetry(`${scGap.url}/api/v0/match/${mid}/visit/1/close`, 'POST', hdr1, { closed_by: 'manual' }, nk1());
    const repGap = await scGap.done;
    assert.equal(repGap.verdict, 'fail');
    assert.equal(repGap.rules.M11.status, 'fail', 'ignored seq gap must fail M11 rather than hanging');
  } finally {
    st1?.close();
    await scGap.stop();
  }

  // 2) --test-stall: advertises keepalive_seconds=1, stream_dead_seconds=2 and fails M10 if client ignores stall
  const scStall = await startMatchClientScenario({ port: 0, auto: true, testStall: true, beatMs: 20, stallDeadlineMs: 450, waitDeadlineMs: 1500 });
  const hdr2 = { authorization: `Bearer ${scStall.token}`, 'user-agent': 'stall-ignore/1.0', 'content-type': 'application/json' };
  let k2 = 0;
  const nk2 = () => `st-${++k2}`;
  let st2 = null;
  try {
    const meta = await (await fetch(`${scStall.url}/api/v0`, { headers: { 'user-agent': hdr2['user-agent'] } })).json();
    assert.equal(meta.limits.keepalive_seconds, 1);
    assert.equal(meta.limits.stream_dead_seconds, 2);
    const mid = (await callWithRetry(`${scStall.url}/api/v0/challenge/TEST01/accept`, 'POST', hdr2, { board_format: 'steel' }, nk2())).json.match.id;
    let lastSeq = 0;
    const connect = (since = null) => {
      st2?.close();
      st2 = openNdjson(`${scStall.url}/api/v0/match/${mid}/stream${since !== null ? `?since=${since}` : ''}`, hdr2, (ev) => {
        if (ev.type === 'match_full') lastSeq = ev.data.last_seq;
        if (typeof ev.seq === 'number') lastSeq = ev.seq;
        if (ev.type === 'going_away' && ev.data.reconnect === true) setTimeout(() => connect(lastSeq), 30);
      });
    };
    connect(null);
    await sleep(40);
    await callWithRetry(`${scStall.url}/api/v0/match/${mid}/seat/claim`, 'POST', hdr2, { input: 'manual', board_format: 'steel' }, nk2());
    await callWithRetry(`${scStall.url}/api/v0/match/${mid}/ready`, 'POST', hdr2, {}, nk2());
    await callWithRetry(`${scStall.url}/api/v0/match/${mid}/visit/1/darts`, 'PUT', hdr2, { rev: 1, darts: [{ id: 's1', state: 'in_board', score: T20, source: 'entered' }] }, nk2());
    await callWithRetry(`${scStall.url}/api/v0/match/${mid}/visit/1/close`, 'POST', hdr2, { closed_by: 'manual' }, nk2());
    await sleep(560);
    await callWithRetry(`${scStall.url}/api/v0/match/${mid}/visit/1/close`, 'POST', hdr2, { closed_by: 'manual' }, nk2());
    const repStall = await scStall.done;
    assert.equal(repStall.verdict, 'fail');
    assert.equal(repStall.rules.M10.status, 'fail', 'ignored stream stall under --test-stall must fail M10');
  } finally {
    st2?.close();
    await scStall.stop();
  }
});

test('negative M10b (PUT client): throwing next dart 1s after mid-visit resumed without re-send fails M10', async () => {
  const sc = await startMatchClientScenario({
    port: 0, auto: true, beatMs: 25, backstopMs: 2500, fatalWaitMs: 80, waitDeadlineMs: 4000,
  });
  const hdr = { authorization: `Bearer ${sc.token}`, 'user-agent': 'slow-put/1.0', 'content-type': 'application/json' };
  let k = 0;
  const nk = () => `sp-${++k}`;
  let st = null;
  try {
    const mid = (await callWithRetry(`${sc.url}/api/v0/challenge/TEST01/accept`, 'POST', hdr, { board_format: 'steel' }, nk())).json.match.id;
    let lastSeq = 0;
    let v3Open = false;
    let resumed3c = false;
    const connect = (since = null) => {
      st?.close();
      st = openNdjson(`${sc.url}/api/v0/match/${mid}/stream${since !== null ? `?since=${since}` : ''}`, hdr, (ev) => {
        if (typeof ev.seq === 'number') {
          if (lastSeq > 0 && ev.seq > lastSeq + 1) { lastSeq = 0; setTimeout(() => connect(null), 30); return; }
          lastSeq = ev.seq;
        }
        if (ev.type === 'match_full') lastSeq = ev.data.last_seq;
        if (ev.type === 'going_away' && ev.data.reconnect === true) {
          const seq = lastSeq;
          setTimeout(() => connect(seq), 230);
        }
        if (ev.type === 'resumed' && v3Open && !resumed3c) {
          resumed3c = true;
          // Bad whole-list client: does NOT re-send on resumed, just throws its next ordinary dart 1s later!
          setTimeout(() => {
            void callWithRetry(`${sc.url}/api/v0/match/${mid}/visit/3/darts`, 'PUT', hdr, {
              rev: 2,
              darts: [
                { id: 'v3-1', state: 'in_board', score: T20, source: 'entered' },
                { id: 'v3-2', state: 'in_board', score: T20, source: 'entered' },
              ],
            }, nk());
          }, 1000);
        }
        if (ev.type === 'turn' && ev.data.seat === 'p1' && ev.data.visit_no === 3) v3Open = true;
      });
    };
    connect(null);
    await sleep(40);
    await callWithRetry(`${sc.url}/api/v0/match/${mid}/seat/claim`, 'POST', hdr, { input: 'manual', board_format: 'steel' }, nk());
    await callWithRetry(`${sc.url}/api/v0/match/${mid}/ready`, 'POST', hdr, {}, nk());
    await callWithRetry(`${sc.url}/api/v0/match/${mid}/visit/1/darts`, 'PUT', hdr, { rev: 1, darts: [{ id: 'v1-1', state: 'in_board', score: T20, source: 'entered' }] }, nk());
    await callWithRetry(`${sc.url}/api/v0/match/${mid}/visit/1/close`, 'POST', hdr, { closed_by: 'manual' }, nk());
    await sleep(560);
    await callWithRetry(`${sc.url}/api/v0/match/${mid}/visit/1/close`, 'POST', hdr, { closed_by: 'manual' }, nk());
    for (let i = 0; i < 60 && !v3Open; i += 1) await sleep(40);
    assert.ok(v3Open);
    await callWithRetry(`${sc.url}/api/v0/match/${mid}/visit/3/darts`, 'PUT', hdr, { rev: 1, darts: [{ id: 'v3-1', state: 'in_board', score: T20, source: 'entered' }] }, nk());
    for (let i = 0; i < 40 && !resumed3c; i += 1) await sleep(40);
    await sleep(1150);
    sc.finishEarly();
    const rep = await sc.done;
    assert.equal(rep.verdict, 'fail');
    assert.equal(rep.rules.M10.status, 'fail', 'PUT client throwing next dart 1s after resumed must fail M10 under 500ms default window');
  } finally {
    st?.close();
    await sc.stop();
  }
});

test('auto wait deadlines (M17 missing board after 3a, M18 missing stray), empty Visit 3 close, and --mode enforcement', async () => {
  const SCORER = { kind: 'camera_fixed', vendor: 'exp', model: 'rig', version: '1.0' };

  // 1) Auto client skips PUT /board after 3a -> ends at waitDeadlineMs with M17 fail
  {
    const sc = await startMatchClientScenario({ port: 0, auto: true, beatMs: 20, waitDeadlineMs: 400 });
    const hdr = { authorization: `Bearer ${sc.token}`, 'user-agent': 'no-board/1.0', 'content-type': 'application/json' };
    let k = 0; const nk = () => `nb-${++k}`;
    let st = null;
    try {
      const mid = (await callWithRetry(`${sc.url}/api/v0/challenge/TEST01/accept`, 'POST', hdr, { board_format: 'steel' }, nk())).json.match.id;
      let lastSeq = 0;
      const connect = (since = null) => {
        st?.close();
        st = openNdjson(`${sc.url}/api/v0/match/${mid}/stream${since !== null ? `?since=${since}` : ''}`, hdr, (ev) => {
          if (ev.type === 'match_full') lastSeq = ev.data.last_seq;
          if (typeof ev.seq === 'number') lastSeq = ev.seq;
          if (ev.type === 'going_away' && ev.data.reconnect === true) { const seq = lastSeq; setTimeout(() => connect(seq), 230); }
        });
      };
      connect(null);
      await sleep(40);
      await callWithRetry(`${sc.url}/api/v0/match/${mid}/seat/claim`, 'POST', hdr, { input: 'auto', board_format: 'steel', scorer: SCORER }, nk());
      await callWithRetry(`${sc.url}/api/v0/match/${mid}/ready`, 'POST', hdr, {}, nk());
      await callWithRetry(`${sc.url}/api/v0/match/${mid}/board`, 'PUT', hdr, { darts_in_board: 0, ready: true }, nk());
      await callWithRetry(`${sc.url}/api/v0/match/${mid}/visit/1/darts`, 'PUT', hdr, { rev: 1, darts: [{ id: 'a1', state: 'in_board', score: T20, source: 'auto', position: { x_mm: 0, y_mm: 103 } }] }, nk());
      await callWithRetry(`${sc.url}/api/v0/match/${mid}/visit/1/close`, 'POST', hdr, { closed_by: 'manual' }, nk());
      await sleep(560);
      await callWithRetry(`${sc.url}/api/v0/match/${mid}/visit/1/close`, 'POST', hdr, { closed_by: 'manual' }, nk());
      const rep = await sc.done;
      assert.equal(rep.verdict, 'fail');
      assert.equal(rep.rules.M17.status, 'fail', 'auto client skipping PUT /board after 3a must fail M17');
    } finally { st?.close(); await sc.stop(); }
  }

  // 2) Auto client sends no stray in Visit 2 -> ends at waitDeadlineMs with incomplete + M18 unexercised
  {
    const sc = await startMatchClientScenario({ port: 0, auto: true, beatMs: 20, waitDeadlineMs: 450 });
    const hdr = { authorization: `Bearer ${sc.token}`, 'user-agent': 'no-stray/1.0', 'content-type': 'application/json' };
    let k = 0; const nk = () => `ns-${++k}`;
    let st = null;
    try {
      const mid = (await callWithRetry(`${sc.url}/api/v0/challenge/TEST01/accept`, 'POST', hdr, { board_format: 'steel' }, nk())).json.match.id;
      let lastSeq = 0;
      const connect = (since = null) => {
        st?.close();
        st = openNdjson(`${sc.url}/api/v0/match/${mid}/stream${since !== null ? `?since=${since}` : ''}`, hdr, (ev) => {
          if (typeof ev.seq === 'number') {
            if (lastSeq > 0 && ev.seq > lastSeq + 1) { lastSeq = 0; setTimeout(() => connect(null), 30); return; }
            lastSeq = ev.seq;
          }
          if (ev.type === 'match_full') lastSeq = ev.data.last_seq;
          if (ev.type === 'resumed') {
            void callWithRetry(`${sc.url}/api/v0/match/${mid}/board`, 'PUT', hdr, { darts_in_board: 0, ready: true }, nk());
          }
          if (ev.type === 'going_away' && ev.data.reconnect === true) { const seq = lastSeq; setTimeout(() => connect(seq), 230); }
        });
      };
      connect(null);
      await sleep(40);
      await callWithRetry(`${sc.url}/api/v0/match/${mid}/seat/claim`, 'POST', hdr, { input: 'auto', board_format: 'steel', scorer: SCORER }, nk());
      await callWithRetry(`${sc.url}/api/v0/match/${mid}/ready`, 'POST', hdr, {}, nk());
      await callWithRetry(`${sc.url}/api/v0/match/${mid}/board`, 'PUT', hdr, { darts_in_board: 0, ready: true }, nk());
      await callWithRetry(`${sc.url}/api/v0/match/${mid}/visit/1/darts`, 'PUT', hdr, { rev: 1, darts: [{ id: 's1', state: 'in_board', score: T20, source: 'auto', position: { x_mm: 0, y_mm: 103 } }] }, nk());
      await callWithRetry(`${sc.url}/api/v0/match/${mid}/visit/1/close`, 'POST', hdr, { closed_by: 'manual' }, nk());
      await sleep(560);
      await callWithRetry(`${sc.url}/api/v0/match/${mid}/visit/1/close`, 'POST', hdr, { closed_by: 'manual' }, nk());
      const rep = await sc.done;
      assert.ok(rep.unexercised_must.includes('M18'), `missing stray must leave M18 unexercised, got ${JSON.stringify(rep.unexercised_must)}`);
    } finally { st?.close(); await sc.stop(); }
  }

  // 3) Empty Visit 3 close (0 darts) triggers 3c -> 3d reset -> closes cleanly instead of looping 429 forever
  {
    const sc = await startMatchClientScenario({ port: 0, auto: true, beatMs: 20, retryAfterSec: 1, backstopMs: 3000, waitDeadlineMs: 4000 });
    const hdr = { authorization: `Bearer ${sc.token}`, 'user-agent': 'empty-v3/1.0', 'content-type': 'application/json' };
    let k = 0; const nk = () => `ev3-${++k}`;
    let st = null;
    try {
      const mid = (await callWithRetry(`${sc.url}/api/v0/challenge/TEST01/accept`, 'POST', hdr, { board_format: 'steel' }, nk())).json.match.id;
      let lastSeq = 0;
      let v3Open = false;
      let sawReset = false;
      const connect = (since = null) => {
        st?.close();
        st = openNdjson(`${sc.url}/api/v0/match/${mid}/stream${since !== null ? `?since=${since}` : ''}`, hdr, (ev) => {
          if (typeof ev.seq === 'number') {
            if (lastSeq > 0 && ev.seq > lastSeq + 1) { lastSeq = 0; setTimeout(() => connect(null), 30); return; }
            lastSeq = ev.seq;
          }
          if (ev.type === 'match_full') { lastSeq = ev.data.last_seq; if (ev.data.reset) sawReset = true; }
          if (ev.type === 'resumed' && v3Open) {
            void callWithRetry(`${sc.url}/api/v0/match/${mid}/visit/3/darts`, 'PUT', hdr, { rev: 1, darts: [] }, nk());
          }
          if (ev.type === 'going_away' && ev.data.reconnect === true) { const seq = lastSeq; setTimeout(() => connect(seq), 230); }
          if (ev.type === 'turn' && ev.data.seat === 'p1' && ev.data.visit_no === 3) v3Open = true;
        });
      };
      connect(null);
      await sleep(40);
      await callWithRetry(`${sc.url}/api/v0/match/${mid}/seat/claim`, 'POST', hdr, { input: 'manual', board_format: 'steel' }, nk());
      await callWithRetry(`${sc.url}/api/v0/match/${mid}/ready`, 'POST', hdr, {}, nk());
      await callWithRetry(`${sc.url}/api/v0/match/${mid}/visit/1/darts`, 'PUT', hdr, { rev: 1, darts: [{ id: 'e1', state: 'in_board', score: T20, source: 'entered' }] }, nk());
      await callWithRetry(`${sc.url}/api/v0/match/${mid}/visit/1/close`, 'POST', hdr, { closed_by: 'manual' }, nk());
      await sleep(560);
      await callWithRetry(`${sc.url}/api/v0/match/${mid}/visit/1/close`, 'POST', hdr, { closed_by: 'manual' }, nk());
      for (let i = 0; i < 60 && !v3Open; i += 1) await sleep(40);
      assert.ok(v3Open);
      // Close Visit 3 with ZERO darts!
      let closed = false;
      for (let tries = 0; tries < 5 && !closed; tries += 1) {
        const r = await callWithRetry(`${sc.url}/api/v0/match/${mid}/visit/3/close`, 'POST', hdr, { closed_by: 'manual' }, nk());
        if (r.status === 200) closed = true;
        else if (r.status === 429) await sleep(1060);
      }
      assert.ok(closed && sawReset, `empty Visit 3 close must trigger 3c/3d reset and succeed (closed=${closed}, sawReset=${sawReset})`);
    } finally { st?.close(); await sc.stop(); }
  }

  // 4) --mode auto rejects manual seat claim and records mode in report.options; --mode both accepts manual
  {
    const sc = await startMatchClientScenario({ port: 0, auto: true, mode: 'auto', beatMs: 20 });
    const hdr = { authorization: `Bearer ${sc.token}`, 'user-agent': 'mode-test/1.0', 'content-type': 'application/json' };
    try {
      const mid = (await callWithRetry(`${sc.url}/api/v0/challenge/TEST01/accept`, 'POST', hdr, { board_format: 'steel' }, 'mk-1')).json.match.id;
      await callWithRetry(`${sc.url}/api/v0/match/${mid}/seat/claim`, 'POST', hdr, { input: 'manual', board_format: 'steel' }, 'mk-2');
      sc.finishEarly();
      const rep = await sc.done;
      assert.equal(rep.options.mode, 'auto');
      assert.equal(rep.rules.M17.status, 'fail', '--mode auto must fail when client claims manual');
    } finally { await sc.stop(); }

    const scBoth = await startMatchClientScenario({ port: 0, auto: true, mode: 'both', beatMs: 20 });
    try {
      scBoth.finishEarly();
      const repBoth = await scBoth.done;
      assert.equal(repBoth.options.mode, 'both');
    } finally { await scBoth.stop(); }
  }
});
