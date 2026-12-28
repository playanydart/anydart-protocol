// SPDX-License-Identifier: Apache-2.0
// @ts-check
// `matchReducer`: the pure function that turns the match event stream into the match view.
// It is the one client-side implementation of the visit state machine: the list
// steps mirror `applyListEvent` and the counters the hub's own fold, so that the hub's snapshot and
// a client's view move the same way. It computes no score and no outcome; it copies what the events carry.

/** @import { MatchView, Visit, Dart, DartRecord } from './types.d.ts' */
/** @import { StreamEvent } from './stream.js' */

/**
 * @typedef {{ id: string, seat: string, phrase?: string, text?: string, at: string }} ChatLineView
 * @typedef {{
 *   match: MatchView | null,          // exactly the shape of match_full.data.match, kept current
 *   last_seq: number,                 // the last durable seq applied (0 before any)
 *   rules_build: string | null,       // the running hub's value, from the last match_full
 *   build: string | null,
 *   server_time: string | null,
 *   strays: ({ dart: Dart, seat: string, visit_no: number, seq: number }
 *          | { seat: string, visit_no: number, overflow: number, seq: number })[],   // since the last match_full
 *   notices: { code: string, message: string, details?: object, challenge?: object, request?: object, tournament?: object, node?: string, match?: { id: string, code: string }, ready_due_at?: string, at: string, seq: number | null }[],   // newest last, at most 20
 *   chat: ChatLineView[],             // oldest first, at most chatKeep lines; emptied on every first line
 *   chatKeep?: number,                // option of initialView, default 50 (config.limits.chatRing)
 *   next_match: { id: string, code: string } | null,   // from rematch_accepted
 *   ended: { reason: string, reconnect: boolean } | null,   // the last going_away; cleared by the next first line
 *   needs_full: boolean,              // an event did not fit this state: reopen the stream without `since`
 *   held: { leg_no: number, set_no: number, visits: Visit[] } | null   // the leg that just ended, while it can still be amended
 * }} ReducerView
 */

/**
 * One row of the event table. `m` is the current match (null only for the rows that need none).
 * Returns the new view (`last_seq` is set by the caller), or null when the event does not fit the state.
 * @typedef {(v: ReducerView, m: MatchView, d: any, event: StreamEvent) => ReducerView | null} Row
 */

/** Default chat lines kept in the view (config.limits.chatRing). */
const DEFAULT_CHAT_KEEP = 50;

/** The view before any line. @param {{ chatKeep?: number }} [opts] @returns {ReducerView} */
export function initialView(opts = {}) {
  const chatKeep = Number.isInteger(opts?.chatKeep) && /** @type {number} */ (opts.chatKeep) > 0
    ? /** @type {number} */ (opts.chatKeep)
    : DEFAULT_CHAT_KEEP;
  return {
    match: null,
    last_seq: 0,
    rules_build: null,
    build: null,
    server_time: null,
    strays: [],
    notices: [],
    chat: [],
    chatKeep,
    next_match: null,
    ended: null,
    needs_full: false,
    held: null,
  };
}

/** The types whose row needs no match (general rule 4). */
const WITHOUT_MATCH = new Set(['match_full', 'resumed', 'hidden', 'notice', 'going_away', 'chat']);

/** @param {MatchView} m @param {unknown} seat @returns {number} the index in `m.seats`, -1 when absent */
function seatIndex(m, seat) {
  return typeof seat === 'string' ? m.seats.findIndex((s) => s.seat === seat) : -1;
}

/** @template T @param {readonly T[]} list @param {number} i @param {T} item @returns {T[]} */
function replaceAt(list, i, item) {
  return [...list.slice(0, i), item, ...list.slice(i + 1)];
}

/** @param {'auto' | 'manual' | null} seatInput @returns {'scorer' | 'per_dart'} the input of a visit with no dart */
function emptyVisitInput(seatInput) {
  return seatInput === 'auto' ? 'scorer' : 'per_dart';
}

/** @param {ReducerView} v @param {MatchView} m @param {object} patch @returns {ReducerView} */
function withMatch(v, m, patch) {
  return { ...v, match: { ...m, ...patch } };
}

/**
 * Whether `d` lacks one of `keys` (such a line does not fit).
 * @param {any} d @param {readonly string[]} keys @returns {boolean}
 */
function lacks(d, keys) {
  return keys.some((k) => d[k] === undefined);
}

