// SPDX-License-Identifier: Apache-2.0
// The error catalogue (Match API section 6): every error code with its status, message, meaning and `details`
// members; every `not_now` reason; every `notice` code; the codes the SDK produces itself. The hub (through
// useCatalogue), the generator and the SDK take their strings from here. The messages are display fallbacks.

import { out } from './objects.mjs';

/**
 * @typedef {{ status: number, message: string, meaning: string, details: Record<string, object> | null }} CodeEntry
 * @typedef {{ message: string, meaning: string, returned_by: string, when: string }} ReasonEntry
 * @typedef {{ stream: 'match' | 'account', durable: boolean, message: string, meaning: string }} NoticeEntry
 * @typedef {{ message: string, meaning: string }} ClientCodeEntry
 * @typedef {{ meaning: string, when: string }} LimitEntry
 */

const string = () => ({ type: 'string' });
const integer = () => ({ type: 'integer' });

/** @param {[string, number, string, string, Record<string, object> | null][]} rows */
function codeTable(rows) {
  /** @type {Record<string, CodeEntry>} */
  const codes = {};
  for (const [code, status, message, meaning, details] of rows) {
    codes[code] = Object.freeze({ status, message, meaning, details });
  }
  return Object.freeze(codes);
}

/** @param {[string, string, string, string, (string | null)?][]} rows */
function reasonTable(rows) {
  /** @type {Record<string, ReasonEntry>} */
  const reasons = {};
  for (const [reason, message, meaning, returnedBy, when = 'now'] of rows) {
    reasons[reason] = Object.freeze({ message, meaning, returned_by: returnedBy, when });
  }
  return Object.freeze(reasons);
}

const codes = codeTable([
  ['bad_request', 400, 'The request could not be read.',
    'The body is not JSON, the content type is wrong or the query is malformed.', null],
  ['unauthorized', 401, 'Sign in again.',
    'The credential is missing, invalid, expired or revoked, or the account is suspended or deleted.', null],
  ['session_required', 403, 'This needs a signed-in browser session.',
    'A Bearer token was used on a session-only route.', null],
  ['sudo_required', 403, 'Confirm it is you first.',
    'The action needs sudo and the session is not in sudo.', null],
  ['origin_rejected', 403, 'This request did not come from AnyDart.',
    'A cookie request failed the CSRF origin check.', null],
  ['insufficient_scope', 403, 'This token is not allowed to do that.',
    'The token lacks the scope of the route.', { scope: string() }],
  ['forbidden', 403, 'You are not allowed to do that.',
    'The caller is authenticated but not a party: not a player of the match, not the sender or target of the challenge, or a token of another user at seat/claim.', null],
  ['private_match', 403, 'This match is private.',
    'The visibility of the match is players and the caller is not a player.', null],
  ['not_available', 403, 'That player is not available.',
    'The target user cannot be challenged or added by the caller, an answer that also covers a block so that a block is never revealed.', null],
  ['age_refused', 403, 'You cannot create an account.',
    'Onboarding was refused: under 16 by year, or the __Host-anydart_age cookie is present.', null],
  ['account_suspended', 403, 'This account is suspended.',
    'The credential was proven but the account is suspended, so no session is created.', null],
  ['signup_closed', 403, 'Sign-up is by invitation at the moment.',
    'The email was verified but has no account and the sign-up mode does not admit it at confirm time.', null],
  ['adult_required', 403, 'This needs an account confirmed as 18 or over.',
    'A video call, or joining a league with manual seats, without `adult_confirmed_at`.', null],
  ['recused', 403, 'You cannot take staff action on your own fixture.',
    'A staff action on a fixture in which the caller is a player.', null],
  ['not_found', 404, 'Not found.',
    'The route, id, code or handle is unknown.', null],
  ['not_now', 409, 'That is not possible right now.',
    'The request is valid but the rules do not allow it at this moment; the reason says why.', null],
  ['too_large', 413, 'The request is too large.',
    'The body is over the limit.', { limit_bytes: integer() }],
  ['invalid', 422, 'Check the marked fields.',
    'The body, a path parameter or the query fails its schema, or a field is refused (handle taken, reserved or quarantined; display name rejected).',
    {
      errors: { type: 'array', items: out({ path: string(), message: string() }) },
      fields: { type: 'object', additionalProperties: string() },
    }],
  ['rules_invalid', 422, 'These rules are not offered.',
    'The rules object is not offered: an unknown game, a start score outside the list, a module option name, per-seat handicap options, or rated play on a mixed-format or pool-less match.',
    { path: string() }],
  ['board_format_mismatch', 422, 'This seat plays on another board format.',
    'A seat claim names, or its scorer reports, a board format other than the format of the seat.', null],
  ['per_dart_required', 422, 'This game is scored dart by dart.',
    'A quick total was sent for a game other than X01.', null],
  ['impossible_total', 422, 'No darts give that total.',
    'No dart sequence exists for the entered quick total.',
    { darts_at_double_allowed: { type: 'array', items: { type: 'integer', minimum: 0, maximum: 3 } } }],
  ['too_many_darts', 422, 'A visit holds at most 9 darts.',
    'The dart list of a visit holds more than 9 darts.', { max: integer() }],
  ['idempotency_mismatch', 422, 'This Idempotency-Key was used with a different request.',
    'An Idempotency-Key was reused with a different request.', null],
  ['code_invalid', 422, 'That code or link did not work. Start again.',
    'The one generic sign-in error, for a wrong, expired, dead, used or unknown code or link token, a missing pre cookie, or a failed Google or passkey check, never saying which.', null],
  ['client_too_old', 426, 'Update the app to keep playing.',
    'The hub can no longer serve this client build.', null],
  ['rate_limited', 429, 'Too many requests. Try again shortly.',
    'A throughput or persisted limit was hit.', { limit: string() }],
  ['edit_limit', 429, 'Too many changes to this visit. Close it to go on.',
    'More than 40 dart edits were made in one visit; the visit can still be closed.', { max: integer() }],
  ['amend_limit', 429, 'No more corrections can be requested in this match.',
    'The seat has made its 5 amend requests in this match.', { max: integer() }],
  ['internal', 500, 'Something went wrong on our side.',
    'A handler threw an exception.', null],
  ['overloaded', 503, 'AnyDart is busy. Try again shortly.',
    'The global stream cap is reached.', null],
]);

