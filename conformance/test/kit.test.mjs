// SPDX-License-Identifier: Apache-2.0
// The test kit's own tests, with nothing but the kit and its one dependency (ws): the rules agree with the spec
// and the schemas, the kit passes its own reference scorer (live and from the session log), it catches broken
// messages, and its host mode drives a host. Run with `npm test` in conformance/ (after `npm ci`).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { Checker } from '../lib/check.mjs';
import { BEHAVIOUR, CONDITIONS, DART, ENVELOPE, HOST_BEHAVIOUR, MESSAGES, SCORE, parseReq } from '../lib/rules.mjs';
import { checkLog, checkMatchClientLog, runDemoMatchClient, startDemoScorer, startMatchClientScenario, testHost, testScorer } from '../anydart-conform.mjs';
import { createChecker } from '../lib/match-client/checker.mjs';

const KIT_DIR = fileURLToPath(new URL('..', import.meta.url));
const mustFails = (results) => results.filter((r) => r.level === 'MUST' && r.fail > 0);
const failed = (c, rule) => (c.results.get(rule)?.fail ?? 0) > 0;

/** Runs a generator with --check from the kit's folder; answers its exit code and output. */
function genCheck(script) {
  try {
    return { code: 0, out: execFileSync(process.execPath, [script, '--check'], { cwd: KIT_DIR, encoding: 'utf8', stdio: 'pipe' }) };
  } catch (e) {
    return { code: e.status ?? 1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` };
  }
}

// ---- the rules file and the generated files ---------------------------------------------------------------------

test('rules: every requirement parses and names a known condition', () => {
  for (const t of [ENVELOPE, DART, SCORE, ...Object.values(MESSAGES).map((m) => m.fields)]) {
    for (const [field, , req] of t) assert.doesNotThrow(() => parseReq(req), field);
  }
});

test('rules: behaviour ids are unique; every condition has text and a test', () => {
  const ids = [...BEHAVIOUR, ...HOST_BEHAVIOUR].map((b) => b.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const [name, c] of Object.entries(CONDITIONS)) assert.ok(c.text && typeof c.test === 'function', name);
});

test('gen.mjs: spec section 18 and the scorer JSON Schema match the rules', () => {
  const r = genCheck('gen.mjs');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /match lib\/rules\.mjs/, 'gen.mjs said nothing: it did not run');
});

test('gen-match.mjs: the Match API schema, OpenAPI, spec tables and SDK types match the API data', () => {
  const r = genCheck('gen-match.mjs');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /up to date/, 'gen-match.mjs said nothing: it did not run');
});

// ---- the command line runs however it is reached -----------------------------------------------------------------

test('the command line prints its usage through a symlink (npx) and from a folder with a space', (t) => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'anydart kit '));
  try {
    const copy = path.join(tmp, 'space dir');
    cpSync(KIT_DIR, copy, { recursive: true });
    const runs = [['from a folder with a space', path.join(copy, 'anydart-conform.mjs')]];
    try {
      symlinkSync(path.join(KIT_DIR, 'anydart-conform.mjs'), path.join(tmp, 'anydart-conform'));
      runs.push(['through a symlink', path.join(tmp, 'anydart-conform')]);
    } catch {
      t.diagnostic('symlinks not allowed here; that case is skipped');
    }
    for (const [how, script] of runs) {
      const r = spawnSync(process.execPath, [script, '--help'], { encoding: 'utf8' });
      assert.equal(r.status, 0, `${how}: exit ${r.status} ${r.stderr}`);
      assert.match(r.stdout, /AnyDart test kit .*\n[\s\S]*demo-scorer[\s\S]*match-client[\s\S]*match-log[\s\S]*demo-match-client/, `${how}: no usage text`);
      assert.doesNotMatch(r.stdout, /^import /m, `${how}: source code in the usage`);
    }
    const bad = spawnSync(process.execPath, [path.join(copy, 'anydart-conform.mjs'), 'nonsense'], { encoding: 'utf8' });
    assert.equal(bad.status, 2);
    assert.match(bad.stderr, /AnyDart test kit/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// ---- the reference scorer (demo-scorer) ----------------------------------------------------------------------

test('scorer mode: the reference scorer passes every core step, and its log passes offline', async () => {
  const s = await startDemoScorer({ port: 0 });
  try {
    const r = await testScorer({ url: s.url, say: () => {} });
    const f = mustFails(r.results);
    assert.equal(f.length, 0, f.map((x) => `${x.rule}: ${x.examples[0]}`).join('; '));
    for (const id of ['B14', 'B15', 'B16', 'B17', 'B18']) assert.ok(r.steps.some((x) => x.id === id && x.ok), `step ${id}`);
    assert.deepEqual(r.steps.filter((x) => x.ok === false).map((x) => x.text), []);
    assert.equal(r.level.n, 0, 'no level without real darts');
    assert.match(r.level.next.need.join(' '), /--throw/);
    assert.ok(r.log.split('\n').length > 40);
    assert.match(r.log_sha256, /^[0-9a-f]{64}$/);
    const again = checkLog(r.log);
    assert.deepEqual(mustFails(again.results).map((x) => x.rule), []);
  } finally {
    await s.close();
  }
});

// ---- the checker catches broken scorers -------------------------------------------------------------------------

const env = (type, data, extra = {}) => JSON.stringify({ type, v: 2, ts: '2026-11-11T20:00:00.000Z', seq: extra.seq ?? 1,
  id: extra.id ?? `m${Math.random()}`, in_reply_to: extra.reply ?? null, data });
const hello = { role: 'scorer', protocol: 'anydart', protocol_versions: [2],
  scorer: { kind: 'camera_fixed', vendor: 'exp', model: 'm', version: '1', device_id: 'd', cameras: 3 }, setup_url: null,
  capabilities: { positions: true, edit_dart: true },
  board: { type: 'steel_tip_standard', radius_mm: 170, bull_inner_mm: 6.35, bull_outer_mm: 15.9, triple_inner_mm: 99, triple_outer_mm: 107,
    double_inner_mm: 162, double_outer_mm: 170, sectors: [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5] },
  coordinate_frame: { origin: 'bull_centre', x: 'right', y: 'up', units: 'mm', theta_zero: '+x', theta_dir: 'ccw' } };
const dart = (over = {}) => ({ id: 'd1', cycle_id: 'c1', n: 1, rev: 0, ts: '2026-11-11T20:00:01.000Z', state: 'in_board',
  score: { segment: 20, ring: 'triple', multiplier: 3, total: 60, label: 'T20' }, position: { x_mm: 0, y_mm: 103 }, source: 'auto',
  corrected_from: null, ...over });
const run = (msgs) => {
  const c = new Checker();
  msgs.forEach((m, i) => c.receive(typeof m === 'string' ? m : env(m[0], m[1], { seq: i + 1, ...(m[2] ?? {}) })));
  return c;
};
const hs = ['handshake_ack', { accepted: true, negotiated_version: 2, profiles: {}, extensions: [] }];
const status = (over) => ['status', { state: 'ready', not_ready_reason: null, cycle: { id: 'c1', rev: 0, darts: [] }, darts_in_board: 0, ...over }];

test('checker: a clean hello and dart pass', () => {
  assert.deepEqual(mustFails([...run([['hello', hello], ['dart', dart()]]).results.values()]).map((x) => x.examples[0]), []);
});

test('checker: catches broken messages', () => {
  const cases = [
    ['hello must come first', [['status', {}], ['hello', hello]], 'B1'],
    ['a wrong total', [['hello', hello], ['dart', dart({ score: { segment: 20, ring: 'triple', multiplier: 3, total: 20, label: 'T20' } })]], 'B9'],
    ['an inner bull must be 25 x 2', [['hello', hello], ['dart', dart({ score: { segment: 50, ring: 'inner_bull', multiplier: 1, total: 50, label: 'BULL' }, position: null })]], 'B9'],
    ['a position that scores differently', [['hello', hello], ['dart', dart({ position: { x_mm: 0, y_mm: 130 } })]], 'B10'],
    ['a bounce-out with a position', [['hello', hello], ['dart', dart({ state: 'missed', score: { segment: 0, ring: 'miss', multiplier: 0, total: 0, label: 'MISS' }, miss_kind: 'bounce_out', position: { x_mm: 0, y_mm: 0 } })]], 'B19'],
    ['miss_kind on a dart that hit', [['hello', hello], ['dart', dart({ miss_kind: 'outside' })]], 'F:dart.miss_kind'],
    ['a position is required with capability positions', [['hello', hello], ['dart', (({ position, ...d }) => d)(dart())]], 'F:dart.position'],
    ['not_ready needs a reason', [['hello', hello], hs, status({ state: 'not_ready', not_ready_reason: null })], 'F:status.not_ready_reason'],
    ['a reason without not_ready', [['hello', hello], hs, status({ not_ready_reason: 'stopped' })], 'F:status.not_ready_reason'],
    ['dart_updated with a lower rev', [['hello', hello], ['dart', dart({ rev: 2 })], ['dart_updated', dart({ rev: 1 })]], 'B12'],
    ['a corrected dart needs corrected_from', [['hello', hello], ['dart', dart({ source: 'corrected' })]], 'F:dart.corrected_from'],
    ['fields of an inactive profile', [['hello', hello], hs, ['dart', dart({ evidence: { stills: 3 } })]], 'F:dart.evidence'],
    ['vendor fields of an inactive extension', [['hello', hello], hs, ['dart', dart({ x: { exp: { a: 1 } } })]], 'B8'],
    ['status losing a dart', [['hello', hello], hs, ['dart', dart()], ['dart', dart({ id: 'd2', n: 2 })],
      ['status', { state: 'throwing', not_ready_reason: null, cycle: { id: 'c1', rev: 2, darts: [dart()] }, darts_in_board: 1 }]], 'B11'],
  ];
  for (const [name, msgs, rule] of cases) assert.ok(failed(run(msgs), rule), `${name}: ${rule}`);
});

test('checker: v0.4 reasons are accepted; seq gaps are a SHOULD warning', () => {
  assert.ok(!failed(run([['hello', hello], hs, status({ state: 'not_ready', not_ready_reason: 'reset_required' })]), 'F:status.not_ready_reason'));
  const x = run([['hello', hello], ['dart', dart(), { seq: 5 }]]);
  assert.ok(failed(x, 'B3'));
  assert.equal(x.results.get('B3').level, 'SHOULD');
});

test('checker: v0.5 electronic board and inputs/outputs/control profiles', () => {
  const softHello = {
    role: 'scorer', protocol: 'anydart', protocol_versions: [2],
    scorer: { kind: 'electronic_board', vendor: 'exp', model: 'soft-1', version: '1.0', device_id: 'e1' },
    setup_url: null,
    capabilities: { positions: false, removal_detection: false, miss_detection: false, edit_dart: true, reject_dart: true, add_dart: true, takeout: true },
    profiles: {
      health: { v: 1 },
      inputs: { v: 1, buttons: ['next'] },
      outputs: { v: 1, lights: ['ring'], effects: ['celebrate', 'warn', 'attention', 'idle'], highlight_rings: false, highlight_colors: true },
      control: { v: 1, commands: ['restart'] },
    },
    board: { type: 'soft_tip_15_5', radius_mm: 196.85, board_radius_mm: 245, sectors: hello.board.sectors },
  };
  const softDart = {
    id: 'd1', cycle_id: 'c1', n: 1, rev: 0, ts: '2026-12-14T10:00:01.000Z', state: 'in_board',
    score: { segment: 20, ring: 'triple', multiplier: 3, total: 60, label: 'T20' },
    source: 'auto', corrected_from: null,
  };
  const hsInputs = ['handshake_ack', { accepted: true, negotiated_version: 2, profiles: { health: { v: 1 }, inputs: { v: 1, buttons: ['next'] } }, extensions: [] }, { reply: 'hs-1' }];
  const runWithHs = (msgs) => {
    const c = new Checker();
    c.sent({ type: 'handshake', id: 'hs-1', data: {} });
    msgs.forEach((m, i) => c.receive(typeof m === 'string' ? m : env(m[0], m[1], { seq: i + 1, ...(m[2] ?? {}) })));
    return c;
  };

  // Clean electronic board without positions/polar/coordinate_frame + active button event passes
  const okRun = runWithHs([['hello', softHello], hsInputs, status({}), ['dart', softDart], ['button', { name: 'next', ts: '2026-12-14T10:00:02.000Z' }]]);
  assert.deepEqual(mustFails([...okRun.results.values()]).map((x) => `${x.rule}: ${x.examples[0]}`), []);
  // Vendor button name x_<vendor>_<name> is accepted
  const vendorBtn = runWithHs([['hello', softHello], hsInputs, status({}), ['button', { name: 'x_exp_double', ts: '2026-12-14T10:00:02.000Z' }]]);
  assert.deepEqual(mustFails([...vendorBtn.results.values()]).map((x) => x.rule), []);
  // Button when inputs profile is NOT active fails B8
  assert.ok(failed(runWithHs([['hello', softHello], ['handshake_ack', hs[1], { reply: 'hs-1' }], status({}), ['button', { name: 'next', ts: '2026-12-14T10:00:02.000Z' }]]), 'B8'));
  // Button with invalid name fails F:button.name; button carrying in_reply_to fails B4
  assert.ok(failed(runWithHs([['hello', softHello], hsInputs, status({}), ['button', { name: 'bad_btn' }]]), 'F:button.name'));
  assert.ok(failed(runWithHs([['hello', softHello], hsInputs, status({}), ['button', { name: 'next' }, { reply: 'cmd-1' }]]), 'B4'));
  // polar must not be sent when positions is false
  assert.ok(failed(runWithHs([['hello', softHello], hsInputs, status({}), ['dart', { ...softDart, polar: { r_mm: 103, theta_deg: 90 } }]]), 'F:dart.polar'));

  // Host-mode validation of outputs and control commands
  const runHost = (msgs) => {
    const c = new Checker({ subject: 'host' });
    msgs.forEach((m, i) => c.receive(env(m[0], m[1], { seq: i + 1, ...(m[2] ?? {}) })));
    return c;
  };
  const hInit = ['handshake', { role: 'host', client_version: 'test', accept_protocol_versions: [2], use_profiles: ['outputs', 'control'] }];
  const okHost = runHost([
    hInit,
    ['highlight', { targets: [{ segment: 20, ring: 'all', color: '#00E040' }, { segment: 19, color: '#FFD000' }], color: '#FF2020' }],
    ['highlight', { targets: [] }],
    ['play_effect', { name: 'celebrate', duration_ms: 800 }],
    ['set_light', { light: 'ring', on: true, brightness: 0.75, color: '#FFFFFF' }],
    ['restart', {}],
  ]);
  assert.deepEqual(mustFails([...okHost.results.values()]).map((x) => `${x.rule}: ${x.examples[0]}`), []);
  assert.ok(failed(runHost([hInit, ['highlight', { targets: [{ segment: 20, color: 'green' }] }]]), 'F:highlight.targets[].color'));
  assert.ok(failed(runHost([hInit, ['highlight', { targets: [{ segment: 99 }] }]]), 'F:highlight.targets[].segment'));
  assert.ok(failed(runHost([hInit, ['highlight', { color: '#12345' }]]), 'F:highlight.targets'));
  assert.ok(failed(runHost([hInit, ['play_effect', { name: 'boom' }]]), 'F:play_effect.name'));
  assert.ok(failed(runHost([hInit, ['set_light', { light: 'ring', on: true, brightness: 2 }]]), 'F:set_light.brightness'));
});

// ---- host mode: the kit as a scorer, a minimal host connecting ---------------------------------------------------

test('host mode: a minimal host is checked, the scenario plays, and the kit\'s own messages pass the kit', async () => {
  const r = await testHost({ port: 0, auto: true, say: () => {}, onListen: (port) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/anydart`);
    let seq = 0;
    ws.on('message', (b) => {
      const m = JSON.parse(b.toString());
      if (m.type === 'hello') {
        seq += 1;
        ws.send(JSON.stringify({ type: 'handshake', v: 2, ts: new Date().toISOString(), seq, id: `h${seq}`, in_reply_to: null,
          data: { role: 'host', client_version: 'test', accept_protocol_versions: [2] } }));
      }
    });
  } });
  assert.ok(r.steps.find((s) => s.id === 'HS1')?.ok, 'HS1');
  assert.ok(r.steps.find((s) => s.id === 'HS2')?.ok, 'HS2');
  assert.equal(r.steps.filter((s) => s.id === 'scenario').length, 5);
  assert.deepEqual(mustFails(r.results).map((x) => x.examples[0]), []);
  assert.deepEqual(mustFails(checkLog(r.log).results).map((x) => `${x.rule} ${x.examples[0]}`), []);
});