/**
 * Whether `a` and `b` hold equal values (by `===`) for each of `keys`.
 * @param {any} a @param {any} b @param {readonly string[]} keys @returns {boolean}
 */
function sameMembers(a, b, keys) {
  return a !== null && typeof a === 'object' && b !== null && typeof b === 'object' && keys.every((k) => a[k] === b[k]);
}

/** The members of `seat_changed` that a seat gets. */
const SEAT_MEMBERS = /** @type {const} */ (['input', 'scorer', 'board_format', 'board_format_source', 'trust']);

/** The members of `m.turn`. */
const TURN_MEMBERS = /** @type {const} */ (['seat', 'visit_no', 'leg_no', 'set_no', 'status', 'deadline']);

/** The members of a visit summary (`VisitSummary`), all required. */
const SUMMARY_MEMBERS = /** @type {const} */ (['visit_no', 'rev', 'total', 'outcome', 'counted', 'entered_total']);

/** @param {any} sum @returns {boolean} whether `sum` is a visit summary with every member */
function isSummary(sum) {
  return sum !== null && typeof sum === 'object' && !lacks(sum, SUMMARY_MEMBERS);
}

/** The members by which two scores are compared (`dart_updated`). */
const SCORE_MEMBERS = /** @type {const} */ (['segment', 'ring', 'multiplier', 'total', 'label']);

/** @param {any} a @param {any} b @returns {boolean} */
function sameScore(a, b) {
  if (a === null || a === undefined || b === null || b === undefined) return (a ?? null) === (b ?? null);
  return SCORE_MEMBERS.every((k) => a[k] === b[k]);
}

/**
 * The records with `counts` set from `counted` and `order` renumbered 1..n by list position; a record that
 * already has both values is kept as the same object.
 * @param {readonly DartRecord[]} list @param {readonly string[]} counted @returns {DartRecord[]}
 */
function withCounts(list, counted) {
  if (!Array.isArray(counted)) throw new TypeError('counted');
  return list.map((r, i) => {
    const counts = counted.includes(r.dart.id);
    return r.order === i + 1 && r.counts === counts ? r : { ...r, order: i + 1, counts };
  });
}

/**
 * `seats` with each seat `s` of `trust` given `trust[s]`.
 * @param {MatchView['seats']} seats @param {Record<string, any> | undefined} trust @returns {MatchView['seats']}
 */
function withTrust(seats, trust) {
  if (trust === null || typeof trust !== 'object') return seats;
  // Nested objects are copied only where they change: no changed seat keeps the array itself.
  if (!seats.some((s) => Object.hasOwn(trust, s.seat) && s.trust !== trust[s.seat])) return seats;
  return seats.map((s) => (Object.hasOwn(trust, s.seat) && s.trust !== trust[s.seat] ? { ...s, trust: trust[s.seat] } : s));
}

/**
 * The rows `dart`, `dart_updated` and `dart_removed`: the list step of `applyListEvent`, the edit counter
 * of the fold, then the common dart steps.
 * @param {'dart' | 'dart_updated' | 'dart_removed'} type @returns {Row}
 */
function dartRow(type) {
  return (v, m, d) => {
    const open = m.open_visit;
    const rec = d.dart;
    const sum = d.visit;
    if (open === null || rec === null || typeof rec !== 'object' || !isSummary(sum) || lacks(d, ['score', 'state'])) return null;
    if (rec.dart === null || typeof rec.dart !== 'object' || typeof rec.dart.id !== 'string') return null;
    if (!Number.isInteger(rec.order) || open.visit_no !== rec.visit_no) return null;
    const id = rec.dart.id;
    const at = open.darts.findIndex((r) => r.dart.id === id);
    let seats = m.seats;
    /** @type {DartRecord[]} */
    let list;
    if (type === 'dart') {
      if (at >= 0) return null;
      const index = Math.max(0, Math.min(rec.order - 1, open.darts.length));
      list = [...open.darts.slice(0, index), rec, ...open.darts.slice(index)];
    } else {
      if (at < 0) return null;
      if (type === 'dart_updated') {
        const from = rec.corrected_from ?? null;
        if (from !== null && !sameScore(from, open.darts[at].corrected_from)) {
          const i = seatIndex(m, open.seat);
          if (i < 0) return null;
          seats = replaceAt(seats, i, { ...seats[i], edits: seats[i].edits + 1 });
        }
        list = replaceAt(open.darts, at, rec);
      } else {
        list = [...open.darts.slice(0, at), ...open.darts.slice(at + 1)];
      }
    }
    // The common dart steps.
    const darts = withCounts(list, sum.counted);
    /** @type {Visit['input']} */
    let input;
    if (darts.length === 0) {
      const i = seatIndex(m, open.seat);
      input = emptyVisitInput(i < 0 ? null : m.seats[i].input);
    } else if (darts.every((r) => r.synthetic === true)) {
      input = 'quick_total';
    } else {
      input = darts[darts.length - 1].input;
    }
    const { closes_at: _oldCloses, ...openRest } = open;
    const openVisit = {
      ...openRest,
      darts,
      rev: sum.rev,
      total: sum.total,
      outcome: sum.outcome,
      counted: sum.counted,
      input,
      entered_total: sum.entered_total ?? null,
      ...(typeof sum.closes_at === 'string' ? { closes_at: sum.closes_at } : {}),
    };
    // The leg before is final once a dart of this leg is stored. Recording any dart also locks abort monotonically.
    const nextMatch = { ...m, seats, open_visit: openVisit, score: d.score, state: d.state };
    if (type === 'dart') nextMatch.can_abort = false;
    return { ...v, held: null, match: nextMatch };
  };
}

