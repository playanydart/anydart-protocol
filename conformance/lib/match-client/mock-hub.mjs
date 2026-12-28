// SPDX-License-Identifier: Apache-2.0
// Zero-dependency local Match API v0.2 mock hub for client conformance checking.
// Serves all public Meta, core Device Flow OAuth, Account, Challenge, and Match routes with CORS,
// Crockford base-32 code folding, NDJSON streams, X01 scoring, and deterministic fault hooks.

import http from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { capabilities as META_CAPS } from '../match-api/calls-meta.mjs';
import { API_VERSION, RULES_SCHEMAS, SCOPES } from '../match-api/objects.mjs';
import { checkQuickTotalEntry, decomposeQuickTotal } from '../quick-total.mjs';
import { createChecker } from './checker.mjs';
import { createOAuthChecks } from './oauth-checks.mjs';
import { bodyLimitForCall, MAX_DARTS_PER_VISIT, validateRequest } from './schema-check.mjs';
import { cloneState, createState, scoreVisit, x01Module } from './x01.mjs';

const KEPT_DART_KEYS = [
  'id', 'cycle_id', 'n', 'rev', 'ts', 'state', 'score', 'position', 'polar',
  'confidence', 'agreement', 'miss_kind', 'placed', 'source', 'corrected_from',
];
const COMMIT_HEX = '0000000000000000000000000000000000000000';
const BUILD_HEX = '000000000000';
export const MOCK_RULES_BUILD = '0000000000000000';
const SOURCE_URL = 'https://anydart.com/protocol/';
const P1 = Object.freeze({ id: 'u_01j00000000000000000000001', handle: 'conformance_p1', display_name: 'Conformance P1' });
const P2 = Object.freeze({ id: 'u_01j00000000000000000000002', handle: 'conformance_p2', display_name: 'Conformance P2' });
const DEVICE_ID = 'd_01j00000000000000000000001';

export const DEFAULT_X01_RULES = Object.freeze({
  game: 'x01', start: 501, in: 'single', out: 'double', bull: 'split',
  format: Object.freeze({ sets_to_win: 1, legs_to_win: 1 }), throw_order: 'challenger', visit_seconds: null,
});

export const FATAL_CODES = Object.freeze({
  TEST02: 'revoked', TEST03: '426', TEST04: '401', TEST05: 'unknown',
});

/** Crockford base-32 code folding per Match API spec §11. @param {string} raw */
export function foldCode(raw) {
  return String(raw || '').replace(/[ -]/g, '').toUpperCase().replace(/O/g, '0').replace(/[IL]/g, '1');
}

const isoNow = () => new Date().toISOString();
const isoLater = (sec) => new Date(Date.now() + sec * 1000).toISOString();
const idOf = (prefix, n) => `${prefix}_01j${String(n).padStart(23, '0')}`;
const codeOf = (prefix, n) => `${prefix}${String(n).padStart(8 - prefix.length, '0')}`.slice(0, 8);

/** @param {Record<string, unknown>} raw */
function trimDart(raw) {
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const k of KEPT_DART_KEYS) {
    if (raw[k] !== undefined && raw[k] !== null) out[k] = raw[k];
  }
  return out;
}

const credHash = (raw) => createHash('sha256').update(raw, 'utf8').digest('hex').slice(0, 12);

/** @param {string} s */
function safeDecode(s) {
  try { return decodeURIComponent(s); } catch { return null; }
}

const VALID_X01_STARTS = new Set([101, 301, 501, 701, 901, 1101]);
const VALID_MODES = new Set(['single', 'double', 'master']);
const VALID_BULLS = new Set(['split', 'fat']);
const VALID_ORDERS = new Set(['random', 'challenger', 'opponent']);

/** Validates rules supported by the mock hub (1-leg X01). @param {unknown} raw */
function validateMockRules(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, message: 'rules must be an object.' };
  const r = /** @type {Record<string, unknown>} */ (raw);
  if (r.game !== 'x01') return { ok: false, message: 'Mock hub only plays X01.' };
  const start = r.start === undefined ? 501 : Number(r.start);
  if (!VALID_X01_STARTS.has(start)) return { ok: false, message: 'Unsupported X01 start score.' };
  const inMode = r.in === undefined ? 'single' : String(r.in);
  const outMode = r.out === undefined ? 'double' : String(r.out);
  const bull = r.bull === undefined ? 'split' : String(r.bull);
  const order = r.throw_order === undefined ? 'challenger' : String(r.throw_order);
  if (!VALID_MODES.has(inMode) || !VALID_MODES.has(outMode) || !VALID_BULLS.has(bull) || !VALID_ORDERS.has(order)) {
    return { ok: false, message: 'Unsupported X01 rule option.' };
  }
  const fmt = r.format && typeof r.format === 'object' ? /** @type {Record<string, unknown>} */ (r.format) : {};
  const sets = fmt.sets_to_win === undefined ? 1 : Number(fmt.sets_to_win);
  const legs = fmt.legs_to_win === undefined ? 1 : Number(fmt.legs_to_win);
  if (sets !== 1 || legs !== 1) return { ok: false, message: 'Mock hub only plays 1 set, 1 leg X01.' };
  return { ok: true, rules: completeRules(r) };
}

/** @param {Record<string, unknown>} raw */
function completeRules(raw = {}) {
  const fmt = raw.format && typeof raw.format === 'object' ? /** @type {Record<string, unknown>} */ (raw.format) : {};
  return {
    game: 'x01',
    start: Number(raw.start ?? 501),
    in: String(raw.in ?? 'single'),
    out: String(raw.out ?? 'double'),
    bull: String(raw.bull ?? 'split'),
    format: { sets_to_win: Number(fmt.sets_to_win ?? 1), legs_to_win: Number(fmt.legs_to_win ?? 1) },
    throw_order: String(raw.throw_order ?? 'challenger'),
    visit_seconds: raw.visit_seconds === undefined ? null : raw.visit_seconds,
  };
}

/** @param {string} reqId @param {string} code @param {string} message @param {string} [reason] @param {Record<string, unknown>} [details] */
function errBody(reqId, code, message, reason, details) {
  return { error: { code, ...(reason ? { reason } : {}), message, ...(details ? { details } : {}), req_id: reqId } };
}

/**
 * Creates a local Match API v0.2 mock hub bound to a conformance checker.
 * @param {{
 *   token?: string,
 *   checker?: ReturnType<typeof createChecker>,
 *   autoMode?: boolean,
 *   testStall?: boolean,
 *   autoReadyP2?: boolean,
 *   autoAcceptCreated?: boolean,
 *   deviceApproveAfterPolls?: number,
 *   keepaliveMs?: number,
 *   oauth?: boolean | { deviceIntervalSec?: number, slowDownIncrementSec?: number, injectSlowDown?: boolean, deviceScenario?: 'approve' | 'access_denied' | 'expired_token', toleranceRatio?: number, now?: () => number },
 *   oauthHook?: (ctx: any) => Promise<boolean> | boolean,
 *   onBeforeRoute?: (ctx: any) => Promise<any> | any,
 *   onAfterRoute?: (ctx: any) => Promise<void> | void,
 *   onStreamOpen?: (ctx: any) => Promise<any> | any,
 * }} [opts]
 */
