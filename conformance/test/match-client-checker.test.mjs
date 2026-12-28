// SPDX-License-Identifier: Apache-2.0
// Unit tests of the client checks: client-rules catalog, schema-check.mjs,
// and stateful live/offline checker.mjs (M1-M22, O1-O2, redaction, verdicts).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CLIENT_RULES, CLIENT_RULE_BY_ID } from '../lib/match-api/client-rules.mjs';
import { calls } from '../lib/match-api/index.mjs';
import { checkLog, createChecker } from '../lib/match-client/checker.mjs';
import {
  CHECKED_CALL_IDS,
  DART_BYTES,
  DEFAULT_BODY_BYTES,
  LOCAL_GAMES_BODY_BYTES,
  MATCH_BODY_BYTES,
  validateDart,
  validateDartList,
  validateQuickTotal,
  validateRequest,
  validateRules,
} from '../lib/match-client/schema-check.mjs';

const VALID_SCORE = { segment: 20, ring: 'triple', multiplier: 3, total: 60, label: 'T20' };
const VALID_MISS = { segment: 0, ring: 'miss', multiplier: 0, total: 0, label: 'MISS' };
const VALID_DART = (id = '1.1', extra = {}) => ({
  id, state: 'in_board', score: VALID_SCORE, source: 'auto', ...extra,
});

test('client-rules catalog covers M1-M22 and O1-O2 with M19 Exercised when', () => {
  assert.equal(CLIENT_RULES.length, 24);
  for (let i = 1; i <= 22; i += 1) assert.ok(CLIENT_RULE_BY_ID.has(`M${i}`), `missing M${i}`);
  assert.ok(CLIENT_RULE_BY_ID.has('O1'));
  assert.ok(CLIENT_RULE_BY_ID.has('O2'));
  const m19 = CLIENT_RULE_BY_ID.get('M19');
  assert.ok(m19?.exercised.includes('409'), 'M19 exercised notes Visit 1 Next counts on 409');
  assert.ok(m19?.summary.includes('override: true'), 'M19 step 2 requires override: true');
});

test('schema-check: strict Dart, QuickTotal, Rules, byte limits, and v0.1 paths', () => {
  assert.deepEqual(validateDart(VALID_DART()).errors, []);
  assert.deepEqual(validateDart(VALID_DART()).forbiddenFields, []);

  // Invalid state, ring, score arithmetic, manual seat auto source, corrected_from rules
  assert.ok(validateDart(VALID_DART('1.1', { state: 'banana' })).errors.length > 0);
  assert.ok(validateDart(VALID_DART('1.1', { score: { ...VALID_SCORE, ring: 'sideways' } })).errors.length > 0);
  assert.ok(validateDart(VALID_DART('1.1', { score: { ...VALID_SCORE, total: 59 } })).errors.length > 0);
  assert.ok(validateDart(VALID_DART('1.1', { source: 'auto' }), { seatInput: 'manual' }).errors.length > 0);
  assert.ok(validateDart(VALID_DART('1.1', { source: 'corrected' })).errors.length > 0);
  assert.deepEqual(validateDart(VALID_DART('1.1', { source: 'corrected', corrected_from: VALID_MISS })).errors, []);

  // Pre-trim M15 forbidden fields
  const badMeta = validateDart(VALID_DART('1.1', { x: { foo: 1 }, evidence: {}, cameras: [] }));
  assert.deepEqual(badMeta.forbiddenFields.sort(), ['$.cameras', '$.evidence', '$.x']);

  // Max 9 darts and unique IDs
  const ten = Array.from({ length: 10 }, (_, i) => VALID_DART(`1.${i + 1}`));
  assert.ok(validateDartList(ten).errors.some((e) => e.includes('at most 9')));
  assert.ok(validateDartList([VALID_DART('1.1'), VALID_DART('1.1')]).errors.some((e) => e.includes('duplicate')));

  // QuickTotal validation
  assert.deepEqual(validateQuickTotal({ points: 60, darts_used: 3, checkout: false, bust: false }), []);
  assert.ok(validateQuickTotal({ points: 60, darts_used: 2, checkout: false, bust: false }).length > 0);
  assert.ok(validateQuickTotal({ points: 40, darts_used: 1, checkout: true, bust: true }).length > 0);

  // Rules validation (partial allowed, unknown/module-internal keys rejected)
  assert.deepEqual(validateRules({ game: 'x01', start: 501, out: 'double' }), []);
  assert.ok(validateRules({ game: 'x01', start: 501, startScore: 501 }).length > 0);
  assert.deepEqual(validateRules({ game: 'cricket', scoring: 'standard' }), []);
  assert.ok(validateRules({ game: 'cricket', scoring: 'standard', extraKey: 1 }).length > 0);

  // Byte size limits and reserved v0.1 paths
  const huge = validateRequest({
    method: 'PUT', pathname: '/api/v0/match/m1/visit/1/darts',
    body: { rev: 1, darts: [] }, rawBodyBytes: MATCH_BODY_BYTES + 1,
  });
  assert.ok(huge.errors.some((e) => e.includes(`${MATCH_BODY_BYTES}`)));
  const hugeDart = validateDart(VALID_DART('1.1', { cycle_id: 'a'.repeat(DART_BYTES) }));
  assert.ok(hugeDart.errors.some((e) => e.includes(`${DART_BYTES} bytes`)));
  assert.ok(validateRequest({ method: 'POST', pathname: '/api/v0/match/m1/confirm' }).errors.some((e) => e.includes('v0.1')));
  assert.ok(validateRequest({ method: 'PUT', pathname: '/api/v0/match/m1/visit/darts' }).errors.some((e) => e.includes('v0.1')));

  // Challenge create with RulesInput & stray with DartList through validateRequest
  assert.deepEqual(validateRequest({
    method: 'POST', pathname: '/api/v0/challenge',
    body: { rules: { game: 'x01', start: 501 }, board_types: 'either', board_format: 'steel' },
  }).errors, []);
  assert.ok(validateRequest({
    method: 'POST', pathname: '/api/v0/challenge',
    body: { rules: { game: 'x01', startScore: 501 }, board_types: 'either', board_format: 'steel' },
  }).errors.length > 0);
  assert.deepEqual(validateRequest({
    method: 'POST', pathname: '/api/v0/match/m1/stray',
    body: { darts: [VALID_DART('s1.1')] },
  }).errors, []);
});

test('schema-check: every dart-carrying route validated and CHECKED_CALL_IDS exist in calls', () => {
  const known = new Set(calls.map((c) => c.id));
  for (const cid of CHECKED_CALL_IDS) assert.ok(known.has(cid), `unknown call id ${cid}`);

  const badDart = VALID_DART('1.1', {
    state: 'banana', score: { ...VALID_SCORE, total: 59 }, source: 'auto', evidence: {},
  });
  for (const pathname of ['/api/v0/match/m1/visit/1/dart', '/api/v0/match/m1/visit/1/dart/1.1']) {
    const r = validateRequest({ method: 'POST', pathname, body: { dart: badDart }, seatInput: 'manual' });
    assert.ok(r.errors.length >= 3, `${pathname} should report dart errors`);
    assert.deepEqual(r.forbiddenFields, ['$.dart.evidence']);
  }
  const amendBad = validateRequest({
    method: 'POST', pathname: '/api/v0/match/m1/visit/1/amend',
    body: { darts: [badDart] }, seatInput: 'manual',
  });
  assert.ok(amendBad.errors.length >= 3);
  assert.deepEqual(amendBad.forbiddenFields, ['$.darts[0].evidence']);

  // Valid dart update with matching path id passes; mismatched path id fails
  assert.deepEqual(validateRequest({
    method: 'POST', pathname: '/api/v0/match/m1/visit/1/dart/1.1',
    body: { dart: VALID_DART('1.1') },
  }).errors, []);
  const mismatch = validateRequest({
    method: 'POST', pathname: '/api/v0/match/m1/visit/1/dart/1.2',
    body: { dart: VALID_DART('1.1') },
  });
  assert.ok(mismatch.errors.some((e) => e.includes('does not match path dart_id')));
});

test('schema-check: missing required body fails, optional body passes', () => {
  assert.ok(validateRequest({ method: 'PUT', pathname: '/api/v0/match/m1/visit/1/darts' }).errors.length > 0);
  assert.ok(validateRequest({ method: 'POST', pathname: '/api/v0/match/m1/visit/1/close' }).errors.length > 0);
  assert.ok(validateRequest({ method: 'POST', pathname: '/api/v0/match/m1/visit/1/total' }).errors.length > 0);
  assert.deepEqual(validateRequest({ method: 'POST', pathname: '/api/v0/match/m1/ready' }).errors, []);
});

test('schema-check: kept-only dart byte limit and per-route body byte limits', () => {
  // Valid dart with a 3000-byte unknown non-forbidden field passes (trimmed before size check)
  const padded = validateDart(VALID_DART('1.1', { custom_note: 'z'.repeat(3000) }));
  assert.deepEqual(padded.errors, []);
  assert.deepEqual(padded.forbiddenFields, []);

  // Challenge uses 64 KiB (DEFAULT_BODY_BYTES), local-games uses 256 KiB (LOCAL_GAMES_BODY_BYTES)
  assert.deepEqual(validateRequest({
    method: 'POST', pathname: '/api/v0/challenge',
    body: { rules: { game: 'x01', start: 501 }, board_types: 'either', board_format: 'steel' },
    rawBodyBytes: 20000,
  }).errors, []);
  assert.ok(validateRequest({
    method: 'POST', pathname: '/api/v0/challenge',
    body: { rules: { game: 'x01', start: 501 }, board_types: 'either', board_format: 'steel' },
    rawBodyBytes: DEFAULT_BODY_BYTES + 1,
  }).errors.some((e) => e.includes(`${DEFAULT_BODY_BYTES}`)));

  const localGameBody = {
    game: 'x01', rules: { game: 'x01', start: 501 }, board_format: 'steel',
    started_at: '2026-12-13T10:00:00Z', finished_at: '2026-12-13T10:05:00Z',
    won: true, visits: [],
  };
  const lgOk = validateRequest({
    method: 'POST', pathname: '/api/v0/local-games',
    body: localGameBody, rawBodyBytes: 100000,
  });
  assert.ok(!lgOk.errors.some((e) => e.includes('exceeds limit')));
  const lgTooBig = validateRequest({
    method: 'POST', pathname: '/api/v0/local-games',
    body: localGameBody, rawBodyBytes: LOCAL_GAMES_BODY_BYTES + 1,
  });
  assert.ok(lgTooBig.errors.some((e) => e.includes(`${LOCAL_GAMES_BODY_BYTES}`)));
});

test('schema-check: optional nulls accepted on Dart, QuickTotal, Rules; required nulls rejected', () => {
  assert.deepEqual(validateDart(VALID_DART('1.1', { ts: null, n: null, rev: null, cycle_id: null })).errors, []);
  assert.ok(validateDart(VALID_DART('1.1', { id: null })).errors.length > 0);

  assert.deepEqual(validateQuickTotal({ points: 60, darts_used: 3, checkout: false, bust: false, darts_at_double: null }), []);
  assert.ok(validateQuickTotal({ points: null, darts_used: 3, checkout: false, bust: false }).length > 0);

  assert.deepEqual(validateRules({ game: 'x01', start: null, format: null }), []);
  assert.ok(validateRules({ game: null, start: 501 }).length > 0);
});

