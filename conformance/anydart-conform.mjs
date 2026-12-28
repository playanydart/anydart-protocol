#!/usr/bin/env node
// The AnyDart Protocol test kit: checks a scorer or a host against spec/scorer-protocol-v0.md (requirements in
// lib/rules.mjs) and writes a report. The usage text is USAGE below.
//
//   node anydart-conform.mjs scorer ws://<device>:8777/anydart [--throw] [--out report.json] [--log session.anydart.jsonl]
//        the kit is the host: it connects to the scorer and drives it (handshake, status, ping, add/edit/reject,
//        takeout, previous-cycle edits, unknown commands, reconnect). --throw adds a guided session with real darts.
//   node anydart-conform.mjs scorer --listen 9780 [--throw] ...
//        the remote binding: the scorer dials out to ws://<this computer>:9780/anydart (as it will to a hub that accepts dial-in).
//   node anydart-conform.mjs log session.anydart.jsonl [--out report.json]
//        check a recorded session (every message, both directions) without the device.
//   node anydart-conform.mjs host --port 8777 [--auto]
//        the kit is a scorer: a host connects to ws://<this computer>:8777/anydart; the kit plays a scripted scenario
//        (darts, corrections, a bounce-out, a 4th dart, a stuck scorer) and asks you what the host showed.
//
//   node anydart-conform.mjs demo-scorer [--port 8777]
//        a reference scorer to try the kit against (the kit's own scorer, scoring add_dart positions).
//
// Exit code: 0 when no MUST rule failed, 1 otherwise.
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline/promises';
import WebSocket, { WebSocketServer } from 'ws';
import { Checker, scoreOn } from './lib/check.mjs';
import { HOST_SCENARIO as HOST_SCENARIO_DATA } from './lib/host-scenario.mjs';
import { checkLog as checkMatchClientLog } from './lib/match-client/checker.mjs';
import { FATAL_CODE_FOR_MODE, printMatchClientReport, startMatchClientScenario } from './lib/match-client/scenarios.mjs';
import { BEHAVIOUR, LEVELS, MESSAGES, QUALITIES, SPEC_VERSION } from './lib/rules.mjs';

export const KIT_VERSION = '0.4.0';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- a connection the kit holds -------------------------------------------------------------------------------------

class Link {
  constructor(ws, checker, log) {
    Object.assign(this, { ws, checker, log, seq: 0, waiters: [], inbox: [] });
    ws.on('message', (buf) => {
      const raw = buf.toString();
      const m = checker.receive(raw);
      log.push(raw);
      if (!m) return;
      this.inbox.push(m);
      for (const w of [...this.waiters]) if (w.pred(m)) { this.waiters.splice(this.waiters.indexOf(w), 1); clearTimeout(w.timer); w.resolve(m); }
    });
    this.closed = new Promise((r) => ws.on('close', r));
  }

  send(type, data = {}, inReplyTo = null) {
    this.seq += 1;
    const m = { type, v: 2, ts: new Date().toISOString(), seq: this.seq, id: randomUUID(), in_reply_to: inReplyTo, data };
    this.checker.sent(m);
    this.log.push(JSON.stringify(m));
    this.ws.send(JSON.stringify(m));
    return m;
  }

  /** The next message (already received since `from`, or yet to come) matching pred, or null after ms. */
  waitFor(pred, ms = 2500, from = this.inbox.length) {
    const had = this.inbox.slice(from).find(pred);
    if (had) return Promise.resolve(had);
    return new Promise((resolve) => {
      const w = { pred, resolve, timer: setTimeout(() => { this.waiters.splice(this.waiters.indexOf(w), 1); resolve(null); }, ms) };
      this.waiters.push(w);
    });
  }

  async request(type, data = {}, ms = 2500) {
    const m = this.send(type, data);
    const r = await this.waitFor((x) => x.in_reply_to === m.id, ms, this.inbox.length);
    this.checker.overdue();
    return r;
  }
}

function connect(url, checker, log) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const link = new Link(ws, checker, log);
    ws.once('open', () => resolve(link));
    ws.once('error', reject);
  });
}

function accept(port, checker, log, quiet) {
  return new Promise((resolve) => {
    const wss = new WebSocketServer({ host: '0.0.0.0', port, path: '/anydart' });
    if (!quiet) console.log(`waiting for the scorer to connect to ws://<this computer>:${port}/anydart ...`);
    wss.once('connection', (ws, req) => { resolve({ link: new Link(ws, checker, log), wss, remoteAddr: req.socket.remoteAddress }); });
  });
}

// ---- testing a scorer ---------------------------------------------------------------------------------------------

