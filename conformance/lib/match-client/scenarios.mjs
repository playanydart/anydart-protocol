// SPDX-License-Identifier: Apache-2.0
// Ordered 6-phase Match API v0.2 client conformance scenario driver.
// Coordinates Phase 1 (discovery/start/M9), Phase 2 (Visit 1 scoring faults + M13 stale + M6c 409 close),
// Phase 3 (3a restart, 3b seq gap + stray + M20 send-back/amend, Visit 3 M19 override + 3c/3d reconnects + M5 429 close),
// Phase 4 (Visit 4 M20 amend_requested), Phase 5 (Visit 5+ checkout & M22), and Phase 6 (TEST02-TEST05 fatal M12).

import { randomBytes } from 'node:crypto';
import { createChecker } from './checker.mjs';
import { createMockHub } from './mock-hub.mjs';

const S20 = Object.freeze({ segment: 20, ring: 'single', multiplier: 1, total: 20, label: 'S20' });
const T20 = Object.freeze({ segment: 20, ring: 'triple', multiplier: 3, total: 60, label: 'T20' });

export const FATAL_CODE_FOR_MODE = Object.freeze({
  revoked: 'TEST02',
  '426': 'TEST03',
  '401': 'TEST04',
  unknown: 'TEST05',
});

/**
 * Starts the 6-phase Match API conformance server and returns control handles + completion promise.
 * @param {{
 *   port?: number,
 *   host?: string,
 *   auto?: boolean,
 *   oauth?: boolean | object,
 *   headless?: boolean,
 *   testStall?: boolean,
 *   fatal?: 'revoked' | '426' | '401' | 'unknown',
 *   token?: string,
 *   say?: (line: string) => void,
 *   backstopMs?: number,
 *   retryAfterSec?: number,
 *   beatMs?: number,
 *   fatalWaitMs?: number,
 *   syncDeadlineMs?: number,
 *   waitDeadlineMs?: number,
 *   stallDeadlineMs?: number,
 *   mode?: string | null,
 * }} [opts]
 */
