// SPDX-License-Identifier: Apache-2.0
// The starter scorers of sdk/ pass the kit, level 1 included: this test types their darts, so it shows that they speak
// the protocol, not that anything saw a real dart. Python: PYTHON names the interpreter (default python3).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { printReport, testScorer } from '../anydart-conform.mjs';

const sdk = (f) => fileURLToPath(new URL(`../../sdk/${f}`, import.meta.url));
const APP = 'https://app.example'; // the one web app that the starters are told to let in
const PYTHON = process.env.PYTHON || 'python3';
const canPython = spawnSync(PYTHON, ['-c', 'import websockets.asyncio.server']).status === 0;
const canNode = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(new URL('../../sdk/scorer-js/scorer.mjs', import.meta.url).href)})`]).status === 0;

/** Starts a starter; answers its process and its address. */
async function start(cmd, args) {
  const child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'inherit'] });
  const url = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code) => reject(new Error(`it ended with ${code}`)));
    createInterface({ input: child.stdout }).on('line', (l) => { const m = /ready at (\S+)/.exec(l); if (m) resolve(m[1]); });
  });
  return { child, url };
}

/** A host that sends commands and waits for the message it wants. */
async function hostAt(url) {
  const ws = new WebSocket(url);
  const got = [];
  ws.on('message', (b) => got.push(JSON.parse(b.toString())));
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  let seq = 0;
  const wait = async (pred, from = 0) => {
    for (let i = 0; i < 200; i += 1) {
      const m = got.slice(from).find(pred);
      if (m) return m;
      await new Promise((r) => { setTimeout(r, 25); });
    }
    throw new Error(`not received; got ${got.slice(from).map((m) => m.type).join(' ')}`);
  };
  /** Sends a command; answers the first event of `type` after it. */
  const ask = (command, data, type) => {
    const from = got.length;
    seq += 1;
    ws.send(JSON.stringify({ type: command, v: 2, ts: new Date().toISOString(), seq, id: `c${seq}`, in_reply_to: null, data }));
    return wait((m) => m.type === type, from);
  };
  await ask('handshake', { role: 'host', client_version: 'test/1', accept_protocol_versions: [2] }, 'status');
  return { ask, wait, close: () => ws.terminate() };
}

/** Runs the Python starter with positions and a detection thread of our own instead of the keyboard. */
const DETECTION = `
import asyncio, sys
sys.dont_write_bytecode = True
sys.path.insert(0, sys.argv[1])
import scorer
scorer.POSITIONS = True
def detect(board):
    for line in sys.stdin:
        if line.strip() == "OUT":
            board.board_empty()
        else:
            x, y = map(float, line.split())
            board.dart_seen(position=(x, y))
async def keyboard(board):
    await asyncio.to_thread(detect, board)