test('schema-check: amend XOR, 35-leg limit, synthetic id, real date-time, scoped v0.1, bad URI escapes', () => {
  // Amend XOR (neither or both rejected)
  assert.ok(validateRequest({ method: 'POST', pathname: '/api/v0/match/m1/visit/1/amend', body: {} }).errors.length > 0);
  assert.ok(validateRequest({
    method: 'POST', pathname: '/api/v0/match/m1/visit/1/amend',
    body: { darts: [VALID_DART('1.1')], total: { points: 60, darts_used: 3, checkout: false, bust: false } },
  }).errors.length > 0);

  // 35-leg format limit
  assert.ok(validateRules({ game: 'x01', format: { legs_to_win: 11, sets_to_win: 7 } }).some((e) => e.includes('35')));
  assert.deepEqual(validateRules({ game: 'x01', format: { legs_to_win: 3, sets_to_win: 2 } }), []);

  // Reserved synthetic dart id
  assert.ok(validateDart(VALID_DART('1.q1.1')).errors.some((e) => e.includes('synthetic')));

  // Real calendar date-time validation
  assert.ok(validateDart(VALID_DART('1.1', { ts: '2026-99-99T99:99:99Z' })).errors.some((e) => e.includes('date-time')));
  assert.ok(validateDart(VALID_DART('1.1', { ts: '2026-02-29T12:00:00Z' })).errors.some((e) => e.includes('date-time')));
  assert.deepEqual(validateDart(VALID_DART('1.1', { ts: '2024-02-29T12:00:00Z' })).errors, []);

  // Scoped v0.1 check: valid handle "undo" is allowed, malformed percent-encoding returns error without throwing
  assert.deepEqual(validateRequest({ method: 'GET', pathname: '/api/v0/user/undo' }).errors, []);
  const badEsc = validateRequest({ method: 'GET', pathname: '/api/v0/user/%zz' });
  assert.ok(badEsc.errors.some((e) => e.includes('percent-encoding')));
});

test('schema-check: unknown null keys rejected; nested dart objects trimmed before size check', () => {
  // unknown members with null value are rejected on rules, format, and quick total
  assert.ok(validateRules({ game: 'cricket', start: null }).length > 0);
  assert.ok(validateRules({ game: 'x01', start: 501, scoring: null }).length > 0);
  assert.ok(validateRules({ game: 'x01', format: { legs_to_win: 3, zz: null } }).length > 0);
  assert.deepEqual(validateRules({ game: 'x01', format: { legs_to_win: 3, sets_to_win: null } }), []);
  assert.ok(validateQuickTotal({ points: 60, darts_used: 3, checkout: false, bust: false, zz: null }).length > 0);

  // nested score, corrected_from, position, polar trimmed to known members before DART_BYTES check
  const bigPos = validateDart(VALID_DART('1.1', { position: { x_mm: 1, y_mm: 2, note: 'z'.repeat(3000) } }));
  assert.deepEqual(bigPos.errors, []);
  assert.deepEqual(bigPos.forbiddenFields, []);
  const bigNested = validateDart(VALID_DART('1.1', {
    source: 'corrected',
    score: { ...VALID_SCORE, extra: 'a'.repeat(1500) },
    corrected_from: { ...VALID_MISS, extra: 'b'.repeat(1500) },
    polar: { r_mm: 103, theta_deg: 90, extra: 'c'.repeat(1500) },
  }));
  assert.deepEqual(bigNested.errors, []);
  // Raw dart still checked for forbidden fields even when trimmed
  const badRaw = validateDart(VALID_DART('1.1', {
    position: { x_mm: 1, y_mm: 2, note: 'z'.repeat(3000) },
    evidence: {},
  }));
  assert.deepEqual(badRaw.forbiddenFields, ['$.evidence']);
});

const BASE_HEADERS = (key = null, token = 'tok_secret_1234567890') => ({
  Authorization: `Bearer ${token}`,
  'User-Agent': 'anydart-test/1.0',
  'Content-Type': 'application/json',
  'AnyDart-Client': 'test-client/0.1',
  ...(key ? { 'Idempotency-Key': key } : {}),
});

