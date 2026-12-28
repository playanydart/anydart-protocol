// SPDX-License-Identifier: Apache-2.0
// The events of the account stream (Match API section 13).
// Entries are written with event() of ./objects.mjs.
// match_started, match_finished, notice and going_away are defined once, in events-match.mjs, and reach this
// stream through their `also` (the same name and payload).

import { event, nullable, out, ref } from './objects.mjs';

const hex16 = () => ({ type: 'string', pattern: '^[0-9a-f]{16}$' });

/** @type {import('./objects.mjs').EventEntry[]} */
export const events = [
  event({
    type: 'hello',
    stream: 'account',
    durable: false,
    first_line: true,
    data: out(
      {
        user: out({ id: ref('UserId'), handle: { type: 'string' } }),
        build: { type: 'string' },
        rules_build: nullable(hex16()),
        server_time: ref('Time'),
        challenges: { type: 'array', items: ref('Challenge') },
        matches: { type: 'array', items: ref('MatchSummary') },
        friends: { type: 'array', items: ref('Friend') },
        friend_requests: out({
          incoming: { type: 'array', items: ref('FriendRequest') },
          outgoing: { type: 'array', items: ref('FriendRequest') },
        }),
        notices_unread: { type: 'integer', minimum: 0 },
        fixtures: { type: 'array', items: ref('FixtureSummary') },
        tournament: nullable(ref('HelloTournament')),
      },
      ['user', 'build', 'rules_build', 'server_time', 'challenges', 'matches'],
    ),
    when: 'now',
    summary: "First line of every connection. `challenges` = the user's open challenges, sent and received; "
      + "`matches` = the user's matches in status `starting` or `live`",
  }),
  event({
    type: 'challenge',
    stream: 'account',
    durable: false,
    data: out({ challenge: ref('Challenge') }),
    when: 'now',
    summary: 'A new open challenge involves the user: a direct challenge received, or one the user created on '
      + 'another device',
  }),
  event({
    type: 'challenge_updated',
    stream: 'account',
    durable: false,
    data: out({ challenge: ref('Challenge') }),
    when: 'now',
    summary: 'Its status changed to `accepted` (then `challenge.match` is set and the client opens that match), '
      + '`declined`, `cancelled` or `expired`',
  }),
  event({
    type: 'seek_matched',
    stream: 'account',
    also: ['seek'],
    durable: false,
    data: out({ match: ref('MatchSummary') }),
    when: 'later',
    summary: "The user's seek was paired. Also the last line of the `seek` response",
  }),
  event({
    type: 'friend_request',
    stream: 'account',
    durable: false,
    data: out({ request: ref('FriendRequest') }),
    when: 'later',
    summary: 'A friend request was sent; to the target and the sender',
  }),
  event({
    type: 'friend_request_updated',
    stream: 'account',
    durable: false,
    data: out({ request: ref('FriendRequest') }),
    when: 'later',
    summary: 'A request was accepted, declined or cancelled, or a block closed it; never at expiry or account '
      + 'deletion; each side sees only its own view',
  }),
  event({
    type: 'friend_presence',
    stream: 'account',
    durable: false,
    data: out({ user: ref('UserRef'), state: ref('FriendState') }),
    when: 'later',
    summary: "A friend's online state changed; only to accepted friends, only while the friend shows it",
  }),
  event({
    type: 'user_notice',
    stream: 'account',
    durable: false,
    data: out({ notice: ref('Notice') }),
    when: 'later',
    summary: 'A persistent in-app notice was stored for the user',
  }),
  event({
    type: 'fixture_updated',
    stream: 'account',
    durable: false,
    data: out({ fixture: ref('FixtureId') }),
    when: 'later',
    summary: 'The user checked in for this league match, took another rig, or made the match by it, perhaps on another '
      + 'device; the client asks for the fixture again. Nothing is stored',
  }),
  event({
    type: 'tournament_call',
    stream: 'account',
    durable: false,
    data: ref('TournamentCall'),
    when: 'later',
    summary: 'A bracket match was created for the user; `ready_due_at` is the match\'s ready deadline. Never mailed',
  }),
  // open matches.
  event({
    type: 'match_invite',
    stream: 'account',
    durable: false,
    data: out({ open_match: ref('OpenMatch'), from: ref('UserRef') }),
    when: 'later',
    summary: 'A friend invited the user to an open match; `from` is the inviter, the creator or a place holder',
  }),
  event({
    type: 'open_match_state',
    stream: 'open_match',
    durable: false,
    data: ref('OpenMatchState'),
    when: 'later',
    summary: 'After the first line of a Ready stream and whenever a place is taken or freed; counts only',
  }),
  event({
    type: 'open_match_filled',
    stream: 'open_match',
    durable: false,
    data: out({ match: ref('MatchSummary') }),
    when: 'later',
    summary: 'The last place was taken and the match exists with every seat claimed and ready; the last line',
  }),
];
