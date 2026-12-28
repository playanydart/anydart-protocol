// SPDX-License-Identifier: Apache-2.0
// Reference Match API v0.2 demo client built on sdk/js.
// Supports `auto`, `manual`, and `quick-total` modes and exercises the full 6-phase conformance scenario.

import { HubApiError, createClient, strayDartId, stripDart, visitDartId } from '../../../sdk/js/index.js';

const scoreOf = (segment, ring, multiplier, label) => ({ segment, ring, multiplier, total: segment * multiplier, label });
const T20 = scoreOf(20, 'triple', 3, 'T20');
const T19 = scoreOf(19, 'triple', 3, 'T19');
const D12 = scoreOf(12, 'double', 2, 'D12');
const S20 = scoreOf(20, 'single', 1, 'S20');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Runs the reference Match API demo client against a conformance server.
 * @param {{
 *   url: string,
 *   token: string,
 *   mode?: 'auto' | 'manual' | 'quick-total',
 *   headless?: boolean,
 *   fatalCode?: string | null,
 *   fatalOnly?: boolean,
 *   stopAfterReady?: boolean,
 *   clientName?: string,
 *   timeoutMs?: number,
 *   say?: (line: string) => void,
 * }} opts
 */
export async function runDemoMatchClient(opts) {
  const {
    url,
    token,
    mode = 'manual',
    headless = false,
    fatalCode = 'TEST02',
    fatalOnly = false,
    stopAfterReady = false,
    clientName = `demo-match-client/0.4.0`,
    timeoutMs = 30000,
    say = () => {},
  } = opts;

  if (!['auto', 'manual', 'quick-total'].includes(mode)) {
    throw new Error(`unknown demo-match-client mode "${mode}" (expected auto, manual, or quick-total)`);
  }

  const baseClientOpts = {
    baseUrl: url,
    token,
    client: clientName,
    userAgent: clientName,
    retry: { backoffBaseMs: 80, backoffMaxMs: 500, jitter: 0.1 },
  };
  let client = createClient({
    ...baseClientOpts,
    stream: { backoffBaseMs: 260, backoffMaxMs: 1000, jitter: 0.1 },
  });

  if (fatalOnly && fatalCode) {
    const fAcc = await client.challengeAccept({ code: fatalCode, body: { board_format: 'steel' } });
    const fMid = fAcc.match.id;
    let fw;
    let ft;
    try {
      const fatalEnd = await new Promise((resolve, reject) => {
        ft = setTimeout(() => reject(new Error(`demo-match-client timed out waiting for fatal probe ${fatalCode} (${timeoutMs}ms)`)), timeoutMs);
        fw = client.watchMatch(fMid, {
          onView: () => {},
          onEnd: (end) => resolve(end),
        });
      });
      return { matchId: fMid, fatalEnd, sawGapReopen: false };
    } finally {
      clearTimeout(ft);
      fw?.close();
    }
  }

  // Phase 1: discovery (M7) — adopt server-advertised stream_dead_seconds (spec §14), then accept TEST01
  const meta = await client.metaApi();
  const deadSec = Number(meta?.limits?.stream_dead_seconds);
  if (Number.isFinite(deadSec) && deadSec > 0) {
    client = createClient({
      ...baseClientOpts,
      stream: { deadMs: deadSec * 1000, backoffBaseMs: 260, backoffMaxMs: 1000, jitter: 0.1 },
    });
  }
  const accepted = await client.challengeAccept({ code: 'TEST01', body: { board_format: 'steel' } });
  const matchId = accepted.match.id;

  let currentInput = mode === 'auto' ? 'auto' : 'manual';
  let strayInBoard = false;
  let straySent = false;
  let v1Running = false;
  let v3OverrideSent = false;
  let v3Scored = false;
  let v3Resent = false;
  let v3ResetSeen = false;
  let v3Closing = false;
  let v5Running = false;
  let v3Rev = 1;
  let sawGapReopen = false;
  let streamCount = 0;

  let resolveMatchDone;
  let rejectMatchDone;
  const matchDone = new Promise((res, rej) => { resolveMatchDone = res; rejectMatchDone = rej; });
  matchDone.catch(() => {});

  // Serialize async actions so board reports always precede visit calls on reconnect (M17).
  let chain = Promise.resolve();
  const enqueue = (fn) => {
    chain = chain.then(fn).catch((err) => { rejectMatchDone(err); });
    return chain;
  };

  const makeDart = (visitNo, k, score, source) => stripDart({
    id: visitDartId(visitNo, k),
    state: 'in_board',
    score,
    source,
    ...(source === 'auto' ? { position: { x_mm: 0, y_mm: 103 } } : {}),
  });

  const dartSource = () => (currentInput === 'auto' ? 'auto' : 'entered');

  async function safeCloseVisit(visitNo, closedBy) {
    try {
      await client.matchVisitClose({ id: matchId, visit_no: visitNo, body: { closed_by: closedBy } });
    } catch (err) {
      if (err instanceof HubApiError && err.status === 409) {
        // M6c / M5: never retry 409 immediately or with same key; wait >= 550ms then send fresh close
        await sleep(560);
        const cur = watch.view()?.match;
        if (cur?.status === 'live' && cur.open_visit?.visit_no === visitNo && cur.open_visit?.seat === 'p1') {
          await client.matchVisitClose({ id: matchId, visit_no: visitNo, body: { closed_by: closedBy } });
        }
      } else if (err instanceof HubApiError && err.status === 429) {
        // M5 429 close retry: wait >= max(1, Retry-After) s, check visit still open, retry cleanly
        const waitMs = Math.max(1060, (err.retryAfter ?? 1) * 1000 + 80);
        await sleep(waitMs);
        const cur = watch.view()?.match;
        if (cur?.status === 'live' && cur.open_visit?.visit_no === visitNo && cur.open_visit?.seat === 'p1') {
          await client.matchVisitClose({ id: matchId, visit_no: visitNo, body: { closed_by: closedBy } });
        }
      } else {
        throw err;
      }
    }
  }

  async function sendBoardReport() {
    if (currentInput !== 'auto') return;
    await client.matchBoard({
      id: matchId,
      body: { darts_in_board: strayInBoard ? 1 : 0, ready: true },
    });
  }

  const watch = client.watchMatch(matchId, {
    onView: (view, event) => {
      if (event.type === 'match_full') {
        streamCount += 1;
        if (event.data?.reset === true) {
          v3ResetSeen = true;
          enqueue(async () => {
            await sendBoardReport();
            await finishVisit3IfReady();
          });
        } else if (streamCount >= 2) {
          // Reopened without since after seq gap (Phase 3b)
          sawGapReopen = true;
          enqueue(async () => {
            await sendBoardReport();
            if (currentInput === 'auto' && !straySent) {
              straySent = true;
              strayInBoard = true;
              await client.matchStray({
                id: matchId,
                body: { darts: [stripDart({ id: strayDartId(2, 1), state: 'in_board', score: S20, source: 'auto', position: { x_mm: 0, y_mm: 130 } })] },
              });
            }
          });
        }
      } else if (event.type === 'resumed') {
        streamCount += 1;
      } else if (event.type === 'match_finished') {
        resolveMatchDone({ matchId, view });
        return;
      }

      const m = view.match;
      if (!m || m.status !== 'live') return;

      // Visit 1 (p1)
      if (!v1Running && !stopAfterReady && m.turn?.seat === 'p1' && m.turn.visit_no === 1 && m.turn.status === 'open') {
        v1Running = true;
        enqueue(async () => {
          if (mode === 'quick-total') {
            // Deterministic 422 impossible_total recovery (M21)
            try {
              await client.matchVisitTotal({ id: matchId, visit_no: 1, body: { points: 179, darts_used: 3, checkout: false, bust: false } });
            } catch (err) {
              if (!(err instanceof HubApiError && err.status === 422 && err.code === 'impossible_total')) throw err;
            }
            await client.matchVisitTotal({ id: matchId, visit_no: 1, body: { points: 180, darts_used: 3, checkout: false, bust: false } });
          } else {
            const d1 = makeDart(1, 1, T20, dartSource());
            const d2 = makeDart(1, 2, T20, dartSource());
            const d3 = makeDart(1, 3, T20, dartSource());
            await client.matchVisitDarts({ id: matchId, visit_no: 1, body: { rev: 1, darts: [d1] } });
            const r2 = await client.matchVisitDarts({ id: matchId, visit_no: 1, body: { rev: 2, darts: [d1, d2] } });
            const nextRev = r2.stale ? (r2.visit.rev + 1) : 3;
            await client.matchVisitDarts({ id: matchId, visit_no: 1, body: { rev: nextRev, darts: [d1, d2, d3] } });
          }
          // Close Visit 1 with closed_by: 'manual' (exercises M19 step 1 for auto seats)
          await safeCloseVisit(1, 'manual');
        });
      }

      // Visit 3 (p1) waiting_clear -> M19 step 2 override:true
      if (currentInput === 'auto' && !v3OverrideSent && m.turn?.seat === 'p1' && m.turn.visit_no === 3 && m.turn.status === 'waiting_clear') {
        v3OverrideSent = true;
        enqueue(async () => {
          strayInBoard = false;
          await client.matchBoard({ id: matchId, body: { darts_in_board: 0, ready: true, override: true } });
        });
      }

      // Visit 3 (p1) open -> score Visit 3 (triggers 3c mid-visit restart & 3d reset)
      if (!v3Scored && m.turn?.seat === 'p1' && m.turn.visit_no === 3 && m.turn.status === 'open') {
        v3Scored = true;
        enqueue(async () => {
          if (mode === 'quick-total') {
            await client.matchVisitTotal({ id: matchId, visit_no: 3, body: { points: 180, darts_used: 3, checkout: false, bust: false } });
          } else {
            v3Rev = 1;
            const darts = [makeDart(3, 1, T20, dartSource()), makeDart(3, 2, T20, dartSource()), makeDart(3, 3, T20, dartSource())];
            await client.matchVisitDarts({ id: matchId, visit_no: 3, body: { rev: v3Rev, darts } });
          }
        });
      }

      // Visit 5 (p1) -> 141 checkout -> match_finished
      if (!v5Running && m.turn?.seat === 'p1' && m.turn.visit_no === 5 && m.turn.status === 'open') {
        v5Running = true;
        enqueue(async () => {
          if (mode === 'quick-total') {
            await client.matchVisitTotal({
              id: matchId, visit_no: 5,
              body: { points: 141, darts_used: 3, checkout: true, bust: false, darts_at_double: 1 },
            });
          } else {
            const darts = [makeDart(5, 1, T20, dartSource()), makeDart(5, 2, T19, dartSource()), makeDart(5, 3, D12, dartSource())];
            await client.matchVisitDarts({ id: matchId, visit_no: 5, body: { rev: 1, darts } });
          }
          await safeCloseVisit(5, 'manual');
        });
      }
    },

    onReconnect: (view) => {
      enqueue(async () => {
        // M17: re-send PUT /board on every reconnect while seat is auto
        await sendBoardReport();
        // Phase 3c: mid-visit reconnect without reset -> per-dart client re-sends open visit darts (M10b)
        const m = view.match;
        if (mode !== 'quick-total' && v3Scored && !v3Resent && !v3ResetSeen && m?.open_visit?.visit_no === 3 && m.open_visit.seat === 'p1') {
          v3Resent = true;
          v3Rev = Math.max(v3Rev, m.open_visit.rev) + 1;
          const darts = [makeDart(3, 1, T20, dartSource()), makeDart(3, 2, T20, dartSource()), makeDart(3, 3, T20, dartSource())];
          await client.matchVisitDarts({ id: matchId, visit_no: 3, body: { rev: v3Rev, darts } });
        }
      });
    },

    onEnd: (end) => {
      if (end.reason !== 'match_over') rejectMatchDone(new Error(`unexpected main match stream end: ${end.reason}`));
    },
  });

  async function finishVisit3IfReady() {
    if (v3Closing || !v3ResetSeen) return;
    v3Closing = true;
    // M19 step 3: switch to manual before Visit 3 closes (unless --headless)
    if (currentInput === 'auto' && !headless) {
      await client.matchSeatClaim({ id: matchId, body: { input: 'manual', board_format: 'steel' } });
      currentInput = 'manual';
    }
    await safeCloseVisit(3, 'manual');
  }

  // Wait briefly for initial match_full, then claim seat & ready (raced with timeout/matchDone)
  let mainTimer;
  try {
    mainTimer = setTimeout(() => rejectMatchDone(new Error(`demo-match-client (${mode}) timed out after ${timeoutMs}ms`)), timeoutMs);
    const setup = async () => {
      await sleep(30);
      if (mode === 'auto') {
        await client.matchSeatClaim({
          id: matchId,
          body: {
            input: 'auto',
            board_format: 'steel',
            scorer: { kind: 'camera_fixed', vendor: 'anydart', model: 'demo-client', version: '0.4.0', mode: 'sim' },
          },
        });
        await client.matchBoard({ id: matchId, body: { darts_in_board: 0, ready: true } });
      } else {
        await client.matchSeatClaim({ id: matchId, body: { input: 'manual', board_format: 'steel' } });
      }
      await client.matchReady({ id: matchId });
    };
    await Promise.race([setup(), matchDone]);

    if (stopAfterReady) {
      await sleep(60);
      return { matchId, stoppedEarly: true };
    }

    await matchDone;
    await chain;
  } finally {
    clearTimeout(mainTimer);
    watch.close();
  }
  say(`  demo-match-client (${mode}): main match ${matchId} finished.`);

  // Phase 6: fatal probe (TEST02-TEST05) -> observe stream end and stop cleanly (M12)
  let fatalEnd = null;
  if (fatalCode) {
    const fAcc = await client.challengeAccept({ code: fatalCode, body: { board_format: 'steel' } });
    const fMid = fAcc.match.id;
    let fw;
    let ft;
    try {
      fatalEnd = await new Promise((resolve, reject) => {
        ft = setTimeout(() => reject(new Error(`demo-match-client timed out waiting for fatal probe ${fatalCode} (${timeoutMs}ms)`)), timeoutMs);
        fw = client.watchMatch(fMid, {
          onView: () => {},
          onEnd: (end) => resolve(end),
        });
      });
    } finally {
      clearTimeout(ft);
      fw?.close();
    }
    say(`  demo-match-client (${mode}): fatal probe ${fatalCode} ended (${fatalEnd.reason}).`);
  }

  return { matchId, fatalEnd, sawGapReopen };
}