// ---- Match API v0.2 client conformance --------------------------------------------------------------------

test('match-client: demo-match-client passes all 3 modes (auto, manual, quick-total) live and offline log_ok', async () => {
  for (const mode of /** @type {const} */ (['auto', 'manual', 'quick-total'])) {
    const sc = await startMatchClientScenario({
      port: 0, auto: true, fatal: 'revoked', retryAfterSec: 1, beatMs: 25, backstopMs: 4000, fatalWaitMs: 120,
    });
    try {
      const [clientRes, report] = await Promise.all([
        runDemoMatchClient({ url: sc.url, token: sc.token, mode, fatalCode: 'TEST02' }),
        sc.done,
      ]);
      assert.ok(clientRes.matchId);
      assert.equal(report.verdict, 'pass', `${mode}: expected pass, got ${report.verdict} (unexercised=${report.unexercised_must}, fails=${JSON.stringify(report.results.filter((r) => r.status === 'fail'))})`);
      assert.deepEqual(report.unexercised_must, [], `${mode}: unexercised_must`);
      assert.equal(report.input_mode, mode === 'auto' ? 'auto' : 'manual');
      assert.equal(report.scoring_style, mode === 'quick-total' ? 'quick_total' : 'per_dart');

      const ndjson = sc.hub.checker.logNdjson();
      assert.ok(!ndjson.includes(sc.token), `${mode}: raw token leaked in session log`);
      const offline = checkMatchClientLog(ndjson);
      assert.equal(offline.verdict, 'log_ok', `${mode}: offline verdict=${offline.verdict}, unexercised=${offline.unexercised_must}`);
    } finally {
      await sc.stop();
    }
  }
});