export function createMockHub(opts = {}) {
  const token = opts.token ?? `adt_${randomBytes(18).toString('hex')}`;
  const validTokens = new Set([token]);
  const oauthEnabled = Boolean(opts.oauth);
  const checker = opts.checker ?? createChecker({ expectedToken: token, oauth: oauthEnabled });
  const oauthChecks = oauthEnabled
    ? createOAuthChecks({ checker, ...(typeof opts.oauth === 'object' ? opts.oauth : {}) })
    : null;
  const activeOAuthHook = opts.oauthHook ?? oauthChecks?.oauthHook ?? null;
  const autoReadyP2 = opts.autoReadyP2 ?? true;
  const autoAcceptCreated = opts.autoAcceptCreated ?? true;
  const deviceApproveAfterPolls = opts.deviceApproveAfterPolls ?? 1;
  const keepaliveMs = opts.keepaliveMs ?? (opts.testStall ? 750 : 15000);

  let seqIds = 10;
  let reqCounter = 0;
  let streamCounter = 0;
  let deviceName = 'Conformance Device';
  let baseUrl = 'http://127.0.0.1:8780';

  /** @type {Map<string, any>} */
  const challenges = new Map();
  /** @type {Map<string, any>} */
  const matches = new Map();
  /** @type {Map<string, { sig: string, status: number, body: any }>} */
  const idempCache = new Map();
  /** @type {Map<string, { device_code: string, user_code: string, scope: string, polls: number, approved: boolean, token: string }>} */
  const deviceCodes = new Map();
  /** @type {Set<http.ServerResponse>} */
  const accountStreams = new Set();
  /** @type {Set<NodeJS.Timeout>} */
  const timers = new Set();

  const limits = () => ({
    commands_per_second: 10, commands_burst: 20, match_body_bytes: 16384, dart_bytes: 2048,
    darts_per_visit_list: 9, dart_edits_per_visit: 20, strays_stored_per_visit: 6,
    amend_requests_per_seat: 10, events_per_match: 5000, account_streams: 4, match_streams: 4,
    keepalive_seconds: opts.testStall ? 1 : 15, stream_dead_seconds: opts.testStall ? 2 : 90, stream_buffer_bytes: 65536,
    complete_close_seconds: opts.autoMode ? 3 : 8, claim_seconds: 300, amend_request_seconds: 120,
    starting_timeout_seconds: 300, expire_hours: 12, challenge_seconds: 600, rematch_seconds: 600,
    rematch_offer_seconds: 60,
    friends: 200, friend_requests_per_hour: 20, friend_requests_pending_out: 20,
    chat_preset_every_seconds: 3, chat_preset_burst: 3, chat_typed_per_minute: 10,
    chat_max_chars: 140, chat_lines_per_seat: 200, chat_after_match_seconds: 600,
    user_reads_per_minute: 60, ability_legs: 30, ability_min_legs: 10,
    ready_seconds: 300, timed_visit_seconds: 300, timed_start_timeout_seconds: 900,
    quick_seek_max_seconds: 300, quick_tolerance_step_seconds: 20,
    quick_anyone_after_seconds: 120, quick_unranked_anyone_seconds: 60,
    open_match_seats_max: 8, open_match_minutes: 30, open_matches_per_hour: 10,
  });

  function seedChallenge(code, { from = P2, to = P1, rules = DEFAULT_X01_RULES, board_format = 'steel', board_types = 'either', fatal = null } = {}) {
    const ch = {
      id: idOf('ch', ++seqIds),
      code,
      url: `${baseUrl}/c/${code}`,
      from: { ...from },
      to: to ? { ...to } : null,
      rules: completeRules(rules),
      rated: false,
      pool: null,
      board_format,
      board_types,
      listed: false,
      status: 'open',
      match: null,
      created_at: isoNow(),
      expires_at: isoLater(600),
      _fatal: fatal,
    };
    challenges.set(code, ch);
    return ch;
  }

  function pubChallenge(ch) {
    const { _fatal: _drop, ...rest } = ch;
    return { ...rest, url: `${baseUrl}/c/${ch.code}` };
  }

  function buildScore(m, st) {
    return {
      game: 'x01', set_no: m.set_no, leg_no: m.leg_no,
      up: m.status === 'finished' ? null : (m.turn?.seat ?? null),
      seats: {
        p1: { sets: m.sets.p1, legs: m.legsWon.p1, remaining: st.scores.p1, opened: st.opened.p1, leg_darts: st.legDarts.p1, leg_points: st.legPoints.p1 },
        p2: { sets: m.sets.p2, legs: m.legsWon.p2, remaining: st.scores.p2, opened: st.opened.p2, leg_darts: st.legDarts.p2, leg_points: st.legPoints.p2 },
      },
    };
  }

  function buildState(st) {
    return { scores: { ...st.scores }, opened: { ...st.opened }, winner: st.winner };
  }

  function buildSummary(m) {
    return {
      id: m.id, code: m.code, status: m.status, rules: m.rules, rated: false, pool: null,
      board_types: m.board_types, visibility: 'players',
      seats: [m.seats.p1, m.seats.p2],
      score: buildScore(m, m.provisionalState),
      result: m.result, created_at: m.created_at, started_at: m.started_at,
      finished_at: m.finished_at, rematch_of: m.rematch_of,
    };
  }

  function canAbort(m) {
    if (m.status === 'starting') return true;
    if (m.status !== 'live') return false;
    return m.visits.length === 0 && m.visitDartIds.size === 0;
  }

  function buildView(m) {
    return {
      ...buildSummary(m),
      rules_id: 'x01', rules_version: '1', home: baseUrl, first_seat: m.first_seat,
      state: buildState(m.provisionalState), leg_no: m.leg_no, set_no: m.set_no,
      turn: m.turn, open_visit: m.open_visit, visits: m.visits, legs: m.legs,
      boards: m.boards, presence: m.presence, pending_amend: m.pending_amend,
      sent_back: m.sent_back, rematch: m.rematch,
      can_abort: canAbort(m),
      viewer: { seat: 'p1', is_input: m.seats.p1.input !== null },
    };
  }

  function createMatch(ch, p1Format = 'steel') {
    const num = ++seqIds;
    const x01 = createState([{ id: 'p1' }, { id: 'p2' }], {
      startScore: ch.rules.start, inMode: ch.rules.in, outMode: ch.rules.out, bull: ch.rules.bull,
    });
    const m = {
      id: idOf('m', num),
      code: codeOf(ch.code, num),
      status: 'starting',
      rules: completeRules(ch.rules),
      board_types: ch.board_types,
      first_seat: 'p1',
      leg_no: 1, set_no: 1,
      sets: { p1: 0, p2: 0 },
      legsWon: { p1: 0, p2: 0 },
      seats: {
        p1: { seat: 'p1', user: { ...P1 }, board_format: p1Format, board_format_source: 'declared', input: null, scorer: null, trust: null, ready: false, edits: 0 },
        p2: { seat: 'p2', user: { ...P2 }, board_format: ch.board_format, board_format_source: 'declared', input: null, scorer: null, trust: null, ready: false, edits: 0 },
      },
      boards: {
        p1: { seat: 'p1', darts_in_board: null, ready: null, not_ready_reason: null, dirty: false, fresh: false },
        p2: { seat: 'p2', darts_in_board: 0, ready: true, not_ready_reason: null, dirty: false, fresh: true },
      },
      presence: { p1: 'online', p2: 'online' },
      committedState: cloneState(x01),
      provisionalState: cloneState(x01),
      turn: null,
      open_visit: null,
      visits: [],
      legs: [],
      visitBaseStates: new Map(),
      pending_amend: null,
      pendingAmendPayload: null,
      sent_back: null,
      rematch: null,
      result: null,
      created_at: isoNow(),
      started_at: null,
      finished_at: null,
      rematch_of: null,
      seq: 0,
      events: [],
      streams: new Map(),
      strayCounts: new Map(),
      strayIds: new Set(),
      visitDartIds: new Set(),
      sentBackVisits: new Set(),
      amendOutcomes: new Map(),
      sendBackOutcomes: new Map(),
      claimAllowed: false,
      amendSeq: 0,
      sendBackSeq: 0,
      fatal: ch._fatal ?? null,
    };
    matches.set(m.id, m);
    return m;
  }

  function broadcastAccount(type, data) {
    const line = `${JSON.stringify({ type, at: isoNow(), seq: null, data })}\n`;
    for (const res of accountStreams) {
      if (!res.writableEnded) res.write(line);
    }
  }

  function sendStreamLine(m, streamId, entry, obj) {
    if (entry.res.writableEnded) return;
    const wire = obj.at ? obj : { type: obj.type, at: isoNow(), seq: obj.seq ?? null, data: obj.data };
    entry.res.write(`${JSON.stringify(wire)}\n`);
    checker.recordStream({
      type: wire.type, seq: wire.seq ?? undefined, data: wire.data,
      matchId: m.id, streamId, credId: entry.credId,
    });
  }

  /** @type {Array<() => void> | null} */
  let deferredEmits = null;
  function flushDeferredEmits() {
    if (!deferredEmits) return;
    const queue = deferredEmits;
    deferredEmits = null;
    for (const fn of queue) fn();
  }

  /** Emits a match event (durable increments seq and stores in m.events unless stored=false). */
  function emitMatchEvent(m, type, data, { durable = true, stored = durable, seqOverride = null, extra = null } = {}) {
    let seq = null;
    if (durable) {
      m.seq = seqOverride !== null ? seqOverride : (m.seq + 1);
      seq = m.seq;
    }
    const payload = extra && data && typeof data === 'object' ? { ...data, ...extra } : data;
    const ev = { type, at: isoNow(), seq, data: payload };
    if (durable && stored) m.events.push(ev);
    const deliver = () => {
      for (const [sid, entry] of m.streams.entries()) sendStreamLine(m, sid, entry, ev);
      if (type === 'match_started' || type === 'match_finished') broadcastAccount(type, payload);
    };
    if (deferredEmits) deferredEmits.push(deliver);
    else deliver();
    return ev;
  }

  function startMatchIfReady(m) {
    if (m.status !== 'starting' || !m.seats.p1.ready || !m.seats.p2.ready) return;
    m.status = 'live';
    m.started_at = isoNow();
    m.legs.push({ leg_no: 1, set_no: 1, starter: m.first_seat, winner: null, first_visit_no: 1, last_visit_no: null });
    emitMatchEvent(m, 'match_started', { first_seat: m.first_seat, match: buildSummary(m) });
    emitMatchEvent(m, 'leg_started', {
      leg_no: 1, set_no: 1, starter: m.first_seat,
      score: buildScore(m, m.committedState), state: buildState(m.committedState),
    });
    openTurn(m, m.first_seat, 1);
  }

  function openTurn(m, seat, visitNo) {
    const isAuto = m.seats[seat].input === 'auto';
    const b = m.boards[seat];
    const clear = !isAuto || (!b.dirty && b.ready === true && b.darts_in_board === 0);
    const status = clear ? 'open' : 'waiting_clear';
    m.turn = { seat, visit_no: visitNo, leg_no: m.leg_no, set_no: m.set_no, status, deadline: null };
    m.open_visit = {
      visit_no: visitNo, leg_no: m.leg_no, set_no: m.set_no, seat, status, rev: 0,
      darts: [], total: 0, outcome: null, counted: [],
      input: isAuto ? 'scorer' : 'per_dart', entered_total: null, closed_by: null, closed_at: null,
    };
    m.visitBaseStates.set(visitNo, cloneState(m.committedState));
    m.provisionalState = cloneState(m.committedState);
    emitMatchEvent(m, 'turn', { ...m.turn });
  }

  function visitSummary(v) {
    return {
      visit_no: v.visit_no, rev: v.rev, total: v.total, outcome: v.outcome,
      counted: [...v.counted], entered_total: v.entered_total,
      ...(typeof v.closes_at === 'string' ? { closes_at: v.closes_at } : {}),
    };
  }

  function applyVisitDarts(m, v, rawDarts, { newRev, input, enteredTotal = null, synthetic = false }) {
    const prevById = new Map(v.darts.map((dr) => [dr.dart.id, dr]));
    const nextTrimmed = rawDarts.map((d) => trimDart(d));
    const scored = scoreVisit(m.visitBaseStates.get(v.visit_no), v.seat, /** @type {any} */ (nextTrimmed));
    v.rev = newRev;
    v.input = input;
    v.entered_total = enteredTotal;
    v.total = scored.total;
    v.outcome = scored.outcome;
    v.counted = scored.counted;
    if (scored.outcome !== null) v.closes_at = isoLater(limits().complete_close_seconds);
    else delete v.closes_at;
    v.darts = nextTrimmed.map((d, i) => ({
      dart: d,
      visit_no: v.visit_no,
      order: i + 1,
      counts: scored.dartCounts[i],
      synthetic,
      source: String(d.source ?? 'entered'),
      corrected_from: /** @type {any} */ (d.corrected_from ?? null),
      input,
    }));
    for (const dr of v.darts) m.visitDartIds.add(String(dr.dart.id));
    m.provisionalState = scored.state;
    const score = buildScore(m, scored.state);
    const state = buildState(scored.state);
    const summary = visitSummary(v);

    const nextIds = new Set(v.darts.map((dr) => dr.dart.id));
    for (const [oldId, oldRec] of prevById.entries()) {
      if (!nextIds.has(oldId)) emitMatchEvent(m, 'dart_removed', { dart: oldRec, visit: summary, score, state });
    }
    for (const dr of v.darts) {
      const old = prevById.get(dr.dart.id);
      if (!old) emitMatchEvent(m, 'dart', { dart: dr, visit: summary, score, state });
      else if (JSON.stringify(old.dart.score) !== JSON.stringify(dr.dart.score)) {
        emitMatchEvent(m, 'dart_updated', { dart: dr, visit: summary, score, state });
      }
    }
    return v;
  }

  function expirePendingCorrections(m) {
    if (m.pending_amend) {
      const aid = m.pending_amend.amend_id;
      m.pending_amend = null;
      m.amendOutcomes.set(aid, 'expired');
      emitMatchEvent(m, 'amend_resolved', { amend_id: aid, outcome: 'expired' });
    }
    if (m.sent_back) {
      const sid = m.sent_back.send_back_id;
      m.sent_back = null;
      m.sendBackOutcomes.set(sid, 'expired');
      emitMatchEvent(m, 'send_back_resolved', { send_back_id: sid, outcome: 'expired' });
    }
  }

  function finishLegAndMatch(m, winner, endedAt) {
    expirePendingCorrections(m);
    m.legsWon[winner] += 1;
    m.sets[winner] += 1;
    m.legs[m.legs.length - 1].winner = winner;
    m.legs[m.legs.length - 1].last_visit_no = endedAt;
    emitMatchEvent(m, 'leg_won', { leg_no: m.leg_no, set_no: m.set_no, winner, visit_no: endedAt });
    m.status = 'finished';
    m.finished_at = isoNow();
    m.turn = null;
    m.result = { result: 'legs', winner, by: winner };
    emitMatchEvent(m, 'match_finished', {
      result: 'legs', winner, by: winner,
      score: buildScore(m, m.committedState), match: buildSummary(m),
    });
  }

  function closeOpenVisit(m, closedBy) {
    const v = m.open_visit;
    if (!v) return null;
    v.status = 'closed';
    v.closed_by = closedBy;
    v.closed_at = isoNow();
    delete v.closes_at;
    m.committedState = cloneState(m.provisionalState);
    m.visits.push(structuredClone(v));
    const trust = { p1: m.seats.p1.trust ?? 'manual', p2: m.seats.p2.trust ?? 'manual' };
    const closedData = {
      visit: visitSummary(v), seat: v.seat, leg_no: m.leg_no, set_no: m.set_no,
      closed_by: closedBy, score: buildScore(m, m.committedState),
      state: buildState(m.committedState), trust,
      ...(v.entered_total ? { total: v.entered_total } : {}),
    };
    emitMatchEvent(m, 'visit_closed', closedData);
    m.open_visit = null;

    if (v.outcome === 'checkout') {
      finishLegAndMatch(m, v.seat, v.visit_no);
    } else {
      const nextSeat = v.seat === 'p1' ? 'p2' : 'p1';
      openTurn(m, nextSeat, v.visit_no + 1);
    }
    return v;
  }

  /** Programmatic helper for the scenarios: opponent amends their own closed visit immediately. */
  function opponentAmendVisit(matchId, visitNo, rawDarts) {
    const m = matches.get(matchId);
    const target = m?.visits.find((v) => v.visit_no === visitNo && v.seat === 'p2');
    if (!m || !target) throw new Error('p2 closed visit not found');
    const newDarts = rawDarts.map((d) => trimDart(d));
    target.rev += 1;
    const scored = scoreVisit(m.visitBaseStates.get(visitNo), 'p2', /** @type {any} */ (newDarts));
    target.darts = newDarts.map((d, i) => ({
      dart: d, visit_no: visitNo, order: i + 1, counts: scored.dartCounts[i], synthetic: false,
      source: String(d.source ?? 'corrected'), corrected_from: /** @type {any} */ (d.corrected_from ?? null), input: 'per_dart',
    }));
    target.total = scored.total; target.outcome = scored.outcome; target.counted = scored.counted;
    let replay = cloneState(m.visitBaseStates.get(visitNo));
    const affected = [];
    for (const v of m.visits) {
      if (v.visit_no < visitNo) continue;
      m.visitBaseStates.set(v.visit_no, cloneState(replay));
      const r = scoreVisit(replay, v.seat, /** @type {any} */ (v.darts.map((dr) => dr.dart)));
      v.total = r.total; v.outcome = r.outcome; v.counted = r.counted;
      replay = r.state;
      affected.push(v);
    }
    m.committedState = cloneState(replay);
    if (m.open_visit) {
      m.visitBaseStates.set(m.open_visit.visit_no, cloneState(replay));
      m.provisionalState = scoreVisit(replay, m.open_visit.seat, /** @type {any} */ (m.open_visit.darts.map((dr) => dr.dart))).state;
    } else {
      m.provisionalState = cloneState(replay);
    }
    const trust = { p1: m.seats.p1.trust ?? 'manual', p2: m.seats.p2.trust ?? 'manual' };
    emitMatchEvent(m, 'visit_amended', {
      visit_no: visitNo, by: 'p2', amend_id: null, send_back_id: null,
      darts: target.darts, visits: affected, score: buildScore(m, m.provisionalState),
      state: buildState(m.provisionalState), trust,
    });
    return target;
  }

  /** Programmatic helper for the scenarios: p2 sends back p1's closed visit. */
  function opponentSendBack(matchId, visitNo) {
    const m = matches.get(matchId);
    if (!m || m.pending_amend || m.sent_back) return null;
    const sbId = ++m.sendBackSeq;
    m.sentBackVisits.add(visitNo);
    m.sent_back = { send_back_id: sbId, visit_no: visitNo, seat: 'p1', by: 'p2', lapses_at: isoLater(120) };
    emitMatchEvent(m, 'visit_sent_back', { ...m.sent_back });
    return sbId;
  }

  /** Programmatic helper for the scenarios: p2 cancels its pending send-back if still open. */
  function opponentCancelSendBack(matchId, sendBackId) {
    const m = matches.get(matchId);
    if (!m || !m.sent_back || m.sent_back.send_back_id !== sendBackId) return false;
    m.sent_back = null;
    m.sendBackOutcomes.set(sendBackId, 'cancelled');
    emitMatchEvent(m, 'send_back_resolved', { send_back_id: sendBackId, outcome: 'cancelled' });
    return true;
  }

  /** Applies an approved or immediate visit amendment, replaying subsequent visits per §11. */
  function applyVisitAmend(m, target, { by, amendId = null, sendBackId = null, darts, input, enteredTotal = null, synthetic = false }) {
    const vno = target.visit_no;
    target.rev += 1;
    const scored = scoreVisit(m.visitBaseStates.get(vno), target.seat, /** @type {any} */ (darts));
    target.darts = darts.map((d, i) => ({
      dart: d, visit_no: vno, order: i + 1, counts: scored.dartCounts[i], synthetic,
      source: String(d.source ?? (synthetic ? 'entered' : 'corrected')),
      corrected_from: /** @type {any} */ (d.corrected_from ?? null), input,
    }));
    target.input = input;
    target.entered_total = enteredTotal;
    target.total = scored.total;
    target.outcome = scored.outcome;
    target.counted = scored.counted;
    let replay = cloneState(m.visitBaseStates.get(vno));
    const affected = [];
    let endedWinner = null;
    let endedAt = null;
    for (const v of m.visits) {
      if (v.visit_no < vno) continue;
      m.visitBaseStates.set(v.visit_no, cloneState(replay));
      if (endedWinner !== null) {
        v.status = 'void';
        affected.push(v);
        continue;
      }
      const r = scoreVisit(replay, v.seat, /** @type {any} */ (v.darts.map((dr) => dr.dart)));
      v.total = r.total; v.outcome = r.outcome; v.counted = r.counted;
      replay = r.state;
      affected.push(v);
      if (r.outcome === 'checkout' || replay.winner !== null) {
        endedWinner = replay.winner ?? v.seat;
        endedAt = v.visit_no;
      }
    }
    m.committedState = cloneState(replay);
    if (endedWinner !== null) {
      if (m.open_visit) {
        const voidedOpen = { ...m.open_visit, status: 'void' };
        m.open_visit = null;
        affected.push(voidedOpen);
      }
      m.turn = null;
      m.provisionalState = cloneState(replay);
    } else if (m.open_visit) {
      m.visitBaseStates.set(m.open_visit.visit_no, cloneState(replay));
      const ro = scoreVisit(replay, m.open_visit.seat, /** @type {any} */ (m.open_visit.darts.map((dr) => dr.dart)));
      m.provisionalState = ro.state;
    } else {
      m.provisionalState = cloneState(replay);
    }
    const trust = { p1: m.seats.p1.trust ?? 'manual', p2: m.seats.p2.trust ?? 'manual' };
    emitMatchEvent(m, 'visit_amended', {
      visit_no: vno, by, amend_id: amendId, send_back_id: sendBackId,
      darts: target.darts, visits: affected,
      score: buildScore(m, endedWinner ? m.committedState : m.provisionalState),
      state: buildState(endedWinner ? m.committedState : m.provisionalState),
      trust,
    });
    if (endedWinner !== null) {
      finishLegAndMatch(m, endedWinner, endedAt);
    }
  }

  /** Programmatic helper for the scenarios: p2 requests an amend of its earlier closed visit. */
  function opponentRequestAmend(matchId, visitNo, rawDarts) {
    const m = matches.get(matchId);
    if (!m || m.pending_amend || m.sent_back) return null;
    const aid = ++m.amendSeq;
    const clean = rawDarts.map((d) => trimDart(d));
    m.pending_amend = { amend_id: aid, visit_no: visitNo, by: 'p2', darts: clean, lapses_at: isoLater(120) };
    m.pendingAmendPayload = { visit_no: visitNo, by: 'p2', darts: clean, input: 'manual', enteredTotal: null, synthetic: false };
    emitMatchEvent(m, 'amend_requested', { ...m.pending_amend });
    return aid;
  }

  /** Programmatic helper for the scenarios: p2 cancels its pending amend request if still open. */
  function opponentCancelAmend(matchId, amendId) {
    const m = matches.get(matchId);
    if (!m || !m.pending_amend || m.pending_amend.amend_id !== amendId) return false;
    m.pending_amend = null;
    m.pendingAmendPayload = null;
    m.amendOutcomes.set(amendId, 'cancelled');
    emitMatchEvent(m, 'amend_resolved', { amend_id: amendId, outcome: 'cancelled' });
    return true;
  }

  /** Programmatic helper for --test-stall: halts keep-alive writes on open match streams without closing the socket. */
  function stallStream(matchId) {
    const m = matches.get(matchId);
    if (!m) return;
    for (const entry of m.streams.values()) entry.stalled = true;
    checker.recordStream({ matchId, type: 'stream_stalled', data: {} });
  }

  /** Programmatic helper for the scenarios & tests: enable or disable POST /claim for a match. */
  function allowClaim(matchId, allowed = true) {
    const m = matches.get(matchId);
    if (!m) throw new Error('unknown match');
    m.claimAllowed = Boolean(allowed);
  }

  /** Programmatic helper for the scenarios & tests: play p2's visit and close it. */
  function playOpponentVisit(matchId, rawDarts, closedBy = 'manual') {
    const m = matches.get(matchId);
    if (!m || !m.open_visit || m.open_visit.seat !== 'p2') throw new Error('not p2 open visit');
    applyVisitDarts(m, m.open_visit, rawDarts, { newRev: m.open_visit.rev + 1, input: 'per_dart' });
    return closeOpenVisit(m, closedBy);
  }

  /** Programmatic helper for the scenarios & tests: inject going_away on active match streams. */
  function injectGoingAway(matchId, reason, reconnect) {
    const m = matches.get(matchId);
    if (!m) return;
    emitMatchEvent(m, 'going_away', { reason, reconnect }, { durable: false });
    for (const [sid, entry] of [...m.streams.entries()]) {
      m.streams.delete(sid);
      clearInterval(entry.keepalive);
      if (!entry.res.writableEnded) entry.res.end();
      checker.recordStreamClose({ matchId: m.id, streamId: sid, reason });
    }
  }

  /** Programmatic helper: advance seq by 1 without emitting, then emit a durable event to trigger M11. */
  function injectSeqGap(matchId, type = 'hidden', data = null) {
    const m = matches.get(matchId);
    if (!m) return null;
    m.seq += 1;
    const ev = emitMatchEvent(m, type, data, { durable: true, stored: false });
    checker.recordStream({ type: 'seq_gap', matchId: m.id, data: { skipped_seq: m.seq - 1 } });
    return ev;
  }

  // Pre-seed TEST01..TEST05 challenges
  seedChallenge('TEST01');
  for (const [code, fatal] of Object.entries(FATAL_CODES)) seedChallenge(code, { fatal });

  function setCors(res) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Idempotency-Key, AnyDart-Client');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Expose-Headers', 'Retry-After');
    res.setHeader('Cache-Control', 'no-store');
  }

  function readRawBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });
  }

  function checkAuth(req) {
    const h = String(req.headers.authorization || '').trim();
    const m = /^Bearer\s+(\S+)$/i.exec(h);
    return { present: Boolean(h), ok: Boolean(m && validTokens.has(m[1])), token: m ? m[1] : null };
  }

  /** @type {http.RequestListener} */
  async function handle(req, res) {
    setCors(res);
    if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }

    const ts = Date.now();
    const reqId = `req_${++reqCounter}`;
    const rawUrl = req.url || '/';
    const urlObj = new URL(rawUrl, baseUrl);
    const pathname = urlObj.pathname;
    const method = (req.method || 'GET').toUpperCase();
    const rawBody = (method === 'GET' || method === 'HEAD') ? '' : await readRawBody(req);
    const ct = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    let body;
    let bodyParseError = false;
    const isJsonCt = ct === '' || ct === 'application/json' || ct.endsWith('+json');
    if (rawBody !== '') {
      if (ct === 'application/x-www-form-urlencoded') body = Object.fromEntries(new URLSearchParams(rawBody).entries());
      else {
        try { body = JSON.parse(rawBody); } catch { body = rawBody; bodyParseError = true; }
      }
    }
    const rawBodyBytes = Buffer.byteLength(rawBody, 'utf8');
    const idempKey = req.headers['idempotency-key'] ? String(req.headers['idempotency-key']) : null;
    const auth = checkAuth(req);

    const sendJson = (status, payload, { probe, retryAfter, skipLog = false } = {}) => {
      if (retryAfter !== undefined) res.setHeader('Retry-After', String(retryAfter));
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(payload));
      if (!skipLog) {
        checker.recordHttp({
          ts, reqId, method, url: rawUrl, headers: req.headers, body, rawBodyBytes,
          status, responseBody: payload, probe, retryAfter,
        });
      }
      flushDeferredEmits();
    };

    const ctx = { req, res, ts, reqId, method, rawUrl, urlObj, pathname, body, rawBody, rawBodyBytes, idempKey, auth, sendJson, matches, challenges, token, validTokens };

    // Optional OAuth hook and pre-route fault hook
    if (pathname.startsWith('/oauth/') && activeOAuthHook) {
      if (await activeOAuthHook(ctx)) return;
    }
    if (opts.onBeforeRoute) {
      const injected = await opts.onBeforeRoute(ctx);
      if (injected) return;
    }

    // 1. Public unauthenticated Meta & OAuth routes
    if (method === 'GET' && pathname === '/healthz') return sendJson(200, { ok: true });
    if (method === 'GET' && pathname === '/version') {
      return sendJson(200, {
        env: 'test', commit: COMMIT_HEX, image_id: null, built_at: null,
        node: process.version, source_url: SOURCE_URL, licence: 'Apache-2.0',
      });
    }
    if (method === 'GET' && pathname === '/api/v0') {
      const caps = Object.fromEntries(META_CAPS.map((c) => [c.name, c.v1]));
      return sendJson(200, {
        version: API_VERSION, home: baseUrl, env: 'test', commit: COMMIT_HEX, build: BUILD_HEX,
        source_url: SOURCE_URL, licence: 'Apache-2.0',
        oauth_metadata: `${baseUrl}/.well-known/oauth-authorization-server`,
        rules_build: MOCK_RULES_BUILD, capabilities: caps,
        games: [{ id: 'x01', rules_id: 'x01', rules_version: '1', rules_build: MOCK_RULES_BUILD, options: RULES_SCHEMAS.x01, defaults: DEFAULT_X01_RULES }],
        pools: [], limits: limits(), sign_in: { email: false, passkey: false, google: false },
      });
    }
    if (method === 'GET' && pathname === '/.well-known/oauth-authorization-server') {
      return sendJson(200, {
        issuer: baseUrl, authorization_endpoint: `${baseUrl}/oauth/authorize`,
        token_endpoint: `${baseUrl}/oauth/token`, device_authorization_endpoint: `${baseUrl}/oauth/device`,
        revocation_endpoint: `${baseUrl}/oauth/revoke`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'urn:ietf:params:oauth:grant-type:device_code'],
        code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'],
        scopes_supported: [...SCOPES], authorization_response_iss_parameter_supported: true,
      });
    }
    if (method === 'POST' && pathname === '/oauth/device') {
      const dc = `dc_${randomBytes(12).toString('hex')}`;
      const uc = 'BCDF-GHJK';
      const scope = String((body && typeof body === 'object' ? body.scope : '') || 'match:play match:read challenge:write profile:read board:device');
      const devTok = `adt_${randomBytes(18).toString('hex')}`;
      deviceCodes.set(dc, { device_code: dc, user_code: uc, scope, polls: 0, approved: false, token: devTok });
      return sendJson(200, {
        device_code: dc, user_code: uc,
        verification_uri: `${baseUrl}/device`, verification_uri_complete: `${baseUrl}/device?code=${uc}`,
        expires_in: 600, interval: 1,
      });
    }
    if (method === 'POST' && pathname === '/oauth/token') {
      const b = body && typeof body === 'object' ? body : {};
      const dc = deviceCodes.get(String(b.device_code || ''));
      if (!dc) return sendJson(400, { error: 'invalid_grant', error_description: 'Unknown device_code' });
      dc.polls += 1;
      if (!dc.approved && dc.polls <= deviceApproveAfterPolls) {
        return sendJson(400, { error: 'authorization_pending' });
      }
      dc.approved = true;
      validTokens.add(dc.token);
      return sendJson(200, { access_token: dc.token, token_type: 'Bearer', expires_in: 86400, scope: dc.scope });
    }
    if (method === 'POST' && pathname === '/oauth/revoke') {
      const tok = body && typeof body === 'object' ? String(body.token || '') : '';
      if (tok && tok !== token) validTokens.delete(tok);
      return sendJson(200, {});
    }

    // 2. Authenticated /api/v0/* routes
    if (!auth.ok) return sendJson(401, errBody(reqId, 'unauthorized', 'Valid Bearer token required.'));

    // Idempotency replay check for non-GET routes with Idempotency-Key
    const idempSig = `${method} ${pathname} ${rawBody}`;
    if (method !== 'GET' && idempKey) {
      const cached = idempCache.get(idempKey);
      if (cached) {
        if (cached.sig !== idempSig) {
          return sendJson(422, errBody(reqId, 'idempotency_mismatch', 'Idempotency-Key reused with different request.'));
        }
        return sendJson(cached.status, structuredClone(cached.body));
      }
    }
    const reply = (status, payload, extra) => {
      if (method !== 'GET' && idempKey && status < 500 && status !== 429) {
        idempCache.set(idempKey, { sig: idempSig, status, body: structuredClone(payload) });
      }
      sendJson(status, payload, extra);
      if (opts.onAfterRoute) opts.onAfterRoute({ ...ctx, status, responseBody: payload });
    };
    deferredEmits = [];

    // Pre-route schema validation for /api/v0/* so malformed requests return protocol catalogue codes and reach the checker (M3)
    const preMatchId = /^\/api\/v0\/match\/([^/]+)/.exec(pathname)?.[1] ?? null;
    const preMatch = preMatchId ? matches.get(preMatchId) : null;
    const queryObj = Object.fromEntries(urlObj.searchParams.entries());
    const val = validateRequest({
      method, pathname, query: queryObj, body, rawBodyBytes,
      seatInput: preMatch?.seats?.p1?.input ?? null,
    });
    if (val.matched) {
      const maxBytes = bodyLimitForCall(val.matched.call);
      if (rawBodyBytes > maxBytes) {
        return reply(413, errBody(reqId, 'too_large', 'The request is too large.', undefined, { limit_bytes: maxBytes }));
      }
      if (val.matched.decodeError) {
        return reply(400, errBody(reqId, 'bad_request', val.matched.decodeError));
      }
      if (rawBody !== '' && (bodyParseError || !isJsonCt)) {
        return reply(400, errBody(reqId, 'bad_request', 'The request could not be read.'));
      }
      if (val.errors.length > 0) {
        if (body && typeof body === 'object' && Array.isArray(body.darts) && body.darts.length > MAX_DARTS_PER_VISIT) {
          return reply(422, errBody(reqId, 'too_many_darts', `A visit holds at most ${MAX_DARTS_PER_VISIT} darts.`, undefined, { max: MAX_DARTS_PER_VISIT }));
        }
        if ((val.matched.call.id === 'challenge.create' || val.matched.call.id === 'seek.create')
          && val.errors.some((e) => e.startsWith('$.rules'))) {
          return reply(422, errBody(reqId, 'rules_invalid', val.errors.join('; '), undefined, { path: '$.rules' }));
        }
        return reply(422, errBody(reqId, 'invalid', val.errors.join('; ')));
      }
    }

    if (method === 'DELETE' && pathname === '/api/v0/token') {
      if (auth.token && auth.token !== token) validTokens.delete(auth.token);
      return reply(200, { ok: true });
    }
    if (method === 'PATCH' && pathname === '/api/v0/device') {
      if (body && typeof body === 'object' && typeof body.name === 'string') deviceName = body.name;
      return reply(200, { device: { id: DEVICE_ID, name: deviceName, last_seen_at: isoNow() } });
    }
    if (method === 'GET' && pathname === '/api/v0/account') {
      return reply(200, { id: P1.id, handle: P1.handle, display_name: P1.display_name, avatar: null, board_format_default: 'steel', ratings: {} });
    }
    if (method === 'GET' && pathname === '/api/v0/account/follows') {
      return reply(200, { favourites: [], recent_opponents: [{ ...P2 }] });
    }
    if (method === 'GET' && pathname === '/api/v0/stream/events') {
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8' });
      const hello = {
        type: 'hello', at: isoNow(), seq: null,
        data: {
          user: { id: P1.id, handle: P1.handle }, build: BUILD_HEX, rules_build: MOCK_RULES_BUILD, server_time: isoNow(),
          challenges: [...challenges.values()].filter((c) => c.status === 'open').map(pubChallenge),
          matches: [...matches.values()].filter((m) => m.status === 'starting' || m.status === 'live').map(buildSummary),
        },
      };
      res.write(`${JSON.stringify(hello)}\n`);
      accountStreams.add(res);
      const ka = setInterval(() => { if (!res.writableEnded) res.write('\n'); }, keepaliveMs);
      ka.unref();
      timers.add(ka);
      req.on('close', () => { accountStreams.delete(res); clearInterval(ka); timers.delete(ka); });
      checker.recordHttp({ ts, reqId, method, url: rawUrl, headers: req.headers, status: 200 });
      return;
    }

    // 3. Challenges
    if (method === 'GET' && pathname === '/api/v0/challenge') {
      return reply(200, { items: [...challenges.values()].filter((c) => c.status === 'open').map(pubChallenge) });
    }
    if (method === 'POST' && pathname === '/api/v0/challenge') {
      const b = body && typeof body === 'object' ? body : {};
      const rv = validateMockRules(b.rules ?? DEFAULT_X01_RULES);
      if (!rv.ok) return reply(422, errBody(reqId, 'rules_invalid', rv.message));
      const code = `C${String(++seqIds).padStart(5, '0')}`;
      const ch = seedChallenge(code, {
        from: P1, to: b.to ? P2 : null, rules: rv.rules,
        board_format: b.board_format ?? 'steel', board_types: b.board_types ?? b.board_format ?? 'either',
      });
      broadcastAccount('challenge', { challenge: pubChallenge(ch) });
      if (autoAcceptCreated) {
        const m = createMatch(ch, ch.board_format);
        ch.status = 'accepted';
        ch.match = { id: m.id, code: m.code };
        broadcastAccount('challenge_updated', { challenge: pubChallenge(ch) });
      }
      return reply(200, pubChallenge(ch));
    }
    const chMatch = /^\/api\/v0\/challenge\/([^/]+)(?:\/(accept|decline|cancel))?$/.exec(pathname);
    if (chMatch) {
      const decodedCode = safeDecode(chMatch[1]);
      if (decodedCode === null) return reply(400, errBody(reqId, 'bad_request', 'Malformed URL encoding in challenge code.'));
      const code = foldCode(decodedCode);
      const action = chMatch[2] || null;
      const ch = challenges.get(code);
      if (!ch) return reply(404, errBody(reqId, 'not_found', 'Challenge not found.'));
      if (method === 'GET' && !action) return reply(200, pubChallenge(ch));
      if (method === 'POST' && action === 'accept') {
        if (ch.status !== 'open') return reply(409, errBody(reqId, 'not_now', 'Challenge closed.', 'challenge_closed'));
        const fmt = body && typeof body === 'object' && body.board_format ? String(body.board_format) : 'steel';
        const m = createMatch(ch, fmt);
        ch.status = 'accepted';
        ch.match = { id: m.id, code: m.code };
        const pub = pubChallenge(ch);
        broadcastAccount('challenge_updated', { challenge: pub });
        return reply(200, { challenge: pub, match: buildSummary(m) });
      }
      if (method === 'POST' && (action === 'decline' || action === 'cancel')) {
        ch.status = action === 'decline' ? 'declined' : 'cancelled';
        const pub = pubChallenge(ch);
        broadcastAccount('challenge_updated', { challenge: pub });
        return reply(200, pub);
      }
    }

    // 4. Match routes
    const mMatch = /^\/api\/v0\/match\/([^/]+)(?:\/(.*))?$/.exec(pathname);
    if (!mMatch) return reply(404, errBody(reqId, 'not_found', 'Unknown route.'));
    const m = matches.get(mMatch[1]);
    if (!m) return reply(404, errBody(reqId, 'not_found', 'Match not found.'));
    const sub = mMatch[2] || '';

    if (method === 'GET' && sub === '') {
      return reply(200, { ...buildView(m), stats: { legs: [], match: [] } });
    }
    if (method === 'GET' && sub === 'log') {
      const since = urlObj.searchParams.has('since') ? Number(urlObj.searchParams.get('since')) : 0;
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8' });
      for (const ev of m.events) {
        if (ev.seq !== null && ev.seq > since) res.write(`${JSON.stringify(ev)}\n`);
      }
      res.end();
      checker.recordHttp({ ts, reqId, method, url: rawUrl, headers: req.headers, status: 200 });
      return;
    }
    if (method === 'GET' && sub === 'stream') {
      const streamId = `s${++streamCounter}`;
      const sinceParam = urlObj.searchParams.get('since');
      const streamDecision = opts.onStreamOpen ? await opts.onStreamOpen({ ...ctx, match: m, streamId, sinceParam }) : null;
      if (streamDecision?.handled) return;
      const forceReset = Boolean(streamDecision?.forceReset);

      res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8' });
      const credId = auth.token ? credHash(auth.token) : null;
      checker.recordHttp({ ts, reqId, method, url: rawUrl, headers: req.headers, status: 200, matchId: m.id, streamId, credId });
      const entry = { res, credId, keepalive: /** @type {any} */ (null) };
      m.streams.set(streamId, entry);

      const since = sinceParam !== null ? Number(sinceParam) : null;
      const sinceValid = since !== null && Number.isInteger(since) && since >= 0 && since <= m.seq;
      const canResume = sinceValid && !forceReset;
      const needReset = forceReset || (since !== null && !sinceValid);
      if (canResume) {
        sendStreamLine(m, streamId, entry, { type: 'resumed', seq: null, data: { last_seq: since } });
        for (const s of ['p1', 'p2']) sendStreamLine(m, streamId, entry, { type: 'presence', seq: null, data: { seat: s, state: m.presence[s] } });
        for (const s of ['p1', 'p2']) sendStreamLine(m, streamId, entry, { type: 'board_status', seq: null, data: m.boards[s] });
        for (const ev of m.events) {
          if (ev.seq !== null && ev.seq > since) sendStreamLine(m, streamId, entry, ev);
        }
      } else {
        const fullData = {
          match: buildView(m), last_seq: m.seq, rules_build: MOCK_RULES_BUILD, build: BUILD_HEX, server_time: isoNow(),
          ...(needReset ? { reset: true } : {}),
          ...(streamDecision?.extraField ? streamDecision.extraField : {}),
        };
        sendStreamLine(m, streamId, entry, { type: 'match_full', seq: null, data: fullData });
        for (const s of ['p1', 'p2']) sendStreamLine(m, streamId, entry, { type: 'presence', seq: null, data: { seat: s, state: m.presence[s] } });
        for (const s of ['p1', 'p2']) sendStreamLine(m, streamId, entry, { type: 'board_status', seq: null, data: m.boards[s] });
      }
      entry.keepalive = setInterval(() => { if (!res.writableEnded && !entry.stalled) res.write('\n'); }, keepaliveMs);
      entry.keepalive.unref();
      timers.add(entry.keepalive);
      req.on('close', () => {
        if (m.streams.delete(streamId)) {
          clearInterval(entry.keepalive);
          timers.delete(entry.keepalive);
          checker.recordStreamClose({ matchId: m.id, streamId, reason: 'client_closed' });
        }
      });
      if (streamDecision?.afterOpen) streamDecision.afterOpen(entry, streamId);
      return;
    }

    if (method !== 'GET' && sub !== 'rematch' && m.status === 'finished') {
      return reply(409, errBody(reqId, 'not_now', 'Match already finished.', 'match_finished'));
    }

    if (method === 'POST' && sub === 'seat/claim') {
      const b = body && typeof body === 'object' ? body : {};
      const seat = m.seats.p1;
      seat.input = b.input;
      seat.board_format = b.board_format;
      seat.scorer = b.input === 'auto' ? (b.scorer ?? null) : null;
      seat.board_format_source = b.input === 'auto' && b.scorer?.board_type ? 'scorer' : 'declared';
      seat.trust = b.input === 'auto' ? 'auto' : 'manual';
      emitMatchEvent(m, 'seat_changed', {
        seat: 'p1', input: seat.input, scorer: seat.scorer, board_format: seat.board_format,
        board_format_source: seat.board_format_source, trust: seat.trust,
      });
      if (m.turn?.seat === 'p1' && m.turn.status === 'waiting_clear' && seat.input === 'manual') {
        m.turn.status = 'open';
        if (m.open_visit) m.open_visit.status = 'open';
        emitMatchEvent(m, 'turn', { ...m.turn });
      }
      return reply(200, { seat, visit: m.open_visit?.seat === 'p1' ? m.open_visit : null });
    }
    if (method === 'POST' && sub === 'ready') {
      if (!m.seats.p1.input) return reply(409, errBody(reqId, 'not_now', 'Claim seat first.', 'not_input_device'));
      m.seats.p1.ready = true;
      emitMatchEvent(m, 'seat_ready', { seat: 'p1' });
      if (autoReadyP2 && !m.seats.p2.ready) {
        m.seats.p2.input = 'manual';
        m.seats.p2.trust = 'manual';
        m.seats.p2.ready = true;
        emitMatchEvent(m, 'seat_changed', {
          seat: 'p2', input: 'manual', scorer: null, board_format: m.seats.p2.board_format,
          board_format_source: 'declared', trust: 'manual',
        });
        emitMatchEvent(m, 'seat_ready', { seat: 'p2' });
      }
      startMatchIfReady(m);
      return reply(200, { seat: 'p1', ready: true });
    }
    if (method === 'PUT' && sub === 'board') {
      const b = body && typeof body === 'object' ? body : {};
      const brd = m.boards.p1;
      brd.darts_in_board = b.darts_in_board;
      brd.ready = b.ready;
      brd.not_ready_reason = b.not_ready_reason ?? null;
      brd.fresh = true;
      if (b.override === true || (b.ready === true && b.darts_in_board === 0)) brd.dirty = false;
      emitMatchEvent(m, 'board_status', { ...brd }, { durable: false });
      if (m.turn?.seat === 'p1' && m.turn.status === 'waiting_clear' && (b.override === true || (b.ready === true && b.darts_in_board === 0))) {
        m.turn.status = 'open';
        if (m.open_visit) m.open_visit.status = 'open';
        if (b.override === true) m.seats.p1.edits += 1;
        emitMatchEvent(m, 'turn', { ...m.turn, ...(b.override === true ? { override: true } : {}) });
      }
      return reply(200, { board: brd });
    }
    if (method === 'POST' && sub === 'presence') {
      m.presence.p1 = body?.state ?? 'online';
      emitMatchEvent(m, 'presence', { seat: 'p1', state: m.presence.p1 }, { durable: false });
      return reply(200, { ok: true });
    }
    if (method === 'POST' && sub === 'stray') {
      const darts = Array.isArray(body?.darts) ? body.darts : [];
      const vno = m.turn?.visit_no ?? Math.max(1, m.visits.length);
      let stored = 0;
      let overflow = 0;
      for (const raw of darts) {
        const d = trimDart(raw);
        const did = String(d.id || '');
        if (m.visitDartIds.has(did)) return reply(409, errBody(reqId, 'not_now', 'Dart id used in visit.', 'dart_already_used'));
        if (m.strayIds.has(did)) continue;
        m.strayIds.add(did);
        const cur = m.strayCounts.get(vno) ?? 0;
        if (cur < 6) {
          m.strayCounts.set(vno, cur + 1);
          stored += 1;
          emitMatchEvent(m, 'stray_dart', { dart: d, seat: 'p1', visit_no: vno });
        } else {
          overflow += 1;
        }
      }
      m.boards.p1.dirty = true;
      return reply(200, { stored, overflow });
    }

    // Visit sub-routes
    const vMatch = /^visit\/([1-9][0-9]*)\/(darts|dart|total|close|amend|send-back)(?:\/([^/]+))?$/.exec(sub);
    if (vMatch) {
      const vno = Number(vMatch[1]);
      const action = vMatch[2];
      const dartIdParam = vMatch[3] ? safeDecode(vMatch[3]) : null;
      if (vMatch[3] && dartIdParam === null) return reply(400, errBody(reqId, 'bad_request', 'Malformed URL encoding in dart id.'));
      if (action === 'darts' && method === 'PUT') {
        if (!m.open_visit || m.open_visit.visit_no !== vno || m.open_visit.seat !== 'p1') {
          return reply(409, errBody(reqId, 'not_now', 'Visit not open.', 'visit_not_open'));
        }
        if (m.turn?.status === 'waiting_clear') {
          for (const raw of (body?.darts ?? [])) emitMatchEvent(m, 'stray_dart', { dart: trimDart(raw), seat: 'p1', visit_no: vno });
          m.boards.p1.dirty = true;
          return reply(202, { stray: true });
        }
        if (Number(body?.rev) <= m.open_visit.rev) return reply(200, { visit: m.open_visit, stale: true });
        const input = m.seats.p1.input === 'auto' ? 'scorer' : 'per_dart';
        applyVisitDarts(m, m.open_visit, body.darts ?? [], { newRev: Number(body.rev), input });
        return reply(200, { visit: m.open_visit, stale: false });
      }
      if (action === 'dart' && method === 'POST') {
        if (!m.open_visit || m.open_visit.visit_no !== vno || m.open_visit.seat !== 'p1') {
          return reply(409, errBody(reqId, 'not_now', 'Visit not open.', 'visit_not_open'));
        }
        if (m.turn?.status === 'waiting_clear') {
          if (body?.dart) emitMatchEvent(m, 'stray_dart', { dart: trimDart(body.dart), seat: 'p1', visit_no: vno });
          m.boards.p1.dirty = true;
          return reply(202, { stray: true });
        }
        const list = m.open_visit.darts.map((dr) => dr.dart);
        if (dartIdParam) {
          const idx = list.findIndex((d) => d.id === dartIdParam);
          if (idx < 0) return reply(404, errBody(reqId, 'not_found', 'Dart not found.'));
          list[idx] = body.dart;
        } else {
          if (list.length >= MAX_DARTS_PER_VISIT) {
            return reply(422, errBody(reqId, 'too_many_darts', `A visit holds at most ${MAX_DARTS_PER_VISIT} darts.`, undefined, { max: MAX_DARTS_PER_VISIT }));
          }
          if (list.some((d) => d.id === body?.dart?.id)) return reply(409, errBody(reqId, 'not_now', 'Duplicate dart id.', 'dart_already_used'));
          list.push(body.dart);
        }
        applyVisitDarts(m, m.open_visit, list, { newRev: m.open_visit.rev + 1, input: 'per_dart' });
        return reply(200, { visit: m.open_visit, stale: false });
      }
      if (action === 'total' && method === 'POST') {
        if (!m.open_visit || m.open_visit.visit_no !== vno || m.open_visit.seat !== 'p1') {
          return reply(409, errBody(reqId, 'not_now', 'Visit not open.', 'visit_not_open'));
        }
        if (m.turn?.status === 'waiting_clear') return reply(409, errBody(reqId, 'not_now', 'Board not clear.', 'waiting_clear'));
        const entryErr = checkQuickTotalEntry(body);
        if (entryErr) return reply(422, errBody(reqId, 'invalid', entryErr.message));
        const st0 = cloneState(m.visitBaseStates.get(vno));
        st0.currentPlayerIndex = 0;
        st0.turnStartScore = st0.scores.p1;
        st0.turnStartOpened = st0.opened.p1;
        const dec = decomposeQuickTotal(x01Module, st0, body, { bull: m.rules.bull });
        if (!dec.ok) {
          return reply(422, errBody(reqId, 'impossible_total', 'No valid darts match that total.', undefined, {
            darts_at_double_allowed: dec.darts_at_double_allowed,
          }));
        }
        const newRev = m.open_visit.rev + 1;
        const synth = dec.darts.map((sc, i) => ({
          id: `${vno}.q${newRev}.${i + 1}`, state: sc.ring === 'miss' ? 'missed' : 'in_board', score: sc, source: 'entered',
        }));
        const enteredTotal = {
          points: body.points, darts_used: body.darts_used, checkout: body.checkout, bust: body.bust,
          ...(typeof body.darts_at_double === 'number' ? { darts_at_double: body.darts_at_double } : {}),
        };
        applyVisitDarts(m, m.open_visit, synth, { newRev, input: 'quick_total', enteredTotal, synthetic: true });
        return reply(200, { visit: m.open_visit, stale: false });
      }
      if (action === 'close' && method === 'POST') {
        const existing = m.visits.find((v) => v.visit_no === vno && v.seat === 'p1');
        if (existing) return reply(200, { visit: existing });
        if (!m.open_visit || m.open_visit.visit_no !== vno || m.open_visit.seat !== 'p1') {
          return reply(409, errBody(reqId, 'not_now', 'Visit not open.', 'visit_not_open'));
        }
        if (m.turn?.status === 'waiting_clear') return reply(409, errBody(reqId, 'not_now', 'Board not clear.', 'waiting_clear'));
        const closed = closeOpenVisit(m, body?.closed_by ?? 'manual');
        return reply(200, { visit: closed });
      }
      if (action === 'amend' && method === 'POST') {
        if (m.status !== 'live') return reply(409, errBody(reqId, 'not_now', 'Match is not live.', 'match_not_started'));
        const fixSendBack = m.sent_back && m.sent_back.seat === 'p1' && m.sent_back.visit_no === vno ? m.sent_back : null;
        if ((m.pending_amend || m.sent_back) && !fixSendBack) {
          return reply(409, errBody(reqId, 'not_now', 'A correction is already waiting for an answer.', 'amend_pending'));
        }
        if (m.open_visit && m.open_visit.visit_no === vno) {
          return reply(409, errBody(reqId, 'not_now', 'Visit is still open.', 'visit_not_closed'));
        }
        const row = m.visits.find((v) => v.visit_no === vno);
        if (!row) return reply(404, errBody(reqId, 'not_found', 'Visit not found.'));
        if (row.seat !== 'p1') return reply(409, errBody(reqId, 'not_now', 'Visit belongs to the other seat.', 'seat_not_yours'));
        const lastP1 = [...m.visits].filter((v) => v.seat === 'p1' && v.status !== 'void').at(-1);
        if (row.status === 'void' || !lastP1 || row.visit_no !== lastP1.visit_no) {
          return reply(409, errBody(reqId, 'not_now', 'Only your most recent visit can be corrected.', 'later_dart_stored'));
        }
        const target = row;
        const hasTotal = body && typeof body === 'object' && body.total && typeof body.total === 'object';
        const hasDarts = body && typeof body === 'object' && Array.isArray(body.darts);
        if (!hasTotal && !hasDarts) return reply(422, errBody(reqId, 'invalid', 'amend requires darts or total.'));

        let newDarts;
        let newInput = 'per_dart';
        let newEnteredTotal = null;
        let synthetic = false;
        if (hasTotal) {
          const entryErr = checkQuickTotalEntry(body.total);
          if (entryErr) return reply(422, errBody(reqId, 'invalid', entryErr.message));
          const st0 = cloneState(m.visitBaseStates.get(vno));
          st0.currentPlayerIndex = 0;
          st0.turnStartScore = st0.scores.p1;
          st0.turnStartOpened = st0.opened.p1;
          const dec = decomposeQuickTotal(x01Module, st0, body.total, { bull: m.rules.bull });
          if (!dec.ok) {
            return reply(422, errBody(reqId, 'impossible_total', 'No valid darts match that total.', undefined, {
              darts_at_double_allowed: dec.darts_at_double_allowed,
            }));
          }
          const nextRev = target.rev + 1;
          newDarts = dec.darts.map((sc, i) => ({
            id: `${vno}.q${nextRev}.${i + 1}`, state: sc.ring === 'miss' ? 'missed' : 'in_board', score: sc, source: 'entered',
          }));
          newInput = 'quick_total';
          newEnteredTotal = {
            points: body.total.points, darts_used: body.total.darts_used,
            checkout: body.total.checkout, bust: body.total.bust,
            ...(typeof body.total.darts_at_double === 'number' ? { darts_at_double: body.total.darts_at_double } : {}),
          };
          synthetic = true;
        } else {
          newDarts = body.darts.map((d) => trimDart(d));
        }
        const sendBackId = fixSendBack ? fixSendBack.send_back_id : null;
        // Casual late amend (protocol §11): once a later dart is stored and own next visit has opened, becomes a 202 request.
        const hasLaterDart = m.visits.some((v) => v.visit_no > vno && v.status !== 'void' && v.darts.length > 0)
          || Boolean(m.open_visit && m.open_visit.visit_no > vno && m.open_visit.darts.length > 0);
        const ownNextOpen = Boolean(m.open_visit && m.open_visit.seat === 'p1' && m.open_visit.visit_no > vno);
        if (sendBackId === null && ownNextOpen && hasLaterDart) {
          const aid = ++m.amendSeq;
          const lapsesAt = isoLater(120);
          m.pending_amend = {
            amend_id: aid, visit_no: vno, by: 'p1',
            ...(hasTotal ? { total: newEnteredTotal } : { darts: newDarts }),
            lapses_at: lapsesAt,
          };
          m.pendingAmendPayload = {
            visit_no: vno, by: 'p1', darts: newDarts, input: newInput, enteredTotal: newEnteredTotal, synthetic,
          };
          emitMatchEvent(m, 'amend_requested', { ...m.pending_amend });
          return reply(202, { amend_id: aid, lapses_at: lapsesAt });
        }
        if (sendBackId !== null) {
          m.sent_back = null;
          m.sendBackOutcomes.set(sendBackId, 'fixed');
          emitMatchEvent(m, 'send_back_resolved', { send_back_id: sendBackId, outcome: 'fixed' });
        }
        applyVisitAmend(m, target, {
          by: 'p1', amendId: null, sendBackId, darts: newDarts, input: newInput, enteredTotal: newEnteredTotal, synthetic,
        });
        return reply(200, { applied: true, visit: target });
      }
      if (action === 'send-back' && method === 'POST') {
        if (m.status !== 'live') return reply(409, errBody(reqId, 'not_now', 'Match is not live.', 'match_not_started'));
        if (m.open_visit && m.open_visit.visit_no === vno) {
          const reason = m.open_visit.seat === 'p1' ? 'seat_not_yours' : 'visit_not_closed';
          return reply(409, errBody(reqId, 'not_now', reason === 'seat_not_yours' ? 'Cannot send back your own visit.' : 'Visit is still open.', reason));
        }
        const target = m.visits.find((v) => v.visit_no === vno);
        if (!target) return reply(404, errBody(reqId, 'not_found', 'Visit not found.'));
        if (target.seat === 'p1') return reply(409, errBody(reqId, 'not_now', 'Cannot send back your own visit.', 'seat_not_yours'));
        const lastP2 = [...m.visits].filter((v) => v.seat === 'p2' && v.status !== 'void').at(-1);
        if (target.status === 'void' || !lastP2 || target.visit_no !== lastP2.visit_no) {
          return reply(409, errBody(reqId, 'not_now', 'Only the opponent\'s most recent visit can be sent back.', 'later_dart_stored'));
        }
        if (m.visits.some((v) => v.seat === 'p1' && v.status !== 'void' && v.visit_no > target.visit_no)) {
          return reply(409, errBody(reqId, 'not_now', 'That visit can no longer be sent back.', 'send_back_too_late'));
        }
        if (m.sentBackVisits.has(target.visit_no)) {
          return reply(409, errBody(reqId, 'not_now', 'That visit was already sent back.', 'already_sent_back'));
        }
        if (m.pending_amend || m.sent_back) {
          return reply(409, errBody(reqId, 'not_now', 'A correction is already waiting for an answer.', 'amend_pending'));
        }
        const sbId = ++m.sendBackSeq;
        m.sentBackVisits.add(target.visit_no);
        m.sent_back = { send_back_id: sbId, visit_no: vno, seat: 'p2', by: 'p1', lapses_at: isoLater(120) };
        emitMatchEvent(m, 'visit_sent_back', { ...m.sent_back });
        return reply(202, { send_back_id: sbId, lapses_at: m.sent_back.lapses_at });
      }
    }

    // Amend / send-back resolution & match endings
    const amendMatch = /^amend\/([1-9][0-9]*)\/(accept|decline|cancel)$/.exec(sub);
    if (amendMatch && method === 'POST') {
      if (m.status !== 'live') return reply(409, errBody(reqId, 'not_now', 'Match is not live.', 'match_not_started'));
      const aid = Number(amendMatch[1]);
      if (m.amendOutcomes.has(aid)) return reply(200, { amend_id: aid, outcome: m.amendOutcomes.get(aid) });
      if (!m.pending_amend || m.pending_amend.amend_id !== aid) {
        return reply(404, errBody(reqId, 'not_found', 'Pending amend not found.'));
      }
      const outcome = amendMatch[2] === 'accept' ? 'accepted' : amendMatch[2] === 'decline' ? 'declined' : 'cancelled';
      const isRequester = m.pending_amend.by === 'p1';
      if (outcome === 'cancelled' ? !isRequester : isRequester) {
        return reply(409, errBody(reqId, 'not_now', 'That request is not yours to answer.', 'seat_not_yours'));
      }
      const payload = m.pendingAmendPayload;
      m.pending_amend = null;
      m.pendingAmendPayload = null;
      m.amendOutcomes.set(aid, outcome);
      emitMatchEvent(m, 'amend_resolved', { amend_id: aid, outcome });
      if (outcome === 'accepted' && payload) {
        const target = m.visits.find((v) => v.visit_no === payload.visit_no);
        if (target) {
          applyVisitAmend(m, target, {
            by: payload.by, amendId: aid, sendBackId: null,
            darts: payload.darts, input: payload.input, enteredTotal: payload.enteredTotal, synthetic: payload.synthetic,
          });
        }
      }
      return reply(200, { amend_id: aid, outcome });
    }
    const sbMatch = /^send-back\/([1-9][0-9]*)\/(keep|cancel)$/.exec(sub);
    if (sbMatch && method === 'POST') {
      if (m.status !== 'live') return reply(409, errBody(reqId, 'not_now', 'Match is not live.', 'match_not_started'));
      const sid = Number(sbMatch[1]);
      if (m.sendBackOutcomes.has(sid)) return reply(200, { send_back_id: sid, outcome: m.sendBackOutcomes.get(sid) });
      if (!m.sent_back || m.sent_back.send_back_id !== sid) {
        return reply(404, errBody(reqId, 'not_found', 'Pending send-back not found.'));
      }
      const outcome = sbMatch[2] === 'keep' ? 'kept' : 'cancelled';
      const requiredSeat = outcome === 'kept' ? m.sent_back.seat : m.sent_back.by;
      if (requiredSeat !== 'p1') {
        return reply(409, errBody(reqId, 'not_now', 'That request is not yours to answer.', 'seat_not_yours'));
      }
      m.sent_back = null;
      m.sendBackOutcomes.set(sid, outcome);
      emitMatchEvent(m, 'send_back_resolved', { send_back_id: sid, outcome });
      return reply(200, { send_back_id: sid, outcome });
    }
    if (method === 'POST' && (sub === 'resign' || sub === 'abort' || sub === 'claim')) {
      if (sub === 'abort' && !canAbort(m)) {
        return reply(409, errBody(reqId, 'not_now', 'The match is under way. Resign instead.', 'abort_too_late'));
      }
      if ((sub === 'resign' || sub === 'claim') && m.status !== 'live') {
        return reply(409, errBody(reqId, 'not_now', 'Match is not live.', 'match_not_started'));
      }
      if (sub === 'claim' && !m.claimAllowed) {
        return reply(409, errBody(reqId, 'not_now', 'You can\'t claim the win yet.', 'claim_too_early'));
      }
      expirePendingCorrections(m);
      const winner = sub === 'abort' ? null : (sub === 'resign' ? 'p2' : 'p1');
      m.status = 'finished';
      m.finished_at = isoNow();
      m.turn = null;
      m.open_visit = null;
      m.result = { result: sub, winner, by: 'p1' };
      const summary = buildSummary(m);
      emitMatchEvent(m, 'match_finished', { result: sub, winner, by: 'p1', score: buildScore(m, m.committedState), match: summary });
      return reply(200, { match: summary });
    }
    if (method === 'POST' && sub === 'rematch') {
      if (m.status !== 'finished' || m.result?.result === 'abort') {
        return reply(409, errBody(reqId, 'not_now', 'Rematch not available.', 'rematch_closed'));
      }
      const expires_at = isoLater(limits().rematch_offer_seconds);
      m.rematch = { by: 'p1', expires_at };
      emitMatchEvent(m, 'rematch_offered', { by: 'p1', expires_at });
      return reply(200, { offered: true, match: null });
    }
    return reply(404, errBody(reqId, 'not_found', 'Unknown match route.'));
  }

  const server = http.createServer((req, res) => {
    handle(req, res).finally(() => flushDeferredEmits()).catch((err) => {
      const payload = errBody('req_err', 'internal', String(err?.message || err));
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(payload));
      }
      try {
        checker.recordHttp({
          ts: Date.now(), method: req.method || 'GET', url: req.url || '/',
          headers: req.headers, status: 500, responseBody: payload,
        });
      } catch {}
    });
  });

  async function start(port = 0, host = '127.0.0.1') {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => resolve(undefined));
    });
    const addr = /** @type {import('node:net').AddressInfo} */ (server.address());
    baseUrl = `http://${host}:${addr.port}`;
    return { url: baseUrl, port: addr.port, host, token };
  }

  async function stop() {
    for (const t of timers) clearInterval(t);
    timers.clear();
    for (const res of accountStreams) { if (!res.writableEnded) res.end(); }
    accountStreams.clear();
    for (const m of matches.values()) {
      for (const entry of m.streams.values()) {
        clearInterval(entry.keepalive);
        if (!entry.res.writableEnded) entry.res.end();
      }
      m.streams.clear();
    }
    await new Promise((resolve) => server.close(() => resolve(undefined)));
  }

  return {
    server, start, stop, token, validTokens, checker, oauthChecks, matches, challenges,
    emitMatchEvent, playOpponentVisit, opponentAmendVisit, opponentSendBack, opponentCancelSendBack,
    opponentRequestAmend, opponentCancelAmend, injectGoingAway, injectSeqGap, stallStream, allowClaim,
    buildSummary, buildView, buildScore, buildState, closeOpenVisit,
    get url() { return baseUrl; },
  };
}