/** @type {Record<string, Row>} */
const ROWS = {
  match_full(v, _m, d) {
    if (d === null || typeof d !== 'object' || d.match === null || typeof d.match !== 'object') return null;
    if (!Number.isInteger(d.last_seq)) return null;
    const reset = d.reset === true;
    return {
      match: d.match,
      last_seq: d.last_seq,
      rules_build: d.rules_build ?? null,
      build: d.build ?? null,
      server_time: d.server_time ?? null,
      strays: [],
      notices: reset ? [] : v.notices,
      chat: [],
      chatKeep: v.chatKeep ?? DEFAULT_CHAT_KEEP,
      next_match: reset ? null : v.next_match,
      ended: null,
      needs_full: false,
      held: null,
    };
  },

  resumed(v) {
    if (v.ended === null && (v.chat?.length ?? 0) === 0) return v;
    return { ...v, ended: null, chat: [] };
  },

  hidden(v) {
    return v;
  },

  seat_changed(v, m, d) {
    if (lacks(d, SEAT_MEMBERS)) return null;
    const i = seatIndex(m, d.seat);
    if (i < 0) return null;
    const open = m.open_visit;
    const openInput = open !== null && open.seat === d.seat && open.darts.length === 0 ? emptyVisitInput(d.input) : null;
    if (sameMembers(m.seats[i], d, SEAT_MEMBERS) && (openInput === null || open?.input === openInput)) return v;
    const seats = replaceAt(m.seats, i, {
      ...m.seats[i],
      input: d.input,
      scorer: d.scorer,
      board_format: d.board_format,
      board_format_source: d.board_format_source,
      trust: d.trust,
    });
    if (open !== null && openInput !== null && open.input !== openInput) {
      return withMatch(v, m, { seats, open_visit: { ...open, input: openInput } });
    }
    return withMatch(v, m, { seats });
  },

  seat_ready(v, m, d) {
    const i = seatIndex(m, d.seat);
    if (i < 0) return null;
    if (m.seats[i].ready === true) return v;
    return withMatch(v, m, { seats: replaceAt(m.seats, i, { ...m.seats[i], ready: true }) });
  },

  seat_not_ready(v, m, d) {
    const i = seatIndex(m, d.seat);
    if (i < 0) return null;
    if (m.seats[i].ready === false) return v;
    return withMatch(v, m, { seats: replaceAt(m.seats, i, { ...m.seats[i], ready: false }) });
  },

  match_started(v, m, d) {
    if (d.match === null || typeof d.match !== 'object' || lacks(d, ['first_seat'])) return null;
    const patch = { ...d.match, first_seat: d.first_seat };
    if (Object.hasOwn(m, 'ready_deadline')) patch.ready_deadline = null;
    return withMatch(v, m, patch);
  },

  bull_up_started(v, m, d) {
    if ((d.mode !== 'measured' && d.mode !== 'classic') || !Number.isInteger(d.rounds) || d.rounds < 1 || d.rounds > 5) return null;
    /** @type {Record<string, any>} */
    const patch = {
      bull_up: { mode: d.mode, rounds: d.rounds, round: 1, thrown: [], history: [], done: false, first_seat: null, by: null },
    };
    if (Object.hasOwn(m, 'ready_deadline')) patch.ready_deadline = null;
    return withMatch(v, m, patch);
  },

  bull_up_thrown(v, m, d) {
    const bu = m.bull_up;
    if (bu === null || bu === undefined || bu.done || seatIndex(m, d.seat) < 0 || !Number.isInteger(d.round) || d.round !== bu.round) {
      return null;
    }
    if (bu.thrown.includes(d.seat)) return v;
    const order = m.seats.map((s) => s.seat);
    const thrown = order.filter((s) => s === d.seat || bu.thrown.includes(s));
    return withMatch(v, m, { bull_up: { ...bu, thrown } });
  },

  bull_up_round(v, m, d) {
    const bu = m.bull_up;
    if (bu === null || bu === undefined || bu.done || !Number.isInteger(d.round) || d.round !== bu.round) return null;
    if (d.darts === null || typeof d.darts !== 'object' || typeof d.outcome !== 'string') return null;
    if (d.contest_by !== undefined && !Array.isArray(d.contest_by)) return null;
    if (d.contest_until !== undefined && typeof d.contest_until !== 'string') return null;
    const entry = { round: d.round, darts: d.darts, outcome: d.outcome };
    const replaced = bu.history.length > 0 && bu.history[bu.history.length - 1].round === d.round;
    const history = replaced ? [...bu.history.slice(0, -1), entry] : [...bu.history, entry];
    const pending = Array.isArray(d.contest_by) && d.contest_by.length > 0;
    const nextRound = !pending && d.outcome === 'tie' && bu.round < bu.rounds ? bu.round + 1 : bu.round;
    const { contest_by: _cb, contest_until: _cu, ...base } = bu;
    const next = pending
      ? {
          ...base,
          round: nextRound,
          thrown: [],
          history,
          contest_by: [...d.contest_by],
          ...(typeof d.contest_until === 'string' ? { contest_until: d.contest_until } : {}),
        }
      : { ...base, round: nextRound, thrown: [], history };
    return withMatch(v, m, { bull_up: next });
  },

  bull_up_contested(v, m, d) {
    const bu = m.bull_up;
    if (bu === null || bu === undefined || bu.done || seatIndex(m, d.seat) < 0 || !Number.isInteger(d.round) || d.round < 1 || d.round > bu.rounds) {
      return null;
    }
    const history = bu.history.length > 0 && bu.history[bu.history.length - 1].round === d.round
      ? bu.history.slice(0, -1)
      : bu.history;
    const { contest_by: _cb, contest_until: _cu, ...base } = bu;
    return withMatch(v, m, { bull_up: { ...base, round: d.round, thrown: [], history } });
  },

  bull_up_result(v, m, d) {
    if (seatIndex(m, d.first_seat) < 0 || (d.by !== 'bull_up' && d.by !== 'coin')) return null;
    /** @type {Record<string, any>} */
    const patch = { first_seat: d.first_seat };
    if (m.bull_up !== null && m.bull_up !== undefined) {
      const { contest_by: _cb, contest_until: _cu, ...base } = m.bull_up;
      patch.bull_up = { ...base, thrown: [], done: true, first_seat: d.first_seat, by: d.by };
    }
    return withMatch(v, m, patch);
  },

  leg_started(v, m, d) {
    if (!Number.isInteger(d.leg_no) || !Number.isInteger(d.set_no) || lacks(d, ['starter', 'score', 'state'])) return null;
    const held = m.visits.length > 0 ? { leg_no: m.leg_no, set_no: m.set_no, visits: m.visits } : null;
    let legs = m.legs;
    if (!legs.some((l) => l.leg_no === d.leg_no)) {
      // `first_visit_no` is known only at the `turn` that follows (an inexact member).
      const line = /** @type {MatchView['legs'][number]} */ (
        /** @type {unknown} */ ({ leg_no: d.leg_no, set_no: d.set_no, starter: d.starter, winner: null, first_visit_no: null, last_visit_no: null })
      );
      legs = [...legs, line];
    }
    return {
      ...v,
      held,
      match: {
        ...m,
        leg_no: d.leg_no,
        set_no: d.set_no,
        visits: [],
        open_visit: null,
        turn: null,
        score: d.score,
        state: d.state,
        legs,
      },
    };
  },

  turn(v, m, d) {
    if (!Number.isInteger(d.visit_no) || !Number.isInteger(d.leg_no) || !Number.isInteger(d.set_no)) return null;
    if (typeof d.status !== 'string') return null;
    const i = seatIndex(m, d.seat);
    if (i < 0) return null;
    // The member `override` is not stored in the view.
    const turn = { seat: d.seat, visit_no: d.visit_no, leg_no: d.leg_no, set_no: d.set_no, status: d.status, deadline: d.deadline ?? null };
    const sameVisit = m.turn !== null && m.turn.seat === d.seat && m.turn.visit_no === d.visit_no;
    const clearIdle = Object.hasOwn(m, 'idle_deadline') && m.idle_deadline !== null && (!sameVisit || d.status === 'open');
    let open = m.open_visit;
    // The same turn again, with no override and no deadline change: nothing changes.
    if (d.override !== true && !clearIdle && sameMembers(m.turn, turn, TURN_MEMBERS) && open !== null && open.visit_no === d.visit_no && open.status === d.status) {
      return v;
    }
    let legs = m.legs;
    if (open === null || open.visit_no !== d.visit_no) {
      open = {
        visit_no: d.visit_no,
        leg_no: d.leg_no,
        set_no: d.set_no,
        seat: d.seat,
        status: d.status,
        rev: 0,
        darts: [],
        total: 0,
        outcome: null,
        counted: [],
        input: emptyVisitInput(m.seats[i].input),
        entered_total: null,
        closed_by: null,
        closed_at: null,
      };
      const li = legs.findIndex((l) => l.leg_no === d.leg_no);
      if (li >= 0 && legs[li].first_visit_no === null) legs = replaceAt(legs, li, { ...legs[li], first_visit_no: d.visit_no });
    } else if (open.status !== d.status) {
      open = { ...open, status: d.status };
    }
    const seats = d.override === true ? replaceAt(m.seats, i, { ...m.seats[i], edits: m.seats[i].edits + 1 }) : m.seats;
    /** @type {Record<string, any>} */
    const patch = { turn, open_visit: open, legs, seats };
    if (clearIdle) patch.idle_deadline = null;
    return withMatch(v, m, patch);
  },

  dart: dartRow('dart'),
  dart_updated: dartRow('dart_updated'),
  dart_removed: dartRow('dart_removed'),

  stray_dart(v, m, d, event) {
    if (typeof d.seat !== 'string' || !Number.isInteger(d.visit_no)) return null;
    const seq = /** @type {number} */ (event.seq);
    if (d.dart !== null && typeof d.dart === 'object') {
      const board = m.boards[d.seat] ?? { seat: d.seat, darts_in_board: null, ready: null, not_ready_reason: null, dirty: false, fresh: false };
      return {
        ...v,
        strays: [...v.strays, { dart: d.dart, seat: d.seat, visit_no: d.visit_no, seq }],
        match: { ...m, boards: { ...m.boards, [d.seat]: { ...board, dirty: true } } },
      };
    }
    if (!Number.isInteger(d.overflow)) return null;
    return { ...v, strays: [...v.strays, { seat: d.seat, visit_no: d.visit_no, overflow: d.overflow, seq }] };
  },

  visit_closed(v, m, d, event) {
    const open = m.open_visit;
    const sum = d.visit;
    if (open === null || !isSummary(sum) || open.visit_no !== sum.visit_no) return null;
    if (typeof d.closed_by !== 'string' || lacks(d, ['score', 'state', 'trust'])) return null;
    const entered = sum.entered_total ?? null;
    const { closes_at: _dropCloses, ...openRest } = open;
    /** @type {Visit} */
    const closed = {
      ...openRest,
      status: 'closed',
      rev: sum.rev,
      total: sum.total,
      outcome: sum.outcome,
      counted: sum.counted,
      darts: withCounts(open.darts, sum.counted),
      closed_by: d.closed_by,
      closed_at: event.at,
      entered_total: entered,
      input: entered !== null ? 'quick_total' : open.input,
    };
    const i = seatIndex(m, d.seat);
    if (i < 0) return null;
    let seats = m.seats;
    if (d.closed_by === 'manual' && seats[i].input === 'auto') seats = replaceAt(seats, i, { ...seats[i], edits: seats[i].edits + 1 });
    seats = withTrust(seats, d.trust);
    // A closed visit of this leg, an empty pass included, makes the leg before final and locks abort.
    return {
      ...v,
      held: null,
      match: { ...m, visits: [...m.visits, closed], open_visit: null, turn: null, seats, score: d.score, state: d.state, can_abort: false },
    };
  },

  leg_won(v, m, d) {
    if (lacks(d, ['winner']) || !Number.isInteger(d.visit_no)) return null;
    const li = m.legs.findIndex((l) => l.leg_no === d.leg_no);
    if (li < 0) return null;
    const updated = {
      ...m.legs[li],
      winner: d.winner,
      last_visit_no: d.visit_no,
      ...(d.by !== undefined ? { by_limit: true, by: d.by } : {}),
    };
    return withMatch(v, m, { legs: replaceAt(m.legs, li, updated) });
  },

  set_won(v) {
    return v; // the sets are in `score`
  },

  presence(v, m, d) {
    if (typeof d.seat !== 'string' || lacks(d, ['state'])) return null;
    if (Object.hasOwn(m.presence, d.seat) && m.presence[d.seat] === d.state) return v;
    return withMatch(v, m, { presence: { ...m.presence, [d.seat]: d.state } });
  },

  board_status(v, m, d) {
    if (typeof d.seat !== 'string') return null;
    const board = Object.hasOwn(m.boards, d.seat) ? m.boards[d.seat] : null;
    if (board !== null && typeof board === 'object') {
      const keys = Object.keys(d);
      if (keys.length === Object.keys(board).length && sameMembers(board, d, keys)) return v;
    }
    return withMatch(v, m, { boards: { ...m.boards, [d.seat]: d } });
  },

  going_away(v, _m, d) {
    if (typeof d.reason !== 'string' || typeof d.reconnect !== 'boolean') return null;
    if (v.ended !== null && v.ended.reason === d.reason && v.ended.reconnect === d.reconnect) return v;
    return { ...v, ended: { reason: d.reason, reconnect: d.reconnect } };
  },

  // The events after a close.

  amend_requested(v, m, d) {
    if (lacks(d, ['amend_id'])) return null;
    return withMatch(v, m, { pending_amend: d });
  },

  amend_resolved(v, m, d) {
    if (lacks(d, ['amend_id'])) return null;
    if (m.pending_amend === null || m.pending_amend === undefined || m.pending_amend.amend_id !== d.amend_id) return v;
    return withMatch(v, m, { pending_amend: null });
  },

  visit_sent_back(v, m, d) {
    if (lacks(d, ['send_back_id'])) return null;
    return withMatch(v, m, { sent_back: d });
  },

  send_back_resolved(v, m, d) {
    if (lacks(d, ['send_back_id'])) return null;
    const sent = /** @type {any} */ (m.sent_back);
    if (sent === null || sent === undefined || sent.send_back_id !== d.send_back_id) return v;
    return withMatch(v, m, { sent_back: null });
  },

  visit_amended(v, m, d) {
    if (!Number.isInteger(d.visit_no) || !Array.isArray(d.visits) || lacks(d, ['by', 'score', 'state'])) return null;
    // Step 1.
    const i = seatIndex(m, d.by);
    if (i < 0) return null;
    let seats = replaceAt(m.seats, i, { ...m.seats[i], edits: m.seats[i].edits + 1 });
    // Step 2.
    /** @type {Visit[]} */
    const amended = d.visits;
    const first = amended[0];
    if (first === undefined || first === null || first.visit_no !== d.visit_no) return null;
    // Step 6.
    seats = withTrust(seats, d.trust);
    const after = { seats, score: d.score, state: d.state };
    // Step 3: the amended visit is in the current leg.
    if (first.leg_no === m.leg_no) {
      /** @type {Partial<MatchView>} */
      const patch = { ...after, visits: rebuilt(m.visits, amended, d.visit_no, m.leg_no) };
      const open = amended.find((e) => e.leg_no === m.leg_no && (e.status === 'open' || e.status === 'waiting_clear'));
      if (open !== undefined) patch.open_visit = open;
      const current = m.open_visit;
      if (current !== null && amended.some((e) => e.visit_no === current.visit_no && e.status === 'void')) {
        patch.open_visit = null;
        patch.turn = null;
      }
      return withMatch(v, m, patch);
    }
    // Step 4: the amended visit ended the leg before.
    const held = v.held;
    if (held !== null && first.leg_no === held.leg_no) {
      const visits = rebuilt(held.visits, amended, d.visit_no, held.leg_no);
      if (d.score !== null && typeof d.score === 'object' && d.score.leg_no === held.leg_no) {
        // The leg's end was withdrawn: the view goes back to that leg.
        const legs = m.legs
          .filter((l) => l.leg_no <= held.leg_no)
          .map((l) => {
            if (l.leg_no !== held.leg_no) return l;
            const { by_limit: _bl, by: _by, ...rest } = /** @type {any} */ (l);
            return { ...rest, winner: null, last_visit_no: null };
          });
        return {
          ...v,
          held: null,
          match: { ...m, ...after, leg_no: held.leg_no, set_no: held.set_no, visits, legs, open_visit: null, turn: null },
        };
      }
      return { ...v, held: { ...held, visits }, match: { ...m, ...after } };
    }
    // Step 5: the view holds none of that leg's visits. A withdrawn leg end needs the full state.
    if (d.score !== null && typeof d.score === 'object' && d.score.leg_no === first.leg_no) return null;
    return withMatch(v, m, after);
  },

  seat_retired(v, m, d) {
    const i = seatIndex(m, d.seat);
    if (i < 0) return null;
    if (m.seats[i].retired === true) return v;
    // Retiring the up seat discards its open darts and advances score.up/state, which
    // seat_retired does not carry: request a fresh match_full instead of leaving stale score/state in view
    // (`watchMatch` still delivers this event to `onView` before resyncing so the page can show why they left).
    if (m.turn?.seat === d.seat || m.open_visit?.seat === d.seat) return null;
    return withMatch(v, m, { seats: replaceAt(m.seats, i, { ...m.seats[i], retired: true }) });
  },

  match_finished(v, m, d) {
    if (d.match === null || typeof d.match !== 'object' || lacks(d, ['result', 'score'])) return null;
    /** @type {Partial<MatchView>} */
    const patch = { ...d.match, score: d.score, can_abort: false };
    if (d.placings !== undefined) patch.placings = d.placings;
    if (Object.hasOwn(m, 'ready_deadline')) patch.ready_deadline = null;
    if (Object.hasOwn(m, 'idle_deadline')) patch.idle_deadline = null;
    const li = m.legs.findIndex((l) => l.leg_no === m.leg_no);
    if (d.result !== 'legs' && li >= 0 && m.legs[li].winner === null) {
      // The leg was cut short: what the hub writes to the leg row (`leg_cut`).
      const closed = m.visits.filter((x) => x.status === 'closed').map((x) => x.visit_no);
      const last = closed.length > 0 ? Math.max(...closed) : null;
      const line = /** @type {MatchView['legs'][number]} */ (/** @type {unknown} */ ({ ...m.legs[li], last_visit_no: last }));
      patch.legs = replaceAt(m.legs, li, line);
    }
    return withMatch(v, m, patch);
  },

  rematch_offered(v, m, d) {
    if (typeof d.by !== 'string') return null;
    const rematch = typeof d.expires_at === 'string' ? { by: d.by, expires_at: d.expires_at } : { by: d.by };
    return withMatch(v, m, { rematch });
  },

  rematch_expired(v, m, d) {
    if (typeof d.by !== 'string') return null;
    if (m.rematch === null || m.rematch === undefined || m.rematch.by !== d.by) return v;
    return withMatch(v, m, { rematch: null });
  },

  rematch_accepted(v, m, d) {
    if (d.match === null || typeof d.match !== 'object') return null;
    return { ...v, next_match: d.match, match: { ...m, rematch: null } };
  },

  notice(v, m, d, event) {
    if (typeof d.code !== 'string' || typeof d.message !== 'string') return null;
    /** @type {ReducerView['notices'][number]} */
    const notice = { code: d.code, message: d.message, at: event.at, seq: event.seq };
    if (d.details !== undefined) notice.details = d.details;
    if (d.challenge !== undefined) notice.challenge = d.challenge;
    if (d.request !== undefined) notice.request = d.request;
    if (d.tournament !== undefined) notice.tournament = d.tournament;
    if (d.node !== undefined) notice.node = d.node;
    if (d.match !== undefined) notice.match = d.match;
    if (d.ready_due_at !== undefined) notice.ready_due_at = d.ready_due_at;
    const notices = [...v.notices, notice].slice(-MAX_NOTICES);
    if (d.code === 'needs_attention' && m !== null) return { ...v, notices, match: { ...m, status: 'needs_attention' } };
    return { ...v, notices };
  },

  board_view(v, m, d, event) {
    if (typeof d.seat !== 'string' || (d.camera !== 'on' && d.camera !== 'off')) return null;
    if (d.viewer !== 'receiving' && d.viewer !== 'not_receiving' && d.viewer !== 'none') return null;
    const prev = m.board_view?.[d.seat] ?? null;
    const received = prev?.received === true || d.viewer === 'receiving';
    /** @type {any} */
    const nextSeat = { camera: d.camera, viewer: d.viewer };
    if (received) nextSeat.received = true;
    if (typeof event.at === 'string') nextSeat.at = event.at;
    const board_view = { ...(m.board_view ?? {}), [d.seat]: nextSeat };
    return withMatch(v, m, { board_view });
  },

  video_signal(v) {
    return v;
  },

  chat(v, _m, d, event) {
    if (typeof d.id !== 'string' || typeof d.seat !== 'string') return v;
    const hasPhrase = typeof d.phrase === 'string';
    const hasText = typeof d.text === 'string';
    if (hasPhrase === hasText) return v;
    const prev = v.chat ?? [];
    if (prev.some((line) => line.id === d.id)) return v;
    /** @type {ChatLineView} */
    const entry = hasPhrase
      ? { id: d.id, seat: d.seat, phrase: d.phrase, at: event.at }
      : { id: d.id, seat: d.seat, text: d.text, at: event.at };
    const keep = Number.isInteger(v.chatKeep) && /** @type {number} */ (v.chatKeep) > 0
      ? /** @type {number} */ (v.chatKeep)
      : DEFAULT_CHAT_KEEP;
    const chat = [...prev, entry].slice(-keep);
    return { ...v, chat };
  },

  // The local action: the viewer read again after a `seat_changed` of the viewer's seat.
  '@viewer'(v, m, d) {
    if (typeof d.is_input !== 'boolean' || lacks(d, ['seat'])) return null;
    return withMatch(v, m, { viewer: d });
  },
};