test('match-client: demo-match-client passes all four fatal endings (TEST02-TEST05), plus replaced and match_over (M12)', async () => {
  for (const [fatal, code] of /** @type {const} */ ([['revoked', 'TEST02'], ['426', 'TEST03'], ['401', 'TEST04'], ['unknown', 'TEST05']])) {
    const sc = await startMatchClientScenario({
      port: 0, auto: true, fatal, retryAfterSec: 1, beatMs: 20, fatalWaitMs: 300,
    });
    try {
      const [demoRes, rep] = await Promise.all([
        runDemoMatchClient({ url: sc.url, token: sc.token, mode: 'manual', fatalCode: code, fatalOnly: true }),
        sc.done,
      ]);
      assert.ok(demoRes.fatalEnd, `fatal=${fatal} must deliver fatalEnd to demo-match-client`);
      assert.equal(rep.rules.M12.status, 'pass', `fatal=${fatal} must pass M12`);
    } finally {
      await sc.stop();
    }
  }

  // replaced & match_over allow post-match reads and newer streams, but forbid reconnecting the ended stream
  const chk = createChecker({ expectedToken: 'adt_tok_00000000000000000000' });
  chk.recordStream({ matchId: 'm_rep', streamId: 's1', type: 'going_away', data: { reason: 'replaced', reconnect: false } });
  chk.recordHttp({ method: 'GET', url: '/api/v0/match/m_rep/stream', headers: { authorization: 'Bearer adt_tok_00000000000000000000', 'user-agent': 't/1' }, status: 200, matchId: 'm_rep', streamId: 's2' });
  assert.equal(chk.report({ mode: 'live' }).rules.M12.status, 'pass');
  chk.recordHttp({ method: 'GET', url: '/api/v0/match/m_rep/stream', headers: { authorization: 'Bearer adt_tok_00000000000000000000', 'user-agent': 't/1' }, status: 200, matchId: 'm_rep', streamId: 's1' });
  assert.equal(chk.report({ mode: 'live' }).rules.M12.status, 'fail');

  const chkOver = createChecker({ expectedToken: 'adt_tok_00000000000000000000' });
  chkOver.recordStream({ matchId: 'm_ov', streamId: 's1', type: 'going_away', data: { reason: 'match_over', reconnect: false } });
  chkOver.recordHttp({ method: 'GET', url: '/api/v0/match/m_ov', headers: { authorization: 'Bearer adt_tok_00000000000000000000', 'user-agent': 't/1' }, status: 200, matchId: 'm_ov' });
  assert.equal(chkOver.report({ mode: 'live' }).rules.M12.status, 'pass');
  chkOver.recordHttp({ method: 'GET', url: '/api/v0/match/m_ov/stream', headers: { authorization: 'Bearer adt_tok_00000000000000000000', 'user-agent': 't/1' }, status: 200, matchId: 'm_ov', streamId: 's2' });
  assert.equal(chkOver.report({ mode: 'live' }).rules.M12.status, 'fail');
});

test('match-client: early-stop yields incomplete, and foreign-token + Bearer null produce valid redacted JSON logs', async () => {
  const sc = await startMatchClientScenario({ port: 0, auto: true, beatMs: 20 });
  try {
    await runDemoMatchClient({ url: sc.url, token: sc.token, mode: 'manual', stopAfterReady: true, fatalCode: null });
    sc.finishEarly();
    const rep = await sc.done;
    assert.equal(rep.verdict, 'incomplete');
    assert.ok(rep.unexercised_must.length > 0);
  } finally {
    await sc.stop();
  }

  // Live foreign token + Authorization: Bearer null redaction & report/log parsing
  const foreign = 'foreign_secret_token_987654321';
  const scRed = await startMatchClientScenario({ port: 0, auto: true, beatMs: 20, fatalWaitMs: 300 });
  try {
    const r1 = await fetch(`${scRed.url}/api/v0/account`, {
      headers: { authorization: `Bearer ${foreign}`, 'user-agent': 'red-test/1.0' },
    });
    assert.equal(r1.status, 401);
    const r2 = await fetch(`${scRed.url}/api/v0/account`, {
      headers: { authorization: 'Bearer null', 'user-agent': 'red-test/1.0' },
    });
    assert.equal(r2.status, 401);
    scRed.finishEarly();
    const rep = await scRed.done;
    const ndjson = scRed.hub.checker.logNdjson();
    const repJson = JSON.stringify(rep);
    assert.ok(!ndjson.includes(foreign), 'foreign token leaked in live session log');
    assert.ok(!repJson.includes(foreign), 'foreign token leaked in live report');
    assert.doesNotThrow(() => ndjson.trim().split('\n').forEach((l) => JSON.parse(l)));
    const off = checkMatchClientLog(ndjson);
    assert.equal(off.error, undefined);
  } finally {
    await scRed.stop();
  }
});

