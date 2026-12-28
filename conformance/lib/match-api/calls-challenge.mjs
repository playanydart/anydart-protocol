// SPDX-License-Identifier: Apache-2.0
// The calls of the group challenge: the six challenge calls, the account stream `stream/events`, `POST seek`
// and `GET lobby`. Entries are written with call() of ./objects.mjs.

import { call, obj, out, PATH_TEXT, ref, SETS } from './objects.mjs';

/** The members every challenge call shares. */
const CHALLENGE = {
  group: /** @type {const} */ ('challenge'), auth: /** @type {const} */ ('scope'), scope: 'challenge:write',
  device: true, when: 'now', public: true,
};

/** The members of the calls that change a challenge: replay protection, the code in the path. */
const CHANGE = { ...CHALLENGE, idempotency: true };

/** @type {import('./objects.mjs').CallEntry[]} */
export const calls = [
  call({
    id: 'challenge.create', method: 'POST', path: 'challenge', ...CHANGE,
    request: {
      body: obj(
        {
          rules: ref('RulesInput'),
          board_format: ref('BoardFormat'),
          board_types: { enum: SETS.board_types },
          rated: { type: 'boolean' },
          to: { type: 'string', minLength: 1, maxLength: 20 },
          listed: { type: 'boolean' },
        },
        ['rules', 'board_format'],
      ),
    },
    responses: { 200: ref('Challenge') },
    errors: ['rules_invalid', 'invalid', 'not_found', 'not_available', 'not_now', 'rate_limited'],
    reasons: ['simulated_input'],
    summary: 'A challenge by code and link, or with `to` (a handle) a direct challenge. `board_types` (default '
      + '`board_format`) says which board types may accept. `rated: true` and `listed: true` only once the hub reports the capabilities `ratings` and `seeks`',
  }),
  call({
    id: 'challenge.list', method: 'GET', path: 'challenge', ...CHALLENGE, idempotency: false,
    responses: { 200: out({ items: { type: 'array', items: ref('Challenge') } }) },
    summary: "The caller's open challenges, sent and received, newest first",
  }),
  call({
    id: 'challenge.get', method: 'GET', path: 'challenge/{code}', ...CHALLENGE, idempotency: false,
    request: { params: obj({ code: PATH_TEXT }) },
    responses: { 200: ref('Challenge') },
    errors: ['not_found', 'rate_limited'],
    summary: 'The challenge object, to show the rules, the bull rule and the formats before accepting. An '
      + 'unknown or expired code is 404 and counts as a miss',
  }),
  call({
    id: 'challenge.accept', method: 'POST', path: 'challenge/{code}/accept', ...CHANGE,
    request: { params: obj({ code: PATH_TEXT }), body: obj({ board_format: ref('BoardFormat') }) },
    responses: { 200: out({ challenge: ref('Challenge'), match: ref('MatchSummary') }) },
    errors: ['not_found', 'forbidden', 'not_available', 'rules_invalid', 'not_now', 'rate_limited'],
    reasons: ['challenge_closed', 'simulated_input'],
    summary: "Accepts with the caller's board format, which the challenge's `board_types` must allow; creates "
      + 'the match in status `starting`',
  }),
  call({
    id: 'challenge.decline', method: 'POST', path: 'challenge/{code}/decline', ...CHANGE,
    request: { params: obj({ code: PATH_TEXT }), body: obj({}, []) },
    responses: { 200: ref('Challenge') },
    errors: ['not_found', 'forbidden', 'not_now', 'rate_limited'],
    reasons: ['challenge_closed'],
    summary: 'The target of a direct challenge declines it',
  }),
  call({
    id: 'challenge.cancel', method: 'POST', path: 'challenge/{code}/cancel', ...CHANGE,
    request: { params: obj({ code: PATH_TEXT }), body: obj({}, []) },
    responses: { 200: ref('Challenge') },
    errors: ['not_found', 'forbidden', 'not_now', 'rate_limited'],
    reasons: ['challenge_closed'],
    summary: 'The sender withdraws an open challenge',
  }),
  call({
    id: 'stream.events', method: 'GET', path: 'stream/events', group: 'challenge', auth: 'scope', scope: 'match:read',
    device: true, when: 'now', idempotency: false, public: true,
    produces: 'ndjson', stream: 'account',
    errors: ['overloaded'],
    summary: 'The account stream: `hello` on every connection, then the challenge and match events of the user, '
      + 'every line with `seq: null`; there is no `since`',
  }),
  call({
    id: 'seek.create', method: 'POST', path: 'seek', group: 'challenge', auth: 'scope', scope: 'seek:write',
    device: true, when: 'later', idempotency: false, public: true,
    request: {
      body: obj(
        {
          quick: ref('QuickPreset'),
          rules: ref('RulesInput'),
          rated: { type: 'boolean' },
          board_format: ref('BoardFormat'),
          board_types: { enum: SETS.board_types },
        },
        ['board_format'],
      ),
    },
    produces: 'ndjson', stream: 'seek',
    errors: ['rules_invalid', 'not_now', 'overloaded'],
    reasons: ['simulated_input', 'play_paused', 'ready_pending'],
    summary: 'An open seek: lives while the response stays open (a blank first line, then keep-alive lines); '
      + 'a quick seek (`quick`) pairs by preset and mutual tolerance into a timed match (`bull_up`); a plain seek '
      + '(`rules` and `rated`) pairs with the oldest equal seek (`throw_order` is `random`)',
  }),
  call({
    id: 'lobby.get', method: 'GET', path: 'lobby', group: 'challenge', auth: 'scope', scope: 'seek:write',
    device: true, when: 'later', idempotency: false, public: true,
    request: {
      query: obj(
        { game: { enum: SETS.game }, rated: { enum: ['true', 'false'] }, board_format: { enum: SETS.board_format } },
        [],
      ),
    },
    responses: {
      200: out(
        {
          items: {
            type: 'array',
            items: out({
              rules: ref('Rules'),
              rated: { type: 'boolean' },
              board_format: ref('BoardFormat'),
              board_types: { enum: SETS.board_types },
              count: { type: 'integer', minimum: 1 },
            }),
          },
          challenges: { type: 'array', items: ref('Challenge') },
          quick: { type: 'array', items: ref('LobbyQuickCount') },
        },
        ['items', 'challenges'],
      ),
    },
    summary: 'The open seeks as counts, without handles, the waiting quick seeks (`quick`) and the listed challenges '
      + 'the caller may join, newest first; filters `game`, `rated` and `board_format` (default: the profile\'s board format)',
  }),
];