export async function testScorer({ url = null, listen = null, throws = false, ask = null, say = console.log, replyMs = 2000 } = {}) {
  const checker = new Checker({ subject: 'scorer', remote: !!listen, replyMs });
  const log = [];
  const steps = [];
  const step = (id, ok, text) => { steps.push({ id, ok, text }); say(`  ${ok === null ? 'skip' : ok ? 'ok  ' : 'FAIL'}  ${text}`); return ok; };
  let server = null;
  const open = async () => {
    if (!listen) return connect(url, checker, log);
    const r = await accept(listen, checker, log, !say.quiet);
    server = r.wss;
    return r.link;
  };

  say(`AnyDart test kit ${KIT_VERSION} (spec ${SPEC_VERSION}): scorer at ${url ?? `listen :${listen}`}`);
  let link = await open();
  const hello = await link.waitFor((m) => m.type === 'hello', 5000, 0);
  if (!step('hello', !!hello, hello ? `hello from ${hello.data?.scorer?.vendor} ${hello.data?.scorer?.model} ${hello.data?.scorer?.version}` : 'no hello within 5 s')) {
    checker.note('B1', 'MUST', false, 'no hello within 5 s');
    return finish();
  }
  const caps = hello.data?.capabilities ?? {};
  const supported = Object.keys(hello.data?.profiles ?? {});
  const wanted = supported.filter((p) => ['evidence', 'health', 'analytics', 'views'].includes(p));
  const hs = { role: 'host', client_version: `anydart-conform/${KIT_VERSION}`, accept_protocol_versions: [2], use_profiles: wanted, use_extensions: [] };

  // handshake, status, ping
  let ack = await link.request('handshake', hs);
  step('handshake', ack?.type === 'handshake_ack' && ack.data?.accepted === true, `handshake accepted (profiles on: ${Object.keys(ack?.data?.profiles ?? {}).join(', ') || 'none'})`);
  await sleep(300);
  let st = await link.request('get_status');
  step('get_status', st?.type === 'status', `status: ${st?.data?.state}${st?.data?.not_ready_reason ? ` (${st.data.not_ready_reason})` : ''}, cycle with ${st?.data?.cycle?.darts?.length ?? '?'} darts`);
  const pong = await link.request('ping', { nonce: 'n-42' });
  step('ping', pong?.type === 'pong' && pong.data?.echo === 'n-42', `pong echoes the nonce${pong?.data?.echo === 'n-42' ? '' : ` (got ${JSON.stringify(pong?.data?.echo)})`}`);

  // unknown and unsupported commands
  const unk = await link.request('conformance_unknown_command', {});
  checker.note('B5', 'MUST', unk?.type === 'error' && unk.data?.code === 'unknown_command', `an unknown command got ${unk?.type} ${unk?.data?.code ?? ''}`);
  const alive = await link.request('ping', {});
  checker.note('B5', 'MUST', alive?.type === 'pong', 'no pong after the unknown command');
  step('B5', unk?.data?.code === 'unknown_command' && !!alive, `unknown command -> error ${unk?.data?.code ?? '(none)'}, still connected`);
  for (const [cmd, cap, data] of [['edit_dart', 'edit_dart', { dart_id: 'x', set: { missed: true } }], ['reject_dart', 'reject_dart', { dart_id: 'x' }],
    ['add_dart', 'add_dart', { missed: true }], ['takeout', 'takeout', {}], ['simulate_throw', 'simulate', {}]]) {
    if (caps[cap]) continue;
    const r = await link.request(cmd, data);
    checker.note('B6', 'MUST', r?.type === 'error' && r.data?.code === 'not_supported', `${cmd} (capability ${cap} false) got ${r?.type} ${r?.data?.code ?? ''}`);
    step('B6', r?.data?.code === 'not_supported', `${cmd} without capability -> error ${r?.data?.code ?? '(none)'}`);
  }
  const hints = await link.request('set_hints', { expect_darts: 3 });
  step('set_hints', ['ack', 'error'].includes(hints?.type), `set_hints -> ${hints?.type}`);

  // the bookkeeping core: add, edit, reject, takeout, previous cycle (no darts needed)
  st = await link.request('get_status');
  const notReady = st?.data?.state === 'not_ready';
  if (notReady) step('ready', null, `the scorer is not ready (${st.data.not_ready_reason}): skipping the dart steps; fix and run again`);
  if (!notReady && caps.takeout && (st?.data?.cycle?.darts?.length ?? 0) > 0) { await link.request('takeout'); await sleep(300); }
  let firstCycle = null;
  if (!notReady && caps.add_dart) {
    const added = [];
    for (const data of [{ score: { segment: 20, ring: 'triple' } }, { missed: true, segment: 5 }, ...(caps.positions ? [{ position: { x_mm: 0.0, y_mm: 103.0 } }] : [{ score: { segment: 1, ring: 'outer_single' } }])]) {
      const from = link.inbox.length;
      const r = await link.request('add_dart', data);
      const d = await link.waitFor((m) => m.type === 'dart', 2500, from);
      const ok = r?.type === 'ack' && d?.data?.source === 'entered';
      checker.note('B14', 'MUST', ok, `add_dart ${JSON.stringify(data)} -> ${r?.type}${d ? `, dart ${d.data?.score?.label} source ${d.data?.source}` : ', no dart event'}`);
      step('B14', ok, `add_dart ${JSON.stringify(data)} -> ${d?.data?.score?.label ?? 'no dart'} (${d?.data?.source ?? '-'})`);
      if (d) added.push(d.data);
    }
    const want = ['T20', 'M5', caps.positions ? 'T20' : 'S1'];
    step('B14', added.map((d) => d.score?.label).join(' ') === want.join(' '), `added darts scored ${added.map((d) => d.score?.label).join(' ')} (expected ${want.join(' ')})`);
    firstCycle = added[0]?.cycle_id ?? null;
    st = await link.request('get_status');
    const ids = (st?.data?.cycle?.darts ?? []).map((d) => d.id);
    step('B11', added.every((d) => ids.includes(d.id)), `status lists all ${added.length} darts`);

    if (caps.edit_dart && added[0]) {
      const from = link.inbox.length;
      const r = await link.request('edit_dart', { dart_id: added[0].id, set: { score: { segment: 19, ring: 'outer_single' } } });
      const u = await link.waitFor((m) => m.type === 'dart_updated' && m.data?.id === added[0].id, 2500, from);
      const ok = r?.type === 'ack' && u?.data?.source === 'corrected' && u.data?.score?.label === 'S19' && u.data?.corrected_from?.label === 'T20' && u.data?.rev > added[0].rev;
      checker.note('B15', 'MUST', ok, `edit_dart T20 -> S19 gave ${u ? `${u.data?.score?.label}, source ${u.data?.source}, corrected_from ${u.data?.corrected_from?.label}, rev ${u.data?.rev}` : 'no dart_updated'}`);
      step('B15', ok, `edit_dart T20 -> S19: ${u ? `${u.data?.score?.label} (${u.data?.source}, from ${u.data?.corrected_from?.label})` : 'no dart_updated'}`);
    }
    if (caps.reject_dart && added[2]) {
      const from = link.inbox.length;
      const r = await link.request('reject_dart', { dart_id: added[2].id });
      const u = await link.waitFor((m) => m.type === 'dart_updated' && m.data?.id === added[2].id, 2500, from);
      st = await link.request('get_status');
      const still = (st?.data?.cycle?.darts ?? []).find((d) => d.id === added[2].id);
      const ok = r?.type === 'ack' && u?.data?.state === 'rejected' && still?.state === 'rejected';
      checker.note('B15', 'MUST', ok, `reject_dart gave ${u?.data?.state ?? 'no dart_updated'}; in status: ${still?.state ?? 'gone'}`);
      step('B15', ok, `reject_dart: state ${u?.data?.state ?? '-'}, still listed: ${!!still}`);
    }
    if (caps.edit_dart) {
      const r = await link.request('edit_dart', { dart_id: 'no-such-dart', set: { missed: true } });
      const ok = r?.type === 'error' && r.data?.code === 'unknown_dart';
      checker.note('B16', 'MUST', ok, `edit_dart of an unknown id got ${r?.type} ${r?.data?.code ?? ''}`);
      step('B16', ok, `edit_dart of an unknown id -> error ${r?.data?.code ?? '(none)'}`);
    }
  } else if (!notReady) step('B14', null, 'add_dart not supported: Level 1 needs it');

  if (!notReady && caps.takeout) {
    const from = link.inbox.length;
    const r = await link.request('takeout');
    const t = await link.waitFor((m) => m.type === 'takeout_completed', 2500, from);
    const ok = r?.type === 'ack' && t?.data?.trigger === 'command' && (!firstCycle || t.data.cycle_id === firstCycle);
    checker.note('B17', 'MUST', ok, `takeout gave ${t ? `takeout_completed trigger ${t.data?.trigger} for ${t.data?.cycle_id}` : 'no takeout_completed'}`);
    step('B17', ok, `takeout -> takeout_completed (${t?.data?.trigger ?? '-'})`);
    await sleep(200);
    st = await link.request('get_status');
    step('B13', st?.data?.cycle?.id !== firstCycle && (st?.data?.cycle?.darts?.length ?? 0) === 0, `a new, empty cycle after the takeout (${st?.data?.cycle?.darts?.length ?? '?'} darts)`);
  }
  if (!notReady && caps.edit_dart && firstCycle) {
    const prevDart = [...checker.darts.entries()].find(([, d]) => d.cycle_id === firstCycle)?.[0];
    const from = link.inbox.length;
    const r = await link.request('edit_dart', { dart_id: prevDart, set: { score: { segment: 20, ring: 'triple' } } });
    const u = await link.waitFor((m) => m.type === 'dart_updated' && m.data?.id === prevDart, 2500, from);
    const ok = r?.type === 'ack' && u?.data?.score?.label === 'T20' && u.data?.cycle_id === firstCycle;
    checker.note('B16', 'MUST', ok, `edit_dart of a previous-cycle dart got ${r?.type} ${r?.data?.code ?? ''}`);
    step('B16', ok, `the previous cycle's dart can still be corrected (${r?.type}${r?.data?.code ? ` ${r.data.code}` : ''})`);
  }

  // reconnect
  if (!listen) {
    const before = (await link.request('get_status'))?.data;
    link.ws.close();
    await link.closed;
    checker.seen.count = 0; checker.seen.lastSeq = null; checker.seen.handshook = false; checker.pending.clear();
    link = await open();
    const h2 = await link.waitFor((m) => m.type === 'hello', 5000, 0);
    ack = await link.request('handshake', hs);
    await sleep(200);
    const after = (await link.request('get_status'))?.data;
    const ok = !!h2 && after?.cycle?.id === before?.cycle?.id && after?.cycle?.darts?.length === before?.cycle?.darts?.length;
    checker.note('B18', 'MUST', ok, `after a reconnect: hello ${!!h2}, cycle ${after?.cycle?.id} (was ${before?.cycle?.id})`);
    step('B18', ok, 'reconnect: a fresh hello, the same cycle and darts');
  } else checker.skip('B18', 'remote binding: reconnect by restarting the scorer');

  // real darts
  if (throws && ask && !notReady) await guidedThrows(link, checker, caps, ask, step);
  else for (const id of ['B20', 'B21']) checker.skip(id, 'needs real darts: run with --throw');

  // evidence
  if (checker.ctx.profiles.has('evidence')) {
    const dartId = [...checker.darts.entries()].reverse().find(([, d]) => d.source === 'auto')?.[0] ?? [...checker.darts.keys()].pop();
    const ev = dartId ? await link.request('get_evidence', { dart_id: dartId, max_width: 320 }, 8000) : null;
    const ok = ev?.type === 'evidence' && ((ev.data?.stills?.length ?? 0) > 0 || !!ev.data?.board_view);
    step('evidence', ok, `get_evidence -> ${ev?.type ?? 'nothing'}${ev?.data?.stills ? `, ${ev.data.stills.length} stills` : ''}${ev?.data?.board_view ? ', a board view' : ''}${ev?.data?.code ? ` ${ev.data.code}` : ''}`);
    steps.evidence = ok;
  }

  link.ws.close();
  await link.closed;
  server?.close();
  return finish();

  function finish() {
    for (const b of BEHAVIOUR) if (!checker.results.has(b.id)) checker.skip(b.id, b.kit === 'none' ? 'not checkable from outside: declare it' : 'not exercised in this run');
    const level = levelOf(checker, steps, { throws, remote: !!listen });
    const body = log.join('\n') + '\n';
    return { kit: KIT_VERSION, spec: SPEC_VERSION, date: new Date().toISOString(), target: url ?? `listen:${listen}`,
      scorer: checker.ctx.hello?.scorer ?? null, capabilities: checker.ctx.hello?.capabilities ?? null,
      profiles_active: [...checker.ctx.profiles], level, qualities: qualitiesOf(checker, { remote: !!listen }), steps, results: [...checker.results.values()],
      log: body, log_sha256: createHash('sha256').update(body).digest('hex') };
  }
}