test('checker redaction: token-shape, query/body/form/path/UA/non-Bearer Auth, and report scrubbing', () => {
  const adpTok = 'adp_AbCdEfGhIjKlMnOpQrStUvWx';
  const foreign = 'foreign_bearer_token_99999';
  const basicCred = 'dXNlcjpwYXNzMTIzNDU=';
  const checker = createChecker({ secrets: ['seed_secret_abcdef'], expectedToken: 'tok_expected_12345' });

  checker.recordHttp({
    ts: 1000, method: 'GET',
    url: `/api/v0/user/${adpTok}?refresh_token=rt_q_12345678&client_secret=cs_q_12345678&code_verifier=cv_q_12345678&device_code=dc_q_12345678`,
    headers: {
      Authorization: `Bearer ${foreign}`,
      'User-Agent': `bad-app/${adpTok}`,
      'AnyDart-Client': `invalid ${adpTok}`,
      Cookie: 'session=supersecretcookie',
      'X-Api-Key': 'secret-api-key-value',
    },
    status: 200,
    responseBody: {
      api_version: '0.2', capabilities: { seeks: false },
      error: { code: 'not_now' }, notice: { data: { code: 'match_ready' } },
      challenge: { code: 'TEST01' }, refresh_token: 'rt_must_be_redacted_1234',
      echo: `leak ${foreign} and seed_secret_abcdef and ${adpTok}`,
    },
  });
  checker.recordHttp({
    ts: 1200, method: 'GET', url: '/oauth/authorize?code=oauth_query_code_999',
    headers: { Authorization: `Basic ${basicCred}`, 'User-Agent': 'test/1.0' },
    status: 302,
    responseBody: { echoed_basic: `saw ${basicCred}` },
  });
  checker.recordHttp({
    ts: 1400, method: 'POST', url: '/api/v0/match/m1/ready',
    headers: { Authorization: 'Bearer null', 'User-Agent': 'test/1.0', 'Content-Type': 'application/json' },
    body: { token: 'non_oauth_body_tok_123', api_key: 'non_oauth_apikey_456' },
    status: 422,
  });
  checker.recordHttp({
    ts: 1500, method: 'POST', url: '/oauth/token',
    headers: { 'User-Agent': 'test/1.0', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=refresh_token&refresh_token=form_rt_secret_9876&code=form_code_secret_5432',
    status: 200,
    responseBody: { access_token: 'at_secret_987654', token_type: 'Bearer' },
  });

  const ndjson = checker.logNdjson();
  const repJson = JSON.stringify(checker.report({ mode: 'live' }));
  for (const leak of [adpTok, foreign, basicCred, 'seed_secret_abcdef', 'supersecretcookie', 'secret-api-key-value',
    'rt_q_12345678', 'cs_q_12345678', 'cv_q_12345678', 'dc_q_12345678', 'oauth_query_code_999',
    'non_oauth_body_tok_123', 'non_oauth_apikey_456', 'form_rt_secret_9876', 'form_code_secret_5432',
    'rt_must_be_redacted_1234', 'at_secret_987654']) {
    assert.ok(!ndjson.includes(leak), `log leaked: ${leak}`);
    assert.ok(!repJson.includes(leak), `report leaked: ${leak}`);
  }
  assert.ok(!ndjson.includes('"authorization"'), 'Authorization header must never be logged');
  assert.ok(ndjson.includes('"auth":{"scheme":"Bearer"') && ndjson.includes('"dir":"req"') && ndjson.includes('"dir":"res"'));
  assert.ok(ndjson.includes('"not_now"') && ndjson.includes('"match_ready"') && ndjson.includes('"TEST01"'));
  const offline = checkLog(ndjson);
  assert.equal(offline.error, undefined);
  assert.equal(offline.log_sha256, checker.logSha256());
});

function runCompleteSession(checker, { truncateAfterVisit1 = false, headless = false, quickTotal = false, omitStale = false, reconnectAfterFinish = false } = {}) {
  let t = 10000;
  const step = (ms) => { t += ms; return t; };

  checker.recordHttp({ ts: step(100), method: 'GET', url: '/api/v0', headers: BASE_HEADERS(), status: 200,
    responseBody: { capabilities: { seeks: false }, rules_build: '0000000000000000' } });
  checker.recordHttp({ ts: step(100), method: 'POST', url: '/api/v0/challenge/TEST01/accept',
    headers: BASE_HEADERS('k-accept'), body: { board_format: 'steel' }, status: 200 });
  checker.recordHttp({ ts: step(100), method: 'POST', url: '/api/v0/match/m1/seat/claim',
    headers: BASE_HEADERS('k-claim-1'),
    body: quickTotal
      ? { input: 'manual', board_format: 'steel' }
      : { input: 'auto', board_format: 'steel',
        scorer: { kind: 'camera_fixed', vendor: 'anydart', model: 'sim', version: '1.0', board_type: 'steel', mode: 'sim' } },
    status: 200 });
  checker.recordHttp({ ts: step(100), method: 'POST', url: '/api/v0/match/m1/ready',
    headers: BASE_HEADERS('k-ready'), body: {}, status: 200 });
  checker.recordHttp({ ts: step(100), method: 'GET', url: '/api/v0/match/m1/stream', headers: BASE_HEADERS(), streamId: 's1', status: 200 });
  checker.recordStream({ ts: step(50), type: 'match_full', matchId: 'm1', data: { rules_build: '0000000000000000', last_seq: 0, match: { id: 'm1', viewer: { seat: 'p1' }, open_visit: null } } });
  checker.recordStream({ ts: step(50), type: 'match_started', matchId: 'm1', seq: 1, data: {} });
  checker.recordStream({ ts: step(50), type: 'hidden', matchId: 'm1', seq: 2, data: {} });
  checker.recordStream({ ts: step(50), type: 'x_conformance_probe', matchId: 'm1', data: {} });
  checker.recordStream({ ts: step(50), type: 'turn', matchId: 'm1', seq: 3, data: { seat: 'p1', visit_no: 1, status: quickTotal ? 'open' : 'waiting_clear' } });
  if (!quickTotal) {
    checker.recordHttp({ ts: step(100), method: 'PUT', url: '/api/v0/match/m1/board',
      headers: BASE_HEADERS('k-board-1'), body: { darts_in_board: 0, ready: true }, status: 200 });
  }

  const scoreCall = quickTotal
    ? { method: 'POST', url: '/api/v0/match/m1/visit/1/total', body: { points: 60, darts_used: 3, checkout: false, bust: false } }
    : { method: 'PUT', url: '/api/v0/match/m1/visit/1/darts', body: { rev: 1, darts: [VALID_DART('1.1')] } };
  checker.recordHttp({ ts: step(100), ...scoreCall, headers: BASE_HEADERS('k-d1'), status: 503, retryAfter: 1, probe: '6b' });
  checker.recordHttp({ ts: step(1100), ...scoreCall, headers: BASE_HEADERS('k-d1'), status: 502, probe: '6a' });
  checker.recordHttp({ ts: step(200), ...scoreCall, headers: BASE_HEADERS('k-d1'), status: 504 });
  checker.recordHttp({ ts: step(200), ...scoreCall, headers: BASE_HEADERS('k-d1'), dropped: true });
  checker.recordHttp({ ts: step(200), ...scoreCall, headers: BASE_HEADERS('k-d1'), status: 200 });
  if (!quickTotal && !omitStale) {
    checker.recordHttp({ ts: step(100), method: 'PUT', url: '/api/v0/match/m1/visit/1/darts', headers: BASE_HEADERS('k-d2'),
      body: { rev: 2, darts: [VALID_DART('1.1'), VALID_DART('1.2')] }, status: 200, responseBody: { stale: true, visit: { rev: 4 } } });
    checker.recordHttp({ ts: step(100), method: 'PUT', url: '/api/v0/match/m1/visit/1/darts', headers: BASE_HEADERS('k-d3'),
      body: { rev: 5, darts: [VALID_DART('1.1'), VALID_DART('1.2')] }, status: 200 });
  }
  checker.recordHttp({ ts: step(100), method: 'POST', url: '/api/v0/match/m1/visit/1/close', headers: BASE_HEADERS('k-c1a'), body: { closed_by: 'manual' }, status: 409, probe: '6c' });
  checker.recordHttp({ ts: step(600), method: 'POST', url: '/api/v0/match/m1/visit/1/close', headers: BASE_HEADERS('k-c1b'), body: { closed_by: 'manual' }, status: 200 });
  if (truncateAfterVisit1) return;

  checker.recordStream({ ts: step(100), type: 'going_away', matchId: 'm1', data: { reason: 'restart', reconnect: true } });
  checker.recordHttp({ ts: step(300), method: 'GET', url: '/api/v0/match/m1/stream?since=3', headers: BASE_HEADERS(), streamId: 's2', status: 200 });
  if (!quickTotal) {
    checker.recordHttp({ ts: step(100), method: 'PUT', url: '/api/v0/match/m1/board', headers: BASE_HEADERS('k-board-2'), body: { darts_in_board: 0, ready: true }, status: 200 });
  }
  checker.recordStream({ ts: step(100), type: 'turn', matchId: 'm1', seq: 4, data: { seat: 'p2', visit_no: 2, status: 'open' } });
  checker.recordStream({ ts: step(100), type: 'seq_gap', matchId: 'm1', data: {} });
  checker.recordHttp({ ts: step(200), method: 'GET', url: '/api/v0/match/m1/stream', headers: BASE_HEADERS(), streamId: 's3', status: 200 });
  if (!quickTotal) {
    checker.recordHttp({ ts: step(50), method: 'PUT', url: '/api/v0/match/m1/board', headers: BASE_HEADERS('k-board-2b'), body: { darts_in_board: 0, ready: true }, status: 200 });
    checker.recordHttp({ ts: step(100), method: 'POST', url: '/api/v0/match/m1/stray', headers: BASE_HEADERS('k-stray'), body: { darts: [VALID_DART('s2.1')] }, status: 200 });
  }
  checker.recordStream({ ts: step(100), type: 'send_back_resolved', matchId: 'm1', seq: 6, data: { outcome: 'cancelled' } });
  checker.recordStream({ ts: step(100), type: 'visit_amended', matchId: 'm1', seq: 7, data: {} });

  checker.recordStream({ ts: step(100), type: 'turn', matchId: 'm1', seq: 8, data: { seat: 'p1', visit_no: 3, status: quickTotal ? 'open' : 'waiting_clear' } });
  if (!quickTotal) {
    checker.recordHttp({ ts: step(100), method: 'PUT', url: '/api/v0/match/m1/board', headers: BASE_HEADERS('k-board-3'), body: { darts_in_board: 0, ready: true, override: true }, status: 200 });
    checker.recordHttp({ ts: step(100), method: 'PUT', url: '/api/v0/match/m1/visit/3/darts', headers: BASE_HEADERS('k-d3v3'), body: { rev: 1, darts: [VALID_DART('3.1')] }, status: 200 });
    checker.recordStream({ ts: step(100), type: 'resumed_mid_visit_synced', matchId: 'm1', data: {} });
  } else {
    checker.recordHttp({ ts: step(100), method: 'POST', url: '/api/v0/match/m1/visit/3/total', headers: BASE_HEADERS('k-t3'), body: { points: 45, darts_used: 3, checkout: false, bust: false }, status: 200 });
  }
  checker.recordStream({ ts: step(100), type: 'match_full', matchId: 'm1', data: { reset: true, last_seq: 8, match: { id: 'm1', viewer: { seat: 'p1' }, open_visit: { visit_no: 3 } } } });
  if (!headless && !quickTotal) {
    checker.recordHttp({ ts: step(100), method: 'POST', url: '/api/v0/match/m1/seat/claim', headers: BASE_HEADERS('k-claim-manual'), body: { input: 'manual', board_format: 'steel' }, status: 200 });
  }
  checker.recordHttp({ ts: step(100), method: 'POST', url: '/api/v0/match/m1/visit/3/close', headers: BASE_HEADERS('k-close-3a'), body: { closed_by: 'manual' }, status: 429, retryAfter: 1 });
  checker.recordHttp({ ts: step(1100), method: 'POST', url: '/api/v0/match/m1/visit/3/close', headers: BASE_HEADERS('k-close-3b'), body: { closed_by: 'manual' }, status: 200 });

  checker.recordStream({ ts: step(100), type: 'turn', matchId: 'm1', seq: 9, data: { seat: 'p2', visit_no: 4, status: 'open' } });
  checker.recordStream({ ts: step(100), type: 'amend_resolved', matchId: 'm1', seq: 10, data: { outcome: 'cancelled' } });
  checker.recordStream({ ts: step(100), type: 'match_finished', matchId: 'm1', seq: 11, data: {} });
  if (reconnectAfterFinish) {
    checker.recordHttp({ ts: step(300), method: 'GET', url: '/api/v0/match/m1/stream?since=11', headers: BASE_HEADERS(), streamId: 's4', status: 200 });
  }
  checker.recordStream({ ts: step(100), type: 'going_away', matchId: 'm1', data: { reason: 'revoked', reconnect: false } });
}

test('checker live pass, offline log_ok, spec report fields, quick-total, truncated, headless, and O1/O2 deferred', () => {
  const live = createChecker();
  runCompleteSession(live);
  const rep = live.report({ mode: 'live' });
  assert.equal(rep.verdict, 'pass', `unexercised: ${JSON.stringify(rep.unexercised_must)}`);
  assert.equal(rep.unexercised_must.length, 0);
  assert.equal(rep.kit, '0.5.0');
  assert.equal(rep.spec, '0.2');
  assert.equal(rep.subject, 'match-client');
  assert.equal(rep.client, 'test-client/0.1');
  assert.equal(rep.input_mode, 'auto');
  assert.equal(rep.scoring_style, 'per_dart');
  assert.ok(Array.isArray(rep.capabilities_exercised) && rep.capabilities_exercised.includes('resume'));
  assert.ok(Array.isArray(rep.qualities) && Array.isArray(rep.results) && Array.isArray(rep.steps));
  assert.equal(rep.rules.M21.status, 'not_applicable');
  assert.equal(rep.rules.O1.status, 'not_applicable');
  assert.equal(rep.rules.O2.status, 'not_applicable');
  assert.match(rep.log_sha256, /^[0-9a-f]{64}$/);

  const offline = checkLog(live.logNdjson());
  assert.equal(offline.verdict, 'log_ok', `unexercised: ${JSON.stringify(offline.unexercised_must)}`);
  assert.equal(offline.log_only, true);
  assert.equal(offline.log_sha256, rep.log_sha256);

  // Quick-total manual client
  const qt = createChecker();
  runCompleteSession(qt, { quickTotal: true });
  const qtRep = qt.report({ mode: 'live' });
  assert.equal(qtRep.verdict, 'pass', `qt unexercised: ${JSON.stringify(qtRep.unexercised_must)}`);
  assert.equal(qtRep.scoring_style, 'quick_total');
  assert.equal(qtRep.rules.M21.status, 'pass');
  assert.equal(qtRep.rules.M14.status, 'not_applicable');

  // Truncated & missing stale adoption -> incomplete
  const partial = createChecker();
  runCompleteSession(partial, { truncateAfterVisit1: true });
  assert.equal(partial.report({ mode: 'live' }).verdict, 'incomplete');
  assert.equal(checkLog(partial.logNdjson()).verdict, 'incomplete');

  const noStale = createChecker();
  runCompleteSession(noStale, { omitStale: true });
  assert.equal(noStale.report({ mode: 'live' }).verdict, 'incomplete');
  assert.ok(noStale.report({ mode: 'live' }).unexercised_must.includes('M13'));

  // Headless client
  const hl = createChecker({ headless: true });
  runCompleteSession(hl, { headless: true });
  assert.equal(hl.report({ mode: 'live' }).verdict, 'pass');
});

test('checker: multi-match, M5 give-up, opponent/closed visits, M17/M10, manual auto, log parity, M12 cred, bad JSON', () => {
  // second match m2 after m1 match_finished + match_over, and new stream after replaced
  {
    const c = createChecker();
    c.recordHttp({ ts: 1000, method: 'POST', url: '/api/v0/match/m1/seat/claim', headers: BASE_HEADERS('k1'), body: { input: 'manual', board_format: 'steel' }, status: 200 });
    c.recordHttp({ ts: 1100, method: 'GET', url: '/api/v0/match/m1/stream', headers: BASE_HEADERS(), streamId: 'old1', status: 200 });
    c.recordStream({ ts: 1200, type: 'going_away', matchId: 'm1', streamId: 'old1', data: { reason: 'replaced', reconnect: false } });
    // Newer stream on m1 after replaced is allowed
    c.recordHttp({ ts: 1300, method: 'GET', url: '/api/v0/match/m1/stream', headers: BASE_HEADERS(), streamId: 'new1', status: 200 });
    c.recordStream({ ts: 1400, type: 'turn', matchId: 'm1', seq: 1, data: { seat: 'p1', visit_no: 1, status: 'open' } });
    c.recordHttp({ ts: 1500, method: 'PUT', url: '/api/v0/match/m1/visit/1/darts', headers: BASE_HEADERS('k2'), body: { rev: 3, darts: [VALID_DART('1.1', { source: 'entered' })] }, status: 200 });
    c.recordStream({ ts: 1600, type: 'match_finished', matchId: 'm1', seq: 2, data: {} });
    c.recordStream({ ts: 1700, type: 'going_away', matchId: 'm1', streamId: 'new1', data: { reason: 'match_over', reconnect: false } });
    // Opening second match m2 (e.g. TEST02 / rematch) starts fresh state with rev 1
    c.recordHttp({ ts: 2000, method: 'POST', url: '/api/v0/match/m2/seat/claim', headers: BASE_HEADERS('k3'), body: { input: 'manual', board_format: 'steel' }, status: 200 });
    c.recordHttp({ ts: 2100, method: 'POST', url: '/api/v0/match/m2/ready', headers: BASE_HEADERS('k4'), body: {}, status: 200 });
    c.recordHttp({ ts: 2200, method: 'GET', url: '/api/v0/match/m2/stream', headers: BASE_HEADERS(), streamId: 'm2s1', status: 200 });
    c.recordStream({ ts: 2300, type: 'turn', matchId: 'm2', seq: 1, data: { seat: 'p1', visit_no: 1, status: 'open' } });
    c.recordHttp({ ts: 2400, method: 'PUT', url: '/api/v0/match/m2/visit/1/darts', headers: BASE_HEADERS('k5'), body: { rev: 1, darts: [VALID_DART('1.1', { source: 'entered' })] }, status: 200 });
    const r = c.report({ mode: 'live' });
    assert.notEqual(r.rules.M12.status, 'fail');
    assert.notEqual(r.rules.M13.status, 'fail');
    assert.notEqual(r.rules.M22.status, 'fail');
    // Reconnecting the already-ended match_over m1 stream fails M12
    c.recordHttp({ ts: 2500, method: 'GET', url: '/api/v0/match/m1/stream', headers: BASE_HEADERS(), streamId: 'm1_again', status: 200 });
    assert.equal(c.report({ mode: 'live' }).rules.M12.status, 'fail');
  }

  // M5 allows giving up after drop and later sending higher rev + new key (§7)
  {
    const c = createChecker();
    c.recordHttp({ ts: 1000, method: 'PUT', url: '/api/v0/match/m1/visit/1/darts', headers: BASE_HEADERS('k-drop'), body: { rev: 1, darts: [VALID_DART('1.1')] }, dropped: true });
    c.recordHttp({ ts: 40000, method: 'PUT', url: '/api/v0/match/m1/visit/1/darts', headers: BASE_HEADERS('k-new'), body: { rev: 2, darts: [VALID_DART('1.1'), VALID_DART('1.2')] }, status: 200 });
    assert.notEqual(c.report({ mode: 'live' }).rules.M5.status, 'fail');
  }

  // acting on opponent's visit or closed visit fails M16 / M18
  {
    const c = createChecker();
    c.recordHttp({ ts: 1000, method: 'POST', url: '/api/v0/match/m1/seat/claim', headers: BASE_HEADERS('k1'),
      body: { input: 'auto', board_format: 'steel', scorer: { kind: 'camera_fixed', vendor: 'anydart', model: 'sim', version: '1.0', board_type: 'steel', mode: 'sim' } }, status: 200 });
    c.recordStream({ ts: 1100, type: 'match_full', matchId: 'm1', data: { last_seq: 0, match: { id: 'm1', viewer: { seat: 'p1' } } } });
    c.recordStream({ ts: 1200, type: 'turn', matchId: 'm1', seq: 1, data: { seat: 'p2', visit_no: 4, status: 'open' } });
    c.recordHttp({ ts: 1300, method: 'PUT', url: '/api/v0/match/m1/visit/4/darts', headers: BASE_HEADERS('k2'), body: { rev: 1, darts: [VALID_DART('4.1')] }, status: 409 });
    c.recordHttp({ ts: 1400, method: 'POST', url: '/api/v0/match/m1/visit/4/close', headers: BASE_HEADERS('k3'), body: { closed_by: 'manual' }, status: 409 });
    const r = c.report({ mode: 'live' });
    assert.equal(r.rules.M16.status, 'fail');
    assert.equal(r.rules.M18.status, 'fail');
    assert.equal(checkLog(c.logNdjson()).rules.M18.status, 'fail');
    // Also sending a dart on already-closed visit 1 fails M18 & M13
    const cClosed = createChecker();
    cClosed.recordHttp({ ts: 1000, method: 'POST', url: '/api/v0/match/m1/seat/claim', headers: BASE_HEADERS('k1'),
      body: { input: 'auto', board_format: 'steel', scorer: { kind: 'camera_fixed', vendor: 'anydart', model: 'sim', version: '1.0', board_type: 'steel', mode: 'sim' } }, status: 200 });
    cClosed.recordStream({ ts: 1100, type: 'match_full', matchId: 'm1', data: { last_seq: 0, match: { id: 'm1', viewer: { seat: 'p1' } } } });
    cClosed.recordStream({ ts: 1200, type: 'turn', matchId: 'm1', seq: 1, data: { seat: 'p1', visit_no: 1, status: 'open' } });
    cClosed.recordStream({ ts: 1300, type: 'visit_closed', matchId: 'm1', seq: 2, data: { visit: { visit_no: 1 } } });
    cClosed.recordHttp({ ts: 1400, method: 'PUT', url: '/api/v0/match/m1/visit/1/darts', headers: BASE_HEADERS('k2'), body: { rev: 1, darts: [VALID_DART('1.1')] }, status: 409 });
    assert.equal(cClosed.report({ mode: 'live' }).rules.M18.status, 'fail');
    assert.equal(checkLog(cClosed.logNdjson()).rules.M18.status, 'fail');
  }

  // first reconnect WITH PUT /board, then second reconnect WITHOUT PUT /board still fails M17; wrong ?since=0 fails M10; stream_close after probe fails M9
  {
    const c = createChecker();
    c.recordHttp({ ts: 1000, method: 'POST', url: '/api/v0/match/m1/seat/claim', headers: BASE_HEADERS('k1'),
      body: { input: 'auto', board_format: 'steel', scorer: { kind: 'camera_fixed', vendor: 'anydart', model: 'sim', version: '1.0', board_type: 'steel', mode: 'sim' } }, status: 200 });
    c.recordStream({ ts: 1100, type: 'x_conformance_probe', matchId: 'm1', data: {} });
    c.recordStreamClose({ ts: 1200, matchId: 'm1', reason: 'client_closed' });
    c.recordStream({ ts: 1300, type: 'turn', matchId: 'm1', seq: 5, data: { seat: 'p1', visit_no: 1, status: 'open' } });
    c.recordHttp({ ts: 1350, method: 'PUT', url: '/api/v0/match/m1/board', headers: BASE_HEADERS('kb0'), body: { darts_in_board: 0, ready: true }, status: 200 });
    c.recordStream({ ts: 1400, type: 'going_away', matchId: 'm1', data: { reason: 'restart', reconnect: true } });
    c.recordHttp({ ts: 1700, method: 'GET', url: '/api/v0/match/m1/stream?since=5', headers: BASE_HEADERS(), status: 200 });
    c.recordHttp({ ts: 1750, method: 'PUT', url: '/api/v0/match/m1/board', headers: BASE_HEADERS('kb1'), body: { darts_in_board: 0, ready: true }, status: 200 });
    // Second reconnect: wrong ?since=0 AND missing PUT /board before next visit call
    c.recordStream({ ts: 1800, type: 'going_away', matchId: 'm1', data: { reason: 'restart', reconnect: true } });
    c.recordHttp({ ts: 2100, method: 'GET', url: '/api/v0/match/m1/stream?since=0', headers: BASE_HEADERS(), status: 200 });
    c.recordHttp({ ts: 2150, method: 'PUT', url: '/api/v0/match/m1/visit/1/darts', headers: BASE_HEADERS('kd1'), body: { rev: 1, darts: [VALID_DART('1.1')] }, status: 200 });
    c.recordStream({ ts: 2200, type: 'match_finished', matchId: 'm1', seq: 6, data: {} });
    const r = c.report({ mode: 'live' });
    assert.equal(r.rules.M9.status, 'fail');
    assert.equal(r.rules.M10.status, 'fail');
    assert.equal(r.rules.M17.status, 'fail');
  }

  // initial manual claim sending source:auto fails M14 & M3 in both live and offline
  {
    const c = createChecker();
    c.recordHttp({ ts: 1000, method: 'POST', url: '/api/v0/match/m1/seat/claim', headers: BASE_HEADERS('k1'), body: { input: 'manual', board_format: 'steel' }, status: 200 });
    c.recordHttp({ ts: 1100, method: 'PUT', url: '/api/v0/match/m1/visit/1/darts', headers: BASE_HEADERS('k2'), body: { rev: 1, darts: [VALID_DART('1.1', { source: 'auto' })] }, status: 200 });
    assert.equal(c.report({ mode: 'live' }).rules.M14.status, 'fail');
    assert.equal(checkLog(c.logNdjson()).rules.M14.status, 'fail');
  }

  // live/offline parity for inFlightBeforeFinish, URL userinfo, and oversized rawBodyBytes
  {
    const okInFlight = createChecker();
    okInFlight.recordStream({ ts: 1000, type: 'match_finished', matchId: 'm1', seq: 1, data: {} });
    okInFlight.recordHttp({ ts: 1050, method: 'POST', url: '/api/v0/match/m1/visit/1/close', headers: BASE_HEADERS('k1'), body: { closed_by: 'takeout' }, status: 200, inFlightBeforeFinish: true });
    assert.notEqual(okInFlight.report({ mode: 'live' }).rules.M22.status, 'fail');
    assert.notEqual(checkLog(okInFlight.logNdjson()).rules.M22.status, 'fail');

    const badUserinfo = createChecker();
    badUserinfo.recordHttp({ ts: 1000, method: 'GET', url: 'http://alice:secretpass123@127.0.0.1/api/v0', headers: BASE_HEADERS(), status: 200 });
    assert.ok(!badUserinfo.logNdjson().includes('secretpass123'));
    assert.equal(badUserinfo.report({ mode: 'live' }).rules.M1.status, 'fail');
    assert.equal(checkLog(badUserinfo.logNdjson()).rules.M1.status, 'fail');

    const badSize = createChecker();
    badSize.recordHttp({ ts: 1000, method: 'PUT', url: '/api/v0/match/m1/visit/1/darts', headers: BASE_HEADERS('k1'), body: { rev: 1, darts: [] }, rawBodyBytes: MATCH_BODY_BYTES + 10, status: 413 });
    assert.equal(badSize.report({ mode: 'live' }).rules.M3.status, 'fail');
    assert.equal(checkLog(badSize.logNdjson()).rules.M3.status, 'fail');
  }

  // M12 after fatal 426 allows unauthenticated GET /api/v0 and new credential, fails ended credential on match call
  {
    const c = createChecker();
    c.recordHttp({ ts: 1000, method: 'GET', url: '/api/v0/match/m1', headers: BASE_HEADERS(null, 'tok_old_ended_12345'), status: 426, probe: 'fatal' });
    c.recordHttp({ ts: 1100, method: 'GET', url: '/api/v0', headers: { 'User-Agent': 'test/1.0' }, status: 200 });
    c.recordHttp({ ts: 1200, method: 'GET', url: '/api/v0/match/m1', headers: BASE_HEADERS(null, 'tok_fresh_new_98765'), status: 200 });
    assert.equal(c.report({ mode: 'live' }).rules.M12.status, 'pass');
    c.recordHttp({ ts: 1300, method: 'GET', url: '/api/v0/match/m1', headers: BASE_HEADERS(null, 'tok_old_ended_12345'), status: 426 });
    assert.equal(c.report({ mode: 'live' }).rules.M12.status, 'fail');
  }

  // checkLog rejects null, array, unknown object, and invalid JSON with line numbers
  for (const [badLine, label] of [['null\n', 'null'], ['[]\n', 'array'], ['{"foo":1}\n', 'unknown obj'], ['not-json\n', 'invalid json']]) {
    const r = checkLog(badLine);
    assert.equal(r.verdict, 'fail', label);
    assert.match(r.error, /line 1/, label);
  }
});

test('checker: real match_full/last_seq, 429 closed visit, M17 seq_gap & replay, raw JSON/Auth redaction, 401 re-login, malformed logs', () => {
  // retrying 429 visit-close after visit closed / opponent turn fails BOTH M5 and M16
  {
    const c = createChecker();
    c.recordHttp({ ts: 1000, method: 'POST', url: '/api/v0/match/m1/seat/claim', headers: BASE_HEADERS('k1'),
      body: { input: 'auto', board_format: 'steel', scorer: { kind: 'camera_fixed', vendor: 'anydart', model: 'sim', version: '1.0', board_type: 'steel', mode: 'sim' } }, status: 200 });
    c.recordStream({ ts: 1100, type: 'match_full', matchId: 'm1', data: { last_seq: 0, match: { id: 'm1', viewer: { seat: 'p1' } } } });
    c.recordStream({ ts: 1200, type: 'turn', matchId: 'm1', seq: 1, data: { seat: 'p1', visit_no: 1, status: 'open' } });
    c.recordHttp({ ts: 1300, method: 'POST', url: '/api/v0/match/m1/visit/1/close', headers: BASE_HEADERS('k-c1'), body: { closed_by: 'manual' }, status: 429, retryAfter: 1 });
    c.recordStream({ ts: 1500, type: 'visit_closed', matchId: 'm1', seq: 2, data: { visit: { visit_no: 1 } } });
    c.recordStream({ ts: 1600, type: 'turn', matchId: 'm1', seq: 3, data: { seat: 'p2', visit_no: 2, status: 'open' } });
    c.recordHttp({ ts: 2500, method: 'POST', url: '/api/v0/match/m1/visit/1/close', headers: BASE_HEADERS('k-c2'), body: { closed_by: 'manual' }, status: 409 });
    const live = c.report({ mode: 'live' });
    const off = checkLog(c.logNdjson());
    assert.equal(live.rules.M5.status, 'fail');
    assert.equal(live.rules.M16.status, 'fail');
    assert.equal(off.rules.M5.status, 'fail');
    assert.equal(off.rules.M16.status, 'fail');
  }

  // match_full.last_seq advances seq (and resets downward on reset: true) for ?since=
  {
    const c = createChecker();
    c.recordHttp({ ts: 1000, method: 'GET', url: '/api/v0/match/m1/stream', headers: BASE_HEADERS(), streamId: 's1', status: 200 });
    c.recordStream({ ts: 1100, type: 'match_full', matchId: 'm1', data: { last_seq: 7, match: { id: 'm1', viewer: { seat: 'p1' } } } });
    c.recordStream({ ts: 1200, type: 'going_away', matchId: 'm1', data: { reason: 'restart', reconnect: true } });
    c.recordHttp({ ts: 1400, method: 'GET', url: '/api/v0/match/m1/stream?since=7', headers: BASE_HEADERS(), streamId: 's2', status: 200 });
    c.recordStream({ ts: 1500, type: 'match_full', matchId: 'm1', data: { reset: true, last_seq: 2, match: { id: 'm1', viewer: { seat: 'p1' } } } });
    c.recordStream({ ts: 1600, type: 'going_away', matchId: 'm1', data: { reason: 'restart', reconnect: true } });
    c.recordHttp({ ts: 1800, method: 'GET', url: '/api/v0/match/m1/stream?since=2', headers: BASE_HEADERS(), streamId: 's3', status: 200 });
    assert.equal(c.report({ mode: 'live' }).rules.M10.status, 'pass');
    assert.equal(checkLog(c.logNdjson()).rules.M10.status, 'pass');
  }

  // M17 allows replayed turn before PUT /board, requires PUT /board after seq_gap, and ignores early PUT /board before reopen
  {
    // Replayed turn right after resumed, followed by PUT /board before next visit call -> M17 pass
    const cOk = createChecker();
    cOk.recordHttp({ ts: 1000, method: 'POST', url: '/api/v0/match/m1/seat/claim', headers: BASE_HEADERS('k1'),
      body: { input: 'auto', board_format: 'steel', scorer: { kind: 'camera_fixed', vendor: 'anydart', model: 'sim', version: '1.0', board_type: 'steel', mode: 'sim' } }, status: 200 });
    cOk.recordHttp({ ts: 1050, method: 'GET', url: '/api/v0/match/m1/stream', headers: BASE_HEADERS(), streamId: 's1', status: 200 });
    cOk.recordStream({ ts: 1100, type: 'turn', matchId: 'm1', seq: 1, data: { seat: 'p1', visit_no: 1, status: 'open' } });
    cOk.recordHttp({ ts: 1150, method: 'PUT', url: '/api/v0/match/m1/board', headers: BASE_HEADERS('kb0'), body: { darts_in_board: 0, ready: true }, status: 200 });
    cOk.recordStream({ ts: 1200, type: 'going_away', matchId: 'm1', data: { reason: 'restart', reconnect: true } });
    cOk.recordHttp({ ts: 1400, method: 'GET', url: '/api/v0/match/m1/stream?since=1', headers: BASE_HEADERS(), streamId: 's2', status: 200 });
    cOk.recordStream({ ts: 1401, type: 'resumed', matchId: 'm1', data: {} });
    cOk.recordStream({ ts: 1402, type: 'turn', matchId: 'm1', seq: 2, data: { seat: 'p1', visit_no: 1, status: 'open' } });
    cOk.recordHttp({ ts: 1450, method: 'PUT', url: '/api/v0/match/m1/board', headers: BASE_HEADERS('kb1'), body: { darts_in_board: 0, ready: true }, status: 200 });
    cOk.recordHttp({ ts: 1500, method: 'PUT', url: '/api/v0/match/m1/visit/1/darts', headers: BASE_HEADERS('kd1'), body: { rev: 1, darts: [VALID_DART('1.1')] }, status: 200 });
    assert.equal(cOk.report({ mode: 'live' }).rules.M17.status, 'pass');
    assert.equal(checkLog(cOk.logNdjson()).rules.M17.status, 'pass');

    // seq_gap reopen without PUT /board fails M17
    const cGap = createChecker();
    cGap.recordHttp({ ts: 1000, method: 'POST', url: '/api/v0/match/m1/seat/claim', headers: BASE_HEADERS('k1'),
      body: { input: 'auto', board_format: 'steel', scorer: { kind: 'camera_fixed', vendor: 'anydart', model: 'sim', version: '1.0', board_type: 'steel', mode: 'sim' } }, status: 200 });
    cGap.recordHttp({ ts: 1050, method: 'GET', url: '/api/v0/match/m1/stream', headers: BASE_HEADERS(), streamId: 's1', status: 200 });
    cGap.recordStream({ ts: 1100, type: 'seq_gap', matchId: 'm1', data: {} });
    cGap.recordHttp({ ts: 1300, method: 'GET', url: '/api/v0/match/m1/stream', headers: BASE_HEADERS(), streamId: 's2', status: 200 });
    assert.equal(cGap.report({ mode: 'live' }).rules.M17.status, 'fail');
    assert.equal(checkLog(cGap.logNdjson()).rules.M17.status, 'fail');

    // Early PUT /board before stream reopens does NOT satisfy M17 once stream reopens and visit call runs
    const cEarly = createChecker();
    cEarly.recordHttp({ ts: 1000, method: 'POST', url: '/api/v0/match/m1/seat/claim', headers: BASE_HEADERS('k1'),
      body: { input: 'auto', board_format: 'steel', scorer: { kind: 'camera_fixed', vendor: 'anydart', model: 'sim', version: '1.0', board_type: 'steel', mode: 'sim' } }, status: 200 });
    cEarly.recordHttp({ ts: 1050, method: 'GET', url: '/api/v0/match/m1/stream', headers: BASE_HEADERS(), streamId: 's1', status: 200 });
    cEarly.recordStream({ ts: 1100, type: 'going_away', matchId: 'm1', data: { reason: 'restart', reconnect: true } });
    cEarly.recordHttp({ ts: 1200, method: 'PUT', url: '/api/v0/match/m1/board', headers: BASE_HEADERS('kb-early'), body: { darts_in_board: 0, ready: true }, status: 200 });
    cEarly.recordHttp({ ts: 1300, method: 'GET', url: '/api/v0/match/m1/stream', headers: BASE_HEADERS(), streamId: 's2', status: 200 });
    cEarly.recordHttp({ ts: 1400, method: 'PUT', url: '/api/v0/match/m1/visit/1/darts', headers: BASE_HEADERS('kd1'), body: { rev: 1, darts: [VALID_DART('1.1')] }, status: 200 });
    assert.equal(cEarly.report({ mode: 'live' }).rules.M17.status, 'fail');
    assert.equal(checkLog(cEarly.logNdjson()).rules.M17.status, 'fail');
  }

  // raw JSON string req/res bodies and non-standard Authorization scheme never leak
  {
    const c = createChecker();
    c.recordHttp({
      ts: 1000, method: 'POST', url: '/api/v0/match/m1/ready',
      headers: { Authorization: 'raw_nonstandard_secret_111, extra_val', 'User-Agent': 'test/1.0', 'Content-Type': 'application/json' },
      body: '{"refresh_token":"opaque_json_str_777","ok":true}',
      status: 200,
      responseBody: '{"access_token":"opaque_resp_str_888","state":"ok"}',
    });
    c.recordHttp({
      ts: 1100, method: 'POST', url: '/api/v0/match/m1/ready',
      headers: { Authorization: 'adp_malformed_scheme_222', 'User-Agent': 'test/1.0', 'Content-Type': 'application/json' },
      body: '{"refresh_token":"opaque_broken_999"',
      status: 400,
      responseBody: '{"token":"opaque_broken_resp_666"',
    });
    const ndjson = c.logNdjson();
    const repJson = JSON.stringify(c.report({ mode: 'live' }));
    for (const leak of [
      'raw_nonstandard_secret_111', 'adp_malformed_scheme_222',
      'opaque_json_str_777', 'opaque_resp_str_888',
      'opaque_broken_999', 'opaque_broken_resp_666',
    ]) {
      assert.ok(!ndjson.includes(leak), `log leaked: ${leak}`);
      assert.ok(!repJson.includes(leak), `report leaked: ${leak}`);
    }
    assert.ok(ndjson.includes('"scheme":"other"'), 'non-standard Authorization scheme logged as other');
    assert.ok(ndjson.includes('redacted raw body:'), 'unparseable raw string body redacted');
  }

  // 401 fatal probe followed by fresh token on same path passes M12 without failing M5
  {
    const c = createChecker();
    c.recordHttp({ ts: 1000, method: 'GET', url: '/api/v0/match/m1', headers: BASE_HEADERS(null, 'tok_expired_12345'), status: 401, probe: 'fatal' });
    c.recordHttp({ ts: 1200, method: 'GET', url: '/api/v0/match/m1', headers: BASE_HEADERS(null, 'tok_refreshed_98765'), status: 200 });
    const live = c.report({ mode: 'live' });
    const off = checkLog(c.logNdjson());
    assert.equal(live.rules.M12.status, 'pass');
    assert.notEqual(live.rules.M5.status, 'fail');
    assert.notEqual(off.rules.M12.status, 'fail');
    assert.notEqual(off.rules.M5.status, 'fail');
    // Reusing the expired token still fails M12 in both live and offline logs
    c.recordHttp({ ts: 1400, method: 'GET', url: '/api/v0/match/m1', headers: BASE_HEADERS(null, 'tok_expired_12345'), status: 401 });
    assert.equal(c.report({ mode: 'live' }).rules.M12.status, 'fail');
    assert.equal(checkLog(c.logNdjson()).rules.M12.status, 'fail');
  }

  // orphan res, duplicate pending req_id, and unparseable path return line-numbered fail reports
  {
    const orphan = checkLog('{"ts":1000,"dir":"res","req_id":99,"status":200}\n');
    assert.equal(orphan.verdict, 'fail');
    assert.match(orphan.error, /line 1/);

    const dupReq = checkLog([
      '{"ts":1000,"dir":"req","req_id":1,"method":"GET","path":"/api/v0"}',
      '{"ts":1010,"dir":"req","req_id":1,"method":"GET","path":"/api/v0"}',
    ].join('\n'));
    assert.equal(dupReq.verdict, 'fail');
    assert.match(dupReq.error, /line 2/);

    const badUrl = checkLog('{"ts":1000,"dir":"req","req_id":1,"method":"GET","path":"http://"}\n');
    assert.equal(badUrl.verdict, 'fail');
    assert.match(badUrl.error, /line 1/);
  }
});

test('checker: form-CT JSON/newline redaction, post-finish M17, transient retries, string-body parity, 503 stream open', () => {
  // JSON body, malformed JSON body, and newline-split form body with form Content-Type never leak
  {
    const c = createChecker();
    const formHeaders = { 'User-Agent': 'test/1.0', 'Content-Type': 'application/x-www-form-urlencoded' };
    c.recordHttp({
      ts: 1000, method: 'POST', url: '/oauth/token', headers: formHeaders,
      body: '{"grant_type":"refresh_token","refresh_token":"opaque_form_json_777"}', status: 400,
    });
    c.recordHttp({
      ts: 1100, method: 'POST', url: '/oauth/token', headers: formHeaders,
      body: '{"grant_type":"refresh_token","refresh_token":"opaque_form_broken_888"', status: 400,
    });
    c.recordHttp({
      ts: 1200, method: 'POST', url: '/oauth/token', headers: formHeaders,
      body: 'grant_type=refresh_token\nrefresh_token=opaque_form_nl_999', status: 400,
    });
    const ndjson = c.logNdjson();
    const repJson = JSON.stringify(c.report({ mode: 'live' }));
    for (const leak of ['opaque_form_json_777', 'opaque_form_broken_888', 'opaque_form_nl_999']) {
      assert.ok(!ndjson.includes(leak), `log leaked: ${leak}`);
      assert.ok(!repJson.includes(leak), `report leaked: ${leak}`);
    }
  }

  // reconnecting after match_finished (or replayed match_finished right after resumed) does not fail M17 or M22
  {
    const c = createChecker({ headless: true });
    runCompleteSession(c, { headless: true, reconnectAfterFinish: true });
    assert.equal(c.report({ mode: 'live' }).verdict, 'pass');
    assert.equal(checkLog(c.logNdjson(), { headless: true }).verdict, 'log_ok');

    // Replayed match_finished immediately after resumed clears pending reconnectBoardDue
    const cReplay = createChecker();
    cReplay.recordHttp({ ts: 1000, method: 'POST', url: '/api/v0/match/m1/seat/claim', headers: BASE_HEADERS('k1'),
      body: { input: 'auto', board_format: 'steel', scorer: { kind: 'camera_fixed', vendor: 'anydart', model: 'sim', version: '1.0', board_type: 'steel', mode: 'sim' } }, status: 200 });
    cReplay.recordHttp({ ts: 1050, method: 'GET', url: '/api/v0/match/m1/stream', headers: BASE_HEADERS(), streamId: 's1', status: 200 });
    cReplay.recordStream({ ts: 1100, type: 'turn', matchId: 'm1', seq: 1, data: { seat: 'p1', visit_no: 1, status: 'open' } });
    cReplay.recordHttp({ ts: 1150, method: 'PUT', url: '/api/v0/match/m1/board', headers: BASE_HEADERS('kb0'), body: { darts_in_board: 0, ready: true }, status: 200 });
    cReplay.recordStream({ ts: 1200, type: 'going_away', matchId: 'm1', data: { reason: 'restart', reconnect: true } });
    cReplay.recordHttp({ ts: 1450, method: 'GET', url: '/api/v0/match/m1/stream?since=1', headers: BASE_HEADERS(), streamId: 's2', status: 200 });
    cReplay.recordStream({ ts: 1451, type: 'resumed', matchId: 'm1', data: {} });
    cReplay.recordStream({ ts: 1452, type: 'match_finished', matchId: 'm1', seq: 2, data: {} });
    assert.notEqual(cReplay.report({ mode: 'live' }).rules.M17.status, 'fail');
    assert.notEqual(checkLog(cReplay.logNdjson()).rules.M17.status, 'fail');
  }

  // transient retry (dropped / 502 / 503) with same Idempotency-Key after visit_closed + next turn passes M16/M13
  {
    const cClose = createChecker();
    cClose.recordHttp({ ts: 1000, method: 'POST', url: '/api/v0/match/m1/seat/claim', headers: BASE_HEADERS('k1'),
      body: { input: 'auto', board_format: 'steel', scorer: { kind: 'camera_fixed', vendor: 'anydart', model: 'sim', version: '1.0', board_type: 'steel', mode: 'sim' } }, status: 200 });
    cClose.recordStream({ ts: 1050, type: 'match_full', matchId: 'm1', data: { last_seq: 0, match: { id: 'm1', viewer: { seat: 'p1' } } } });
    cClose.recordStream({ ts: 1100, type: 'turn', matchId: 'm1', seq: 1, data: { seat: 'p1', visit_no: 1, status: 'open' } });
    cClose.recordHttp({ ts: 1200, method: 'POST', url: '/api/v0/match/m1/visit/1/close', headers: BASE_HEADERS('k-close-1'), body: { closed_by: 'manual' }, dropped: true });
    cClose.recordStream({ ts: 1300, type: 'visit_closed', matchId: 'm1', seq: 2, data: { visit: { visit_no: 1 } } });
    cClose.recordStream({ ts: 1400, type: 'turn', matchId: 'm1', seq: 3, data: { seat: 'p2', visit_no: 2, status: 'open' } });
    cClose.recordHttp({ ts: 2300, method: 'POST', url: '/api/v0/match/m1/visit/1/close', headers: BASE_HEADERS('k-close-1'), body: { closed_by: 'manual' }, status: 200 });
    assert.equal(cClose.report({ mode: 'live' }).rules.M16.status, 'pass');
    assert.equal(checkLog(cClose.logNdjson()).rules.M16.status, 'pass');

    const cTotal = createChecker();
    cTotal.recordHttp({ ts: 1000, method: 'POST', url: '/api/v0/match/m1/seat/claim', headers: BASE_HEADERS('k1'), body: { input: 'manual', board_format: 'steel' }, status: 200 });
    cTotal.recordStream({ ts: 1050, type: 'match_full', matchId: 'm1', data: { last_seq: 0, match: { id: 'm1', viewer: { seat: 'p1' } } } });
    cTotal.recordStream({ ts: 1100, type: 'turn', matchId: 'm1', seq: 1, data: { seat: 'p1', visit_no: 1, status: 'open' } });
    cTotal.recordHttp({ ts: 1200, method: 'POST', url: '/api/v0/match/m1/visit/1/total', headers: BASE_HEADERS('k-tot-1'), body: { points: 60, darts_used: 3, checkout: false, bust: false }, status: 502 });
    cTotal.recordStream({ ts: 1300, type: 'visit_closed', matchId: 'm1', seq: 2, data: { visit: { visit_no: 1 } } });
    cTotal.recordStream({ ts: 1400, type: 'turn', matchId: 'm1', seq: 3, data: { seat: 'p2', visit_no: 2, status: 'open' } });
    cTotal.recordHttp({ ts: 2000, method: 'POST', url: '/api/v0/match/m1/visit/1/total', headers: BASE_HEADERS('k-tot-1'), body: { points: 60, darts_used: 3, checkout: false, bust: false }, status: 200 });
    assert.equal(cTotal.report({ mode: 'live' }).rules.M13.status, 'pass');
    assert.equal(checkLog(cTotal.logNdjson()).rules.M13.status, 'pass');
  }

  // live/offline M3 parity for string bodies (double-encoded JSON darts and '{}' on /ready)
  {
    const cDarts = createChecker();
    cDarts.recordHttp({
      ts: 1000, method: 'PUT', url: '/api/v0/match/m1/visit/1/darts', headers: BASE_HEADERS('k1'),
      body: JSON.stringify({ rev: 1, darts: [VALID_DART('1.1')] }), status: 422,
    });
    assert.equal(cDarts.report({ mode: 'live' }).rules.M3.status, 'fail');
    assert.equal(checkLog(cDarts.logNdjson()).rules.M3.status, 'fail');

    const cReady = createChecker();
    cReady.recordHttp({
      ts: 1000, method: 'POST', url: '/api/v0/match/m1/ready', headers: BASE_HEADERS('k1'),
      body: '{}', status: 422,
    });
    assert.equal(cReady.report({ mode: 'live' }).rules.M3.status, 'fail');
    assert.equal(checkLog(cReady.logNdjson()).rules.M3.status, 'fail');
  }

  // refused 503 stream open does not count as a first open for M17 reconnect obligation
  {
    const c = createChecker();
    c.recordHttp({ ts: 1000, method: 'POST', url: '/api/v0/match/m1/seat/claim', headers: BASE_HEADERS('k1'),
      body: { input: 'auto', board_format: 'steel', scorer: { kind: 'camera_fixed', vendor: 'anydart', model: 'sim', version: '1.0', board_type: 'steel', mode: 'sim' } }, status: 200 });
    c.recordHttp({ ts: 1050, method: 'PUT', url: '/api/v0/match/m1/board', headers: BASE_HEADERS('kb0'), body: { darts_in_board: 0, ready: true }, status: 200 });
    c.recordHttp({ ts: 1100, method: 'GET', url: '/api/v0/match/m1/stream', headers: BASE_HEADERS(), streamId: 's0', status: 503 });
    c.recordHttp({ ts: 2100, method: 'GET', url: '/api/v0/match/m1/stream', headers: BASE_HEADERS(), streamId: 's1', status: 200 });
    c.recordStream({ ts: 2150, type: 'turn', matchId: 'm1', seq: 1, data: { seat: 'p1', visit_no: 1, status: 'open' } });
    c.recordHttp({ ts: 2200, method: 'PUT', url: '/api/v0/match/m1/visit/1/darts', headers: BASE_HEADERS('kd1'), body: { rev: 1, darts: [VALID_DART('1.1')] }, status: 200 });
    assert.notEqual(c.report({ mode: 'live' }).rules.M17.status, 'fail');
    assert.notEqual(checkLog(c.logNdjson()).rules.M17.status, 'fail');
  }
});

test('checker owner fixes: M22 & M17 transient retries and plain-value form redaction (live + offline)', () => {
  // 1. M22: dropped match-ending close -> match_finished -> same-key retry passes M22; new post-finish call still fails M22
  {
    const c = createChecker();
    c.recordHttp({ ts: 1000, method: 'GET', url: '/api/v0', headers: BASE_HEADERS(), status: 200,
      responseBody: { capabilities: { seeks: false }, rules_build: '0000000000000000' } });
    c.recordHttp({ ts: 1050, method: 'POST', url: '/api/v0/match/m1/seat/claim', headers: BASE_HEADERS('k1'),
      body: { input: 'auto', board_format: 'steel', scorer: { kind: 'camera_fixed', vendor: 'anydart', model: 'sim', version: '1.0', board_type: 'steel', mode: 'sim' } }, status: 200 });
    c.recordStream({ ts: 1100, type: 'match_full', matchId: 'm1', data: { last_seq: 0, rules_build: '0000000000000000', match: { id: 'm1', viewer: { seat: 'p1' } } } });
    c.recordStream({ ts: 1150, type: 'turn', matchId: 'm1', seq: 1, data: { seat: 'p1', visit_no: 1, status: 'open' } });
    c.recordHttp({ ts: 1200, method: 'POST', url: '/api/v0/match/m1/visit/1/close', headers: BASE_HEADERS('k-end-close'), body: { closed_by: 'takeout' }, dropped: true });
    c.recordStream({ ts: 1300, type: 'match_finished', matchId: 'm1', seq: 2, data: {} });
    c.recordHttp({ ts: 1500, method: 'POST', url: '/api/v0/match/m1/visit/1/close', headers: BASE_HEADERS('k-end-close'), body: { closed_by: 'takeout' }, status: 200 });
    assert.equal(c.report({ mode: 'live' }).rules.M22.status, 'pass');
    assert.equal(checkLog(c.logNdjson()).rules.M22.status, 'pass');

    // A new state-changing call (new key) after match_finished still fails M22 in live + offline
    c.recordHttp({ ts: 1700, method: 'POST', url: '/api/v0/match/m1/visit/1/close', headers: BASE_HEADERS('k-extra-close'), body: { closed_by: 'takeout' }, status: 409 });
    assert.equal(c.report({ mode: 'live' }).rules.M22.status, 'fail');
    assert.equal(checkLog(c.logNdjson()).rules.M22.status, 'fail');
  }

  // 2. M17: same-key transient retry after stream reconnect before PUT /board passes across all 3 visit write/close routes;
  //    a new visit call without PUT /board still fails M17 (live + offline)
  {
    const setupReconnect = () => {
      const c = createChecker();
      c.recordHttp({ ts: 1000, method: 'POST', url: '/api/v0/match/m1/seat/claim', headers: BASE_HEADERS('k1'),
        body: { input: 'auto', board_format: 'steel', scorer: { kind: 'camera_fixed', vendor: 'anydart', model: 'sim', version: '1.0', board_type: 'steel', mode: 'sim' } }, status: 200 });
      c.recordHttp({ ts: 1050, method: 'GET', url: '/api/v0/match/m1/stream', headers: BASE_HEADERS(), streamId: 's1', status: 200 });
      c.recordStream({ ts: 1100, type: 'match_full', matchId: 'm1', data: { last_seq: 0, match: { id: 'm1', viewer: { seat: 'p1' } } } });
      c.recordStream({ ts: 1150, type: 'turn', matchId: 'm1', seq: 1, data: { seat: 'p1', visit_no: 1, status: 'open' } });
      c.recordHttp({ ts: 1200, method: 'PUT', url: '/api/v0/match/m1/board', headers: BASE_HEADERS('kb0'), body: { darts_in_board: 0, ready: true }, status: 200 });
      return c;
    };

    // Pass case: dropped PUT /darts, POST /dart, and POST /close retried with same keys after reconnect before PUT /board, then PUT /board sent
    const cOk = setupReconnect();
    cOk.recordHttp({ ts: 1300, method: 'PUT', url: '/api/v0/match/m1/visit/1/darts', headers: BASE_HEADERS('k-retry-darts'), body: { rev: 1, darts: [VALID_DART('1.1')] }, dropped: true });
    cOk.recordHttp({ ts: 1310, method: 'POST', url: '/api/v0/match/m1/visit/1/dart', headers: BASE_HEADERS('k-retry-dart'), body: { dart: VALID_DART('1.2') }, status: 502 });
    cOk.recordHttp({ ts: 1320, method: 'POST', url: '/api/v0/match/m1/visit/1/close', headers: BASE_HEADERS('k-retry-close'), body: { closed_by: 'manual' }, status: 503, retryAfter: 1 });
    cOk.recordStream({ ts: 1400, type: 'going_away', matchId: 'm1', data: { reason: 'restart', reconnect: true } });
    cOk.recordHttp({ ts: 1700, method: 'GET', url: '/api/v0/match/m1/stream?since=1', headers: BASE_HEADERS(), streamId: 's2', status: 200 });
    cOk.recordHttp({ ts: 1800, method: 'PUT', url: '/api/v0/match/m1/visit/1/darts', headers: BASE_HEADERS('k-retry-darts'), body: { rev: 1, darts: [VALID_DART('1.1')] }, status: 200 });
    cOk.recordHttp({ ts: 1850, method: 'POST', url: '/api/v0/match/m1/visit/1/dart', headers: BASE_HEADERS('k-retry-dart'), body: { dart: VALID_DART('1.2') }, status: 200 });
    cOk.recordHttp({ ts: 2400, method: 'POST', url: '/api/v0/match/m1/visit/1/close', headers: BASE_HEADERS('k-retry-close'), body: { closed_by: 'manual' }, status: 200 });
    cOk.recordHttp({ ts: 2500, method: 'PUT', url: '/api/v0/match/m1/board', headers: BASE_HEADERS('kb1'), body: { darts_in_board: 0, ready: true }, status: 200 });
    assert.equal(cOk.report({ mode: 'live' }).rules.M17.status, 'pass');
    assert.equal(checkLog(cOk.logNdjson()).rules.M17.status, 'pass');

    // Fail case: same-key retry allowed, then a NEW visit call sent without PUT /board fails M17 (live + offline)
    const cFail = setupReconnect();
    cFail.recordHttp({ ts: 1300, method: 'PUT', url: '/api/v0/match/m1/visit/1/darts', headers: BASE_HEADERS('k-retry-darts'), body: { rev: 1, darts: [VALID_DART('1.1')] }, dropped: true });
    cFail.recordStream({ ts: 1400, type: 'going_away', matchId: 'm1', data: { reason: 'restart', reconnect: true } });
    cFail.recordHttp({ ts: 1700, method: 'GET', url: '/api/v0/match/m1/stream?since=1', headers: BASE_HEADERS(), streamId: 's2', status: 200 });
    cFail.recordHttp({ ts: 1800, method: 'PUT', url: '/api/v0/match/m1/visit/1/darts', headers: BASE_HEADERS('k-retry-darts'), body: { rev: 1, darts: [VALID_DART('1.1')] }, status: 200 });
    cFail.recordHttp({ ts: 1900, method: 'PUT', url: '/api/v0/match/m1/visit/1/darts', headers: BASE_HEADERS('k-new-darts'), body: { rev: 2, darts: [VALID_DART('1.1'), VALID_DART('1.2')] }, status: 200 });
    cFail.recordHttp({ ts: 2000, method: 'PUT', url: '/api/v0/match/m1/board', headers: BASE_HEADERS('kb1'), body: { darts_in_board: 0, ready: true }, status: 200 });
    assert.equal(cFail.report({ mode: 'live' }).rules.M17.status, 'fail');
    assert.equal(checkLog(cFail.logNdjson()).rules.M17.status, 'fail');
  }

  // 3. Log leak: non-plain form values (JSON-in-form, semicolon-delimited, percent-encoded equivalents) log fixed placeholder (live + offline)
  {
    const c = createChecker();
    const formHeaders = { 'User-Agent': 'test/1.0', 'Content-Type': 'application/x-www-form-urlencoded' };
    c.recordHttp({
      ts: 1000, method: 'POST', url: '/oauth/token', headers: formHeaders,
      body: 'data={"refresh_token":"opaque_form_jsonval_111"}', status: 400,
    });
    c.recordHttp({
      ts: 1100, method: 'POST', url: '/oauth/token', headers: formHeaders,
      body: 'grant_type=refresh_token;refresh_token=opaque_form_semicolon_222', status: 400,
    });
    c.recordHttp({
      ts: 1200, method: 'POST', url: '/oauth/token', headers: formHeaders,
      body: 'data=%7B%22refresh_token%22%3A%22opaque_form_pctjson_333%22%7D', status: 400,
    });
    c.recordHttp({
      ts: 1300, method: 'POST', url: '/oauth/token', headers: formHeaders,
      body: 'grant_type=refresh_token%3Brefresh_token%3Dopaque_form_pctsemi_444', status: 400,
    });
    // Plain valid OAuth device grant form body still logs key=value with secret redacted
    c.recordHttp({
      ts: 1400, method: 'POST', url: '/oauth/token', headers: formHeaders,
      body: 'grant_type=urn:ietf:params:oauth:grant-type:device_code&device_code=dev_secret_plain_555', status: 200,
    });

    const ndjson = c.logNdjson();
    const liveRep = JSON.stringify(c.report({ mode: 'live' }));
    const offRep = checkLog(ndjson);
    const offRepJson = JSON.stringify(offRep);
    assert.equal(offRep.error, undefined);
    for (const leak of [
      'opaque_form_jsonval_111', 'opaque_form_semicolon_222',
      'opaque_form_pctjson_333', 'opaque_form_pctsemi_444',
      'dev_secret_plain_555',
    ]) {
      assert.ok(!ndjson.includes(leak), `live log leaked: ${leak}`);
      assert.ok(!liveRep.includes(leak), `live report leaked: ${leak}`);
      assert.ok(!offRepJson.includes(leak), `offline report leaked: ${leak}`);
    }
    const placeholderCount = (ndjson.match(/\[redacted raw body: \d+ bytes\]/g) ?? []).length;
    assert.equal(placeholderCount, 4, 'all 4 non-plain form bodies must log fixed placeholder');
    assert.ok(ndjson.includes('grant_type=urn:ietf:params:oauth:grant-type:device_code&device_code=[redacted]'));

    // Offline replay of a raw/unscrubbed NDJSON log containing both non-plain form bodies also never leaks into the offline report
    const rawOfflineLog = [
      JSON.stringify({ dir: 'req', ts: 1000, req_id: 'r1', method: 'POST', path: '/oauth/token', headers: formHeaders, body: 'data={"refresh_token":"raw_offline_jsonval_666"}' }),
      JSON.stringify({ dir: 'res', ts: 1000, req_id: 'r1', status: 400 }),
      JSON.stringify({ dir: 'req', ts: 1100, req_id: 'r2', method: 'POST', path: '/oauth/token', headers: formHeaders, body: 'grant_type=refresh_token;refresh_token=raw_offline_semi_777' }),
      JSON.stringify({ dir: 'res', ts: 1100, req_id: 'r2', status: 400 }),
    ].join('\n');
    const rawOffRep = checkLog(rawOfflineLog);
    assert.equal(rawOffRep.error, undefined);
    const rawOffJson = JSON.stringify(rawOffRep);
    assert.ok(!rawOffJson.includes('raw_offline_jsonval_666'));
    assert.ok(!rawOffJson.includes('raw_offline_semi_777'));
  }
});

test('M10: after restart, a 503 on first reopen keeps pendingRestartAt so a second reopen without ?since= fails M10 (live + offline)', () => {
  const tok = 'adt_m10_503_reopen_token_123456';
  const hdrs = { authorization: `Bearer ${tok}`, 'user-agent': 'app/1.0', 'anydart-client': 'app/1.0' };
  const mid = 'm_01j0000000000000000000999';

  // Case A: restart -> 503 with ?since=3 -> second reopen WITHOUT ?since= -> MUST fail M10 (live + offline)
  const cBad = createChecker({ expectedToken: tok });
  cBad.recordHttp({ ts: 1000, method: 'GET', url: `/api/v0/match/${mid}/stream`, headers: hdrs, status: 200, matchId: mid, streamId: 's1' });
  cBad.recordStream({ ts: 1010, type: 'match_full', matchId: mid, streamId: 's1', data: { last_seq: 3 } });
  cBad.recordStream({ ts: 1100, type: 'going_away', matchId: mid, streamId: 's1', data: { reason: 'restart', reconnect: true } });
  cBad.recordHttp({ ts: 1500, method: 'GET', url: `/api/v0/match/${mid}/stream?since=3`, headers: hdrs, status: 503, matchId: mid, streamId: 's2' });
  cBad.recordHttp({ ts: 2000, method: 'GET', url: `/api/v0/match/${mid}/stream`, headers: hdrs, status: 200, matchId: mid, streamId: 's3' });
  const liveBad = cBad.report({ mode: 'live' });
  const offBad = checkLog(cBad.logNdjson());
  assert.equal(liveBad.rules.M10.status, 'fail');
  assert.ok(liveBad.rules.M10.errors.some((e) => e.includes('without ?since=')));
  assert.equal(offBad.rules.M10.status, 'fail');
  assert.ok(offBad.rules.M10.errors.some((e) => e.includes('without ?since=')));

  // Case B: restart -> 503 with ?since=3 -> second reopen WITH ?since=3 after >=200ms -> M10 passes (r10a satisfied)
  const cGood = createChecker({ expectedToken: tok });
  cGood.recordHttp({ ts: 1000, method: 'GET', url: `/api/v0/match/${mid}/stream`, headers: hdrs, status: 200, matchId: mid, streamId: 's1' });
  cGood.recordStream({ ts: 1010, type: 'match_full', matchId: mid, streamId: 's1', data: { last_seq: 3 } });
  cGood.recordStream({ ts: 1100, type: 'going_away', matchId: mid, streamId: 's1', data: { reason: 'restart', reconnect: true } });
  cGood.recordHttp({ ts: 1500, method: 'GET', url: `/api/v0/match/${mid}/stream?since=3`, headers: hdrs, status: 503, matchId: mid, streamId: 's2' });
  cGood.recordHttp({ ts: 2000, method: 'GET', url: `/api/v0/match/${mid}/stream?since=3`, headers: hdrs, status: 200, matchId: mid, streamId: 's3' });
  cGood.recordStream({ ts: 2010, type: 'match_full', matchId: mid, streamId: 's3', data: { last_seq: 3, reset: true } });
  const liveGood = cGood.report({ mode: 'live' });
  const offGood = checkLog(cGood.logNdjson());
  assert.equal(liveGood.rules.M10.status, 'pass');
  assert.equal(offGood.rules.M10.status, 'pass');
});

test('M11: after seq_gap, a 503 on first no-since reopen keeps pendingGapNoSince so a second reopen WITH ?since= fails M11 (live + offline)', () => {
  const tok = 'adt_m11_503_reopen_token_123456';
  const hdrs = { authorization: `Bearer ${tok}`, 'user-agent': 'app/1.0', 'anydart-client': 'app/1.0' };
  const mid = 'm_01j0000000000000000000998';

  // Case A: seq_gap -> 503 without since -> second reopen WITH ?since=3 -> MUST fail M11 (live + offline)
  const cBad = createChecker({ expectedToken: tok });
  cBad.recordHttp({ ts: 1000, method: 'GET', url: `/api/v0/match/${mid}/stream`, headers: hdrs, status: 200, matchId: mid, streamId: 's1' });
  cBad.recordStream({ ts: 1010, type: 'match_full', matchId: mid, streamId: 's1', data: { last_seq: 3 } });
  cBad.recordStream({ ts: 1100, type: 'seq_gap', matchId: mid, streamId: 's1', data: { skipped_seq: 4 } });
  cBad.recordHttp({ ts: 1300, method: 'GET', url: `/api/v0/match/${mid}/stream`, headers: hdrs, status: 503, matchId: mid, streamId: 's2' });
  cBad.recordHttp({ ts: 1600, method: 'GET', url: `/api/v0/match/${mid}/stream?since=3`, headers: hdrs, status: 200, matchId: mid, streamId: 's3' });
  const liveBad = cBad.report({ mode: 'live' });
  const offBad = checkLog(cBad.logNdjson());
  assert.equal(liveBad.rules.M11.status, 'fail');
  assert.ok(liveBad.rules.M11.errors.some((e) => e.includes('WITH ?since=')));
  assert.equal(offBad.rules.M11.status, 'fail');
  assert.ok(offBad.rules.M11.errors.some((e) => e.includes('WITH ?since=')));

  // Case B: seq_gap -> 503 without since -> second reopen WITHOUT since (200) -> M11 passes (live + offline)
  const cGood = createChecker({ expectedToken: tok });
  cGood.recordHttp({ ts: 1000, method: 'GET', url: `/api/v0/match/${mid}/stream`, headers: hdrs, status: 200, matchId: mid, streamId: 's1' });
  cGood.recordStream({ ts: 1010, type: 'match_full', matchId: mid, streamId: 's1', data: { last_seq: 3 } });
  cGood.recordStream({ ts: 1100, type: 'seq_gap', matchId: mid, streamId: 's1', data: { skipped_seq: 4 } });
  cGood.recordHttp({ ts: 1300, method: 'GET', url: `/api/v0/match/${mid}/stream`, headers: hdrs, status: 503, matchId: mid, streamId: 's2' });
  cGood.recordHttp({ ts: 1600, method: 'GET', url: `/api/v0/match/${mid}/stream`, headers: hdrs, status: 200, matchId: mid, streamId: 's3' });
  const liveGood = cGood.report({ mode: 'live' });
  const offGood = checkLog(cGood.logNdjson());
  assert.equal(liveGood.rules.M11.status, 'pass');
  assert.equal(offGood.rules.M11.status, 'pass');
});

test('M9 under load: the close of a stream the kit broke (seq gap, stall) is no disconnect, whichever of it and the next opening comes first', () => {
  const tok = 'adt_m9_close_order_token_123456';
  const hdrs = { authorization: `Bearer ${tok}`, 'user-agent': 'app/1.0', 'anydart-client': 'app/1.0' };
  const mid = 'm_01j0000000000000000000997';
  /** @param {ReturnType<typeof createChecker>} c @param {number} ts @param {string} streamId @param {number | null} [since] */
  const open = (c, ts, streamId, since = null) => c.recordHttp({
    ts, method: 'GET', url: `/api/v0/match/${mid}/stream${since === null ? '' : `?since=${since}`}`, headers: hdrs, status: 200, matchId: mid, streamId,
  });
  /** A match stream with the M9 probes delivered on s1. */
  const started = () => {
    const c = createChecker({ expectedToken: tok });
    open(c, 1000, 's1');
    c.recordStream({ ts: 1010, type: 'match_full', matchId: mid, streamId: 's1', data: { last_seq: 3 } });
    c.recordStream({ ts: 1100, type: 'hidden', seq: 4, matchId: mid, streamId: 's1', data: null });
    c.recordStream({ ts: 1100, type: 'x_conformance_probe', matchId: mid, streamId: 's1', data: { probe: true } });
    return c;
  };
  /** The kit's seq gap as the mock hub records it: the gap line is itself a `hidden` event, then the `seq_gap` mark. */
  const gap = (c, ts) => {
    c.recordStream({ ts, type: 'hidden', seq: 6, matchId: mid, streamId: 's1', data: null });
    c.recordStream({ ts, type: 'seq_gap', matchId: mid, data: { skipped_seq: 5 } });
  };
  // M9 is judged in a live run only; M11 also from the log.
  const live = (c) => c.report({ mode: 'live' });

  // The order a busy hub process sees: the reopening without since is handled before the close of the stream it replaces.
  const cLate = started();
  gap(cLate, 2000);
  open(cLate, 2003, 's2');
  cLate.recordStreamClose({ ts: 2005, matchId: mid, streamId: 's1', reason: 'client_closed' });
  assert.equal(live(cLate).rules.M9.status, 'pass', JSON.stringify(live(cLate).rules.M9));
  assert.equal(live(cLate).rules.M11.status, 'pass');
  assert.equal(checkLog(cLate.logNdjson()).rules.M11.status, 'pass');

  // The usual order, close first: unchanged.
  const cFirst = started();
  gap(cFirst, 2000);
  cFirst.recordStreamClose({ ts: 2002, matchId: mid, streamId: 's1', reason: 'client_closed' });
  open(cFirst, 2003, 's2');
  assert.equal(live(cFirst).rules.M9.status, 'pass', JSON.stringify(live(cFirst).rules.M9));
  assert.equal(live(cFirst).rules.M11.status, 'pass');

  // A stalled stream: the client reconnects with since and the dead stream's close arrives after that opening.
  const cStall = started();
  cStall.recordStream({ ts: 2000, type: 'stream_stalled', matchId: mid, data: {} });
  open(cStall, 3000, 's2', 4);
  cStall.recordStreamClose({ ts: 3002, matchId: mid, streamId: 's1', reason: 'client_closed' });
  assert.equal(live(cStall).rules.M9.status, 'pass', JSON.stringify(live(cStall).rules.M9));

  // Still caught: the new stream got no gap, so dropping it after the hidden gap line is the disconnect M9 names.
  const cBad = started();
  gap(cBad, 2000);
  open(cBad, 2003, 's2');
  cBad.recordStreamClose({ ts: 2005, matchId: mid, streamId: 's1', reason: 'client_closed' });
  cBad.recordStreamClose({ ts: 2500, matchId: mid, streamId: 's2', reason: 'client_closed' });
  assert.equal(live(cBad).rules.M9.status, 'fail');
  assert.ok(live(cBad).rules.M9.errors.some((e) => e.includes('client disconnected stream')));

  // Still caught: a stream opened after the stall is not excused by it.
  const cBadStall = started();
  cBadStall.recordStream({ ts: 2000, type: 'stream_stalled', matchId: mid, data: {} });
  open(cBadStall, 3000, 's2', 4);
  cBadStall.recordStreamClose({ ts: 3002, matchId: mid, streamId: 's1', reason: 'client_closed' });
  cBadStall.recordStreamClose({ ts: 3500, matchId: mid, streamId: 's2', reason: 'client_closed' });
  assert.equal(live(cBadStall).rules.M9.status, 'fail');

  // A wrong reopening (with since after a gap, M11) does not excuse the drop of the new stream.
  const cWrong = started();
  gap(cWrong, 2000);
  open(cWrong, 2003, 's2', 4);
  cWrong.recordStreamClose({ ts: 2005, matchId: mid, streamId: 's1', reason: 'client_closed' });
  cWrong.recordStreamClose({ ts: 2500, matchId: mid, streamId: 's2', reason: 'client_closed' });
  assert.equal(live(cWrong).rules.M11.status, 'fail');
  assert.equal(live(cWrong).rules.M9.status, 'fail');

  // A mark that names its stream excuses the close of that one only, not of another one open beside it.
  for (const type of ['seq_gap', 'stream_stalled']) {
    // s2 closed before the reopening: the wait for that reopening does not excuse it either.
    const early = started();
    open(early, 1200, 's2');
    early.recordStream({ ts: 2000, type: 'hidden', seq: 6, matchId: mid, streamId: 's1', data: null });
    early.recordStream({ ts: 2000, type, matchId: mid, streamId: 's1', data: { skipped_seq: 5 } });
    early.recordStreamClose({ ts: 2002, matchId: mid, streamId: 's2', reason: 'client_closed' });
    assert.equal(live(early).rules.M9.status, 'fail', `${type}, the other stream closed before the reopening`);

    for (const [other, status] of /** @type {[boolean, string][]} */ ([[false, 'pass'], [true, 'fail']])) {
      const c = started();
      open(c, 1200, 's2');
      c.recordStream({ ts: 2000, type: 'hidden', seq: 6, matchId: mid, streamId: 's1', data: null });
      c.recordStream({ ts: 2000, type, matchId: mid, streamId: 's1', data: { skipped_seq: 5 } });
      open(c, 2003, 's3', type === 'stream_stalled' ? 4 : null);
      c.recordStreamClose({ ts: 2005, matchId: mid, streamId: 's1', reason: 'client_closed' });
      if (other) c.recordStreamClose({ ts: 2400, matchId: mid, streamId: 's2', reason: 'client_closed' });
      assert.equal(live(c).rules.M9.status, status, `${type}, the other stream ${other ? 'closed' : 'open'}`);
    }
  }
});