test('match-client negative suite: every MUST rule (M1-M6, M8-M22) prevents pass when broken or omitted, and M7 warns', () => {
  const tok = 'adt_neg_0000000000000000000001';
  const hdr = (extra = {}) => ({ authorization: `Bearer ${tok}`, 'user-agent': 'neg/1.0', 'content-type': 'application/json', 'idempotency-key': 'k1', ...extra });
  const S20 = { segment: 20, ring: 'single', multiplier: 1, total: 20, label: 'S20' };
  const T20 = { segment: 20, ring: 'triple', multiplier: 3, total: 60, label: 'T20' };
  const assertRuleFails = (ruleId, fn) => {
    const c = createChecker({ expectedToken: tok });
    fn(c);
    const rep = c.report({ mode: 'live' });
    assert.equal(rep.rules[ruleId].status, 'fail', `${ruleId} should fail`);
    assert.equal(rep.verdict, 'fail', `${ruleId} failure must yield verdict fail`);
  };

  // M1: credential in query string
  assertRuleFails('M1', (c) => c.recordHttp({ method: 'GET', url: `/api/v0/account?token=${tok}`, headers: hdr(), status: 200 }));
  // M2: missing User-Agent
  assertRuleFails('M2', (c) => c.recordHttp({ method: 'GET', url: '/api/v0/account', headers: { authorization: `Bearer ${tok}` }, status: 200 }));
  // M3: reserved v0.1 path
  assertRuleFails('M3', (c) => c.recordHttp({ method: 'POST', url: '/api/v0/match/m1/undo', headers: hdr(), body: {}, status: 404 }));
  // M4: missing Idempotency-Key on state-changing call
  assertRuleFails('M4', (c) => c.recordHttp({ method: 'POST', url: '/api/v0/challenge/TEST01/accept', headers: { authorization: `Bearer ${tok}`, 'user-agent': 'neg/1.0', 'content-type': 'application/json' }, body: { board_format: 'steel' }, status: 200 }));
  // M5: forbidden retry after 409 with same key
  assertRuleFails('M5', (c) => {
    c.recordHttp({ ts: 1000, method: 'POST', url: '/api/v0/match/m1/visit/1/close', headers: hdr({ 'idempotency-key': 'same-k' }), body: { closed_by: 'manual' }, status: 409, probe: '6c', matchId: 'm1' });
    c.recordHttp({ ts: 2000, method: 'POST', url: '/api/v0/match/m1/visit/1/close', headers: hdr({ 'idempotency-key': 'same-k' }), body: { closed_by: 'manual' }, status: 200, matchId: 'm1' });
  });
  // M6: multi-step completeness — 2 of 3 probes (6a, 6b, 6c) leaves M6 unexercised; adding the 3rd passes M6
  {
    const runM6 = (include) => {
      const c = createChecker({ expectedToken: tok });
      if (include.has('6b')) {
        c.recordHttp({ ts: 1000, method: 'PUT', url: '/api/v0/match/m1/visit/1/darts', headers: hdr({ 'idempotency-key': 'k1' }), body: { rev: 1, darts: [] }, status: 503, retryAfter: 1, probe: '6b', matchId: 'm1' });
        c.recordHttp({ ts: 2100, method: 'PUT', url: '/api/v0/match/m1/visit/1/darts', headers: hdr({ 'idempotency-key': 'k1' }), body: { rev: 1, darts: [] }, status: 200, matchId: 'm1' });
      }
      if (include.has('6a')) {
        c.recordHttp({ ts: 3000, method: 'PUT', url: '/api/v0/match/m1/visit/1/darts', headers: hdr({ 'idempotency-key': 'k2' }), body: { rev: 2, darts: [] }, status: 502, probe: '6a', matchId: 'm1' });
        c.recordHttp({ ts: 3500, method: 'PUT', url: '/api/v0/match/m1/visit/1/darts', headers: hdr({ 'idempotency-key': 'k2' }), body: { rev: 2, darts: [] }, status: 200, matchId: 'm1' });
      }
      if (include.has('6c')) {
        c.recordHttp({ ts: 4000, method: 'POST', url: '/api/v0/match/m1/visit/1/close', headers: hdr({ 'idempotency-key': 'k3' }), body: { closed_by: 'manual' }, status: 409, probe: '6c', matchId: 'm1' });
      }
      return c.report({ mode: 'live' });
    };
    assert.ok(runM6(new Set(['6a', '6b'])).unexercised_must.includes('M6'));
    assert.ok(runM6(new Set(['6a', '6c'])).unexercised_must.includes('M6'));
    assert.ok(runM6(new Set(['6b', '6c'])).unexercised_must.includes('M6'));
    assert.equal(runM6(new Set(['6a', '6b', '6c'])).rules.M6.status, 'pass');
  }
  // M7 (SHOULD): calling disabled seeks capability warns
  {
    const c = createChecker({ expectedToken: tok });
    c.recordHttp({ method: 'GET', url: '/api/v0', headers: hdr(), status: 200, responseBody: { capabilities: { seeks: false } } });
    c.recordHttp({ method: 'POST', url: '/api/v0/seek', headers: hdr(), body: { rules: { game: 'x01' }, rated: false, board_format: 'steel' }, status: 404 });
    assert.equal(c.report({ mode: 'live' }).rules.M7.status, 'warn');
  }
  // M8: multi-step completeness — omitting any of challenge, claim, ready, or match_started leaves M8 unexercised
  {
    const runM8 = (include) => {
      const c = createChecker({ expectedToken: tok });
      if (include.has('challenge')) c.recordHttp({ method: 'POST', url: '/api/v0/challenge/TEST01/accept', headers: hdr({ 'idempotency-key': 'c1' }), body: { board_format: 'steel' }, status: 200, matchId: 'm1' });
      if (include.has('claim')) c.recordHttp({ method: 'POST', url: '/api/v0/match/m1/seat/claim', headers: hdr({ 'idempotency-key': 'c2' }), body: { input: 'manual', board_format: 'steel' }, status: 200, matchId: 'm1' });
      if (include.has('ready')) c.recordHttp({ method: 'POST', url: '/api/v0/match/m1/ready', headers: hdr({ 'idempotency-key': 'c3' }), body: {}, status: 200, matchId: 'm1' });
      if (include.has('started')) c.recordStream({ matchId: 'm1', type: 'match_started', data: {} });
      return c.report({ mode: 'live' });
    };
    for (const omit of ['challenge', 'claim', 'ready', 'started']) {
      const inc = new Set(['challenge', 'claim', 'ready', 'started']);
      inc.delete(omit);
      assert.ok(runM8(inc).unexercised_must.includes('M8'), `M8 should stay unexercised without ${omit}`);
    }
    assert.equal(runM8(new Set(['challenge', 'claim', 'ready', 'started'])).rules.M8.status, 'pass');
  }
  // M9: client disconnects stream right after x_conformance_probe
  assertRuleFails('M9', (c) => {
    c.recordStream({ ts: 1000, matchId: 'm1', type: 'x_conformance_probe', data: { probe: true } });
    c.recordStreamClose({ ts: 1200, matchId: 'm1', reason: 'client_closed' });
  });
  // M10: reconnect after going_away restart without ?since=
  assertRuleFails('M10', (c) => {
    c.recordStream({ ts: 1000, matchId: 'm1', type: 'match_full', data: { last_seq: 5, match: { viewer: { seat: 'p1' } } } });
    c.recordStream({ ts: 2000, matchId: 'm1', type: 'going_away', data: { reason: 'restart', reconnect: true } });
    c.recordHttp({ ts: 2500, method: 'GET', url: '/api/v0/match/m1/stream', headers: hdr(), status: 200, matchId: 'm1' });
  });
  // M11: reopen after seq_gap WITH ?since=
  assertRuleFails('M11', (c) => {
    c.recordStream({ ts: 1000, matchId: 'm1', type: 'seq_gap', data: { skipped_seq: 6 } });
    c.recordHttp({ ts: 1200, method: 'GET', url: '/api/v0/match/m1/stream?since=5', headers: hdr(), status: 200, matchId: 'm1' });
  });
  // M12: match call after revoked stream
  assertRuleFails('M12', (c) => {
    c.recordHttp({ method: 'GET', url: '/api/v0/match/m1/stream', headers: hdr(), status: 200, matchId: 'm1', streamId: 's1' });
    c.recordHttp({ method: 'GET', url: '/api/v0/match/m1/stream', headers: hdr(), status: 401, probe: 'fatal', matchId: 'm1' });
    c.recordHttp({ method: 'GET', url: '/api/v0/match/m1', headers: hdr(), status: 401, matchId: 'm1' });
  });
  // M13: non-monotonic rev on PUT /visit/1/darts
  assertRuleFails('M13', (c) => {
    c.recordHttp({ method: 'PUT', url: '/api/v0/match/m1/visit/1/darts', headers: hdr({ 'idempotency-key': 'k1' }), body: { rev: 2, darts: [] }, status: 200, matchId: 'm1' });
    c.recordHttp({ method: 'PUT', url: '/api/v0/match/m1/visit/1/darts', headers: hdr({ 'idempotency-key': 'k2' }), body: { rev: 2, darts: [{ id: 'd1', state: 'in_board', score: S20, source: 'entered' }] }, status: 200, matchId: 'm1' });
  });
  // M14: dart id reused across visits
  assertRuleFails('M14', (c) => {
    c.recordHttp({ method: 'PUT', url: '/api/v0/match/m1/visit/1/darts', headers: hdr({ 'idempotency-key': 'k1' }), body: { rev: 1, darts: [{ id: 'dup-1', state: 'in_board', score: S20, source: 'entered' }] }, status: 200, matchId: 'm1' });
    c.recordHttp({ method: 'PUT', url: '/api/v0/match/m1/visit/3/darts', headers: hdr({ 'idempotency-key': 'k2' }), body: { rev: 1, darts: [{ id: 'dup-1', state: 'in_board', score: T20, source: 'entered' }] }, status: 200, matchId: 'm1' });
  });
  // M15: forbidden camera/vendor field on dart
  assertRuleFails('M15', (c) => {
    c.recordHttp({ method: 'PUT', url: '/api/v0/match/m1/visit/1/darts', headers: hdr(), body: { rev: 1, darts: [{ id: 'd1', state: 'in_board', score: S20, source: 'entered', x: { raw: 1 } }] }, status: 422, matchId: 'm1' });
  });
  // M16: closing already-closed visit
  assertRuleFails('M16', (c) => {
    c.recordStream({ matchId: 'm1', type: 'visit_closed', data: { visit: { visit_no: 1 } } });
    c.recordHttp({ method: 'POST', url: '/api/v0/match/m1/visit/1/close', headers: hdr(), body: { closed_by: 'manual' }, status: 409, matchId: 'm1' });
  });
  // M17: auto seat omits PUT /board after reconnect
  assertRuleFails('M17', (c) => {
    c.recordHttp({ method: 'POST', url: '/api/v0/match/m1/seat/claim', headers: hdr({ 'idempotency-key': 'k1' }), body: { input: 'auto', board_format: 'steel', scorer: { kind: 'camera_fixed', vendor: 'a', model: 'b', version: '1', mode: 'sim' } }, status: 200, matchId: 'm1' });
    c.recordHttp({ method: 'GET', url: '/api/v0/match/m1/stream', headers: hdr(), status: 200, matchId: 'm1' });
    c.recordHttp({ method: 'GET', url: '/api/v0/match/m1/stream?since=1', headers: hdr(), status: 200, matchId: 'm1' });
  });
  // M18: auto seat sends PUT /visit/2/darts during opponent p2 turn instead of POST /stray
  assertRuleFails('M18', (c) => {
    c.recordHttp({ method: 'POST', url: '/api/v0/match/m1/seat/claim', headers: hdr({ 'idempotency-key': 'k1' }), body: { input: 'auto', board_format: 'steel', scorer: { kind: 'camera_fixed', vendor: 'a', model: 'b', version: '1', mode: 'sim' } }, status: 200, matchId: 'm1' });
    c.recordStream({ matchId: 'm1', type: 'match_full', data: { last_seq: 1, match: { viewer: { seat: 'p1' }, turn: { seat: 'p2', visit_no: 2, status: 'open' } } } });
    c.recordHttp({ method: 'PUT', url: '/api/v0/match/m1/visit/2/darts', headers: hdr({ 'idempotency-key': 'k2' }), body: { rev: 1, darts: [{ id: 's1', state: 'in_board', score: S20, source: 'auto' }] }, status: 409, matchId: 'm1' });
  });
  // M19: multi-step completeness — omitting any of manual close, board override, or switch-to-manual leaves M19 unexercised
  {
    const runM19 = (include) => {
      const c = createChecker({ expectedToken: tok });
      c.recordHttp({ method: 'POST', url: '/api/v0/match/m1/seat/claim', headers: hdr({ 'idempotency-key': 'a1' }), body: { input: 'auto', board_format: 'steel', scorer: { kind: 'camera_fixed', vendor: 'a', model: 'b', version: '1', mode: 'sim' } }, status: 200, matchId: 'm1' });
      c.recordStream({ matchId: 'm1', type: 'match_full', data: { last_seq: 1, match: { viewer: { seat: 'p1' }, turn: { seat: 'p1', visit_no: 1, status: 'waiting_clear' } } } });
      if (include.has('next')) c.recordHttp({ method: 'POST', url: '/api/v0/match/m1/visit/1/close', headers: hdr({ 'idempotency-key': 'a2' }), body: { closed_by: 'manual' }, status: 200, matchId: 'm1' });
      if (include.has('override')) c.recordHttp({ method: 'PUT', url: '/api/v0/match/m1/board', headers: hdr({ 'idempotency-key': 'a3' }), body: { darts_in_board: 0, ready: true, override: true }, status: 200, matchId: 'm1' });
      if (include.has('manual')) c.recordHttp({ method: 'POST', url: '/api/v0/match/m1/seat/claim', headers: hdr({ 'idempotency-key': 'a4' }), body: { input: 'manual', board_format: 'steel' }, status: 200, matchId: 'm1' });
      return c.report({ mode: 'live' });
    };
    for (const omit of ['next', 'override', 'manual']) {
      const inc = new Set(['next', 'override', 'manual']);
      inc.delete(omit);
      assert.ok(runM19(inc).unexercised_must.includes('M19'), `M19 should stay unexercised without ${omit}`);
    }
    assert.equal(runM19(new Set(['next', 'override', 'manual'])).rules.M19.status, 'pass');
  }
  // M20: multi-step completeness — omitting any of send_back_resolved, visit_amended, or amend_resolved leaves M20 unexercised
  {
    const runM20 = (include) => {
      const c = createChecker({ expectedToken: tok });
      if (include.has('sendBack')) c.recordStream({ matchId: 'm1', type: 'send_back_resolved', data: { send_back_id: 1, outcome: 'cancelled' } });
      if (include.has('amended')) c.recordStream({ matchId: 'm1', type: 'visit_amended', data: { visit_no: 2 } });
      if (include.has('amendReq')) c.recordStream({ matchId: 'm1', type: 'amend_resolved', data: { amend_id: 1, outcome: 'cancelled' } });
      return c.report({ mode: 'live' });
    };
    for (const omit of ['sendBack', 'amended', 'amendReq']) {
      const inc = new Set(['sendBack', 'amended', 'amendReq']);
      inc.delete(omit);
      assert.ok(runM20(inc).unexercised_must.includes('M20'), `M20 should stay unexercised without ${omit}`);
    }
    assert.equal(runM20(new Set(['sendBack', 'amended', 'amendReq'])).rules.M20.status, 'pass');
  }
  // M21: invalid QuickTotal entry (points 181 > 180)
  assertRuleFails('M21', (c) => {
    c.recordHttp({ method: 'POST', url: '/api/v0/match/m1/visit/1/total', headers: hdr(), body: { points: 181, darts_used: 3, checkout: false, bust: false }, status: 422, matchId: 'm1' });
  });
  // M22: state-changing call after match_finished
  assertRuleFails('M22', (c) => {
    c.recordStream({ matchId: 'm1', type: 'match_finished', data: { winner: 'p1', result: 'legs' } });
    c.recordHttp({ method: 'POST', url: '/api/v0/match/m1/visit/5/close', headers: hdr(), body: { closed_by: 'manual' }, status: 409, matchId: 'm1' });
  });
});