async function guidedThrows(link, checker, caps, ask, step) {
  const darts = (from, n, ms) => new Promise((resolve) => {
    const got = [];
    const tick = setInterval(() => {
      for (const m of link.inbox.slice(from)) if (m.type === 'dart' && m.data?.source === 'auto' && !got.includes(m)) { got.push(m); console.log(`      ${m.data.score?.label}${m.data.position ? ` at (${m.data.position.x_mm}, ${m.data.position.y_mm}) mm` : ''}`); }
      if (got.length >= n) { clearInterval(tick); clearTimeout(end); resolve(got); }
    }, 100);
    const end = setTimeout(() => { clearInterval(tick); resolve(got); }, ms);
  });
  await ask('\nReal darts. Clear the board, then press Enter.');
  if (caps.takeout) await link.request('takeout');
  let from = link.inbox.length;
  console.log('  Throw 4 darts and leave them in (90 s).');
  const four = await darts(from, 4, 90000);
  checker.note('B20', 'MUST', four.length === 4, `${four.length} of 4 darts reported`);
  step('B20', four.length === 4, `4 darts thrown, ${four.length} reported (no turn size, no dropped 4th dart)`);
  const right = (await ask('  Are those the scores where the darts landed? [y/n] ')).trim().toLowerCase().startsWith('y');
  step('accuracy', right, `the operator says the scores are ${right ? 'right' : 'wrong'} (informative)`);
  from = link.inbox.length;
  if (caps.removal_detection) {
    console.log('  Pull the darts out (60 s).');
    const t = await link.waitFor((m) => m.type === 'takeout_completed', 60000, from);
    const ok = t?.data?.trigger === 'detected' || t?.data?.trigger === 'inferred';
    checker.note('B21', 'MUST', ok, t ? `takeout_completed trigger ${t.data.trigger}` : 'no takeout_completed after pulling');
    step('B21', ok, `pulling the darts -> takeout_completed (${t?.data?.trigger ?? 'none'})`);
  } else { await ask('  Pull the darts out, then press Enter.'); await link.request('takeout'); checker.skip('B21', 'no removal_detection'); }
  if (caps.miss_detection) {
    from = link.inbox.length;
    console.log('  Throw one dart that misses the scoring area (into the surround), and leave it (60 s).');
    const [m] = await darts(from, 1, 60000);
    step('miss', m?.data?.state === 'missed' || m?.data?.score?.ring === 'miss', `a missed dart is reported as ${m ? `${m.data.score?.label} (${m.data.state})` : 'nothing'}`);
    if (caps.removal_detection) { console.log('  Pull it out.'); await link.waitFor((x) => x.type === 'takeout_completed', 60000, from); }
    else { await ask('  Pull it out, then press Enter.'); await link.request('takeout'); }
  }
}