scorer.keyboard = keyboard
asyncio.run(scorer.main(0, []))
`;

for (const [name, cmd, args, skip] of [
  ['JavaScript', process.execPath, [sdk('scorer-js/example.mjs'), '0', APP], canNode ? false : 'npm ci in sdk/scorer-js first'],
  ['Python', PYTHON, [sdk('scorer-python/scorer.py'), '0', APP], canPython ? false : `${PYTHON} has no websockets package (14 or later)`],
]) {
  test(`the ${name} starter reaches level 1 with typed darts, and lets in no web page but the one it is told`, { skip, timeout: 60000 }, async () => {
    const { child, url } = await start(cmd, args);
    try {
      const type = (words) => setTimeout(() => child.stdin.write(`${words.split(' ').join('\n')}\n`), 400);
      const ask = async (question) => {
        if (/Clear the board/.test(question)) type('T20 S5 BULL MISS');
        else if (/Are those the scores/.test(question)) type('OUT');
        return 'y';
      };
      const r = await testScorer({ url, throws: true, ask, say: () => {} });
      const failed = r.results.filter((x) => x.fail > 0).map((x) => `${x.level} ${x.rule}: ${x.examples[0]}`);
      assert.deepEqual(failed, []);
      assert.deepEqual(r.steps.filter((s) => s.ok === false).map((s) => s.text), []);
      assert.equal(r.level.n, 1, JSON.stringify(r.level));

      // corrected_from is the score before the last correction, also the second time (scorer spec, section 7).
      const host = await hostAt(url);
      const { data: { id } } = await host.ask('add_dart', { score: { segment: 20, ring: 'triple' } }, 'dart');
      for (const [segment, was] of [[19, 'T20'], [5, 'S19']]) {
        const { data } = await host.ask('edit_dart', { dart_id: id, set: { score: { segment, ring: 'single' } } }, 'dart_updated');
        assert.deepEqual([data.score.label, data.corrected_from.label], [`S${segment}`, was]);
      }
      host.close();

      for (const [origin, want] of [['https://hub.example', 'refused'], [`${APP}.hub.example`, 'refused'], [APP, 'open']]) {
        const page = new WebSocket(url, { origin });
        const answer = await new Promise((resolve) => { page.once('open', () => resolve('open')); page.once('error', () => resolve('refused')); });
        page.terminate();
        assert.equal(answer, want, origin);
      }
    } finally {
      child.kill();
    }
  });
}

test('the Python starter with positions: a detection thread reports places, and the kit agrees', { skip: canPython ? false : 'no websockets package', timeout: 60000 }, async () => {
  const { child, url } = await start(PYTHON, ['-c', DETECTION, sdk('scorer-python')]);
  try {
    const type = (lines) => setTimeout(() => child.stdin.write(`${lines.join('\n')}\n`), 400);
    const ask = async (question) => {
      if (/Clear the board/.test(question)) type(['1.8 103.2', '0 0', '-60 170', '130 0']);
      else if (/Are those the scores/.test(question)) type(['OUT']);
      return 'y';
    };
    const r = await testScorer({ url, throws: true, ask, say: () => {} });
    assert.deepEqual(r.results.filter((x) => x.fail > 0).map((x) => `${x.level} ${x.rule}: ${x.examples[0]}`), []);
    assert.equal(r.capabilities.positions, true);
    assert.equal(r.level.n, 1, JSON.stringify(r.level));
    const thrown = r.log.trim().split('\n').map((l) => JSON.parse(l)).filter((m) => m.type === 'dart' && m.data.source === 'auto').map((m) => m.data);
    assert.deepEqual(thrown.map((d) => [d.score.label, d.position]), [
      ['T20', { x_mm: 1.8, y_mm: 103.2 }], ['BULL', { x_mm: 0, y_mm: 0 }], ['M5', { x_mm: -60, y_mm: 170 }], ['S6', { x_mm: 130, y_mm: 0 }],
    ]);
  } finally {
    child.kill();
  }
});

test('the JavaScript starter keeps the place of a dart outside the doubles, and gives a bounce-out none', { skip: canNode ? false : 'npm ci in sdk/scorer-js first' }, async () => {
  const { Scorer } = await import('../../sdk/scorer-js/scorer.mjs');
  const board = new Scorer({ port: 0, log: null, scorer: { kind: 'camera_fixed', vendor: 'exp', model: 'test', version: '1' } });
  await board.start();
  try {
    const place = (d) => [d.score.label, d.state, d.position];
    assert.deepEqual(place(board.dart({ position: [-60, 170] })), ['M5', 'missed', { x_mm: -60, y_mm: 170 }]);
    assert.deepEqual(place(board.dart({ position: [0, 0], missKind: 'bounce_out', score: { segment: 0, ring: 'miss', multiplier: 0, total: 0, label: 'MISS' } })), ['MISS', 'missed', null]);
    const host = await hostAt(`ws://127.0.0.1:${board.port}/anydart`);
    const { data: added } = await host.ask('add_dart', { position: { x_mm: -60, y_mm: 170 } }, 'dart');
    assert.deepEqual(place(added), ['M5', 'missed', { x_mm: -60, y_mm: 170 }]);
    // Corrected to a score, it was not where the miss landed.
    const { data: fixed } = await host.ask('edit_dart', { dart_id: added.id, set: { score: { segment: 5, ring: 'double' } } }, 'dart_updated');
    assert.equal(fixed.score.label, 'D5');
    assert.ok(Math.hypot(fixed.position.x_mm, fixed.position.y_mm) < 170);
    host.close();
  } finally {
    await board.close();
  }
});

test('a run without darts says that they are all that is missing', () => {
  const lines = (r) => { const out = []; printReport({ results: [], steps: [], ...r }, (l) => out.push(l)); return out.join('\n'); };
  const next = (need) => ({ n: 0, name: 'not yet compatible', next: { level: 1, name: 'Compatible', need } });
  const darts = 'a session with real darts (--throw)';
  assert.match(lines({ level: next([darts]) }), /All checks without darts passed[\s\S]*Level: none yet/);
  assert.doesNotMatch(lines({ level: next(['capability add_dart', darts]) }), /All checks without darts passed/);
  assert.doesNotMatch(lines({ level: next([darts]), steps: [{ id: 'B14', ok: false, text: '' }] }), /All checks without darts passed/);
  assert.match(lines({ level: { n: 1, name: 'AnyDart Compatible', next: null }, steps: [{ id: 'accuracy', ok: false, text: '' }] }), /not where the darts landed/);
});