const reasons = reasonTable([
  ['match_not_started', 'The match has not started yet.',
    'The match is still starting.', 'visit calls, board, stray, amend, resign, claim'],
  ['match_finished', 'The match is over.',
    'The match is finished.', 'every state-changing match call except rematch'],
  ['needs_attention', 'This match is paused while we check it.',
    'The room of the match stopped; its stream stays readable.', 'every state-changing match call'],
  ['not_input_device', 'Another device is scoring for this seat.',
    'The credential of the caller is not the current input client of the seat.',
    'ready, board, presence, stray, the visit calls, amend'],
  ['not_your_turn', 'It is not your turn.',
    'The call needs the seat of the caller to be the one that is up.', 'board with override: true'],
  ['waiting_clear', 'Pull your darts first.',
    'The visit of the caller is waiting_clear and the call cannot be stored as strays.',
    'visit/{visit_no}/total, /close'],
  ['visit_not_open', 'That visit is not open.',
    'visit_no is not the current visit of the seat of the caller (it is closed, void, another seat\'s, or does not exist yet).',
    'visit/{visit_no}/darts, /dart, /dart/{dart_id}, /total, /close'],
  ['dart_already_used', 'That dart was already used.',
    'A dart id in the call is already stored as a stray, is in another visit, or was removed from this visit earlier.',
    'visit/{visit_no}/darts, /dart, /amend, stray'],
  ['visit_not_closed', 'That visit is still open.',
    'The visit named by an amend or a send back is still open.', 'visit/{visit_no}/amend, /send-back'],
  ['later_dart_stored', 'Only your most recent visit can be corrected.',
    'The visit is not the most recent closed visit of the caller (for a send back: of the other seat).',
    'visit/{visit_no}/amend, /send-back'],
  ['amend_pending', 'A correction is already waiting for an answer.',
    'An amend request or a send back is already pending in this match; while one is, every amend call and send back is refused, except the thrower\'s amend of the visit sent back.',
    'visit/{visit_no}/amend, /send-back'],
  ['send_back_too_late', 'That visit can no longer be sent back.',
    'A visit of the caller\'s seat has closed after the visit named (Back belongs to the turn that follows it), or the visit is of a player who has left the match.',
    'visit/{visit_no}/send-back'],
  ['already_sent_back', 'That visit was already sent back.',
    'The visit was sent back before; a visit is sent back once.', 'visit/{visit_no}/send-back'],
  ['leg_final', 'That leg is final.',
    'The visit belongs to a leg that is final.', 'visit/{visit_no}/amend, /send-back'],
  ['seat_not_yours', 'That request is not yours to answer.',
    'The call names an amend request or send back that the seat of the caller may not act on.',
    'amend/{amend_id}/accept, /decline, /cancel; visit/{visit_no}/send-back; send-back/{send_back_id}/keep, /cancel'],
  ['abort_too_late', 'The match is under way. Resign instead.',
    'A dart has already been recorded or a visit has closed, so the player resigns instead.', 'abort'],
  ['claim_too_early', 'You can\'t claim the win yet.',
    'The claim conditions are not met.', 'claim'],
  ['simulated_input', 'Rated play needs a real board and a real account.',
    'Rated play is refused because the scorer of a seat reports simulation, or its account is a bot or flagged sandbox.',
    'challenge create and accept, seek, seat/claim in a rated match, open-match, open-match/{code}/ready'],
  ['challenge_closed', 'That challenge is no longer open.',
    'The challenge was accepted, declined, cancelled or has expired.',
    'challenge/{code}/accept, /decline, /cancel'],
  ['rematch_closed', 'A rematch is no longer possible.',
    'The match is not finished yet, the 10-minute rematch window is over, or the match ended by abort or expired.',
    'rematch'],
  ['match_live', 'Finish or resign your live match first.',
    'The account has a live match, which the player finishes or resigns first.', 'open-match, open-match/{code}/ready'],
  ['video_unavailable', 'Board video is not available right now.',
    'No TURN relay is configured on this hub.', 'match video calls', 'later'],
  ['chat_closed', 'Chat for this match has closed.',
    'The match chat window after match end has closed.', 'match/{id}/chat', 'later'],
  ['chat_off', 'Typed messages are off for this match.',
    'Typed chat is disabled on the hub, in a league match, or by a player setting or age.', 'match/{id}/chat', 'later'],
  ['chat_muted', 'Your messages are switched off for now.',
    'A moderator muted the caller in match chat.', 'match/{id}/chat', 'later'],
  ['timed_match', 'This match cannot be called off. Resign instead.',
    'The match is timed and cannot be aborted; the player resigns instead.', 'match/{id}/abort', 'later'],
  ['ready_window_over', 'The time to press Ready has run out.',
    'The ready window of the timed match has elapsed.', 'match/{id}/ready', 'later'],
  ['play_paused', 'Quick match and tournaments are paused for you for now.',
    'The caller has a running no-show pause; details.until is the RFC 3339 end of the pause.', 'seek (quick)', 'later'],
  ['ready_pending', 'Press Ready in your match first.',
    'The caller has a timed match in starting whose seat is not ready; details.match is its match code.', 'seek (quick)', 'later'],
  ['not_bull_up', 'The bull-up is not open for that throw.',
    'A bull-up call arrived before both seats were ready, after the bull-up finished, or for another round.', 'match/{id}/bull-up', 'later'],
  // leagues
  ['rig_not_approved', 'Your rig is not approved for this league.',
    'Check-in, seat claim, ready or approval action with a rig that is not approved for the league or does not match the checked-in rig; on a manual claim for an auto rig, details carries expected_input and rig_kind.', 'match/{id}/seat/claim, match/{id}/ready', 'later'],
  ['board_view_needed', 'Turn on your board camera first.',
    'Pressing Ready or switching to manual without an active board view.', 'match/{id}/ready, match/{id}/seat/claim', 'later'],
  ['manual_not_allowed', 'This league does not allow manual scoring.',
    'Switching to manual in a league that forbids manual seats.', 'match/{id}/seat/claim', 'later'],
  ['input_locked', 'Your seat is locked to manual scoring for this match.',
    'A manual seat claiming auto in a league match.', 'match/{id}/seat/claim', 'later'],
  ['abort_limit', 'You have already cancelled one match for this fixture.',
    'A second abort by one player in one fixture.', 'match/{id}/abort', 'later'],
  // open matches
  ['filled', 'Every place in this match is taken.',
    'Every place in the open match is already held.', 'open-match/{code}/ready', 'later'],
  ['open_match_closed', 'This open match is no longer open.',
    'The open match has already started, been cancelled or expired.', 'open-match/{code}/ready, /cancel', 'later'],
  ['one_place', 'You already have an open match or a place in one.',
    'The caller already has an open match listing or holds a place in one; details.open_match is its code.', 'open-match, open-match/{code}/ready', 'later'],
  ['player_in_match', 'One of the players is in another match.',
    'The last player accepts a rematch of 3 or more seats while a player of it is in another live match; nothing is stored, and the call may be sent again.', 'match/{id}/rematch', 'later'],
]);

