// SPDX-License-Identifier: Apache-2.0
// The calls of the group stats, user/{handle}/ratings and leaderboard/{pool}, and the response schemas of the
// stats objects, defined once here: the account and match calls use them too.
// Entries are written with call() of ./objects.mjs.

import {
  PATH_TEXT, QUERY_CURSOR, QUERY_LIMIT, SETS, call, nullable, obj, out, paged, ref,
} from './objects.mjs';

const string = () => ({ type: 'string' });
const integer = () => ({ type: 'integer' });
const boolean = () => ({ type: 'boolean' });
/** How a leg or a match was entered: every visit dart by dart, or at least one quick total. */
const STATS_INPUT = () => ({ enum: ['darts', 'totals'] });

/** One line as a game module's own `stats.profile` returns it. */
const StatLine = out({ label: string(), value: { anyOf: [string(), { type: 'number' }] } });

/** One seat's row of one leg; `stats` is the stored object of the game module, `lines` its profile lines. */
const LegStats = out({
  match_id: ref('TypeId'),
  user_id: ref('TypeId'),
  leg_no: integer(),
  seat: string(),
  game_id: { enum: SETS.game },
  group_key: string(),
  group_label: string(),
  stats: { type: 'object' },
  lines: { type: 'array', items: StatLine },
  won: boolean(),
  finished: boolean(),
  input: STATS_INPUT(),
  rules_build: string(),
  finished_at: ref('Time'),
});

/** One seat's rollup of a finished match. */
const MatchStatsRow = out({
  match_id: ref('TypeId'),
  user_id: ref('TypeId'),
  seat: string(),
  game_id: { enum: SETS.game },
  pool: nullable({ enum: SETS.pool }),
  rated: boolean(),
  result: { enum: ['win', 'loss', 'none'] },
  ended_by: { enum: SETS.ended_by },
  legs_won: integer(),
  legs_lost: integer(),
  sets_won: integer(),
  sets_lost: integer(),
  darts: integer(),
  edits: integer(),
  points: nullable(integer()),
  marks: nullable(integer()),
  rounds: nullable(integer()),
  summary: { type: 'array', items: StatLine },
  input: STATS_INPUT(),
  trust: { enum: ['auto', 'manual'] },
  place: nullable(integer()),
  finished_at: ref('Time'),
});

/** The `stats` member of `GET match/{id}`. */
const MatchStats = out({
  legs: { type: 'array', items: LegStats },
  match: { type: 'array', items: MatchStatsRow },
});

/** A per-leg record of one rules group: the leg that set it. */
const GroupBest = out({
  record_id: string(),
  label: string(),
  display: string(),
  value: { type: 'number' },
  match_id: ref('TypeId'),
  leg_no: integer(),
  set_at: ref('Time'),
});

/** One game and rules group of a profile: its legs, the module's profile lines over them, its records. */
const UserStatsGroup = out({
  game_id: { enum: SETS.game },
  group_key: string(),
  group_label: string(),
  legs: out({ played: integer(), won: integer(), lost: integer(), unfinished: integer(), totals: integer() }),
  lines: { type: 'array', items: StatLine },
  bests: { type: 'array', items: GroupBest },
});

/** A `total: true` record of a game: the sum over every leg, whatever the rules group. */
const TotalRecord = out({
  game_id: { enum: SETS.game },
  record_id: string(),
  label: string(),
  display: string(),
  value: { type: 'number' },
  set_at: ref('Time'),
});

/**
 * One game and group of the player's uploaded local games: the module's profile lines for the
 * games the hub has a module for (`stats_source` `hub`), none for the others.
 */
const LocalStatsGroup = out({
  game_id: string(),
  group_key: string(),
  group_label: string(),
  stats_source: { enum: ['hub', 'client'] },
  games: out({ played: integer(), won: integer() }),
  lines: { type: 'array', items: StatLine },
});

/** The body of `GET user/{handle}/stats`; `local` only on the player's own page. */
const UserStats = out({
  scope: { enum: ['all', 'shared'] },
  matches: out({ played: integer(), won: integer(), lost: integer() }),
  groups: { type: 'array', items: UserStatsGroup },
  totals: { type: 'array', items: TotalRecord },
  local: { type: 'array', items: LocalStatsGroup },
}, ['scope', 'matches', 'groups', 'totals']);

/** A local game of the caller: unrated personal history, recomputed by the hub for its games. */
const LocalGame = out({
  id: ref('TypeId'),
  kind: { const: 'local' },
  game_id: string(),
  group_key: string(),
  group_label: string(),
  played_at: ref('Time'),
  won: boolean(),
  finished: boolean(),
  stats: { type: 'object' },
  stats_source: { enum: ['hub', 'client'] },
  uploaded_at: ref('Time'),
});