export async function startMatchClientScenario(opts = {}) {
  const port = opts.port ?? 8780;
  const host = opts.host ?? '127.0.0.1';
  const auto = Boolean(opts.auto);
  const headless = Boolean(opts.headless);
  const testStall = Boolean(opts.testStall);
  const fatalMode = opts.fatal ?? 'revoked';
  const fatalCode = FATAL_CODE_FOR_MODE[fatalMode];
  if (!fatalCode) {
    throw new Error(`unknown --fatal mode "${fatalMode}" (expected: ${Object.keys(FATAL_CODE_FOR_MODE).join(', ')})`);
  }
  const say = opts.say ?? (() => {});
  const backstopMs = opts.backstopMs ?? (auto ? 3000 : 8000);
  const retryAfterSec = opts.retryAfterSec ?? 1;
  const beatMs = opts.beatMs ?? 80;
  const fatalWaitMs = opts.fatalWaitMs ?? 3000;
  const syncDeadlineMs = opts.syncDeadlineMs ?? 500;
  const waitDeadlineMs = opts.waitDeadlineMs ?? (auto ? 6000 : 0);
  const stallDeadlineMs = opts.stallDeadlineMs ?? 4500;
  const declaredMode = opts.mode ?? null;
  if (declaredMode !== null && !['auto', 'manual', 'both'].includes(declaredMode)) {
    throw new Error(`unknown --mode "${declaredMode}" (expected: auto, manual, both)`);
  }

  /** @type {Set<NodeJS.Timeout>} */
  const timers = new Set();
  const later = (ms, fn) => {
    const t = setTimeout(() => { timers.delete(t); fn(); }, ms);
    t.unref();
    timers.add(t);
    return t;
  };
  const cancelTimer = (t) => { if (t) { clearTimeout(t); timers.delete(t); } };

  let resolveDone;
  const done = new Promise((r) => { resolveDone = r; });
  let finished = false;
  const finishRun = () => {
    if (finished) return;
    finished = true;
    for (const t of timers) clearTimeout(t);
    timers.clear();
    resolveDone(hub.checker.report({ mode: 'live' }));
  };

  const s = {
    mainMatchId: /** @type {string | null} */ (null),
    fatalMatchId: /** @type {string | null} */ (null),
    extraInjected: false,
    phase: 'init',
    v1ScoringAttempt: 0,
    v1PutCount: 0,
    v1StaleInjected: false,
    v1CloseProbed: false,
    v1Backstop: /** @type {NodeJS.Timeout | null} */ (null),
    v3cInjected: false,
    v3cSynced: false,
    v3cBoardOk: false,
    v3cBaselineRev: 0,
    v3cBaselineDartIds: /** @type {string[]} */ ([]),
    v3cSyncTimer: /** @type {NodeJS.Timeout | null} */ (null),
    v3cValidPut: false,
    v3dInjected: false,
    v3dResetSent: false,
    v3CloseProbed: false,
    v3HoldCount: 0,
    v3RateLimitUntil: 0,
    v3Backstop: /** @type {NodeJS.Timeout | null} */ (null),
    sawStray: false,
    waitingForStray: false,
    initialClaimChecked: false,
    phase3aBoardWait: false,
    stallDone: !testStall,
    waitTimer: /** @type {NodeJS.Timeout | null} */ (null),
    phase3bStarted: false,
    phase3bGapReopened: false,
    phase3bSendBackDone: false,
    phase3bVisit2Closed: false,
    phase4Started: false,
    fatalDelivered: false,
    p2Seq: 0,
  };

  const clearWait = () => { cancelTimer(s.waitTimer); s.waitTimer = null; s.waitingForStray = false; };
  const armWait = (ruleId, message, ms = waitDeadlineMs) => {
    clearWait();
    if (ms > 0) {
      s.waitTimer = later(ms, () => {
        s.waitTimer = null;
        if (!finished) {
          if (ruleId) hub.checker.recordFailure(ruleId, message);
          else hub.checker.recordNote(message);
          finishRun();
        }
      });
    }
  };
  const armV3Backstop = (mid) => {
    if (s.v3Backstop) return;
    s.v3Backstop = later(backstopMs, () => {
      s.v3Backstop = null;
      const cur = hub.matches.get(mid);
      if (cur && cur.open_visit?.visit_no === 3) {
        hub.closeOpenVisit(cur, 'hub_complete');
        runPhase4();
      }
    });
  };

  const isMainAuto = () => {
    const m = s.mainMatchId ? hub.matches.get(s.mainMatchId) : null;
    return m?.seats?.p1?.input === 'auto';
  };
  const isMainPerDart = () => {
    const m = s.mainMatchId ? hub.matches.get(s.mainMatchId) : null;
    return m?.open_visit?.input !== 'quick_total' && (s.v1PutCount > 0 || m?.visits?.some((v) => v.seat === 'p1' && v.input !== 'quick_total'));
  };

  function schedulePhase3a() {
    if (s.phase !== 'v1') return;
    s.phase = '3a_wait_reconnect';
    say('  [Phase 3a] Injecting going_away restart after Visit 1 (expect ?since= reconnect + PUT /board if auto)...');
    armWait('M10', 'client did not reconnect with ?since= after Phase 3a going_away restart');
    later(beatMs, () => {
      if (s.mainMatchId && !finished) hub.injectGoingAway(s.mainMatchId, 'restart', true);
    });
  }

  function maybeStartPhase3b() {
    if (s.phase3bStarted || !s.mainMatchId || finished) return;
    if (s.phase !== '3a_reconnected') return;
    if (isMainAuto() && s.phase3aBoardWait) return;
    if (!s.stallDone) {
      s.phase = '3a_stall_wait';
      say('  [Phase 3a / --test-stall] Stalling match stream keep-alives (expect ?since= reconnect within 4.5s)...');
      hub.stallStream(s.mainMatchId);
      armWait('M10', 'client did not detect stalled stream and reconnect with ?since= under --test-stall', stallDeadlineMs);
      return;
    }
    s.phase3bStarted = true;
    s.phase = '3b_wait_gap';
    say('  [Phase 3b] Injecting durable seq gap during Visit 2 (expect reopen without ?since=)...');
    armWait('M11', 'client did not reopen stream without ?since= after Phase 3b durable seq gap');
    later(beatMs, () => {
      if (s.mainMatchId && !finished) hub.injectSeqGap(s.mainMatchId);
    });
  }

  function maybeFinishVisit2() {
    if (s.phase3bVisit2Closed || !s.mainMatchId || finished) return;
    if (!s.phase3bGapReopened || !s.phase3bSendBackDone) return;
    if (isMainAuto() && !s.sawStray) {
      say('  [Phase 3b] Waiting for POST /stray (leave stray dart in board until Turn 3 shows waiting_clear)...');
      armWait(null, 'auto client did not send POST /stray before wait deadline (M18 unexercised)');
      s.waitingForStray = true;
      return;
    }
    clearWait();
    const m = hub.matches.get(s.mainMatchId);
    if (!m || m.status !== 'live' || m.open_visit?.seat !== 'p2' || m.open_visit?.visit_no !== 2) return;
    s.phase3bVisit2Closed = true;
    say('  [Phase 3b] Opponent plays Visit 2 and immediately amends it (M20 part 2)...');
    hub.playOpponentVisit(s.mainMatchId, [{ id: `p2-${++s.p2Seq}`, state: 'in_board', score: S20, source: 'entered' }]);
    hub.opponentAmendVisit(s.mainMatchId, 2, [{
      id: `p2-${++s.p2Seq}`, state: 'in_board', score: T20, source: 'corrected', corrected_from: S20,
    }]);
    s.phase = 'v3';
    if (isMainAuto()) say('  [Phase 3 / Visit 3] Turn 3 is waiting_clear: send PUT /board override:true (M19 step 2), then score Visit 3.');
    else say('  [Phase 3 / Visit 3] Score Visit 3 (will exercise mid-visit restart 3c, reset 3d, and 429 close).');
  }

  function maybeStartPhase3d() {
    if (s.v3dInjected || !s.mainMatchId || finished) return;
    if (s.phase !== '3c_reconnected') return;
    if (isMainAuto() && !s.v3cBoardOk) return;
    if (isMainPerDart() && !s.v3cSynced) return;
    clearWait();
    s.v3dInjected = true;
    s.phase = '3d_wait_reset';
    say('  [Phase 3d] Injecting restart that answers match_full { reset: true } (M10c)...');
    armWait('M10', 'client did not reconnect with ?since= after Phase 3d restart');
    later(beatMs, () => {
      if (s.mainMatchId && !finished) hub.injectGoingAway(s.mainMatchId, 'restart', true);
    });
  }

  function runPhase4() {
    if (s.phase4Started || !s.mainMatchId || finished) return;
    s.phase4Started = true;
    s.phase = 'phase4';
    const mid = s.mainMatchId;
    say('  [Phase 4] Opponent Visit 4: casual amend_requested on Visit 2 (M20 part 3), then plays Visit 4...');
    later(beatMs, () => {
      if (finished) return;
      const aid = hub.opponentRequestAmend(mid, 2, [{
        id: `p2-${++s.p2Seq}`, state: 'in_board', score: S20, source: 'corrected', corrected_from: T20,
      }]);
      later(beatMs * 2, () => {
        if (finished) return;
        if (aid !== null) hub.opponentCancelAmend(mid, aid);
        const m = hub.matches.get(mid);
        if (m && m.status === 'live' && m.open_visit?.seat === 'p2') {
          hub.playOpponentVisit(mid, [{ id: `p2-${++s.p2Seq}`, state: 'in_board', score: S20, source: 'entered' }]);
        }
        s.phase = 'v5';
        say('  [Phase 5] Finish the 501 leg (Visit 5+ checkout -> match_finished, M22).');
      });
    });
  }

  function scheduleFatalFinish() {
    if (s.fatalDelivered) return;
    s.fatalDelivered = true;
    say(`  [Phase 6] Fatal probe (${fatalMode}) delivered; observing ${fatalWaitMs}ms quiet window for M12...`);
    later(fatalWaitMs, finishRun);
  }

  const token = opts.token ?? `adt_${randomBytes(18).toString('hex')}`;
  const checker = createChecker({ expectedToken: token, oauth: Boolean(opts.oauth), headless, testStall, mode: declaredMode });

  const hub = createMockHub({
    token,
    autoMode: auto,
    testStall,
    oauth: opts.oauth,
    checker,
    onBeforeRoute: async (ctx) => {
      const { method, pathname, req, res, reqId, rawUrl, body, rawBodyBytes, sendJson } = ctx;
      const mHit = /^\/api\/v0\/match\/([^/]+)(?:\/(.*))?$/.exec(pathname);
      if (!mHit) return false;
      const mid = mHit[1];
      const sub = mHit[2] || '';

      // Phase 6 HTTP fatal probes (426 on TEST03, 401 on TEST04)
      if (mid === s.fatalMatchId && (fatalMode === '426' || fatalMode === '401') && !s.fatalDelivered) {
        if (fatalMode === '426') {
          sendJson(426, { error: { code: 'client_too_old', message: 'Update the app to keep playing.', req_id: reqId } }, { probe: 'fatal' });
        } else {
          sendJson(401, { error: { code: 'unauthorized', message: 'Sign in again.', req_id: reqId } }, { probe: 'fatal' });
        }
        scheduleFatalFinish();
        return true;
      }

      if (mid !== s.mainMatchId) return false;
      const m = hub.matches.get(mid);
      if (!m || m.status !== 'live') return false;

      // Phase 2: Visit 1 first scoring call of ANY kind (PUT /darts, POST /dart, POST /total)
      const isV1Score = (method === 'PUT' && sub === 'visit/1/darts')
        || (method === 'POST' && (sub === 'visit/1/dart' || sub === 'visit/1/total'));
      if (isV1Score && s.v1ScoringAttempt < 4) {
        const attempt = s.v1ScoringAttempt;
        s.v1ScoringAttempt += 1;
        if (attempt === 0) {
          sendJson(503, { error: { code: 'x_conformance_temp', message: 'Temporary conformance probe.', req_id: reqId } }, { probe: '6b', retryAfter: retryAfterSec });
          return true;
        }
        if (attempt === 1) {
          res.writeHead(502, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end('<html><body>Bad Gateway</body></html>');
          hub.checker.recordHttp({
            ts: ctx.ts, reqId, method, url: rawUrl, headers: req.headers, body, rawBodyBytes,
            status: 502, probe: '6a',
          });
          return true;
        }
        if (attempt === 2) {
          sendJson(504, { error: { code: 'overloaded', message: 'Gateway timeout probe.', req_id: reqId } });
          return true;
        }
        // attempt === 3: mid-request dropped connection
        hub.checker.recordHttp({
          ts: ctx.ts, reqId, method, url: rawUrl, headers: req.headers, body, rawBodyBytes,
          dropped: true, probe: 'drop',
        });
        req.socket.destroy();
        return true;
      }

      // Phase 2: 2nd PUT /visit/1/darts injects one stale:true with bumped rev (M13)
      if (method === 'PUT' && sub === 'visit/1/darts' && m.open_visit?.visit_no === 1) {
        if (s.v1PutCount >= 1 && !s.v1StaleInjected && body && typeof body === 'object') {
          s.v1StaleInjected = true;
          const clientRev = Number(body.rev) || m.open_visit.rev;
          m.open_visit.rev = Math.max(m.open_visit.rev, clientRev) + 2;
          sendJson(200, { visit: m.open_visit, stale: true });
          return true;
        }
      }

      // Phase 2: Visit 1 first close -> 409 unknown not_now reason (M6c + M5 non-retry) + post-probe backstop
      if (method === 'POST' && sub === 'visit/1/close' && m.open_visit?.visit_no === 1 && !s.v1CloseProbed) {
        s.v1CloseProbed = true;
        sendJson(409, { error: { code: 'not_now', reason: 'x_conformance_probe', message: 'Try again.', req_id: reqId } }, { probe: '6c' });
        if (isMainAuto()) {
          say('  [Phase 2 / M19] Visit 1 close returned 409: press Next (manual close) to finish Visit 1.');
        } else say('  [Phase 2] Visit 1 close returned 409 on purpose: wait a moment, then close it again (press Next).');
        s.v1Backstop = later(backstopMs, () => {
          const cur = hub.matches.get(mid);
          if (cur && cur.open_visit?.visit_no === 1) {
            hub.closeOpenVisit(cur, 'hub_complete');
            schedulePhase3a();
          }
        });
        return true;
      }

      // Phase 3c: enforce M10b per-dart PUT /darts full-list re-send with higher rev right after resumed
      if (s.phase === '3c_reconnected' && !s.v3cSynced && m.open_visit?.visit_no === 3) {
        if (method === 'POST' && (sub === 'visit/3/dart' || sub === 'visit/3/total')) {
          cancelTimer(s.v3cSyncTimer);
          s.v3cSyncTimer = null;
          s.v3cSynced = true;
          hub.checker.recordFailure('M10', 'after mid-visit resumed, per-dart client must re-send whole local list via PUT /visit/3/darts before sending another scoring call');
        } else if (method === 'PUT' && sub === 'visit/3/darts') {
          const rev = Number(body?.rev ?? 0);
          const ids = new Set(Array.isArray(body?.darts) ? body.darts.map((d) => d?.id).filter(Boolean) : []);
          const hasAllPrior = s.v3cBaselineDartIds.every((id) => ids.has(id));
          if (rev > s.v3cBaselineRev && hasAllPrior) {
            s.v3cValidPut = true;
          } else {
            cancelTimer(s.v3cSyncTimer);
            s.v3cSyncTimer = null;
            s.v3cSynced = true;
            hub.checker.recordFailure('M10', rev <= s.v3cBaselineRev
              ? `mid-visit resumed PUT /visit/3/darts did not raise rev (${rev} <= ${s.v3cBaselineRev})`
              : 'mid-visit resumed PUT /visit/3/darts omitted previously stored darts');
          }
        }
      }

      // Phase 3: hold Visit 3 open via 429 until Phase 3d reset:true is delivered, then probe M5 429 close
      if (method === 'POST' && sub === 'visit/3/close' && m.open_visit?.visit_no === 3) {
        if (!s.v3cInjected) {
          // Empty Visit 3 close (no scoring call sent first): kick off Phase 3c now instead of holding 429 forever.
          s.v3cInjected = true;
          s.phase = '3c_wait_reconnect';
          say('  [Phase 3c] Visit 3 close before scoring call: injecting mid-visit restart (M10b)...');
          armWait('M10', 'client did not reconnect with ?since= after Phase 3c mid-visit restart');
          later(beatMs, () => {
            if (s.mainMatchId && !finished) hub.injectGoingAway(s.mainMatchId, 'restart', true);
          });
        }
        if (!s.v3dResetSent && s.v3HoldCount < 6) {
          s.v3HoldCount += 1;
          s.v3CloseProbed = true;
          s.v3RateLimitUntil = Math.max(s.v3RateLimitUntil, Date.now() + retryAfterSec * 1000);
          sendJson(429, { error: { code: 'rate_limited', message: 'Too many requests. Try again shortly.', req_id: reqId } }, { retryAfter: retryAfterSec });
          return true;
        }
        if (!s.v3CloseProbed) {
          s.v3CloseProbed = true;
          s.v3RateLimitUntil = Math.max(s.v3RateLimitUntil, Date.now() + retryAfterSec * 1000);
          sendJson(429, { error: { code: 'rate_limited', message: 'Too many requests. Try again shortly.', req_id: reqId } }, { retryAfter: retryAfterSec });
          armV3Backstop(mid);
          return true;
        }
      }

      return false;
    },

    onStreamOpen: async ({ match, sinceParam }) => {
      // Phase 6 stream fatal probes
      if (match.id === s.fatalMatchId) {
        if ((fatalMode === '426' || fatalMode === '401') && !s.fatalDelivered) {
          return { handled: false };
        }
        if ((fatalMode === 'revoked' || fatalMode === 'unknown') && !s.fatalDelivered) {
          return {
            afterOpen: () => {
              later(beatMs, () => {
                if (finished) return;
                const reason = fatalMode === 'revoked' ? 'revoked' : 'x_conformance_fatal';
                hub.injectGoingAway(match.id, reason, false);
                scheduleFatalFinish();
              });
            },
          };
        }
      }

      if (match.id !== s.mainMatchId) return null;

      // Phase 1: inject _conformance_extra on first match_full (M9)
      if (!s.extraInjected && sinceParam === null) {
        s.extraInjected = true;
        return { extraField: { _conformance_extra: true } };
      }

      // Phase 3a: client reconnected with ?since= after Visit 1 restart
      if (s.phase === '3a_wait_reconnect' && sinceParam !== null) {
        clearWait();
        s.phase = '3a_reconnected';
        s.phase3aBoardWait = isMainAuto();
        return {
          afterOpen: () => {
            if (s.phase3aBoardWait) armWait('M17', 'auto client did not send PUT /board after Phase 3a stream reconnect');
            else maybeStartPhase3b();
          },
        };
      }

      // Phase 3a (--test-stall): client detected stalled stream and reconnected with ?since=
      if (s.phase === '3a_stall_wait' && sinceParam !== null) {
        clearWait();
        s.stallDone = true;
        s.phase = '3a_reconnected';
        s.phase3aBoardWait = isMainAuto();
        return {
          afterOpen: () => {
            if (s.phase3aBoardWait) armWait('M17', 'auto client did not send PUT /board after --test-stall stream reconnect');
            else maybeStartPhase3b();
          },
        };
      }

      // Phase 3b: client reopened WITHOUT since after seq gap (M11)
      if (s.phase === '3b_wait_gap' && sinceParam === null) {
        clearWait();
        s.phase = '3b_gap_reopened';
        s.phase3bGapReopened = true;
        return {
          afterOpen: () => {
            later(beatMs, () => {
              if (finished || !s.mainMatchId) return;
              say('  [Phase 3b] Opponent sends back Visit 1 (M20 part 1)...');
              const sbId = hub.opponentSendBack(s.mainMatchId, 1);
              later(beatMs * 2, () => {
                if (finished || !s.mainMatchId) return;
                if (sbId !== null) hub.opponentCancelSendBack(s.mainMatchId, sbId);
                s.phase3bSendBackDone = true;
                maybeFinishVisit2();
              });
            });
          },
        };
      }

      // Phase 3c: client reconnected mid-visit with ?since= (resumed, NO reset)
      if (s.phase === '3c_wait_reconnect' && sinceParam !== null) {
        clearWait();
        s.phase = '3c_reconnected';
        s.v3cBoardOk = !isMainAuto();
        s.v3cBaselineRev = match.open_visit?.rev ?? 0;
        s.v3cBaselineDartIds = (match.open_visit?.darts ?? []).map((d) => d.dart?.id).filter(Boolean);
        s.v3cSynced = !isMainPerDart();
        s.v3cValidPut = false;
        const rateLimitRem = Math.max(0, s.v3RateLimitUntil - Date.now());
        const effectiveSyncMs = syncDeadlineMs + rateLimitRem;
        return {
          afterOpen: () => {
            if (!s.v3cBoardOk) {
              armWait('M17', 'auto client did not send PUT /board after Phase 3c stream reconnect');
            }
            if (!s.v3cSynced) {
              s.v3cSyncTimer = later(effectiveSyncMs, () => {
                s.v3cSyncTimer = null;
                if (!s.v3cSynced && s.phase === '3c_reconnected' && !finished) {
                  s.v3cSynced = true;
                  if (s.v3cBaselineDartIds.length > 0) {
                    hub.checker.recordFailure('M10', 'per-dart client did not re-send its open visit via PUT /visit/3/darts right after mid-visit resumed');
                  }
                  maybeStartPhase3d();
                }
              });
            }
            maybeStartPhase3d();
          },
        };
      }

      // Phase 3d: answer ?since= with match_full { reset: true } (M10c)
      if (s.phase === '3d_wait_reset' && !s.v3dResetSent) {
        clearWait();
        s.v3dResetSent = true;
        s.phase = 'v3_ready_close';
        return {
          forceReset: true,
          afterOpen: () => {
            if (isMainAuto() && !headless) {
              say('  [Phase 3d / M19] Interactive auto seat: switch to manual (POST /seat/claim input:manual) before closing Visit 3.');
            }
            if (s.v3CloseProbed) armV3Backstop(match.id);
          },
        };
      }

      return null;
    },

    onAfterRoute: ({ method, pathname, status, responseBody }) => {
      if (status >= 400) return;
      // Track accepted or created matches
      if (method === 'POST' && /^\/api\/v0\/challenge\/([^/]+)\/accept$/.test(pathname)) {
        const m = responseBody?.match;
        if (m?.id) {
          const obj = hub.matches.get(m.id);
          if (obj?.fatal) s.fatalMatchId = m.id;
          else if (!s.mainMatchId) s.mainMatchId = m.id;
        }
        return;
      }
      if (method === 'POST' && pathname === '/api/v0/challenge' && responseBody?.match?.id && !s.mainMatchId) {
        s.mainMatchId = responseBody.match.id;
        return;
      }

      const mHit = /^\/api\/v0\/match\/([^/]+)(?:\/(.*))?$/.exec(pathname);
      if (!mHit || mHit[1] !== s.mainMatchId) return;
      const mid = mHit[1];
      const sub = mHit[2] || '';
      const m = hub.matches.get(mid);
      if (!m) return;

      // Phase 1: match started -> emit hidden durable event + x_conformance_probe (M9)
      if (method === 'POST' && sub === 'ready' && m.status === 'live' && s.phase === 'init') {
        s.phase = 'v1';
        if (isMainAuto()) {
          say('  [Phase 2] Score Visit 1; press Next (manual close) on Visit 1 to exercise M19 step 1.');
        }
        later(beatMs, () => {
          if (finished || !s.mainMatchId) return;
          hub.emitMatchEvent(m, 'hidden', null, { durable: true });
          hub.emitMatchEvent(m, 'x_conformance_probe', { probe: true }, { durable: false });
        });
        return;
      }

      if (method === 'PUT' && sub === 'visit/1/darts' && status === 200) {
        s.v1PutCount += 1;
        return;
      }

      if (method === 'POST' && sub === 'visit/1/close' && status === 200) {
        cancelTimer(s.v1Backstop);
        s.v1Backstop = null;
        schedulePhase3a();
        return;
      }

      // Enforce declared --mode on initial TEST01 seat/claim if set
      if (method === 'POST' && sub === 'seat/claim' && !s.initialClaimChecked) {
        s.initialClaimChecked = true;
        const gotInput = m.seats.p1.input;
        if (declaredMode === 'auto' && gotInput !== 'auto') {
          hub.checker.recordFailure('M17', `--mode auto expected initial seat/claim input "auto", got "${gotInput}"`);
        } else if (declaredMode === 'manual' && gotInput !== 'manual') {
          hub.checker.recordFailure('M14', `--mode manual expected initial seat/claim input "manual", got "${gotInput}"`);
        }
        return;
      }

      if (method === 'PUT' && sub === 'board' && status === 200) {
        if (s.phase === '3a_reconnected' && s.phase3aBoardWait) {
          clearWait();
          s.phase3aBoardWait = false;
          maybeStartPhase3b();
        } else if (s.phase === '3c_reconnected' && !s.v3cBoardOk) {
          clearWait();
          s.v3cBoardOk = true;
          maybeStartPhase3d();
        }
        return;
      }

      if (method === 'POST' && sub === 'stray' && status === 200) {
        if (s.waitingForStray) clearWait();
        s.sawStray = true;
        maybeFinishVisit2();
        return;
      }

      // Phase 3c: Visit 3 scoring call triggers mid-visit restart, and post-3c PUT /darts marks M10b
      const isV3Score = (method === 'PUT' && sub === 'visit/3/darts')
        || (method === 'POST' && (sub === 'visit/3/dart' || sub === 'visit/3/total'));
      if (isV3Score && status === 200) {
        if (!s.v3cInjected) {
          s.v3cInjected = true;
          s.phase = '3c_wait_reconnect';
          say('  [Phase 3c] Injecting mid-visit restart without reset (M10b)...');
          armWait('M10', 'client did not reconnect with ?since= after Phase 3c mid-visit restart');
          later(beatMs, () => {
            if (s.mainMatchId && !finished) hub.injectGoingAway(s.mainMatchId, 'restart', true);
          });
        } else if (s.phase === '3c_reconnected') {
          if (method === 'PUT' && sub === 'visit/3/darts' && s.v3cValidPut && !s.v3cSynced) {
            cancelTimer(s.v3cSyncTimer);
            s.v3cSyncTimer = null;
            s.v3cSynced = true;
            hub.checker.recordStream({ type: 'resumed_mid_visit_synced', matchId: mid });
            maybeStartPhase3d();
          } else if (s.v3cSynced) {
            maybeStartPhase3d();
          }
        }
        return;
      }

      if (method === 'POST' && sub === 'visit/3/close' && status === 200) {
        cancelTimer(s.v3Backstop);
        s.v3Backstop = null;
        runPhase4();
        return;
      }

      // Phase 5+: after any p1 visit >= 5 closes without winning, p2 plays S20 so p1 can keep going
      const vClose = /^visit\/([1-9][0-9]*)\/close$/.exec(sub);
      if (method === 'POST' && vClose && Number(vClose[1]) >= 5 && status === 200) {
        if (m.status === 'finished') {
          s.phase = 'phase6_wait_fatal';
          say(`  [Phase 6] Match finished! Now open challenge ${fatalCode} for the fatal-end probe (${fatalMode}).`);
        } else if (m.open_visit?.seat === 'p2') {
          later(beatMs, () => {
            if (finished) return;
            const cur = hub.matches.get(mid);
            if (cur && cur.status === 'live' && cur.open_visit?.seat === 'p2') {
              hub.playOpponentVisit(mid, [{ id: `p2-${++s.p2Seq}`, state: 'in_board', score: S20, source: 'entered' }]);
            }
          });
        }
        return;
      }

      if (m.status === 'finished' && s.phase !== 'phase6_wait_fatal' && s.phase !== 'done') {
        s.phase = 'phase6_wait_fatal';
        say(`  [Phase 6] Match finished! Now open challenge ${fatalCode} for the fatal-end probe (${fatalMode}).`);
      }
    },
  });

  const started = await hub.start(port, host);
  say(`AnyDart Match API conformance server listening on ${started.url}`);
  say(`  Token: ${started.token}`);
  say(`  Main match code: TEST01 | Fatal probe (${fatalMode}): ${fatalCode}${declaredMode ? ` | Mode: ${declaredMode}` : ''}`);
  say('  This hub makes errors on purpose, to see how the app copes. A 409 on the first close (Next) and a 429 on Visit 3 are part of the test.');

  async function stop() {
    for (const t of timers) clearTimeout(t);
    timers.clear();
    await hub.stop();
  }

  return {
    hub,
    url: started.url,
    port: started.port,
    token: started.token,
    fatalCode,
    fatalMode,
    state: s,
    done,
    finishEarly: finishRun,
    stop,
  };
}

/**
 * Prints a human-readable Match API client conformance summary and returns true iff the run passed.
 * @param {Record<string, any>} report
 * @param {(line: string) => void} [say]
 */
export function printMatchClientReport(report, say = console.log) {
  say(`\nMatch API client conformance (${report.mode || 'live'}) -> verdict: ${report.verdict}`);
  if (report.error) say(`  error: ${report.error}`);
  const failed = (report.results ?? []).filter((r) => r.status === 'fail');
  for (const r of failed) {
    say(`  FAIL ${r.id} (${r.level}): ${(r.errors ?? []).join('; ')}`);
  }
  if ((report.unexercised_must ?? []).length > 0) {
    say(`  unexercised MUST: ${report.unexercised_must.join(', ')}`);
  }
  return report.verdict === 'pass' || report.verdict === 'log_ok';
}
