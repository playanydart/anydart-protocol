// SPDX-License-Identifier: Apache-2.0
// The calls of the group match.
// Entries are written with call() of ./objects.mjs.

import { call, MATCH_VIEW_REQUIRED, matchViewProperties, nullable, obj, OK, out, PATH_INT, PATH_TEXT, QUERY_INT, ref } from './objects.mjs';

/** The members every read of a match shares. */
const READ = {
  group: /** @type {const} */ ('match'), auth: /** @type {const} */ ('scope'), scope: 'match:read', device: true,
  when: 'now', idempotency: false, public: true,
};

/** The members every state-changing call of a match shares. */
const PLAY = {
  group: /** @type {const} */ ('match'), auth: /** @type {const} */ ('scope'), scope: 'match:play', device: true,
  when: 'now', idempotency: true, public: true,
};

/** The members the three dart-carrying visit calls share. */
const VISIT = {
  ...PLAY,
  responses: {
    200: out({ visit: ref('Visit'), stale: { type: 'boolean' } }),
    202: out({ stray: { const: true } }),
  },
  errors: ['not_found', 'forbidden', 'not_now', 'invalid', 'too_many_darts', 'edit_limit'],
  reasons: [
    'not_input_device', 'match_not_started', 'match_finished', 'needs_attention', 'visit_not_open', 'dart_already_used',
  ],
};

/** The members the three endings a player asks for share: no body, the joined summary. */
const ENDING = {
  ...PLAY,
  request: { params: obj({ id: PATH_TEXT }), body: obj({}, []) },
  responses: { 200: out({ match: ref('MatchSummary') }) },
  errors: ['not_found', 'forbidden', 'not_now'],
};

/** The members the three answers to an amend request share: no body, the outcome. */
const AMEND_ANSWER = {
  ...PLAY,
  request: { params: obj({ id: PATH_TEXT, amend_id: PATH_INT }), body: obj({}, []) },
  responses: {
    200: out({ amend_id: { type: 'integer' }, outcome: { enum: ['accepted', 'declined', 'cancelled', 'expired'] } }),
  },
  errors: ['not_found', 'forbidden', 'not_now'],
  reasons: ['match_not_started', 'match_finished', 'needs_attention', 'seat_not_yours'],
};

/** The members the two answers to a send back share: no body, the outcome. */
const SEND_BACK_ANSWER = {
  ...PLAY,
  request: { params: obj({ id: PATH_TEXT, send_back_id: PATH_INT }), body: obj({}, []) },
  responses: {
    200: out({ send_back_id: { type: 'integer' }, outcome: { enum: ['fixed', 'kept', 'cancelled', 'expired'] } }),
  },
  errors: ['not_found', 'forbidden', 'not_now', 'amend_limit'],
  reasons: [
    'match_not_started', 'match_finished', 'needs_attention', 'seat_not_yours', 'visit_not_closed', 'later_dart_stored',
    'leg_final', 'amend_pending', 'send_back_too_late', 'already_sent_back',
  ],
};