/** Listed qualities (never level requirements): which this scorer has, and the workaround for the rest. */
function qualitiesOf(checker, { remote }) {
  const caps = checker.ctx.hello?.capabilities ?? {};
  const camera = /^camera_/.test(checker.ctx.hello?.scorer?.kind ?? '');
  return QUALITIES.filter((q) => camera || !q.camera)
    .map((q) => ({ id: q.id, text: q.text, has: q.cap === 'remote' ? remote : !!caps[q.cap], workaround: q.workaround }));
}

/** The highest level whose needs this run met; and what's missing for the next. */
function levelOf(checker, steps, { throws, remote }) {
  const caps = checker.ctx.hello?.capabilities ?? {};
  const camera = /^camera_/.test(checker.ctx.hello?.scorer?.kind ?? '');
  const mustFailed = [...checker.results.values()].filter((r) => r.level === 'MUST' && r.fail > 0).map((r) => r.rule);
  const stepOk = (id) => steps.some((s) => s.id === id && s.ok) && !steps.some((s) => s.id === id && s.ok === false);
  const missing = [];
  let level = 0;
  for (const L of LEVELS) {
    const need = [];
    if (mustFailed.length) need.push(`fix the failed MUST rules (${mustFailed.slice(0, 6).join(', ')}${mustFailed.length > 6 ? ', ...' : ''})`);
    for (const c of [...L.needs, ...(camera ? L.cameraNeeds ?? [] : [])]) if (!caps[c]) need.push(`capability ${c}`);
    for (const id of ['B14', 'B15', 'B16', 'B17']) if (!stepOk(id)) need.push(`step ${id} passing`);
    if (L.throws && !throws) need.push('a session with real darts (--throw)');
    if (L.throws && throws && !stepOk('B20')) need.push('every thrown dart reported (B20)');
    for (const p of L.profiles) if (!checker.ctx.profiles.has(p)) need.push(`profile ${p}`);
    if (L.profiles.includes('evidence') && !steps.evidence) need.push('get_evidence returning stills or a board view');
    if (L.remote && !remote) need.push('the remote binding (run with --listen and let the scorer dial in)');
    if (L.remote && remote && !checker.ctx.hello?.auth) need.push('hello.auth in the remote binding');
    if (need.length) { missing.push({ level: L.n, name: L.name, need: [...new Set(need)] }); break; }
    level = L.n;
  }
  const L = LEVELS.find((x) => x.n === level);
  return { n: level, name: L ? `AnyDart ${L.name}` : 'not yet compatible', next: missing[0] ?? null };
}

// ---- checking a recorded session ------------------------------------------------------------------------------------

export function checkLog(text, { replyMs = 2000 } = {}) {
  const checker = new Checker({ subject: 'scorer', replyMs });
  let n = 0;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let m;
    try { m = JSON.parse(line); } catch { checker.note('B2', 'MUST', false, `line ${n + 1} is not JSON`); continue; }
    n += 1;
    const t = Date.parse(m.ts) || 0;
    if (m.type === 'hello' && checker.seen.count > 0) { checker.seen.count = 0; checker.seen.lastSeq = null; checker.seen.handshook = false; }
    if (MESSAGES[m.type]?.from === 'host' || (!MESSAGES[m.type] && !/^x_/.test(m.type) && m.in_reply_to == null && checker.seen.count > 0 && !['status'].includes(m.type) && m.type !== 'hello' && isCommandLike(m))) checker.sent(m, t);
    else checker.receive(m, t);
  }
  return { kit: KIT_VERSION, spec: SPEC_VERSION, date: new Date().toISOString(), messages: n, scorer: checker.ctx.hello?.scorer ?? null,
    results: [...checker.results.values()], level: { n: null, name: 'logs alone cannot earn a level (run the kit live)' }, checker };
}
const isCommandLike = (m) => m.type === 'conformance_unknown_command';

// ---- testing a host -------------------------------------------------------------------------------------------------

/** A small scorer for hosts to talk to: the core bookkeeping, plus a scripted scenario. */
export class KitScorer {
  constructor(link) {
    Object.assign(this, { link, seq: 0, state: 'ready', reason: null, cycle: { id: randomUUID(), rev: 0, darts: [] }, previous: [] });
  }