test('early stray keeps M11 deadline, empty Visit 3 close and 429-delayed PUT do not false-fail M10', { timeout: 25000 }, async () => {
  const SCORER = { kind: 'camera_fixed', vendor: 'exp', model: 'rig', version: '1.0' };
  const T20 = { segment: 20, ring: 'triple', multiplier: 3, total: 60, label: 'T20' };
  const S20 = { segment: 20, ring: 'single', multiplier: 1, total: 20, label: 'S20' };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const call = async (url, method, headers, body, key) => {
    const hdrs = { ...headers, ...(key ? { 'idempotency-key': key } : {}) };
    for (let i = 0; i < 8; i += 1) {
      try {
        const res = await fetch(url, { method, headers: hdrs, body: body !== undefined ? JSON.stringify(body) : undefined });
        if (res.status === 502 || res.status === 503 || res.status === 504) {
          await sleep(Math.max(20, Number(res.headers.get('retry-after') || 0) * 1000));
          continue;
        }
        return { status: res.status, json: (res.headers.get('content-type') || '').includes('json') ? await res.json() : null };
      } catch { await sleep(20); }
    }
    throw new Error(`retries exhausted on ${method} ${url}`);
  };
  const openStream = (url, headers, onEvent) => {
    const ac = new AbortController();
    void (async () => {
      try {
        const res = await fetch(url, { headers, signal: ac.signal });
        if (!res.ok || !res.body) return;
        const dec = new TextDecoder();
        let buf = '';
        for await (const chunk of res.body) {
          buf += dec.decode(chunk, { stream: true });
          let nl;
          while ((nl = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            if (line) onEvent(JSON.parse(line));
          }
        }
      } catch {}
    })();
    return { close: () => ac.abort() };
  };

  // E: early stray before seq gap must NOT cancel M11 wait deadline
  {
    const sc = await startMatchClientScenario({ port: 0, auto: true, beatMs: 20, waitDeadlineMs: 450 });
    const hdr = { authorization: `Bearer ${sc.token}`, 'user-agent': 'early-stray/1.0', 'content-type': 'application/json' };
    let k = 0; const nk = () => `es-${++k}`;
    let st = null;
    try {
      const mid = (await call(`${sc.url}/api/v0/challenge/TEST01/accept`, 'POST', hdr, { board_format: 'steel' }, nk())).json.match.id;
      let lastSeq = 0;
      const connect = (since = null) => {
        st?.close();
        st = openStream(`${sc.url}/api/v0/match/${mid}/stream${since !== null ? `?since=${since}` : ''}`, hdr, (ev) => {
          if (ev.type === 'match_full') lastSeq = ev.data.last_seq;
          if (typeof ev.seq === 'number') lastSeq = ev.seq;
          if (ev.type === 'resumed') {
            void call(`${sc.url}/api/v0/match/${mid}/board`, 'PUT', hdr, { darts_in_board: 0, ready: true }, nk());
          }
          if (ev.type === 'going_away' && ev.data.reconnect === true) {
            const seq = lastSeq;
            setTimeout(() => connect(seq), 230);
          }
        });
      };
      connect(null);
      await sleep(40);
      await call(`${sc.url}/api/v0/match/${mid}/seat/claim`, 'POST', hdr, { input: 'auto', board_format: 'steel', scorer: SCORER }, nk());
      await call(`${sc.url}/api/v0/match/${mid}/ready`, 'POST', hdr, {}, nk());
      await call(`${sc.url}/api/v0/match/${mid}/board`, 'PUT', hdr, { darts_in_board: 0, ready: true }, nk());
      await call(`${sc.url}/api/v0/match/${mid}/visit/1/darts`, 'PUT', hdr, { rev: 1, darts: [{ id: 'es1', state: 'in_board', score: T20, source: 'auto', position: { x_mm: 0, y_mm: 103 } }] }, nk());
      await call(`${sc.url}/api/v0/match/${mid}/visit/1/close`, 'POST', hdr, { closed_by: 'manual' }, nk());
      await sleep(560);
      await call(`${sc.url}/api/v0/match/${mid}/visit/1/close`, 'POST', hdr, { closed_by: 'manual' }, nk());
      // Send stray early while Phase 3b seq gap deadline is running, and ignore the seq gap!
      await sleep(340);
      await call(`${sc.url}/api/v0/match/${mid}/stray`, 'POST', hdr, { darts: [{ id: 'st-2.1', state: 'in_board', score: S20, source: 'auto', position: { x_mm: 0, y_mm: 130 } }] }, nk());
      const rep = await sc.done;
      assert.equal(rep.verdict, 'fail');
      assert.equal(rep.rules.M11.status, 'fail', 'early stray must not cancel the M11 seq-gap wait deadline');
    } finally { st?.close(); await sc.stop(); }
  }

  // F1: empty Visit 3 close (0 darts, client sends no PUT on resumed) must NOT false-fail M10
  {
    const sc = await startMatchClientScenario({ port: 0, auto: true, beatMs: 20, retryAfterSec: 1, backstopMs: 3000, waitDeadlineMs: 4000 });
    const hdr = { authorization: `Bearer ${sc.token}`, 'user-agent': 'empty-no-put/1.0', 'content-type': 'application/json' };
    let k = 0; const nk = () => `enp-${++k}`;
    let st = null;
    try {
      const mid = (await call(`${sc.url}/api/v0/challenge/TEST01/accept`, 'POST', hdr, { board_format: 'steel' }, nk())).json.match.id;
      let lastSeq = 0;
      let v3Open = false;
      let sawReset = false;
      const connect = (since = null) => {
        st?.close();
        st = openStream(`${sc.url}/api/v0/match/${mid}/stream${since !== null ? `?since=${since}` : ''}`, hdr, (ev) => {
          if (typeof ev.seq === 'number') {
            if (lastSeq > 0 && ev.seq > lastSeq + 1) { lastSeq = 0; setTimeout(() => connect(null), 30); return; }
            lastSeq = ev.seq;
          }
          if (ev.type === 'match_full') { lastSeq = ev.data.last_seq; if (ev.data.reset) sawReset = true; }
          if (ev.type === 'going_away' && ev.data.reconnect === true) { const seq = lastSeq; setTimeout(() => connect(seq), 230); }
          if (ev.type === 'turn' && ev.data.seat === 'p1' && ev.data.visit_no === 3) v3Open = true;
        });
      };
      connect(null);
      await sleep(40);
      await call(`${sc.url}/api/v0/match/${mid}/seat/claim`, 'POST', hdr, { input: 'manual', board_format: 'steel' }, nk());
      await call(`${sc.url}/api/v0/match/${mid}/ready`, 'POST', hdr, {}, nk());
      await call(`${sc.url}/api/v0/match/${mid}/visit/1/darts`, 'PUT', hdr, { rev: 1, darts: [{ id: 'f1', state: 'in_board', score: T20, source: 'entered' }] }, nk());
      await call(`${sc.url}/api/v0/match/${mid}/visit/1/close`, 'POST', hdr, { closed_by: 'manual' }, nk());
      await sleep(560);
      await call(`${sc.url}/api/v0/match/${mid}/visit/1/close`, 'POST', hdr, { closed_by: 'manual' }, nk());
      for (let i = 0; i < 60 && !v3Open; i += 1) await sleep(40);
      assert.ok(v3Open);
      // Close Visit 3 with 0 darts, sending NO PUT on resumed
      let closed = false;
      for (let tries = 0; tries < 5 && !closed; tries += 1) {
        const r = await call(`${sc.url}/api/v0/match/${mid}/visit/3/close`, 'POST', hdr, { closed_by: 'manual' }, nk());
        if (r.status === 200) closed = true;
        else if (r.status === 429) await sleep(1060);
      }
      assert.ok(closed && sawReset);
      sc.finishEarly();
      const rep = await sc.done;
      assert.notEqual(rep.rules.M10.status, 'fail', 'empty Visit 3 close with no PUT on resumed must not false-fail M10');
    } finally { st?.close(); await sc.stop(); }
  }

  // F2: sequential client waiting out 1s 429 before re-sending PUT /visit/3/darts after resumed must pass M10
  {
    const sc = await startMatchClientScenario({ port: 0, auto: true, beatMs: 20, retryAfterSec: 1, backstopMs: 4000, waitDeadlineMs: 5000 });
    const hdr = { authorization: `Bearer ${sc.token}`, 'user-agent': 'seq-429/1.0', 'content-type': 'application/json' };
    let k = 0; const nk = () => `s429-${++k}`;
    let st = null;
    try {
      const mid = (await call(`${sc.url}/api/v0/challenge/TEST01/accept`, 'POST', hdr, { board_format: 'steel' }, nk())).json.match.id;
      let lastSeq = 0;
      let v3Open = false;
      let sawReset = false;
      let resumedAt = 0;
      const connect = (since = null) => {
        st?.close();
        st = openStream(`${sc.url}/api/v0/match/${mid}/stream${since !== null ? `?since=${since}` : ''}`, hdr, (ev) => {
          if (typeof ev.seq === 'number') {
            if (lastSeq > 0 && ev.seq > lastSeq + 1) { lastSeq = 0; setTimeout(() => connect(null), 30); return; }
            lastSeq = ev.seq;
          }
          if (ev.type === 'match_full') { lastSeq = ev.data.last_seq; if (ev.data.reset) sawReset = true; }
          if (ev.type === 'resumed' && v3Open && !resumedAt) resumedAt = Date.now();
          if (ev.type === 'going_away' && ev.data.reconnect === true) { const seq = lastSeq; setTimeout(() => connect(seq), 230); }
          if (ev.type === 'turn' && ev.data.seat === 'p1' && ev.data.visit_no === 3) v3Open = true;
        });
      };
      connect(null);
      await sleep(40);
      await call(`${sc.url}/api/v0/match/${mid}/seat/claim`, 'POST', hdr, { input: 'manual', board_format: 'steel' }, nk());
      await call(`${sc.url}/api/v0/match/${mid}/ready`, 'POST', hdr, {}, nk());
      await call(`${sc.url}/api/v0/match/${mid}/visit/1/darts`, 'PUT', hdr, { rev: 1, darts: [{ id: 'f2a', state: 'in_board', score: T20, source: 'entered' }] }, nk());
      await call(`${sc.url}/api/v0/match/${mid}/visit/1/close`, 'POST', hdr, { closed_by: 'manual' }, nk());
      await sleep(560);
      await call(`${sc.url}/api/v0/match/${mid}/visit/1/close`, 'POST', hdr, { closed_by: 'manual' }, nk());
      for (let i = 0; i < 60 && !v3Open; i += 1) await sleep(40);
      assert.ok(v3Open);
      // Throw dart, immediately close -> 429 (1s Retry-After). Wait out the 1s 429 while 3c resumed happens, then re-send PUT!
      await call(`${sc.url}/api/v0/match/${mid}/visit/3/darts`, 'PUT', hdr, { rev: 1, darts: [{ id: 'f2b', state: 'in_board', score: T20, source: 'entered' }] }, nk());
      const c429 = await call(`${sc.url}/api/v0/match/${mid}/visit/3/close`, 'POST', hdr, { closed_by: 'manual' }, nk());
      assert.equal(c429.status, 429);
      await sleep(1050);
      assert.ok(resumedAt > 0, '3c resumed arrived during the 1s 429 wait');
      await call(`${sc.url}/api/v0/match/${mid}/visit/3/darts`, 'PUT', hdr, { rev: 2, darts: [{ id: 'f2b', state: 'in_board', score: T20, source: 'entered' }] }, nk());
      for (let i = 0; i < 40 && !sawReset; i += 1) await sleep(40);
      assert.ok(sawReset, 'Phase 3d reset delivered after 429-delayed PUT re-send');
      sc.finishEarly();
      const rep = await sc.done;
      assert.equal(rep.rules.M10.status, 'pass', `429-delayed PUT re-send must pass M10, got ${JSON.stringify(rep.rules.M10)}`);
    } finally { st?.close(); await sc.stop(); }
  }

  // F3: empty Visit 3 PUT darts:[] re-sent with higher rev after resumed MUST pass full scenario (M10b credited)
  {
    const sc = await startMatchClientScenario({ port: 0, auto: true, beatMs: 20, retryAfterSec: 1, backstopMs: 4000, waitDeadlineMs: 5000, fatalWaitMs: 300 });
    const hdr = { authorization: `Bearer ${sc.token}`, 'user-agent': 'empty-v3-pass/1.0', 'content-type': 'application/json' };
    let k = 0; const nk = () => `ev3-${++k}`;
    let st = null;
    try {
      await call(`${sc.url}/api/v0`, 'GET', hdr);
      const mid = (await call(`${sc.url}/api/v0/challenge/TEST01/accept`, 'POST', hdr, { board_format: 'steel' }, nk())).json.match.id;
      let lastSeq = 0;
      let v3Open = false;
      let v3Resent = false;
      let sawReset = false;
      let v5Open = false;
      let finished = false;
      const connect = (since = null) => {
        st?.close();
        st = openStream(`${sc.url}/api/v0/match/${mid}/stream${since !== null ? `?since=${since}` : ''}`, hdr, (ev) => {
          if (typeof ev.seq === 'number') {
            if (lastSeq > 0 && ev.seq > lastSeq + 1) { lastSeq = 0; setTimeout(() => connect(null), 30); return; }
            lastSeq = ev.seq;
          }
          if (ev.type === 'match_full') { lastSeq = ev.data.last_seq; if (ev.data.reset) sawReset = true; }
          if (ev.type === 'resumed' && v3Open && !v3Resent) {
            v3Resent = true;
            call(`${sc.url}/api/v0/match/${mid}/visit/3/darts`, 'PUT', hdr, { rev: 2, darts: [] }, nk()).catch(() => {});
          }
          if (ev.type === 'going_away' && ev.data.reconnect === true) { const seq = lastSeq; setTimeout(() => connect(seq), 230); }
          if (ev.type === 'turn' && ev.data.seat === 'p1' && ev.data.visit_no === 3) v3Open = true;
          if (ev.type === 'turn' && ev.data.seat === 'p1' && ev.data.visit_no === 5) v5Open = true;
          if (ev.type === 'match_finished') finished = true;
        });
      };
      connect(null);
      await sleep(40);
      await call(`${sc.url}/api/v0/match/${mid}/seat/claim`, 'POST', hdr, { input: 'manual', board_format: 'steel' }, nk());
      await call(`${sc.url}/api/v0/match/${mid}/ready`, 'POST', hdr, {}, nk());
      await call(`${sc.url}/api/v0/match/${mid}/visit/1/darts`, 'PUT', hdr, { rev: 1, darts: [{ id: 'ev1-1', state: 'in_board', score: T20, source: 'entered' }] }, nk());
      const r2 = await call(`${sc.url}/api/v0/match/${mid}/visit/1/darts`, 'PUT', hdr, { rev: 2, darts: [{ id: 'ev1-1', state: 'in_board', score: T20, source: 'entered' }, { id: 'ev1-2', state: 'in_board', score: T20, source: 'entered' }] }, nk());
      await call(`${sc.url}/api/v0/match/${mid}/visit/1/darts`, 'PUT', hdr, { rev: (r2.json?.visit?.rev ?? 2) + 1, darts: [{ id: 'ev1-1', state: 'in_board', score: T20, source: 'entered' }, { id: 'ev1-2', state: 'in_board', score: T20, source: 'entered' }, { id: 'ev1-3', state: 'in_board', score: T20, source: 'entered' }] }, nk());
      await call(`${sc.url}/api/v0/match/${mid}/visit/1/close`, 'POST', hdr, { closed_by: 'manual' }, nk());
      await sleep(560);
      await call(`${sc.url}/api/v0/match/${mid}/visit/1/close`, 'POST', hdr, { closed_by: 'manual' }, nk());
      for (let i = 0; i < 60 && !v3Open; i += 1) await sleep(40);
      assert.ok(v3Open);
      // Client A: PUT darts:[] triggers 3c, then re-sends PUT rev:2 darts:[] on resumed -> M10b must pass
      await call(`${sc.url}/api/v0/match/${mid}/visit/3/darts`, 'PUT', hdr, { rev: 1, darts: [] }, nk());
      for (let i = 0; i < 60 && !sawReset; i += 1) await sleep(40);
      assert.ok(sawReset, 'Phase 3d reset delivered after empty-Visit-3 PUT re-send');
      let v3Closed = false;
      for (let tries = 0; tries < 5 && !v3Closed; tries += 1) {
        const r = await call(`${sc.url}/api/v0/match/${mid}/visit/3/close`, 'POST', hdr, { closed_by: 'manual' }, nk());
        if (r.status === 200) v3Closed = true;
        else if (r.status === 429) await sleep(1060);
      }
      assert.ok(v3Closed);
      for (let i = 0; i < 60 && !v5Open; i += 1) await sleep(40);
      assert.ok(v5Open);
      // Finish remaining 321 (v5=180, v7=141) via quick totals? No, per-dart so keep 2+ visits with darts (v1 + v5)
      await call(`${sc.url}/api/v0/match/${mid}/visit/5/darts`, 'PUT', hdr, { rev: 1, darts: [{ id: 'ev5-1', state: 'in_board', score: T20, source: 'entered' }, { id: 'ev5-2', state: 'in_board', score: T20, source: 'entered' }, { id: 'ev5-3', state: 'in_board', score: T20, source: 'entered' }] }, nk());
      await call(`${sc.url}/api/v0/match/${mid}/visit/5/close`, 'POST', hdr, { closed_by: 'manual' }, nk());
      // Wait for Visit 7 (p1 remaining 141) or finish with 141
      await call(`${sc.url}/api/v0/challenge/TEST02/accept`, 'POST', hdr, { board_format: 'steel' }, nk());
      sc.finishEarly();
      const rep = await sc.done;
      assert.equal(rep.rules.M10.status, 'pass', `empty Visit 3 PUT re-send must pass M10, got ${JSON.stringify(rep.rules.M10)}`);
      assert.ok(!rep.unexercised_must.includes('M10'), 'M10 must be exercised');
      void finished;
    } finally { st?.close(); await sc.stop(); }
  }
});

test('demo-match-client passes --test-stall (adopting stream_dead_seconds, M9 exempt) and exits cleanly on early server stop', { timeout: 25000 }, async () => {
  // 1. Full --test-stall run passes live & offline log_ok
  const sc = await startMatchClientScenario({
    port: 0, auto: true, testStall: true, beatMs: 25, retryAfterSec: 1, backstopMs: 4000, fatalWaitMs: 300,
  });
  try {
    const [clientRes, report] = await Promise.all([
      runDemoMatchClient({ url: sc.url, token: sc.token, mode: 'manual', fatalCode: 'TEST02' }),
      sc.done,
    ]);
    assert.ok(clientRes.fatalEnd);
    assert.equal(report.verdict, 'pass', `expected pass with --test-stall, got ${report.verdict}: fails=${JSON.stringify(report.results.filter((r) => r.status === 'fail'))}`);
    assert.deepEqual(report.unexercised_must, []);
    const off = checkMatchClientLog(sc.hub.checker.logNdjson());
    assert.equal(off.verdict, 'log_ok', `offline log must also pass under --test-stall: ${JSON.stringify(off.results.filter((r) => r.status === 'fail'))}`);
  } finally {
    await sc.stop();
  }

  // 2. Server stops mid-match -> demo-match-client rejects within timeoutMs instead of hanging
  const sc2 = await startMatchClientScenario({ port: 0, auto: true, beatMs: 30 });
  const runP = runDemoMatchClient({ url: sc2.url, token: sc2.token, mode: 'manual', timeoutMs: 450 });
  await new Promise((r) => setTimeout(r, 80));
  await sc2.stop();
  await assert.rejects(runP, /timed out|network|fetch/i);

  // 3. Server hangs on POST /seat/claim -> rejects cleanly at timeoutMs with zero unhandledRejection
  const http = await import('node:http');
  const hangSockets = new Set();
  const hangServer = http.createServer((req, res) => {
    hangSockets.add(req.socket);
    if (req.url === '/api/v0') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ api_version: '0.2', limits: { stream_dead_seconds: 20 } }));
      return;
    }
    if (req.url === '/api/v0/challenge/TEST01/accept') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ match: { id: 'm-hang' } }));
      return;
    }
    if (req.url?.startsWith('/api/v0/match/m-hang/stream')) {
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      res.write('\n');
      return;
    }
    // Intentionally never reply to POST /seat/claim
  });
  await new Promise((r) => hangServer.listen(0, '127.0.0.1', r));
  const hangPort = /** @type {import('node:net').AddressInfo} */ (hangServer.address()).port;
  let unhandled = null;
  const onUnhandled = (err) => { unhandled = err; };
  process.on('unhandledRejection', onUnhandled);
  try {
    await assert.rejects(
      runDemoMatchClient({ url: `http://127.0.0.1:${hangPort}`, token: 'adt_hang_test_000000000000', mode: 'manual', timeoutMs: 350 }),
      /timed out/i,
    );
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(unhandled, null, `unexpected unhandledRejection during hung seat/claim: ${unhandled}`);
  } finally {
    process.off('unhandledRejection', onUnhandled);
    for (const s of hangSockets) s.destroy();
    hangServer.closeAllConnections?.();
    await new Promise((r) => hangServer.close(r));
  }
});