/** @type {Record<string, NoticeEntry>} */
const notices = Object.freeze({
  starting_timeout: Object.freeze({
    stream: 'match', durable: true,
    message: 'The match did not start in time and was aborted.',
    meaning: 'The match was still starting at its start timeout (10 minutes; 15 in a timed match) and the hub aborted it.',
  }),
  hub_away: Object.freeze({
    stream: 'match', durable: true,
    message: 'AnyDart was away and a player did not come back. Nobody lost the match.',
    meaning: 'After an outage of the hub a clock ran out against a player of whom nothing had come since, and the hub aborted the match.',
  }),
  event_limit: Object.freeze({
    stream: 'match', durable: true,
    message: 'The match grew too long and was aborted.',
    meaning: 'The match passed 20,000 events and the hub aborted it.',
  }),
  needs_attention: Object.freeze({
    stream: 'match', durable: true,
    message: 'This match is paused while we check it.',
    meaning: 'An exception or a replay mismatch stopped the match; the people who run the hub are told.',
  }),
  challenge_received: Object.freeze({
    stream: 'match', durable: false,
    message: 'You have a new challenge.',
    meaning: 'A direct challenge arrived for the viewer while their tab holds only the match stream.',
  }),
  account_notice: Object.freeze({
    stream: 'account', durable: false,
    message: 'A message from AnyDart.',
    meaning: 'A message for the user from an admin action, such as a forced rename.',
  }),
  friend_request_received: Object.freeze({
    stream: 'match', durable: false,
    message: 'You have a new friend request.',
    meaning: 'A friend request arrived for the viewer while their tab holds only the match stream.',
  }),
  ready_timeout: Object.freeze({
    stream: 'match', durable: true,
    message: 'Time ran out to press Ready.',
    meaning: 'The ready clock fired; details.seats lists the seats that were not ready; match_finished follows (forfeit or abort, by hub).',
  }),
  turn_timeout: Object.freeze({
    stream: 'match', durable: true,
    message: 'Time ran out for a turn.',
    meaning: 'The visit or idle clock of a timed match fired; details.seat is the up seat; match_finished (forfeit) or, with 3 or more active seats, seat_retired follows.',
  }),
  tournament_call: Object.freeze({
    stream: 'match', durable: false,
    message: 'Your next tournament match is ready.',
    meaning: 'A bracket match was created for the viewer while their tab holds only another match stream; carries tournament, node, match and ready_due_at.',
  }),
});