  send(type, data, inReplyTo = null) { return this.link.send(type, data, inReplyTo); }
  hello() {
    this.send('hello', { role: 'scorer', protocol: 'anydart', protocol_versions: [2], scorer: { kind: 'camera_fixed', vendor: 'exp', model: 'anydart-conform', version: KIT_VERSION, device_id: 'anydart-conform-kit', cameras: 3 },
      setup_url: null, capabilities: { positions: true, removal_detection: true, miss_detection: true, bounce_out_detection: true, fell_out_detection: true, unlocated_events: true,
        confidence: true, agreement: true, edit_dart: true, reject_dart: true, add_dart: true, takeout: true, hints: ['expect_darts'], simulate: false },
      profiles: {}, extensions: [],
      board: { type: 'steel_tip_standard', radius_mm: 170, board_radius_mm: 225.5, bull_inner_mm: 6.35, bull_outer_mm: 15.9, triple_inner_mm: 99, triple_outer_mm: 107,
        double_inner_mm: 162, double_outer_mm: 170, sectors: [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5] },
      coordinate_frame: { origin: 'bull_centre', x: 'right', y: 'up', units: 'mm', theta_zero: '+x', theta_dir: 'ccw' } });
  }
  status(inReplyTo = null) {
    this.send('status', { state: this.state, not_ready_reason: this.reason, cycle: this.cycle, darts_in_board: this.cycle.darts.filter((d) => d.state === 'in_board').length,
      health: { ok: this.state !== 'not_ready', warnings: [] }, streams: [] }, inReplyTo);
  }
  dart(label, { missKind = null, source = 'auto' } = {}) {
    const score = parseLabel(label);
    const pos = missKind === 'bounce_out' ? null : centre(score);
    const d = { id: randomUUID(), cycle_id: this.cycle.id, n: this.cycle.darts.length + 1, rev: 0, ts: new Date().toISOString(),
      state: score.ring === 'miss' ? 'missed' : 'in_board', score, position: pos ? { x_mm: pos[0], y_mm: pos[1] } : null,
      confidence: 0.95, agreement: 'unanimous', source, corrected_from: null, ...(missKind ? { miss_kind: missKind } : {}) };
    this.cycle.darts.push(d); this.cycle.rev += 1;
    if (this.state === 'ready') this.state = 'throwing';
    this.send('dart', d); this.status();
    return d;
  }
  update(d, change) {
    Object.assign(d, change); d.rev += 1; this.cycle.rev += 1;
    this.send('dart_updated', d); this.status();
  }
  takeout(trigger = 'detected') {
    const ended = this.cycle;
    this.send('takeout_started', { cycle_id: ended.id });
    for (const d of ended.darts) if (d.state === 'in_board') { d.state = 'removed'; d.rev += 1; }
    this.previous = ended.darts;
    this.cycle = { id: randomUUID(), rev: 0, darts: [] };
    this.state = 'ready';
    this.send('takeout_completed', { cycle_id: ended.id, removed_count: ended.darts.filter((d) => d.state === 'removed').length, darts_in_board: 0, trigger });
    this.status();
  }
  setNotReady(reason) { this.state = reason ? 'not_ready' : this.cycle.darts.length ? 'throwing' : 'ready'; this.reason = reason; this.status(); }

  /** Answer the host's commands like a real scorer would. */
  command(m) {
    const d = m.data ?? {};
    const find = (id) => [...this.cycle.darts, ...this.previous].find((x) => x.id === id);
    const ok = (applied = {}) => this.send('ack', { ok: true, command: m.type, applied, resulting_state: this.state }, m.id);
    const error = (code, message) => this.send('error', { code, message, fatal: false, field: null, context: null }, m.id);
    switch (m.type) {
      case 'handshake': this.send('handshake_ack', { accepted: true, negotiated_version: 2, profiles: {}, extensions: [], reason: null }, m.id); return this.status();
      case 'get_status': return this.status(m.id);
      case 'ping': return this.send('pong', { echo: d.nonce ?? null, server_time: new Date().toISOString() }, m.id);
      case 'set_hints': return ok({});
      case 'takeout': ok({}); return this.takeout('command');
      case 'add_dart': { const x = this.dart(d.missed ? (d.segment ? `M${d.segment}` : 'MISS') : d.score ? labelOf(d.score) : 'S20', { source: 'entered' }); return ok({ dart_id: x.id }); }
      case 'reject_dart': { const x = find(d.dart_id); if (!x) return error('unknown_dart', 'no such dart'); ok({ dart_id: x.id }); return this.update(x, { state: 'rejected' }); }
      case 'edit_dart': {
        const x = find(d.dart_id); if (!x) return error('unknown_dart', 'no such dart');
        const s = d.set?.missed ? parseLabel(d.set.segment ? `M${d.set.segment}` : 'MISS') : d.set?.score ? parseLabel(labelOf(d.set.score)) : null;
        if (!s) return error('invalid_args', 'set {score} or {missed}');
        ok({ dart_id: x.id }); return this.update(x, { corrected_from: x.score, score: s, source: 'corrected', state: x.state === 'removed' ? 'removed' : s.ring === 'miss' ? 'missed' : 'in_board' });
      }
      default:
        // B5/B6: a command the spec defines but this scorer doesn't do -> not_supported; anything else -> unknown_command.
        return MESSAGES[m.type]?.from === 'host' ? error('not_supported', `${m.type} is not supported here`) : error('unknown_command', `${m.type}?`);
    }
  }
}