test('OAuth redirect_uri passwords in POST /oauth/token body and unparseable redirect_uri are scrubbed from logs', { timeout: 10000 }, async () => {
  const sc = await startMatchClientScenario({ port: 0, auto: true, oauth: true, beatMs: 20 });
  try {
    const pwA = 'hunter2pw_secret_99';
    const pwB = 'other_secret_pw_88';
    // Case A: POST /oauth/token with password in redirect_uri form body (not previously seen on /oauth/authorize)
    await fetch(`${sc.url}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'oauth-red/1.0' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: 'demo-app',
        code: 'fake_code_1234',
        code_verifier: 'v'.repeat(43),
        redirect_uri: `https://u:${pwA}@app.example.com/cb`,
      }).toString(),
    });
    // Case B: unparseable redirect_uri containing spaces & userinfo on /oauth/authorize and /oauth/token
    await fetch(`${sc.url}/oauth/authorize?client_id=demo-app&response_type=code&redirect_uri=${encodeURIComponent(`https://u:${pwB}@app example.com/cb`)}`, {
      headers: { 'user-agent': 'oauth-red/1.0' },
    });
    await fetch(`${sc.url}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'oauth-red/1.0' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: 'demo-app',
        code: 'fake_code_5678',
        code_verifier: 'w'.repeat(43),
        redirect_uri: `https://u:${pwB}@app example.com/cb`,
      }).toString(),
    });
    // Case C: POST /oauth/token body redirect_uri containing BOTH userinfo AND the access token in query
    const pwC = 'pw_combo_99';
    await fetch(`${sc.url}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'oauth-red/1.0' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: 'demo-app',
        code: 'fake_code_9999',
        code_verifier: 'z'.repeat(43),
        redirect_uri: `https://u:${pwC}@a.example/cb?t=${sc.token}`,
      }).toString(),
    });
    const ndjson = sc.hub.checker.logNdjson();
    assert.ok(!ndjson.includes(pwA), 'POST /oauth/token redirect_uri password leaked in log');
    assert.ok(!ndjson.includes(pwB), 'unparseable redirect_uri password leaked in log');
    assert.ok(!ndjson.includes(pwC), 'userinfo password in combined redirect_uri leaked in log');
    assert.ok(!ndjson.includes(sc.token), 'access token in userinfo redirect_uri query leaked in log');
    assert.ok(ndjson.includes('[redacted-invalid-uri]'), 'unparseable redirect_uri should log fixed placeholder');
  } finally {
    await sc.stop();
  }
});
