// SPDX-License-Identifier: Apache-2.0
// The events of the match stream (Match API section 13).
// Entries are written with event() of ./objects.mjs.

import { event, nullable, out, ref, seatMap, SETS } from './objects.mjs';

const string = () => ({ type: 'string' });
const integer = () => ({ type: 'integer' });
const count = () => ({ type: 'integer', minimum: 0 });
const positive = () => ({ type: 'integer', minimum: 1 });
const boolean = () => ({ type: 'boolean' });
/** @param {number} minimum @param {number} maximum */
const between = (minimum, maximum) => ({ type: 'integer', minimum, maximum });
/** @param {object} items */
const list = (items) => ({ type: 'array', items });
const hex16 = () => ({ type: 'string', pattern: '^[0-9a-f]{16}$' });
/** @param {readonly string[]} values  a member of SETS, taken by reference */
const oneOfSet = (values) => ({ enum: values });
const seatTrust = () => seatMap(oneOfSet(SETS.match_trust));
/** A seat id or the hub (`by` of a result). */
const byWho = () => nullable({ anyOf: [ref('SeatId'), { const: 'hub' }] });

/** The data of `dart`, `dart_updated` and `dart_removed`: one schema object shared by the three entries. */
const DART_DATA = out({ dart: ref('DartRecord'), visit: ref('VisitSummary'), score: ref('Score'), state: nullable(ref('State')) });