const ORDER = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5];
function parseLabel(l) {
  if (l === 'BULL') return { segment: 25, ring: 'inner_bull', multiplier: 2, total: 50, label: 'BULL' };
  if (l === '25') return { segment: 25, ring: 'outer_bull', multiplier: 1, total: 25, label: '25' };
  if (l === 'MISS') return { segment: 0, ring: 'miss', multiplier: 0, total: 0, label: 'MISS' };
  const n = Number(l.slice(1));
  if (l[0] === 'M') return { segment: n, ring: 'miss', multiplier: 0, total: 0, label: l };
  const [ring, mult] = { S: ['outer_single', 1], D: ['double', 2], T: ['triple', 3] }[l[0]];
  return { segment: n, ring, multiplier: mult, total: n * mult, label: l };
}
const labelOf = (s) => (s.ring === 'inner_bull' ? 'BULL' : s.ring === 'outer_bull' ? '25' : `${{ triple: 'T', double: 'D' }[s.ring] ?? 'S'}${s.segment}`);
function centre(s) {
  if (s.ring === 'inner_bull') return [0, 0];
  if (s.ring === 'outer_bull') return [10, 0];
  const r = { triple: 103, double: 166, miss: 190 }[s.ring] ?? 130;
  const a = ((90 - ORDER.indexOf(s.segment || 20) * 18) * Math.PI) / 180;
  return [Math.round(r * Math.cos(a) * 10) / 10, Math.round(r * Math.sin(a) * 10) / 10];
}

/**
 * One entry of the data file as the kit's step: `run` plays its operations on the kit's scorer.
 * @param {typeof HOST_SCENARIO_DATA[number]} entry
 */
function toKitStep({ say, expect, steps }) {
  return { say, expect, run: async (/** @type {KitScorer} */ s) => {
    const refs = new Map();
    for (const op of steps) {
      if (op.op === 'dart') { const d = s.dart(op.score.label, op.miss_kind ? { missKind: op.miss_kind } : undefined); if (op.ref) refs.set(op.ref, d); }
      else if (op.op === 'wait') await sleep(op.ms);
      else if (op.op === 'update') { const d = refs.get(op.ref); s.update(d, op.score ? { corrected_from: d.score, score: { ...op.score }, source: 'corrected' } : { state: op.state }); }
      else if (op.op === 'takeout') s.takeout();
      else if (op.op === 'not_ready') s.setNotReady(op.reason);
    }
  } };
}
/** The scenario: what the kit throws, and what a host should do with it (x01 terms; any game may differ). */
/** @type {{ say: string, expect?: string, run: (s: KitScorer) => Promise<void> | void }[]} */
export const HOST_SCENARIO = HOST_SCENARIO_DATA.map(toKitStep);

export async function testHost({ port = 8777, ask = null, say = console.log, auto = false, onListen = null } = {}) {
  const checker = new Checker({ subject: 'host' });
  const log = [];
  const steps = [];
  const wss = new WebSocketServer({ host: '0.0.0.0', port, path: '/anydart' });
  await new Promise((r) => wss.once('listening', r));
  onListen?.(wss.address().port);
  say(`AnyDart test kit ${KIT_VERSION}: a scorer at ws://<this computer>:${wss.address().port}/anydart - point the host at it.`);
  const ws = await new Promise((r) => wss.once('connection', r));
  const link = new Link(ws, checker, log);
  const scorer = new KitScorer(link);
  link.checker.sent = () => {};                       // the kit's messages aren't commands here
  ws.on('message', (buf) => { try { scorer.command(JSON.parse(buf.toString())); } catch { /* checker noted it */ } });
  scorer.hello();
  const hs = await link.waitFor((m) => m.type === 'handshake', 5000, 0);
  steps.push({ id: 'HS1', ok: !!hs, text: hs ? `handshake from ${hs.data?.client_version}` : 'no handshake within 5 s' });
  say(`  ${hs ? 'ok  ' : 'FAIL'}  ${steps.at(-1).text}`);
  if (hs) {
    for (const st of HOST_SCENARIO) {
      if (!auto) await ask(`\n${st.say}${st.expect ? '' : ''} `);
      else say(`  ${st.say}`);
      await st.run(scorer);
      await sleep(auto ? 300 : 800);
      if (st.expect) {
        const ok = auto ? null : (await ask(`  Expected: ${st.expect}\n  Did the host do that? [y/n] `)).trim().toLowerCase().startsWith('y');
        steps.push({ id: 'scenario', ok, text: `${st.say} -> ${st.expect}` });
        if (!auto) say(`  ${ok ? 'ok  ' : 'FAIL'}  ${st.say}`);
      }
    }
    steps.push({ id: 'HS2', ok: ws.readyState === ws.OPEN, text: 'the host stayed connected through the scenario' });
    say(`  ${ws.readyState === ws.OPEN ? 'ok  ' : 'FAIL'}  the host stayed connected through the scenario`);
  }
  ws.close();
  wss.close();
  const body = log.join('\n') + '\n';
  return { kit: KIT_VERSION, spec: SPEC_VERSION, date: new Date().toISOString(), subject: 'host', steps, results: [...checker.results.values()],
    log: body, log_sha256: createHash('sha256').update(body).digest('hex') };
}

// ---- printing -----------------------------------------------------------------------------------------------------

const noDartsYet = (r) => r.level?.n === 0 && r.level.next?.need.length === 1 && /--throw/.test(r.level.next.need[0]) && !r.steps?.some((s) => s.ok === false);

export function printReport(r, say = console.log) {
  const results = r.results ?? [];
  const fails = results.filter((x) => x.fail > 0);
  const must = fails.filter((x) => x.level === 'MUST');
  const should = fails.filter((x) => x.level === 'SHOULD');
  say(`\n${results.filter((x) => !x.fail && x.pass).length} rules passed, ${must.length} MUST failed, ${should.length} SHOULD failed, ${results.filter((x) => x.skipped).length} not checked`);
  for (const x of [...must, ...should]) {
    say(`  ${x.level === 'MUST' ? 'FAIL' : 'warn'} ${x.rule}${x.section ? ` (section ${x.section})` : ''}: ${x.text}`);
    for (const e of x.examples) say(`         ${e}`);
  }
  const skipped = results.filter((x) => x.skipped);
  if (skipped.length) say(`  not checked: ${skipped.map((x) => `${x.rule} (${x.skipped})`).join('; ')}`);
  if (r.level?.n != null) {
    // Everything that can be checked without darts is fine: say so, before a level that only waits for them.
    if (noDartsYet(r)) say('\nAll checks without darts passed. For a level, run again with --throw (a session with real darts).');
    say(`${noDartsYet(r) ? '' : '\n'}Level: ${r.level.n ? r.level.name : noDartsYet(r) ? 'none yet' : 'not yet compatible'}`);
    if (r.level.n) say('It counts after the review of the log and the video: https://anydart.com/compatible#how');
    if (r.steps?.some((s) => s.id === 'accuracy' && s.ok === false)) {
      say('You said that the scores were not where the darts landed. The kit does not measure accuracy: explain it when you send the report.');
    }
    if (r.level.next) say(`For ${r.level.next.name}: ${r.level.next.need.join('; ')}`);
    if (r.qualities?.length) say('Listed qualities (reported by the kit; no level needs them):');
    for (const q of r.qualities ?? []) say(`  ${q.has ? 'yes' : 'no '}  ${q.text}${q.has ? '' : ` (workaround: ${q.workaround})`}`);
  }
  return must.length === 0;
}