/** The notices kept in the view (the newest). */
const MAX_NOTICES = 20;

/**
 * The visits of one leg after an amend (`visit_amended`): the entries of `visits` before
 * the amended one (the same objects), then the entries of `amended` of that leg with status `closed` or `void`,
 * in `visit_no` order.
 * @param {readonly Visit[]} visits @param {readonly Visit[]} amended @param {number} visitNo @param {number} legNo
 * @returns {Visit[]}
 */
function rebuilt(visits, amended, visitNo, legNo) {
  const replaced = amended
    .filter((e) => e.leg_no === legNo && (e.status === 'closed' || e.status === 'void'))
    .sort((a, b) => a.visit_no - b.visit_no);
  return [...visits.filter((x) => x.visit_no < visitNo), ...replaced];
}

/**
 * Applies one stream line. Pure: never changes `view` or `event`; returns `view` itself when nothing changes.
 * Unknown event types and unknown members are ignored.
 * @param {ReducerView | null | undefined} view
 * @param {StreamEvent} event
 * @returns {ReducerView}
 */
export function matchReducer(view, event) {
  const v = view ?? initialView();
  if (event === null || typeof event !== 'object' || typeof event.type !== 'string') return v;
  const row = Object.hasOwn(ROWS, event.type) ? ROWS[event.type] : null;
  /** @type {ReducerView | null} */
  let next = v;
  if (row !== null) {
    const d = event.data;
    if (v.match === null && !WITHOUT_MATCH.has(event.type)) {
      next = null;
    } else if (event.type !== 'hidden' && (d === null || typeof d !== 'object')) {
      next = event.type === 'chat' ? v : null; // `hidden` is the one line whose `data` is null; `chat` never sets needs_full
    } else {
      // A line whose `data` lacks a member the row reads does not fit either.
      try {
        next = row(v, /** @type {MatchView} */ (v.match), d, event);
      } catch {
        next = event.type === 'chat' ? v : null;
      }
    }
  }
  // General rule 4: the event does not fit; nothing else changes, `last_seq` included.
  if (next === null) return v.needs_full ? v : { ...v, needs_full: true };
  // General rule 3. (`chat` is ephemeral and has no seq.)
  if (event.type !== 'chat' && Number.isInteger(event.seq) && next.last_seq !== event.seq) {
    return { ...next, last_seq: /** @type {number} */ (event.seq) };
  }
  return next;
}

/**
 * `events.reduce(matchReducer, view)`; a null view is `initialView()`.
 * @param {ReducerView | null} view @param {StreamEvent[]} events @returns {ReducerView}
 */
export function applyEvents(view, events) {
  return events.reduce((v, e) => matchReducer(v, e), view ?? initialView());
}

/**
 * The open visit of `seat`, or null.
 * @param {ReducerView} view @param {string} seat @returns {Visit | null}
 */
export function openVisitOf(view, seat) {
  const open = view?.match?.open_visit ?? null;
  return open !== null && open.seat === seat ? open : null;
}