/** @type {import('./objects.mjs').EventEntry[]} */
export const events = [
  event({
    type: 'match_full',
    stream: 'match',
    durable: false,
    first_line: true,
    data: out(
      {
        match: ref('MatchView'),
        last_seq: count(),
        reset: { const: true },
        rules_build: hex16(),
        build: string(),
        server_time: ref('Time'),
      },
      ['match', 'last_seq', 'rules_build', 'build', 'server_time'],
    ),
    when: 'now',
    summary: 'First line of a stream without an accepted `since` (section 5). `reset: true` tells the client to discard '
      + "its state. `rules_build` is the **running hub's** value (the code that produced `state`), not the "
      + 'one stored on the match',
  }),
  event({
    type: 'resumed',
    stream: 'match',
    durable: false,
    first_line: true,
    data: out({ last_seq: count() }),
    when: 'now',
    summary: 'First line of a stream with an accepted `since`',
  }),
  event({
    type: 'seat_changed',
    stream: 'match',
    durable: true,
    data: out({
      seat: ref('SeatId'),
      input: oneOfSet(SETS.seat_input),
      scorer: nullable(ref('ScorerDescription')),
      board_format: ref('BoardFormat'),
      board_format_source: oneOfSet(SETS.board_format_source),
      trust: oneOfSet(SETS.match_trust),
    }),
    when: 'now',
    summary: "A `seat/claim` changed a seat's input client, input kind, scorer description or board format, "
      + 'including before the start',
  }),
  event({
    type: 'seat_ready',
    stream: 'match',
    durable: true,
    data: out({ seat: ref('SeatId') }),
    when: 'now',
    summary: 'A seat called `ready`',
  }),
  event({
    type: 'match_started',
    stream: 'match',
    also: ['account'],
    durable: true,
    data: out({ first_seat: ref('SeatId'), match: ref('MatchSummary') }),
    when: 'now',
    summary: 'Every seat is ready; the status becomes `live`',
  }),
  event({
    type: 'leg_started',
    stream: 'match',
    durable: true,
    data: out({
      leg_no: positive(), set_no: positive(), starter: ref('SeatId'), score: ref('Score'), state: nullable(ref('State')),
    }),
    when: 'now',
    summary: 'A leg begins, the first one included',
  }),
  event({
    type: 'turn',
    stream: 'match',
    durable: true,
    data: ref('Turn'),
    when: 'now',
    summary: 'A visit is created for the seat that is up, and again (same `visit_no`) whenever its status changes '
      + 'between `waiting_clear` and `open`. `override: true` marks the change made by "My board is clear"',
  }),
  event({
    type: 'dart',
    stream: 'match',
    durable: true,
    data: DART_DATA,
    when: 'now',
    summary: 'A new dart id entered the open visit. `visit`, `score` and `state` are provisional while the visit '
      + 'is open',
  }),
  event({
    type: 'dart_updated',
    stream: 'match',
    durable: true,
    data: DART_DATA,
    when: 'now',
    summary: 'A stored dart of the open visit changed (`corrected_from` holds the score before)',
  }),
  event({
    type: 'dart_removed',
    stream: 'match',
    durable: true,
    data: DART_DATA,
    when: 'now',
    summary: "A stored dart id left the open visit's list; `dart` is the record as it was",
  }),
  event({
    type: 'stray_dart',
    stream: 'match',
    durable: true,
    data: { anyOf: [ref('StrayRecord'), out({ seat: ref('SeatId'), visit_no: positive(), overflow: positive() })] },
    when: 'now',
    summary: 'One event per stray dart (never scored; shown to the opponent as "threw while waiting"). The first '
      + '6 strays of a seat during one visit of the match are stored; further ones are only counted, and one '
      + 'summary event with `overflow: n` is stored when that visit closes',
  }),
  event({
    type: 'visit_closed',
    stream: 'match',
    durable: true,
    data: out(
      {
        visit: ref('VisitSummary'),
        seat: ref('SeatId'),
        leg_no: positive(),
        set_no: positive(),
        closed_by: oneOfSet(SETS.visit_closed_by),
        score: ref('Score'),
        state: nullable(ref('State')),
        trust: seatTrust(),
        total: ref('EnteredTotal'),
      },
      ['visit', 'seat', 'leg_no', 'set_no', 'closed_by', 'score', 'state', 'trust'],
    ),
    when: 'now',
    summary: 'The visit closed. `closed_by` is `takeout`, `manual` or `hub`. `trust` maps every seat to its match '
      + 'trust after the close, for example `{ "p1": "auto", "p2": "manual" }`. For a '
      + 'quick-total visit `total` is the entered quick-total object, equal to `visit.entered_total`, and '
      + 'clients show it instead of the synthetic darts. `score` and `state` are the committed ones',
  }),
  event({
    type: 'leg_won',
    stream: 'match',
    durable: true,
    data: out(
      {
        leg_no: positive(),
        set_no: positive(),
        winner: nullable(ref('SeatId')),
        visit_no: positive(),
        by: { type: 'string', enum: ['round_limit', 'coin'] },
      },
      ['leg_no', 'set_no', 'winner', 'visit_no'],
    ),
    when: 'now',
    summary: "In the transaction that closes the leg's last visit (or applies an amend), never on the dart",
  }),
  event({
    type: 'set_won',
    stream: 'match',
    durable: true,
    data: out({ set_no: positive(), winner: ref('SeatId') }),
    when: 'now',
    summary: 'In the same transaction, after `leg_won`; emitted only when the rules have `sets_to_win` above 1',
  }),
  event({
    type: 'amend_requested',
    stream: 'match',
    durable: true,
    data: ref('PendingAmend'),
    when: 'now',
    summary: "An amend needs the opponent's consent. `by` is the requesting seat. Play is not stopped",
  }),
  event({
    type: 'amend_resolved',
    stream: 'match',
    durable: true,
    data: out({ amend_id: positive(), outcome: { enum: ['accepted', 'declined', 'cancelled', 'expired'] } }),
    when: 'now',
    summary: 'The request was answered or withdrawn, or it lapsed (after 120 s, when its leg ended, or when the '
      + 'match finished)',
  }),
  event({
    type: 'visit_sent_back',
    stream: 'match',
    durable: true,
    data: ref('SentBack'),
    when: 'now',
    summary: "The other seat sent the thrower's (`seat`) visit back to be fixed. Play is not stopped; the hub does "
      + 'not reopen the visit',
  }),
  event({
    type: 'send_back_resolved',
    stream: 'match',
    durable: true,
    data: out({ send_back_id: positive(), outcome: { enum: ['fixed', 'kept', 'cancelled', 'expired'] } }),
    when: 'now',
    summary: 'The thrower fixed the visit (then `visit_amended` follows) or kept it, the sender withdrew, or it '
      + 'lapsed (as an amend request)',
  }),
  event({
    type: 'visit_amended',
    stream: 'match',
    durable: true,
    data: out({
      visit_no: positive(),
      by: ref('SeatId'),
      amend_id: nullable(integer()),
      send_back_id: nullable(integer()),
      darts: { type: 'array', items: ref('DartRecord') },
      visits: { type: 'array', items: ref('Visit') },
      score: ref('Score'),
      state: nullable(ref('State')),
      trust: seatTrust(),
    }),
    when: 'now',
    summary: 'An amend was applied (at once, on accept with `amend_id`, or after a send back with `send_back_id`). '
      + "`darts` is the amended visit's new list; `visits` holds it and every later visit (`void` if impossible), "
      + "which clients replace. `trust` is every seat's match trust after the amend. Followed, if changed, by "
      + '`leg_won`, `set_won`, `match_finished`, or `leg_started` and `turn`',
  }),
  event({
    type: 'match_finished',
    stream: 'match',
    also: ['account'],
    durable: true,
    data: out(
      {
        result: oneOfSet(SETS.match_result),
        winner: nullable(ref('SeatId')),
        by: byWho(),
        score: ref('Score'),
        match: ref('MatchSummary'),
        placings: nullable(list(ref('Placing'))),
      },
      ['result', 'winner', 'by', 'score', 'match'],
    ),
    when: 'now',
    summary: 'In the transaction that ends the match: the close of the last visit, an amend that ends it, a '
      + 'draw after the last leg of an even-leg league match, a '
      + 'resign, a claim, a forfeit by the hub (a ready or turn clock of a timed match), an abort, or the 12-hour '
      + 'expiry job. The stats rows and, with ratings, the rating job are produced in that transaction',
  }),
  event({
    type: 'rematch_offered',
    stream: 'match',
    durable: true,
    data: out({ by: ref('SeatId'), expires_at: ref('Time') }, ['by']),
    when: 'now',
    summary: 'A player offered a rematch; `expires_at` is when the offer expires (`rematch_offer_seconds`, capped at the match rematch window)',
  }),
  event({
    type: 'rematch_expired',
    stream: 'match',
    durable: true,
    data: out({ by: ref('SeatId') }),
    when: 'now',
    summary: 'The open rematch offer expired without being accepted; either player may offer again while the rematch window stays open',
  }),
  event({
    type: 'rematch_accepted',
    stream: 'match',
    durable: true,
    data: out({ match: ref('MatchRef') }),
    when: 'now',
    summary: 'The other player accepted; the new match exists in status `starting`',
  }),
  event({
    type: 'notice',
    stream: 'match',
    also: ['account'],
    durable: 'either',
    stored: true,
    data: out(
      {
        code: string(),
        message: string(),
        details: { type: 'object' },
        challenge: ref('Challenge'),
        request: ref('FriendRequest'),
        tournament: ref('TournamentRef'),
        node: ref('TournamentNodeId'),
        match: ref('MatchRef'),
        ready_due_at: ref('Time'),
      },
      ['code', 'message'],
    ),
    when: 'now',
    summary: 'Codes in section 6',
  }),
  event({
    type: 'hidden',
    stream: 'match',
    durable: true,
    stored: false,
    data: null,
    when: 'now',
    summary: 'Stands in for a durable event the viewer may not see',
  }),
  event({
    type: 'presence',
    stream: 'match',
    durable: false,
    data: out({ seat: ref('SeatId'), state: oneOfSet(SETS.presence) }),
    when: 'now',
    summary: 'After the first line of every stream, and on change (section 11 defines the states). Presence is sent '
      + 'only inside a match the viewer is in',
  }),
  event({
    type: 'board_status',
    stream: 'match',
    durable: false,
    data: ref('BoardReport'),
    when: 'now',
    summary: 'After the first line of every stream, and on every board report',
  }),
  event({
    type: 'going_away',
    stream: 'match',
    also: ['account', 'seek', 'open_match'],
    durable: false,
    // A plain string: the known reasons are SETS.going_away_reason, and a later reason must not fail a client.
    data: out({ reason: string(), reconnect: boolean() }),
    when: 'now',
    summary: 'The hub is about to end this stream. `reconnect` is `true` only for `restart`',
  }),
  event({
    type: 'board_view',
    stream: 'match',
    durable: true,
    data: out({
      seat: ref('SeatId'),
      camera: { enum: ['on', 'off'] },
      viewer: { enum: ['receiving', 'not_receiving', 'none'] },
    }),
    when: 'later',
    summary: "A seat's board camera or viewer reception state changed",
  }),
  event({
    type: 'video_signal',
    stream: 'match',
    durable: false,
    stored: false,
    data: out({
      seat: ref('SeatId'),
      peer: { type: 'string', pattern: '^[A-Za-z0-9_-]{8,64}$' },
      to: { type: 'string', pattern: '^[A-Za-z0-9_-]{8,64}$' },
      kind: { enum: ['offer', 'answer', 'ice', 'bye', 'hello'] },
      payload: nullable({ type: 'object', $comment: 'open' }),
    }),
    when: 'later',
    summary: 'Ephemeral WebRTC board-view signal relayed to the addressed player',
  }),
  event({
    type: 'chat',
    stream: 'match',
    durable: false,
    data: ref('ChatLine'),
    when: 'later',
    summary: "A player sent a chat line; to the players' streams only, never to watchers, a viewer who muted the seat "
      + 'or a viewer with a block with its player; the backlog follows the first line',
  }),
  // Bull-up.
  event({
    type: 'bull_up_started',
    stream: 'match',
    durable: true,
    data: out({ mode: { enum: ['measured', 'classic'] }, rounds: between(1, 5) }),
    when: 'later',
    summary: 'Both seats are ready in a match with `throw_order: "bull_up"`; the bull-up begins before `match_started`',
  }),
  event({
    type: 'bull_up_thrown',
    stream: 'match',
    durable: true,
    data: out({ seat: ref('SeatId'), round: between(1, 5) }),
    when: 'later',
    summary: 'A seat threw the first dart of the open bull-up round; the dart stays hidden until both seats have thrown',
  }),
  event({
    type: 'bull_up_round',
    stream: 'match',
    durable: true,
    data: out(
      {
        round: between(1, 5),
        darts: out({ p1: ref('Dart'), p2: ref('Dart') }),
        outcome: { anyOf: [ref('SeatId'), { const: 'tie' }] },
        contest_by: list(ref('SeatId')),
        contest_until: ref('Time'),
      },
      ['round', 'darts', 'outcome'],
    ),
    when: 'later',
    summary: 'Both darts of the bull-up round are revealed with the round outcome (`p1`, `p2` or `tie`); when held for contest, `contest_by` and `contest_until` are set, and a held tie emits a final `bull_up_round` without them when the next round opens',
  }),
  event({
    type: 'bull_up_contested',
    stream: 'match',
    durable: true,
    data: out({ seat: ref('SeatId'), round: between(1, 5) }),
    when: 'later',
    summary: 'The opponent contested a manual 25 or bull; the round opens again',
  }),
  event({
    type: 'bull_up_result',
    stream: 'match',
    durable: true,
    data: out({ first_seat: ref('SeatId'), by: { enum: ['bull_up', 'coin'] } }),
    when: 'later',
    summary: 'The bull-up decided `first_seat` (by `bull_up` or `coin`); `match_started`, `leg_started` and `turn` follow in the same transaction',
  }),
  // N-seat retirement.
  event({
    type: 'seat_retired',
    stream: 'match',
    durable: true,
    data: out({ seat: ref('SeatId'), reason: oneOfSet(SETS.seat_retired_reason) }),
    when: 'later',
    summary: 'A seat of a match with 3 or more active seats left play by a resign, a claim or a turn forfeit; play goes on',
  }),
  // The player of a league match took another rig after the own Ready.
  event({
    type: 'seat_not_ready',
    stream: 'match',
    durable: true,
    data: out({ seat: ref('SeatId') }),
    when: 'later',
    summary: 'The `ready` of a seat was taken back before the start, because its player checked in with another rig; the '
      + 'seat claims and calls `ready` again',
  }),
];