// ---- a reference scorer ------------------------------------------------------------------------------------------

/** The kit's own scorer, which also scores `add_dart` positions: a scorer that passes every core step. */
export class DemoScorer extends KitScorer {
  command(m) {
    const p = m.type === 'add_dart' ? m.data?.position : null;
    if (p && Number.isFinite(p.x_mm) && Number.isFinite(p.y_mm)) {
      const board = { bull_inner_mm: 6.35, bull_outer_mm: 15.9, triple_inner_mm: 99, triple_outer_mm: 107, double_inner_mm: 162,
        double_outer_mm: 170, sectors: [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5] };
      const s = scoreOn(board, p.x_mm, p.y_mm);
      const label = s.ring === 'miss' ? (s.segment ? `M${s.segment}` : 'MISS') : s.label;
      const d = this.dart(label, { source: 'entered' });
      return this.send('ack', { ok: true, command: m.type, applied: { dart_id: d.id }, resulting_state: this.state }, m.id);
    }
    return super.command(m);
  }
}

/**
 * Serves one DemoScorer at ws://<host>:<port>/anydart. One scorer for every connection, so a reconnect finds the
 * same cycle (rule B18). port 0 picks a free port. Answers { url, port, close() }.
 */
export async function startDemoScorer({ port = 8777, host = '127.0.0.1' } = {}) {
  const wss = new WebSocketServer({ host, port, path: '/anydart' });
  await new Promise((r, j) => { wss.once('listening', r); wss.once('error', j); });
  /** @type {DemoScorer | null} */
  let scorer = null;
  wss.on('connection', (ws) => {
    let seq = 0;
    const link = {
      send(type, data = {}, inReplyTo = null) {
        seq += 1;
        const m = { type, v: 2, ts: new Date().toISOString(), seq, id: randomUUID(), in_reply_to: inReplyTo, data };
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m));
        return m;
      },
    };
    if (scorer) scorer.link = link;
    else scorer = new DemoScorer(link);
    const mine = scorer;
    ws.on('message', (b) => { try { mine.command(JSON.parse(b.toString())); } catch { /* not JSON: ignored */ } });
    scorer.hello();
  });
  const bound = wss.address().port;
  return {
    port: bound,
    url: `ws://${host}:${bound}/anydart`,
    close: () => new Promise((r) => { for (const c of wss.clients) c.terminate(); wss.close(() => r()); }),
  };
}

// ---- the command line ------------------------------------------------------------------------------------------------

export const USAGE = `AnyDart test kit ${KIT_VERSION}

  node anydart-conform.mjs scorer ws://<device>:8777/anydart [--throw] [--out report.json] [--log session.anydart.jsonl]
       the kit is the host: it connects to the scorer and drives it (handshake, status, ping, add/edit/reject,
       takeout, previous-cycle edits, unknown commands, reconnect). --throw adds a guided session with real darts.
  node anydart-conform.mjs scorer --listen 9780 [--throw] ...
       the remote binding: the scorer dials out to ws://<this computer>:9780/anydart.
  node anydart-conform.mjs log session.anydart.jsonl [--out report.json]
       check a recorded session (every message, both directions) without the device.
  node anydart-conform.mjs host --port 8777 [--auto]
       the kit is a scorer: a host connects to ws://<this computer>:8777/anydart; the kit plays a scripted scenario
       (darts, corrections, a bounce-out, a 4th dart, a stuck scorer) and asks you what the host showed.
  node anydart-conform.mjs demo-scorer [--port 8777]
       a reference scorer to try the kit against: run it, then in a second terminal
       node anydart-conform.mjs scorer ws://localhost:8777/anydart
  node anydart-conform.mjs match-client [--port 8780] [--host 127.0.0.1] [--token <tok>] [--mode auto|manual|both] [--auto] [--oauth] [--headless] [--test-stall] [--fatal revoked|426|401|unknown] [--out report.json] [--log session.match.jsonl]
       local Match API v0.2 conformance server: point a Match App at http://127.0.0.1:8780, accept TEST01 to play
       the 6-phase 501 scenario, then accept the fatal probe code (default TEST02). Press Enter (or Ctrl+C) to stop early.
  node anydart-conform.mjs match-log session.match.jsonl [--oauth] [--headless] [--test-stall] [--out report.json]
       check a redacted Match API client session log offline (returns log_ok, incomplete, or fail).
  node anydart-conform.mjs demo-match-client --url http://127.0.0.1:8780 --token <token> [--mode auto|manual|quick-total] [--headless] [--fatal-code TEST02]
       reference Match API v0.2 client (built on sdk/js) to try match-client against.

Exit code: 0 when no MUST rule failed (and no MUST rule is unexercised in match-client/match-log), 1 otherwise; 2 for bad arguments.`;

export { checkMatchClientLog, startMatchClientScenario };
export async function runDemoMatchClient(opts) {
  const mod = await import('./lib/match-client/demo-client.mjs');
  return mod.runDemoMatchClient(opts);
}