/** @type {Record<string, ClientCodeEntry>} */
const clientCodes = Object.freeze({
  edge_blocked: Object.freeze({
    message: 'The network answered instead of AnyDart. Try again.',
    meaning: 'An API response had a content type that is neither JSON nor NDJSON, such as an edge challenge or error page.',
  }),
  network_error: Object.freeze({
    message: 'AnyDart could not be reached.',
    meaning: 'A call or stream got no answer.',
  }),
});

/** `details.limit` values of `429 rate_limited` added later.
 *  @type {Record<string, LimitEntry>} */
const limits = Object.freeze({
  friend_requests_per_hour: Object.freeze({
    meaning: 'Friend requests sent per hour.', when: 'later',
  }),
  friend_requests_pending_out: Object.freeze({
    meaning: 'Open outgoing friend requests held at once.', when: 'later',
  }),
  user_reads: Object.freeze({
    meaning: 'Profile, stats, matches and rating history reads per minute.', when: 'later',
  }),
  chat_phrases: Object.freeze({
    meaning: 'Chat phrases sent too quickly (a short burst, then one every few seconds).', when: 'later',
  }),
  chat_typed_per_minute: Object.freeze({
    meaning: 'Typed chat lines sent per minute.', when: 'later',
  }),
  chat_lines_per_seat: Object.freeze({
    meaning: 'Total chat lines sent by one seat in a match.', when: 'later',
  }),
  tournament_joins_per_hour: Object.freeze({
    meaning: 'Tournament joins and leaves of one account in an hour, all tournaments together.', when: 'later',
  }),
  open_matches_per_hour: Object.freeze({
    meaning: 'Open matches created per account per hour.', when: 'later',
  }),
  open_match_ready: Object.freeze({
    meaning: 'Ready attempts on open matches per account per minute, refused ones included.', when: 'later',
  }),
  open_match_invites: Object.freeze({
    meaning: 'Invited handles on open matches per account per hour, every handle counted.', when: 'later',
  }),
  league_reports: Object.freeze({
    meaning: 'Reports to league staff sent by one account per league per day.', when: 'later',
  }),
});

/** @type {{ codes: Record<string, CodeEntry>, reasons: Record<string, ReasonEntry>,
 *           notices: Record<string, NoticeEntry>, clientCodes: Record<string, ClientCodeEntry>,
 *           limits: Record<string, LimitEntry> }} */
export const errors = Object.freeze({ codes, reasons, notices, clientCodes, limits });