/** Response schemas of the stats objects; the account and match calls use them too. */
export const schemas = { StatLine, LegStats, MatchStatsRow, MatchStats, UserStats, LocalGame };

/** An upload key part: the uploading app's installation id or its own id of the game. */
const UPLOAD_ID = () => ({ type: 'string', pattern: '^[A-Za-z0-9._-]{1,64}$' });
/** The seat index of the uploading app's record. */
const SEAT_INDEX = () => ({ type: 'integer', minimum: 0, maximum: 7 });
/** The uploading app's per-seat rules (a handicap); open: the app sends them as recorded. */
const SEAT_RULES = () => ({ type: 'object' });

/**
 * The body of POST local-games: closed at the top level; the uploading app's own record inside is open where
 * the app sends it as recorded (darts may also carry `index` and `position`).
 */
const LOCAL_GAME_UPLOAD = obj({
  installation_id: UPLOAD_ID(),
  local_game_id: UPLOAD_ID(),
  game_id: { type: 'string', pattern: '^[a-z0-9][a-z0-9_-]{0,39}$' },
  options: { type: 'object' },
  seats: {
    type: 'array', minItems: 1, maxItems: 8,
    items: {
      oneOf: [
        obj({ user: { type: 'string', maxLength: 40 }, rules: SEAT_RULES() }, ['user']),
        obj({ name: { type: 'string', maxLength: 40 }, rules: SEAT_RULES() }, ['name']),
      ],
    },
  },
  turns: {
    type: 'array', maxItems: 5000,
    items: obj({
      seat: SEAT_INDEX(),
      darts: { type: 'array', maxItems: 20, items: { type: 'object' } },
      result: { enum: ['bust', 'checkout', 'complete', 'open', null] },
      inputs: { type: 'array', maxItems: 20 },
      pass: boolean(),
    }, ['seat', 'darts']),
  },
  finished: boolean(),
  winner: nullable(SEAT_INDEX()),
  finished_at: ref('Time'),
  stats: { type: 'array', minItems: 1, maxItems: 8, items: { type: 'object' } },
});

const number = () => ({ type: 'number' });

/** The body of `GET user/{handle}/ratings`: the pool ratings with their
 *  game counts, and the rating history newest first as far as the caller may see it. */
const USER_RATINGS = out({
  ratings: {
    type: 'object', propertyNames: ref('Pool'),
    additionalProperties: out({ rating: number(), rd: number(), games: integer() }),
  },
  history: paged(out({
    pool: ref('Pool'),
    match: out({ id: ref('TypeId'), code: string() }),
    rating_before: number(),
    rating_after: number(),
    rd_after: number(),
    created_at: ref('Time'),
  })),
});

/** The body of `GET leaderboard/{pool}`: rank, handle and rating, nothing else. */
const LEADERBOARD = paged(out({ rank: integer(), handle: string(), rating: number() }));

/** @type {import('./objects.mjs').CallEntry[]} */
export const calls = [
  call({
    id: 'user.ratings', method: 'GET', path: 'user/{handle}/ratings', group: 'stats', auth: 'member',
    device: true, when: 'later', idempotency: false, public: true,
    request: { params: obj({ handle: PATH_TEXT }), query: obj({ limit: QUERY_LIMIT, before: QUERY_CURSOR }, []) },
    responses: { 200: USER_RATINGS },
    errors: ['not_found', 'rate_limited'],
    summary: 'A member\'s pool ratings and rating history newest first; another member sees the whole history only '
      + 'when the member shows stats to members, otherwise the matches against the caller',
  }),
  call({
    id: 'leaderboard.get', method: 'GET', path: 'leaderboard/{pool}', group: 'stats', auth: 'member',
    device: true, when: 'later', idempotency: false, public: true,
    request: { params: obj({ pool: PATH_TEXT }), query: obj({ limit: QUERY_LIMIT, before: QUERY_CURSOR }, []) },
    responses: { 200: LEADERBOARD },
    errors: ['not_found'],
    summary: 'The leaderboard of a pool, by rating descending then handle: rank, handle and rating of the members '
      + 'with a rated match there who have not opted out',
  }),
  call({
    id: 'local_games.create', method: 'POST', path: 'local-games', group: 'stats', auth: 'scope',
    scope: 'stats:write', device: true, when: 'later', idempotency: true, public: true,
    request: { body: LOCAL_GAME_UPLOAD },
    responses: { 200: out({ local_game: LocalGame, created: boolean() }) },
    errors: ['invalid', 'rate_limited'],
    summary: 'Uploads one finished local game of a linked player as unrated personal history',
  }),
];