/** Runs a live match-client conformance session until Phase 6 finishes or the operator presses Enter/SIGINT. */
export async function testMatchClient(opts = {}) {
  const scenario = await startMatchClientScenario(opts);
  const onSigint = () => scenario.finishEarly();
  process.once('SIGINT', onSigint);
  opts.rl?.once('SIGINT', onSigint);
  try {
    if (!opts.auto && opts.ask) {
      opts.ask('\nPress Enter at any time to stop early and write the report.\n').then(() => scenario.finishEarly()).catch(() => {});
    }
    const report = await scenario.done;
    const log = scenario.hub.checker.logNdjson();
    return { ...report, log };
  } finally {
    process.removeListener('SIGINT', onSigint);
    opts.rl?.removeListener('SIGINT', onSigint);
    await scenario.stop();
  }
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) { console.log(USAGE); return 0; }
  const flag = (n) => { const i = args.indexOf(n); if (i < 0) return false; args.splice(i, 1); return true; };
  const opt = (n, d = null) => {
    const i = args.indexOf(n);
    if (i < 0) return d;
    if (i + 1 >= args.length) return undefined;
    return args.splice(i, 2)[1];
  };
  const out = opt('--out'); const logOut = opt('--log'); const listen = opt('--listen'); const portOpt = opt('--port');
  const hostOpt = opt('--host'); const tokenOpt = opt('--token'); const clientMode = opt('--mode');
  const urlOpt = opt('--url'); const fatalCodeOpt = opt('--fatal-code', 'TEST02');
  const fatal = opt('--fatal', 'revoked');
  if ([out, logOut, listen, portOpt, hostOpt, tokenOpt, clientMode, urlOpt, fatalCodeOpt, fatal].includes(undefined)) {
    console.error('missing value for option\n' + USAGE);
    return 2;
  }
  const throws = flag('--throw'); const auto = flag('--auto');
  const oauth = flag('--oauth'); const headless = flag('--headless'); const testStall = flag('--test-stall');
  const [mode, target, ...extra] = args;
  if (extra.length > 0 || (target && target.startsWith('-'))) {
    console.error(`unexpected argument: ${target && target.startsWith('-') ? target : extra[0]}\n${USAGE}`);
    return 2;
  }
  if (mode === 'demo-match-client') {
    if (target || !urlOpt || !tokenOpt) { console.error(USAGE); return 2; }
    const demoMode = clientMode ?? 'manual';
    if (!['auto', 'manual', 'quick-total'].includes(demoMode)) {
      console.error(`unknown --mode "${demoMode}" (expected: auto, manual, quick-total)`);
      return 2;
    }
    await runDemoMatchClient({
      url: urlOpt, token: tokenOpt, mode: /** @type {any} */ (demoMode),
      headless, fatalCode: fatalCodeOpt, say: console.log,
    });
    return 0;
  }
  if (mode === 'demo-scorer') {
    if (target) { console.error(`unexpected argument: ${target}\n${USAGE}`); return 2; }
    const s = await startDemoScorer({ port: Number(portOpt ?? '8777'), host: hostOpt ?? '0.0.0.0' });
    console.log(`AnyDart test kit ${KIT_VERSION}: a reference scorer at ws://localhost:${s.port}/anydart (Ctrl+C stops it)`);
    console.log(`try: node anydart-conform.mjs scorer ws://localhost:${s.port}/anydart`);
    return new Promise(() => {});
  }
  if (mode === 'match-client') {
    if (target) { console.error(`unexpected argument: ${target}\n${USAGE}`); return 2; }
    if (!FATAL_CODE_FOR_MODE[fatal]) {
      console.error(`unknown --fatal mode "${fatal}" (expected: ${Object.keys(FATAL_CODE_FOR_MODE).join(', ')})`);
      return 2;
    }
    if (clientMode !== null && !['auto', 'manual', 'both'].includes(clientMode)) {
      console.error(`unknown --mode "${clientMode}" (expected: auto, manual, both)`);
      return 2;
    }
    const rl = auto ? null : createInterface({ input: process.stdin, output: process.stdout });
    const ask = rl ? (q) => rl.question(q) : null;
    const report = await testMatchClient({
      port: Number(portOpt ?? '8780'),
      host: hostOpt ?? '127.0.0.1',
      ...(tokenOpt ? { token: tokenOpt } : {}),
      mode: clientMode,
      auto, oauth, headless, testStall, fatal, ask, rl, say: console.log,
    });
    rl?.close();
    const ok = printMatchClientReport(report);
    if (logOut && report.log) writeFileSync(logOut, report.log);
    if (out) {
      const { log: _drop, ...rest } = report;
      writeFileSync(out, JSON.stringify(rest, null, 2));
      console.log(`report: ${out}${report.log_sha256 ? ` (log sha256 ${report.log_sha256.slice(0, 16)}...)` : ''}`);
    }
    return ok ? 0 : 1;
  }
  if (mode === 'match-log') {
    if (!target) { console.error(USAGE); return 2; }
    const report = checkMatchClientLog(readFileSync(target, 'utf8'), { oauth, headless, testStall });
    const ok = printMatchClientReport(report);
    if (out) writeFileSync(out, JSON.stringify(report, null, 2));
    return ok ? 0 : 1;
  }
  const port = portOpt ?? '8777';
  const known = (mode === 'scorer' && (target || listen)) || (mode === 'log' && target) || mode === 'host';
  if (!known) { console.error(USAGE); return 2; }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const ask = (q) => rl.question(q);
  let report;
  if (mode === 'scorer') report = await testScorer({ url: target, listen: listen ? Number(listen) : null, throws, ask });
  else if (mode === 'log') report = checkLog(readFileSync(target, 'utf8'));
  else report = await testHost({ port: Number(port), ask, auto });
  rl.close();
  const ok = printReport(report);
  if (logOut && report.log) writeFileSync(logOut, report.log);
  if (out) { const { log, checker, ...rest } = report; writeFileSync(out, JSON.stringify(rest, null, 2)); console.log(`report: ${out}${report.log_sha256 ? ` (log sha256 ${report.log_sha256.slice(0, 16)}...)` : ''}`); }
  return ok ? 0 : 1;
}

// Run as a program: import.meta.main where Node has it (22.18, 24.2), else argv[1] resolved through symlinks
// (npx's bin link) and compared as a path, so a space in the folder or a Windows path works too.
const isMain = import.meta.main ?? (() => {
  try { return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
})();
if (isMain) main().then((code) => process.exit(code)).catch((e) => { console.error(e.message); process.exit(2); });
