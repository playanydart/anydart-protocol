// SPDX-License-Identifier: Apache-2.0
// The calls of the group meta and the capability list (Match API section 9).
// Entries are written with call() of ./objects.mjs. A hub's operational endpoints are not part of the Match
// API; they have no entry.

import { call, nullable, out, ref } from './objects.mjs';

/** @param {string} name @param {boolean} v1 @param {string} turnsTrueAt  'now', 'later' or 'not decided'
 *  @param {string} meaning */
const row = (name, v1, turnsTrueAt, meaning) => ({ name, v1, turns_true_at: turnsTrueAt, meaning });

/** The 32 rows of the capability table, in its order. `Capabilities` is built from it.
 *  @type {{ name: string, v1: boolean, turns_true_at: string, meaning: string }[]} */
export const capabilities = [
  row('ndjson_streams', true, 'now', 'NDJSON streams (section 5)'),
  row('resume', true, 'now', '`since=<seq>` on match streams'),
  row('challenges', true, 'now', 'Challenges by code, link and handle'),
  row('quick_total', true, 'now', 'X01 quick-total entry'),
  row('stats', true, 'now', 'Per-leg and per-match stats'),
  row('local_stats_sync', false, 'later', 'Upload of local games'),
  row('seeks', false, 'later', 'Open seeks and the lobby'),
  row('ratings', false, 'later', 'Glicko-2 ratings per pool, rated matches'),
  row('leaderboards', false, 'later', 'Leaderboards per pool'),
  row('evidence', false, 'later', 'Evidence stills'),
  row('min_trust', false, 'later', 'Trust levels beyond `auto` and `manual`, `min_trust` enforcement'),
  row('video', false, 'later', 'Board video'),
  row('leagues', false, 'later', 'Leagues, fixtures and standings'),
  row('scorer_ingress', false, 'later', '`wss /anydart` dial-in for scorers'),
  row('websocket', false, 'later', 'WebSocket binding of the Match API'),
  row('tournaments', false, 'later', 'Hub tournaments'),
  row('referee', false, 'later', 'Referee queue, disputes'),
  row('platform_link', false, 'later', 'Partner platforms (client credentials)'),
  row('federation', false, 'later', 'Federated ids and mirrored matches'),
  row('doubles', false, 'later', 'Doubles and teams'),
  row('guests', false, 'later', 'Guests online'),
  row('handicaps', false, 'later', 'Per-seat handicap options'),
  row('pause', false, 'later', 'Pause and resume of a match'),
  row('chat', false, 'not decided', 'Typed chat in matches'),
  row('avatars', false, 'later', 'Preset avatars'),
  row('spectators', false, 'not decided', 'Anonymous or member spectators'),
  row('offline_shell', false, 'later', 'Service worker / offline app shell'),
  row('friends', false, 'later', 'Friends, friend requests, online status for friends, friend invites'),
  row('chat_presets', false, 'later', 'Chat phrases in matches'),
  row('quick_match', false, 'later', 'Quick seeks, timed matches and the forfeit result'),
  row('open_matches', false, 'later', 'Open matches and the Ready stream'),
  row('multi_seat', false, 'later', 'Matches of 3 to 8 seats, seat_retired and placings'),
];

const string = () => ({ type: 'string' });
const ENV = { enum: ['prod', 'staging', 'dev', 'test'] };
const COMMIT = { type: 'string', pattern: '^[0-9a-f]{40}$' };
const META = { group: 'meta', auth: 'none', when: 'now', public: true };

/** @type {import('./objects.mjs').CallEntry[]} */
export const calls = [
  call({
    id: 'meta.healthz', method: 'GET', path: '/healthz', ...META,
    responses: { 200: out({ ok: { const: true } }) },
    summary: 'Liveness: answers while the process runs.',
  }),
  call({
    id: 'meta.version', method: 'GET', path: '/version', ...META,
    responses: {
      200: out({
        env: ENV,
        commit: COMMIT,
        image_id: nullable(string()),
        built_at: nullable(string()),
        node: string(),
        source_url: string(),
        licence: string(),
      }),
    },
    summary: 'Build and environment of the running hub.',
  }),
  call({
    id: 'meta.source', method: 'GET', path: '/source', ...META, produces: 'binary',
    summary: 'The source code of the running hub, as a tarball.',
  }),
  call({
    id: 'meta.api', method: 'GET', path: '', ...META,
    responses: {
      200: out({
        version: { const: '0.2' },
        home: string(),
        env: ENV,
        commit: COMMIT,
        build: { type: 'string', pattern: '^[0-9a-f]{12}$' },
        source_url: string(),
        licence: string(),
        oauth_metadata: string(),
        rules_build: nullable({ type: 'string', pattern: '^[0-9a-f]{16}$' }),
        capabilities: ref('Capabilities'),
        games: { type: 'array', items: ref('GameCatalogueEntry') },
        pools: { type: 'array', items: ref('Pool') },
        limits: ref('Limits'),
        sign_in: out({ email: { type: 'boolean' }, passkey: { type: 'boolean' }, google: { type: 'boolean' } }),
        avatars: { type: 'array', items: ref('AvatarPreset') },
        chat_phrases: { type: 'array', items: ref('ChatPhrase') },
        presets: { type: 'array', items: ref('PresetEntry') },
      }, [
        'version', 'home', 'env', 'commit', 'build', 'source_url', 'licence', 'oauth_metadata', 'rules_build',
        'capabilities', 'games', 'pools', 'limits', 'sign_in',
      ]),
    },
    summary: 'The capabilities document: version, build, capabilities, rules catalogue, pools, limits and sign-in methods.',
  }),
];