/** @type {import('./objects.mjs').CallEntry[]} */
export const calls = [
  call({
    id: 'match.get', method: 'GET', path: 'match/{id}', ...READ,
    request: { params: obj({ id: PATH_TEXT }), query: obj({ visits: { enum: ['all'] } }, []) },
    responses: {
      200: out(
        {
          ...matchViewProperties(),
          stats: out({
            legs: { type: 'array', items: { type: 'object' } },
            match: { type: 'array', items: { type: 'object' } },
          }),
        },
        [...MATCH_VIEW_REQUIRED, 'stats'],
      ),
    },
    errors: ['not_found', 'private_match'],
    summary: 'The match view plus `stats`: the per-leg rows and the per-match rollup, once a leg has ended. '
      + '`?visits=all` adds the visits of every leg',
  }),
  call({
    id: 'match.stream', method: 'GET', path: 'match/{id}/stream', ...READ,
    request: { params: obj({ id: PATH_TEXT }), query: obj({ since: QUERY_INT }, []) },
    produces: 'ndjson', stream: 'match',
    errors: ['not_found', 'private_match', 'overloaded'],
    summary: 'The match stream: `match_full` or, with an accepted `?since=<seq>`, `resumed`; then presence, '
      + 'board status and the durable events',
  }),
  call({
    id: 'match.log', method: 'GET', path: 'match/{id}/log', ...READ,
    request: { params: obj({ id: PATH_TEXT }), query: obj({ since: QUERY_INT }, []) },
    produces: 'ndjson', stream: 'log',
    errors: ['not_found', 'private_match'],
    summary: 'Every durable event the caller may see, from `seq` 1 (or after `?since=`), as a finite NDJSON '
      + 'response',
  }),
  call({
    id: 'match.seat.claim', method: 'POST', path: 'match/{id}/seat/claim', ...PLAY,
    request: {
      params: obj({ id: PATH_TEXT }),
      body: obj(
        { input: { enum: ['auto', 'manual'] }, board_format: ref('BoardFormat'), scorer: ref('ScorerDescription') },
        ['input', 'board_format'],
      ),
    },
    responses: { 200: out({ seat: ref('Seat'), visit: nullable(ref('Visit')) }) },
    errors: ['not_found', 'forbidden', 'invalid', 'board_format_mismatch', 'not_now'],
    reasons: ['match_finished', 'needs_attention', 'simulated_input'],
    summary: "Makes the calling credential the seat's input client and records the input kind, the scorer "
      + 'description and the board format (fixed by the first claim); the answer carries the open visit when '
      + 'it is this seat\'s',
  }),
  call({
    id: 'match.ready', method: 'POST', path: 'match/{id}/ready', ...PLAY,
    request: { params: obj({ id: PATH_TEXT }), body: obj({}, []) },
    responses: { 200: out({ seat: ref('SeatId'), ready: { const: true } }) },
    errors: ['not_found', 'forbidden', 'not_now'],
    reasons: ['not_input_device', 'match_finished', 'needs_attention', 'ready_window_over'],
    summary: "The seat's input client is ready; when every seat is ready the match starts (`match_started`, "
      + '`leg_started` and the first `turn` in one commit) or opens the bull-up (`bull_up_started`). A ready is not withdrawn; only another rig in a league match takes it back (`seat_not_ready`)',
  }),
  call({
    id: 'match.bull_up', method: 'POST', path: 'match/{id}/bull-up', ...PLAY, when: 'later',
    request: {
      params: obj({ id: PATH_TEXT }),
      body: {
        oneOf: [
          obj({ round: { type: 'integer', minimum: 1, maximum: 5 }, dart: ref('DartInput') }),
          obj({ round: { type: 'integer', minimum: 1, maximum: 5 }, contest: { type: 'boolean' } }),
        ],
      },
    },
    responses: {
      200: out({
        round: { type: 'integer', minimum: 1, maximum: 5 },
        thrown: { type: 'boolean' },
        dart: ref('Dart'),
        outcome: { anyOf: [ref('SeatId'), { const: 'tie' }] },
        pending: { type: 'boolean' },
        result: out({ first_seat: ref('SeatId'), by: { enum: ['bull_up', 'coin'] } }),
      }, ['round', 'thrown']),
    },
    errors: ['not_found', 'forbidden', 'not_now', 'invalid'],
    reasons: ['not_input_device', 'match_finished', 'needs_attention', 'not_bull_up'],
    summary: 'Sends one bull-up dart for the open round (`{ round, dart }`), or confirms/contests a pending manual '
      + '25 or bull (`{ round, contest }`). First dart is hidden until both seats throw',
  }),
  call({
    id: 'match.board', method: 'PUT', path: 'match/{id}/board', ...PLAY,
    request: {
      params: obj({ id: PATH_TEXT }),
      body: obj(
        {
          darts_in_board: { type: 'integer', minimum: 0, maximum: 99 }, ready: { type: 'boolean' },
          not_ready_reason: ref('NotReadyReason'), override: { type: 'boolean' },
        },
        ['darts_in_board', 'ready'],
      ),
    },
    responses: { 200: out({ board: ref('BoardReport') }) },
    errors: ['not_found', 'forbidden', 'not_now'],
    reasons: ['not_input_device', 'match_not_started', 'match_finished', 'needs_attention', 'not_your_turn'],
    summary: "The seat's board report: darts in the board and whether the scorer is ready. A clear and ready "
      + 'report opens a turn that waits for a clear board; `override: true` ("My board is clear") opens it '
      + 'whatever the report says and counts as an edit',
  }),
  call({
    id: 'match.presence', method: 'POST', path: 'match/{id}/presence', ...PLAY, idempotency: false,
    request: { params: obj({ id: PATH_TEXT }), body: obj({ state: { enum: ['away', 'online'] } }) },
    responses: { 200: OK },
    errors: ['not_found', 'forbidden', 'not_now'],
    reasons: ['not_input_device', 'match_finished', 'needs_attention'],
    summary: "The seat's input client is away or back; shown to the opponent while the input client holds a "
      + 'match stream. Nothing is stored',
  }),
  call({
    id: 'match.stray', method: 'POST', path: 'match/{id}/stray', ...PLAY,
    request: {
      params: obj({ id: PATH_TEXT }), body: obj({ darts: { type: 'array', minItems: 1, items: ref('DartInput') } }),
    },
    responses: { 200: out({ stored: { type: 'integer', minimum: 0 }, overflow: { type: 'integer', minimum: 0 } }) },
    errors: ['not_found', 'forbidden', 'not_now', 'invalid', 'too_many_darts'],
    reasons: ['not_input_device', 'match_not_started', 'match_finished', 'needs_attention', 'dart_already_used'],
    summary: "Darts thrown outside a visit (1 to 9), from the seat's input client at any time while the match is "
      + 'live. Each is stored as a `stray_dart` event, never scored, and makes the seat\'s board dirty. An id '
      + 'already stored as a stray is ignored; one that is in a visit is `dart_already_used`. Answers how many '
      + 'were stored and how many were only counted (beyond 6 during one visit of the match)',
  }),
  call({
    id: 'match.visit.darts', method: 'PUT', path: 'match/{id}/visit/{visit_no}/darts', ...VISIT,
    request: {
      params: obj({ id: PATH_TEXT, visit_no: PATH_INT }),
      body: obj({
        rev: { type: 'integer', minimum: 1, maximum: 2147483647 }, darts: { type: 'array', items: ref('DartInput') },
      }),
    },
    summary: "The canonical whole-list call: the open visit's darts as the client sees them, with a `rev` higher "
      + 'than the stored one (a lower or equal `rev` answers the stored visit with `stale: true`). The hub diffs '
      + 'the list into `dart`, `dart_updated` and `dart_removed`; while the turn waits for a clear board the '
      + 'darts are stored as strays (`202`)',
  }),
  call({
    id: 'match.visit.dart', method: 'POST', path: 'match/{id}/visit/{visit_no}/dart', ...VISIT,
    request: { params: obj({ id: PATH_TEXT, visit_no: PATH_INT }), body: obj({ dart: ref('DartInput') }) },
    summary: 'Appends one dart to the open visit with the next `rev`; an id already in the visit is '
      + '`dart_already_used`',
  }),
  call({
    id: 'match.visit.dart_update', method: 'POST', path: 'match/{id}/visit/{visit_no}/dart/{dart_id}', ...VISIT,
    request: {
      params: obj({ id: PATH_TEXT, visit_no: PATH_INT, dart_id: PATH_TEXT }), body: obj({ dart: ref('DartInput') }),
    },
    summary: "Changes one stored dart of the open visit (the body's id is the path's) with the next `rev`",
  }),
  call({
    id: 'match.visit.total', method: 'POST', path: 'match/{id}/visit/{visit_no}/total', ...PLAY,
    request: { params: obj({ id: PATH_TEXT, visit_no: PATH_INT }), body: ref('QuickTotalInput') },
    responses: { 200: out({ visit: ref('Visit'), stale: { const: false } }) },
    errors: ['not_found', 'forbidden', 'not_now', 'invalid', 'per_dart_required', 'impossible_total', 'edit_limit'],
    reasons: ['not_input_device', 'match_not_started', 'match_finished', 'needs_attention', 'visit_not_open', 'waiting_clear'],
    summary: 'The X01 quick total: `{ points, darts_used, checkout, bust, darts_at_double? }` for the '
      + "caller's open visit. The hub turns it into synthetic darts that replace the visit's list with the next "
      + '`rev`, and the visit keeps the entered total. Another game answers `per_dart_required`; a total no '
      + 'darts give answers `impossible_total` with `details.darts_at_double_allowed`',
  }),
  call({
    id: 'match.visit.close', method: 'POST', path: 'match/{id}/visit/{visit_no}/close', ...PLAY,
    request: {
      params: obj({ id: PATH_TEXT, visit_no: PATH_INT }), body: obj({ closed_by: { enum: ['takeout', 'manual'] } }),
    },
    responses: { 200: out({ visit: ref('Visit') }) },
    errors: ['not_found', 'forbidden', 'not_now'],
    reasons: ['not_input_device', 'match_not_started', 'match_finished', 'needs_attention', 'visit_not_open', 'waiting_clear'],
    summary: "Closes the caller's open visit: `takeout` when the scorer saw the darts pulled, `manual` when the "
      + 'player pressed Next. The darts count as they stand; the call is idempotent by `visit_no` (the caller\'s '
      + 'own visit that is already closed answers the stored visit)',
  }),
  call({
    id: 'match.visit.amend', method: 'POST', path: 'match/{id}/visit/{visit_no}/amend', ...PLAY,
    request: {
      params: obj({ id: PATH_TEXT, visit_no: PATH_INT }),
      body: obj({ darts: { type: 'array', items: ref('DartInput') }, total: ref('QuickTotalInput') }, []),
    },
    responses: {
      200: out({ applied: { const: true }, visit: ref('Visit') }),
      202: out({ amend_id: { type: 'integer', minimum: 1 }, lapses_at: ref('Time') }),
    },
    errors: [
      'not_found', 'forbidden', 'not_now', 'invalid', 'too_many_darts', 'impossible_total', 'per_dart_required',
      'amend_limit',
    ],
    reasons: [
      'not_input_device', 'match_not_started', 'match_finished', 'needs_attention', 'amend_pending',
      'visit_not_closed', 'later_dart_stored', 'leg_final', 'dart_already_used',
    ],
    summary: "Corrects the caller's most recent closed visit of the current leg with the full corrected list "
      + '(`darts`) or, for X01, a quick total (`total`). The leg is replayed. Applied at once (`200`, '
      + '`visit_amended`) while no dart of a later visit is stored (a casual match allows more); otherwise a '
      + 'request the opponent answers (`202`, `amend_requested`). A fix of a visit sent back is applied at once',
  }),
  call({
    id: 'match.amend.accept', method: 'POST', path: 'match/{id}/amend/{amend_id}/accept', ...AMEND_ANSWER,
    summary: "The opponent accepts the pending amend request from any credential: the rules are checked again "
      + 'and the amend is applied (`amend_resolved` with `accepted`, then `visit_amended`), or the request '
      + 'resolves as `expired` when the visit can no longer be amended. A resolved request answers its outcome',
  }),
  call({
    id: 'match.amend.decline', method: 'POST', path: 'match/{id}/amend/{amend_id}/decline', ...AMEND_ANSWER,
    summary: 'The opponent declines the pending amend request: `amend_resolved` with `declined`; the visit stays '
      + 'as it is. A resolved request answers its outcome',
  }),
  call({
    id: 'match.amend.cancel', method: 'POST', path: 'match/{id}/amend/{amend_id}/cancel', ...AMEND_ANSWER,
    summary: 'The requester withdraws the pending amend request: `amend_resolved` with `cancelled`. A resolved '
      + 'request answers its outcome',
  }),
  call({
    id: 'match.visit.send_back', method: 'POST', path: 'match/{id}/visit/{visit_no}/send-back', ...SEND_BACK_ANSWER,
    request: { params: obj({ id: PATH_TEXT, visit_no: PATH_INT }), body: obj({}, []) },
    // The hub answers 202; the 200 entry (the same body) is there because rule V12 needs one for a JSON call.
    responses: {
      200: out({ send_back_id: { type: 'integer', minimum: 1 }, lapses_at: ref('Time') }),
      202: out({ send_back_id: { type: 'integer', minimum: 1 }, lapses_at: ref('Time') }),
    },
    summary: "Back: the other seat's player sends the thrower's most recent closed visit back to be fixed, "
      + 'during the turn that follows it, once per visit (`202`, `visit_sent_back`). The thrower fixes it with '
      + 'the amend call (applied at once) or keeps it; it lapses after 120 s. Counted with the amend requests',
  }),
  call({
    id: 'match.send_back.keep', method: 'POST', path: 'match/{id}/send-back/{send_back_id}/keep', ...SEND_BACK_ANSWER,
    summary: 'The thrower keeps the visit sent back ("The darts were right"): `send_back_resolved` with `kept`. '
      + 'A resolved send back answers its outcome',
  }),
  call({
    id: 'match.send_back.cancel', method: 'POST', path: 'match/{id}/send-back/{send_back_id}/cancel', ...SEND_BACK_ANSWER,
    summary: 'The sender withdraws the send back: `send_back_resolved` with `cancelled`. A resolved send back '
      + 'answers its outcome',
  }),
  call({
    id: 'match.resign', method: 'POST', path: 'match/{id}/resign', ...ENDING,
    reasons: ['match_not_started', 'match_finished', 'needs_attention'],
    summary: 'Resigns a live match from any credential of a player: the match ends with result `resign` and the '
      + 'other seat wins. Answers the summary of the finished match',
  }),
  call({
    id: 'match.abort', method: 'POST', path: 'match/{id}/abort', ...ENDING,
    reasons: ['match_finished', 'needs_attention', 'abort_too_late', 'timed_match'],
    summary: 'Leaves (aborts) a match before the first dart or quick total is recorded (also while it is starting): '
      + 'result `abort`, no winner, and the match counts for nothing. Once any dart is recorded (even if deleted) or a '
      + 'visit closes, it answers `abort_too_late` (the player resigns instead)',
  }),
  call({
    id: 'match.claim', method: 'POST', path: 'match/{id}/claim', ...ENDING,
    reasons: ['match_not_started', 'match_finished', 'needs_attention', 'claim_too_early'],
    summary: 'Claims the win against the seat the match is waiting on: that seat is up, its visit is not '
      + 'complete, and no durable event of that seat has been stored for 300 seconds. The claimant wins with '
      + 'result `claim`; otherwise `claim_too_early`',
  }),
  call({
    id: 'match.rematch', method: 'POST', path: 'match/{id}/rematch', ...PLAY,
    request: { params: obj({ id: PATH_TEXT }), body: obj({}, []) },
    responses: { 200: out({ offered: { type: 'boolean' }, match: nullable(ref('MatchRef')) }) },
    errors: ['not_found', 'forbidden', 'not_available', 'not_now'],
    reasons: ['rematch_closed', 'needs_attention', 'player_in_match'],
    summary: 'Offers a rematch within 10 minutes of `match_finished` (`rematch_offered`, expiring after 60 s '
      + 'with `rematch_expired`); the other player calling accepts (`rematch_accepted`) and creates the new '
      + 'match, status `starting`, first seat swapped. Refused after abort/expiry or a block',
  }),
  // Board view: scope `match:read`, any credential of an 18+ player.
  call({
    id: 'match.video_token', method: 'POST', path: 'match/{id}/video/token', ...READ, when: 'later',
    request: { params: obj({ id: PATH_TEXT }), body: ref('VideoTokenRequest') },
    responses: { 200: ref('VideoTokenResponse') },
    errors: ['not_found', 'forbidden', 'adult_required', 'not_now', 'rate_limited', 'overloaded'],
    reasons: ['match_finished', 'needs_attention', 'video_unavailable'],
    summary: 'Mints short-lived TURN ICE servers for an 18+ player of a starting or live match: `role: camera` '
      + 'only for the caller\'s seat, `viewer` only for another seat',
  }),
  call({
    id: 'match.video_signal', method: 'POST', path: 'match/{id}/video/signal', ...READ, when: 'later',
    request: { params: obj({ id: PATH_TEXT }), body: ref('VideoSignalRequest') },
    responses: { 200: OK },
    errors: ['not_found', 'forbidden', 'adult_required', 'not_now', 'invalid'],
    reasons: ['match_finished', 'needs_attention', 'video_unavailable'],
    summary: 'Relays one ephemeral WebRTC `video_signal` event (payload at most 8 KB) to the addressed player\'s '
      + 'match streams. Nothing is stored',
  }),
  call({
    id: 'match.video_state', method: 'POST', path: 'match/{id}/video/state', ...READ, when: 'later',
    request: { params: obj({ id: PATH_TEXT }), body: ref('VideoStateRequest') },
    responses: { 200: out({ stored: { type: 'boolean' }, board_view: nullable(ref('BoardView')) }) },
    errors: ['not_found', 'forbidden', 'adult_required', 'not_now', 'invalid'],
    reasons: ['match_finished', 'needs_attention', 'video_unavailable'],
    summary: 'Reports board-view camera (`on`/`off`) or viewer (`receiving`/`not_receiving`) state. Stores a '
      + 'durable `board_view` event on change within rate and per-seat limits; records `received: true` in the '
      + 'snapshot once any viewer reports `receiving`',
  }),
  // In-match chat: scope `match:play`, no Idempotency-Key.
  call({
    id: 'match.chat', method: 'POST', path: 'match/{id}/chat', ...PLAY, when: 'later', idempotency: false,
    request: {
      params: obj({ id: PATH_TEXT }),
      body: { oneOf: [obj({ phrase: ref('ChatPhrase') }), obj({ text: { type: 'string', maxLength: 1024 } })] },
    },
    responses: { 200: out({ id: ref('ChatLineId') }) },
    errors: ['not_found', 'forbidden', 'not_now', 'session_required', 'invalid', 'rate_limited'],
    reasons: ['needs_attention', 'chat_closed', 'chat_off', 'chat_muted'],
    summary: 'Sends one preset phrase or typed chat line in a match while it is starting, live or within 10 '
      + 'minutes of finishing. Typed text requires a browser session and every player opted in',
  }),
  call({
    id: 'match.chat.mute', method: 'POST', path: 'match/{id}/chat/mute', ...PLAY, when: 'later', idempotency: false,
    request: { params: obj({ id: PATH_TEXT }), body: obj({ seat: ref('SeatId'), muted: { type: 'boolean' } }) },
    responses: { 200: out({ seat: ref('SeatId'), muted: { type: 'boolean' } }) },
    errors: ['not_found', 'forbidden', 'not_now', 'session_required', 'invalid', 'rate_limited'],
    reasons: ['needs_attention', 'chat_closed', 'chat_off', 'chat_muted'],
    summary: 'Mutes or unmutes another seat\'s chat lines for the caller\'s streams in this match (in memory '
      + 'for the life of the room; the muted player is never told)',
  }),
];
