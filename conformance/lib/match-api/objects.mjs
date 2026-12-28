// SPDX-License-Identifier: Apache-2.0
// The Match API as data: the constants, the entry helpers that the group files use to write
// call and event entries, and the shared objects (Match API section 10). This file imports nothing.

export const API_VERSION = '0.2';
export const SCHEMA_ID = 'https://anydart.com/protocol/schema/anydart-match-v0.schema.json';
export const SCORER_SCHEMA_ID = 'https://anydart.com/protocol/schema/anydart-scorer-v2.schema.json';

export const AUTH_CLASSES = ['none', 'pre', 'session', 'session+sudo', 'member', 'scope', 'token', 'input', 'secret'];
export const SCOPES = Object.freeze(['match:play', 'match:read', 'challenge:write', 'seek:write', 'profile:read',
  'account:read', 'stats:write', 'board:device']);
export const DEVICE_SCOPES = ['match:play', 'match:read', 'challenge:write', 'seek:write', 'profile:read',
  'stats:write', 'board:device'];
export const RESERVED_SCOPES = ['tournament:join', 'tournament:run', 'referee'];
export const WHEN = ['now', 'later'];
export const GROUPS = ['meta', 'auth', 'account', 'challenge', 'match', 'stats', 'social', 'tournament', 'league', 'open-match'];

/** @param {...string} values @returns {readonly string[]} */
const set = (...values) => Object.freeze(values);

/** Value sets shared by the schemas and the database CHECK lists. Every schema of this
 *  folder that states one of these enumerations takes its `enum` from here, so a set has one source.
 *  @type {Readonly<Record<string, readonly string[]>>} */
export const SETS = Object.freeze({
  board_format: set('steel', 'soft'),
  board_format_source: set('scorer', 'declared'),
  board_types: set('steel', 'soft', 'either'),
  seat_input: set('auto', 'manual'),
  match_trust: set('verified_auto', 'auto', 'electronic', 'verified_manual', 'manual'),
  challenge_status: set('open', 'accepted', 'declined', 'cancelled', 'expired'),
  pool: set('x01_steel', 'x01_soft', 'cricket_steel', 'cricket_soft'),
  match_status: set('starting', 'live', 'finished', 'needs_attention'),
  match_visibility: set('players', 'members'),
  game: set('x01', 'cricket', 'gotcha', 'all-fives', 'bulls-and-20s', 'cricket-tactics', 'wild-card-cricket', 'baseball', 'bermuda-triangle', 'golden-bull'),
  score_family: set('x01-like', 'cricket-like', 'linescore', 'points', 'lives', 'march', 'grid'),
  match_result: set('legs', 'resign', 'claim', 'abort', 'expired', 'forfeit', 'draw'),
  ended_by: set('legs', 'resign', 'claim', 'expired', 'forfeit', 'draw'),
  visit_status: set('waiting_clear', 'open', 'closed', 'void'),
  stored_visit_status: set('closed', 'void'),
  visit_outcome: set('bust', 'checkout', 'complete'),
  visit_input: set('scorer', 'per_dart', 'quick_total'),
  visit_closed_by: set('takeout', 'manual', 'hub'),
  scope: SCOPES,
  presence: set('online', 'away', 'offline', 'unknown'),
  dart_source: set('auto', 'entered', 'corrected'),
  going_away_reason: set('restart', 'revoked', 'replaced', 'match_over', 'no_match', 'filled', 'cancelled', 'expired', 'left'),
  friend_request_status: set('open', 'accepted', 'declined', 'cancelled', 'expired'),
  friend_state: set('online', 'in_match', 'offline'),
  chat_phrase: set(
    'good_luck', 'good_darts', 'well_played', 'nice', 'great_checkout', 'unlucky', 'good_game', 'great_match',
    'thanks', 'one_moment', 'calibrating', 'rig_trouble', 'back_soon',
  ),
  band: set('30_50', '50_75', '75_up'),
  play_kind: set('quick', 'tournament', 'open'),
  match_timeouts: set('claim', 'forfeit'),
  quick_preset: set('x01_501', 'cricket_200'),
  tournament_preset: set('t_x01_501_do', 't_x01_501_dido', 't_cricket_200'),
  // leagues
  league_status: set('registration', 'running', 'finished', 'cancelled', 'archived'),
  league_visibility: set('open', 'private'),
  league_join_method: set('request', 'open'),
  league_region: set(
    'europe', 'uk_ireland', 'na_east', 'na_central', 'na_west', 'latin_america', 'africa', 'asia', 'oceania',
    'worldwide',
  ),
  league_role: set('owner', 'manager', 'player'),
  league_member_status: set('requested', 'held', 'waitlisted', 'active', 'declined', 'withdrawn', 'removed'),
  league_member_via: set('created', 'open', 'request', 'key', 'invite', 'waitlist'),
  manager_power: set('members', 'schedule', 'results', 'disputes', 'notices'),
  removal_reason: set('no_shows', 'conduct', 'rig_rules', 'inactive', 'other', 'missed_matches'),
  review_revoked_reason: set('collusion', 'inactive', 'other'),
  league_invite_status: set('open', 'accepted', 'declined', 'expired', 'cancelled'),
  rig_kind: set('camera_fixed', 'camera_phone', 'electronic_board', 'manual'),
  rig_class: set('auto_multi_camera', 'auto_single_camera', 'auto_phone', 'electronic_board', 'manual_with_view'),
  fixture_kind: set('regular', 'tiebreak'),
  fixture_status: set('open', 'scheduled', 'playing', 'needs_ruling', 'done'),
  agreed_by: set('players', 'fallback', 'manager'),
  ruling_reason: set('window_closed', 'expired'),
  league_result_kind: set('played', 'forfeit', 'double_forfeit', 'void'),
  league_hub_result: set('legs', 'resign', 'claim', 'forfeit', 'draw'),
  league_result_source: set('hub', 'forfeit_claim', 'ruling', 'default', 'review', 'dispute', 'withdrawal', 'block'),
  void_reason: set('conflict', 'withdrawal', 'hub_failure', 'both_tried', 'ruling'),
  fixture_event_kind: set(
    'offer', 'accept', 'set_time', 'status', 'checkin', 'fallback', 'extend', 'forfeit_claim', 'notice_ahead',
  ),
  canned_status: set('on_my_way', 'running_late_10', 'running_late_30', 'cant_make_it', 'rig_trouble', 'ready_now'),
  canned_announcement: set('round_reminder', 'play_unplayed', 'makeup_open', 'rules_reminder', 'season_ends_soon', 'thanks'),
  dispute_reason: set(
    'wrong_score', 'wrong_result', 'no_board_view', 'rig_not_as_declared', 'dropped_connection', 'other_rule',
  ),
  dispute_status: set('open', 'ruled', 'appealed', 'closed'),
  dispute_ruling: set('stands', 'corrected', 'void', 'forfeit_p1', 'forfeit_p2', 'replay'),
  ruled_via: set('reviewers', 'staff', 'default', 'anydart'),
  reviewer_verdict: set('stands', 'corrected', 'void'),
  league_action_actor: set('member', 'hub', 'anydart'),
  reliability_event_kind: set('no_show', 'unplayed', 'withdrawal', 'removal', 'notice', 'scorer_failure', 'block_struck'),
  reliability_band: set('new', 'good', 'fair', 'low'),
  notice_kind: set(
    'league_invite', 'join_request', 'join_decided', 'waitlist_moved', 'league_started', 'league_cancelled',
    'round_open', 'offer_received', 'time_agreed', 'fallback_set', 'opponent_status', 'checkin_open',
    'opponent_checked_in', 'forfeit_recorded', 'result_recorded', 'result_changed', 'dispute_raised',
    'review_requested', 'dispute_ruled', 'appeal_ruled', 'removed', 'staff_changed', 'announcement',
    'ownership_offered', 'owner_absent', 'setting_changed',
    'tournament_starting', 'tournament_cancelled', 'tournament_match_ready', 'tournament_forfeit',
    'tournament_bye', 'tournament_result',
    'player_reported', 'missed_match_warning', 'time_missing',
  ),
  // season awards
  league_award: set(
    'best_average', 'best_checkout', 'best_leg', 'champagne_breakfast', 'bed_and_breakfast',
    'double_double_out', 'double_1_finishes', 'bull_finishes', 'hat_trick', 'mixed_hat_trick',
    'most_180s', 'high_out', 'most_tons', 'white_horse', 'round_of_nine', 'most_improved',
    'three_in_a_bed', 'shanghai', 'giant_killer', 'never_missed', 'bust_king',
  ),
  // league reports
  league_report_reason: set('no_show', 'late', 'slow_play', 'wrong_scores', 'rig', 'conduct', 'other'),
  league_report_status: set('open', 'closed'),
  league_report_outcome: set('nothing', 'spoken', 'action_taken'),
  // tournaments
  tournament_kind: set('auto'),
  tournament_status: set('registration', 'running', 'finished', 'cancelled'),
  tournament_cancelled_reason: set('too_few', 'hub_late'),
  tournament_entry_status: set('entered', 'left', 'out', 'winner'),
  tournament_node_status: set('pending', 'ready', 'live', 'final'),
  tournament_result_kind: set('played', 'forfeit', 'double_forfeit', 'walkover', 'bye'),
  // open matches
  open_match_status: set('open', 'filled', 'cancelled', 'expired'),
  open_match_listing: set('public', 'unlisted'),
  seat_retired_reason: set('resign', 'claim', 'turn_timeout'),
});

/** Names Match API section 15 keeps out of v0.2. A call whose `path` matches a `routes` pattern is refused by rule
 *  V18, an event whose `type` is in `events` by rule V19; a reserved scope is refused by rule V6, because
 *  `SCOPES` shares no member with `scopes`. */
export const RESERVED = Object.freeze({
  /** @type {RegExp[]} tested against a call's `path` */
  routes: [
    /^match\/\{[a-z_]+\}\/visit\/\{[a-z_]+\}\/(confirm|dispute|resolve)$/,
    /^match\/\{[a-z_]+\}\/(pause|resume|evidence|undo|confirm)$/,
    /^match\/\{[a-z_]+\}\/(visit|visit\/darts|dart)$/,
    /^match\/\{[a-z_]+\}\/dart\/\{[a-z_]+\}$/,
    /^(pairing|referee)/,
    /(^|\/)(admin|ws)(\/|$)/,
  ],
  /** @type {string[]} */
  events: [
    'visit_open', 'visit_submitted', 'visit_confirmed', 'visit_disputed', 'visit_resolved', 'player_presence',
    'challenge_canceled', 'match_paused', 'match_resumed',
    'visit_reopened', 'match_start', 'match_finish', 'match_finishing', 'match_resync',
  ],
  scopes: RESERVED_SCOPES,
  /** @type {string[]} */
  headers: ['X-On-Behalf-Of'],
  /** @type {string[]} */
  results: ['draw'],
  /** @type {string[]} */
  statuses: ['paused'],
});

/**
 * @typedef {{
 *   id: string,                 // dotted lower case, e.g. 'auth.email.start', 'match.visit.darts'
 *   method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
 *   path: string,               // no leading slash = under /api/v0 ('' is GET /api/v0);
 *                               // a leading slash = a root path; parameters as {name}
 *   group: 'meta' | 'auth' | 'account' | 'challenge' | 'match' | 'stats' | 'social' | 'tournament' | 'league' | 'open-match',
 *   auth: 'none' | 'pre' | 'session' | 'session+sudo' | 'member' | 'scope' | 'token' | 'input' | 'secret',
 *   scope: string | null,       // the scope a Bearer token needs; null when the class needs none
 *   device: boolean,            // callable with a device token
 *   when: string,          // one of WHEN
 *   idempotency: boolean,       // the hub honours an Idempotency-Key on this call
 *   request: { params?: object, query?: object, body?: object },   // JSON Schemas
 *   responses: Record<string, object>,   // status ('200', '202') -> JSON Schema; {} for a stream or a non-JSON answer
 *   produces: 'json' | 'ndjson' | 'binary' | 'html',               // default 'json'
 *   stream: 'match' | 'account' | 'seek' | 'open_match' | 'log' | null, // for 'ndjson': which event set its lines are
 *   errors: string[],           // error codes the call can return, beyond those every call can return
 *   reasons: string[],          // not_now reasons the call can return
 *   public: boolean,            // true for everything a Bearer token or an OAuth client can use
 *   summary: string             // one line for the generated tables ("What it does")
 * }} CallEntry
 *
 * @typedef {{
 *   type: string,               // snake_case event name
 *   stream: 'match' | 'account' | 'seek' | 'open_match', // the stream that owns the name
 *   also: ('match' | 'account' | 'seek' | 'open_match')[], // other streams that send the same name and payload; default []
 *   durable: boolean | 'either',              // true: stored, seq integer; false: seq null; 'either': both forms exist
 *   stored: boolean,            // false for a durable-numbered line that is never a row (hidden); default = durable === true
 *   first_line: boolean,        // true for match_full, resumed, hello; default false
 *   data: object | null,        // JSON Schema of `data`; null when data is null (hidden)
 *   when: string,
 *   summary: string             // "Sent when", one line
 * }} EventEntry
 */

/** @param {string} name  a key of `objects` @returns {{ $ref: string }}  SCHEMA_ID + '#/$defs/' + name */
export function ref(name) {
  return { $ref: `${SCHEMA_ID}#/$defs/${name}` };
}

/** @param {string} pointer  inside the scorer schema, e.g. '/$defs/score' @returns {{ $ref: string }} */
export function scorerRef(pointer) {
  return { $ref: `${SCORER_SCHEMA_ID}#${pointer}` };
}

/**
 * A closed object schema: `{ type: 'object', additionalProperties: false, required, properties }`.
 * @param {Record<string, object>} properties
 * @param {string[]} [required]  default: every key of `properties`
 * @param {{ open?: boolean }} [opts]  open: leave `additionalProperties` out (output objects)
 */
export function obj(properties, required, opts = {}) {
  const req = required ?? Object.keys(properties);
  if (opts.open) return { type: 'object', required: req, properties };
  return { type: 'object', additionalProperties: false, required: req, properties };
}

/** An output object: `obj(properties, required, { open: true })`. @param {Record<string, object>} properties @param {string[]} [required] */
export function out(properties, required) {
  return obj(properties, required, { open: true });
}

/** `{ anyOf: [schema, { type: 'null' }] }` @param {object} schema */
export function nullable(schema) {
  return { anyOf: [schema, { type: 'null' }] };
}

/** A paged list, `{ items: [...], next }`. @param {object} itemSchema */
export function paged(itemSchema) {
  return out({ items: { type: 'array', items: itemSchema }, next: nullable({ type: 'string' }) });
}

/** An object keyed by seat id. @param {object} valueSchema */
export function seatMap(valueSchema) {
  return { type: 'object', propertyNames: { pattern: '^p[1-9]$' }, additionalProperties: valueSchema };
}

/** The members of a call entry in typedef order: [name, default]; `REQUIRED` marks a member the author gives. */
const REQUIRED = Symbol('required');
/** @type {[string, unknown][]} */
const CALL_MEMBERS = [
  ['id', REQUIRED], ['method', REQUIRED], ['path', REQUIRED], ['group', REQUIRED], ['auth', REQUIRED],
  ['scope', null], ['device', false], ['when', REQUIRED], ['idempotency', false],
  ['request', () => ({})], ['responses', () => ({})], ['produces', 'json'], ['stream', null],
  ['errors', () => []], ['reasons', () => []], ['public', REQUIRED], ['summary', REQUIRED],
];
/** @type {[string, unknown][]} */
const EVENT_MEMBERS = [
  ['type', REQUIRED], ['stream', REQUIRED], ['also', () => []], ['durable', REQUIRED],
  ['stored', (/** @type {Record<string, unknown>} */ e) => e.durable === true], ['first_line', false],
  ['data', REQUIRED], ['when', REQUIRED], ['summary', REQUIRED],
];

/**
 * Fills the defaults, checks the member names and freezes the entry (not deep).
 * @param {[string, unknown][]} members @param {Record<string, unknown>} entry @param {unknown} name
 */
function build(members, entry, name) {
  const label = `match-api: ${typeof name === 'string' && name !== '' ? name : '(unnamed)'}`;
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
    throw new TypeError(`${label}: an entry is an object`);
  }
  const known = new Set(members.map(([m]) => m));
  for (const key of Object.keys(entry)) {
    if (!known.has(key)) throw new TypeError(`${label}: unknown member ${key}`);
  }
  /** @type {Record<string, unknown>} */
  const result = {};
  for (const [member, fallback] of members) {
    if (entry[member] !== undefined) result[member] = entry[member];
    else if (fallback === REQUIRED) throw new TypeError(`${label}: missing ${member}`);
    else result[member] = typeof fallback === 'function' ? fallback(entry) : fallback;
  }
  return Object.freeze(result);
}

/** Fills the defaults, checks the member names and freezes a call entry.
 *  @param {Partial<CallEntry>} entry @returns {CallEntry} */
export function call(entry) {
  return /** @type {CallEntry} */ (build(CALL_MEMBERS, /** @type {Record<string, unknown>} */ (entry), entry?.id));
}

/** The same for an event entry. @param {Partial<EventEntry>} entry @returns {EventEntry} */
export function event(entry) {
  return /** @type {EventEntry} */ (build(EVENT_MEMBERS, /** @type {Record<string, unknown>} */ (entry), entry?.type));
}

/** `{ ok: true }`. */
export const OK = ref('Ok');

const string = () => ({ type: 'string' });
const integer = () => ({ type: 'integer' });
const count = () => ({ type: 'integer', minimum: 0 });

/** Path parameter that is an id, a code or a handle: never checked for form here, so that a malformed one is a
 *  404 from the handler and not a 422. */
export const PATH_TEXT = { type: 'string', minLength: 1, maxLength: 64 };
/** Path parameter that is a number (`visit_no`, `amend_id`). Path and query values are strings: the hub's
 *  validator does not coerce types. */
export const PATH_INT = { type: 'string', pattern: '^[1-9][0-9]{0,8}$' };
/** Query value that is a number (`since`). */
export const QUERY_INT = { type: 'string', pattern: '^(0|[1-9][0-9]{0,15})$' };
/** `?limit=`: 1 to 100. */
export const QUERY_LIMIT = { type: 'string', pattern: '^([1-9][0-9]?|100)$' };
/** `?before=`: the opaque cursor of a paged list. */
export const QUERY_CURSOR = { type: 'string', minLength: 1, maxLength: 200 };

/** The `format` member of both rules objects. */
const rulesFormat = () => ({
  type: 'object',
  additionalProperties: false,
  properties: {
    sets_to_win: { type: 'integer', minimum: 1, maximum: 7, default: 1 },
    legs_to_win: { type: 'integer', minimum: 1, maximum: 11, default: 1 },
    max_legs: { type: 'integer', minimum: 2, maximum: 20, multipleOf: 2 },
  },
});
const RULES_DESCRIPTION = 'With N seats, (N x (legs_to_win - 1) + 1) x (N x (sets_to_win - 1) + 1) must be at most 35; with 2 seats, (2 x legs_to_win - 1) x (2 x sets_to_win - 1).';
const throwOrder = () => ({ type: 'string', enum: ['random', 'challenger', 'opponent', 'creator', 'bull_up'], default: 'random' });
const openThrowOrder = () => ({ type: 'string', enum: ['random', 'creator'], default: 'random' });
/** The visit clock in seconds: null or 10 to 600. */
const visitSeconds = () => ({
  anyOf: [{ type: 'null' }, { type: 'integer', minimum: 10, maximum: 600 }],
  default: null,
});

/** The rules object schemas a client may send: the whole documents, `$schema`, `title` and `description`
 *  included, deep-equal to the hub's own rules schemas. @type {{ x01: object, cricket: object, gotcha: object, 'all-fives': object, 'bulls-and-20s': object, 'cricket-tactics': object, 'wild-card-cricket': object, baseball: object, 'bermuda-triangle': object, 'golden-bull': object }} */
export const RULES_SCHEMAS = {
  x01: {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: 'X01 rules object',
    description: RULES_DESCRIPTION,
    type: 'object',
    additionalProperties: false,
    required: ['game'],
    properties: {
      game: { const: 'x01' },
      start: { type: 'integer', enum: [101, 301, 501, 701, 901, 1101], default: 501 },
      in: { type: 'string', enum: ['single', 'double', 'master'], default: 'single' },
      out: { type: 'string', enum: ['single', 'double', 'master'], default: 'double' },
      bull: { type: 'string', enum: ['split', 'fat'] },
      format: rulesFormat(),
      throw_order: throwOrder(),
      visit_seconds: visitSeconds(),
      round_limit: { type: 'integer', minimum: 10, maximum: 50 },
    },
  },
  cricket: {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: 'Cricket rules object',
    description: RULES_DESCRIPTION,
    type: 'object',
    additionalProperties: false,
    required: ['game'],
    properties: {
      game: { const: 'cricket' },
      scoring: { type: 'string', enum: ['standard', 'no_score', 'limit_200'], default: 'standard' },
      close: { type: 'integer', enum: [3], default: 3 },
      format: rulesFormat(),
      throw_order: throwOrder(),
      visit_seconds: visitSeconds(),
      round_limit: { type: 'integer', minimum: 10, maximum: 50 },
    },
  },
  gotcha: {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: 'Gotcha! rules object',
    description: RULES_DESCRIPTION,
    type: 'object',
    additionalProperties: false,
    required: ['game'],
    properties: {
      game: { const: 'gotcha' },
      target: { type: 'integer', enum: [301, 501, 701], default: 501 },
      out_mode: { type: 'string', enum: ['single', 'double', 'master'], default: 'single' },
      penalty: { type: 'string', enum: ['score_goes_to_0', 'score_is_halved'], default: 'score_goes_to_0' },
      bull: { type: 'string', enum: ['split', 'fat'] },
      format: rulesFormat(),
      throw_order: openThrowOrder(),
      visit_seconds: visitSeconds(),
    },
  },
  'all-fives': {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: "All 5's rules object",
    description: RULES_DESCRIPTION,
    type: 'object',
    additionalProperties: false,
    required: ['game'],
    properties: {
      game: { const: 'all-fives' },
      target: { type: 'integer', enum: [21, 31, 41, 51, 61, 71, 81, 91, 101], default: 51 },
      bull: { type: 'string', enum: ['split', 'fat'] },
      format: rulesFormat(),
      throw_order: openThrowOrder(),
      visit_seconds: visitSeconds(),
    },
  },
  'bulls-and-20s': {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: 'Bulls and 20s rules object',
    description: RULES_DESCRIPTION,
    type: 'object',
    additionalProperties: false,
    required: ['game'],
    properties: {
      game: { const: 'bulls-and-20s' },
      unlock: { type: 'string', enum: ['25_or_bull', 'bull_only'], default: '25_or_bull' },
      target: { type: 'integer', enum: [100, 200, 300, 400, 500], default: 300 },
      exact: { type: 'boolean', default: false },
      bust_penalty: { type: 'boolean', default: false },
      format: rulesFormat(),
      throw_order: openThrowOrder(),
      visit_seconds: visitSeconds(),
    },
  },
  'cricket-tactics': {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: 'Cricket Tactics rules object',
    description: RULES_DESCRIPTION,
    type: 'object',
    additionalProperties: false,
    required: ['game'],
    properties: {
      game: { const: 'cricket-tactics' },
      scoring: { type: 'string', enum: ['standard', 'no_score', 'limit_200'], default: 'standard' },
      close: { type: 'integer', enum: [3], default: 3 },
      format: rulesFormat(),
      throw_order: openThrowOrder(),
      visit_seconds: visitSeconds(),
    },
  },
  'wild-card-cricket': {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: 'Wild Card Cricket rules object',
    description: RULES_DESCRIPTION,
    type: 'object',
    additionalProperties: false,
    required: ['game'],
    properties: {
      game: { const: 'wild-card-cricket' },
      scoring: { type: 'string', enum: ['standard', 'no_score', 'limit_200'], default: 'standard' },
      close: { type: 'integer', enum: [3], default: 3 },
      format: rulesFormat(),
      throw_order: openThrowOrder(),
      visit_seconds: visitSeconds(),
    },
  },
  baseball: {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: 'Baseball rules object',
    description: RULES_DESCRIPTION,
    type: 'object',
    additionalProperties: false,
    required: ['game'],
    properties: {
      game: { const: 'baseball' },
      outfield: { type: 'string', enum: ['off', 'on'], default: 'off' },
      homerun: { type: 'string', enum: ['25_bull', 'bull_only'], default: '25_bull' },
      format: rulesFormat(),
      throw_order: openThrowOrder(),
      visit_seconds: visitSeconds(),
    },
  },
  'bermuda-triangle': {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: 'Bermuda Triangle rules object',
    description: RULES_DESCRIPTION,
    type: 'object',
    additionalProperties: false,
    required: ['game'],
    properties: {
      game: { const: 'bermuda-triangle' },
      double_bull: { type: 'boolean', default: true },
      format: rulesFormat(),
      throw_order: openThrowOrder(),
      visit_seconds: visitSeconds(),
    },
  },
  'golden-bull': {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: 'Golden Bull rules object',
    description: RULES_DESCRIPTION,
    type: 'object',
    additionalProperties: false,
    required: ['game'],
    properties: {
      game: { const: 'golden-bull' },
      bull_only: { type: 'boolean', default: false },
      format: rulesFormat(),
      throw_order: openThrowOrder(),
      visit_seconds: visitSeconds(),
    },
  },
};

/** A rules schema as an entry of `$defs`: the document without its `$schema` member. @param {object} schema */
function inputOf(schema) {
  const { $schema: _drop, ...rest } = /** @type {Record<string, unknown>} */ (structuredClone(schema));
  return rest;
}

/** The complete rules object the hub stores and returns: every member required, at the top and
 *  inside `format`; games that prepare carry an optional `prepared` member.
 *  @param {object} input @param {{ prepared?: boolean }} [opts] */
function completeOf(input, opts) {
  const copy = /** @type {any} */ (structuredClone(input));
  copy.required = Object.keys(copy.properties).filter((k) => k !== 'round_limit');
  copy.properties.format.required = Object.keys(copy.properties.format.properties).filter((k) => k !== 'max_legs');
  if (opts?.prepared === true) copy.properties.prepared = ref('Prepared');
  return copy;
}

const TYPE_ID_TAIL = '_[0-7][0-9a-hjkmnp-tv-z]{25}$';
/** @param {string} prefix */
const typeId = (prefix) => ({ type: 'string', pattern: `^${prefix}${TYPE_ID_TAIL}` });
const CODE_ALPHABET = '[0-9A-HJKMNP-TV-Z]';

/** The 44 members of `limits` in the order of Match API section 9. */
export const LIMIT_NAMES = [
  'commands_per_second', 'commands_burst', 'match_body_bytes', 'dart_bytes', 'darts_per_visit_list',
  'dart_edits_per_visit', 'strays_stored_per_visit', 'amend_requests_per_seat', 'events_per_match',
  'account_streams', 'match_streams', 'keepalive_seconds', 'stream_dead_seconds', 'stream_buffer_bytes',
  'complete_close_seconds', 'claim_seconds', 'amend_request_seconds', 'starting_timeout_seconds',
  'expire_hours', 'challenge_seconds', 'rematch_seconds', 'rematch_offer_seconds',
  'friends', 'friend_requests_per_hour', 'friend_requests_pending_out', 'chat_preset_every_seconds',
  'chat_preset_burst', 'chat_typed_per_minute', 'chat_max_chars', 'chat_lines_per_seat',
  'chat_after_match_seconds', 'user_reads_per_minute', 'ability_legs', 'ability_min_legs',
  'ready_seconds', 'timed_visit_seconds', 'timed_start_timeout_seconds', 'quick_seek_max_seconds',
  'quick_tolerance_step_seconds', 'quick_anyone_after_seconds', 'quick_unranked_anyone_seconds',
  'open_match_seats_max', 'open_match_minutes', 'open_matches_per_hour',
];

const HEX_COLOUR = { type: 'string', pattern: '^#[0-9a-f]{6}$' };

const positive = () => ({ type: 'integer', minimum: 1 });
const boolean = () => ({ type: 'boolean' });
/** @param {number} minimum @param {number} maximum */
const between = (minimum, maximum) => ({ type: 'integer', minimum, maximum });
/** @param {object} items */
const list = (items) => ({ type: 'array', items });
/** @param {readonly string[]} values  a member of SETS, taken by reference */
const oneOfSet = (values) => ({ enum: values });

/** The members of the kept scorer-protocol dart in the scorer schema's order. */
const KEPT_DART_MEMBERS = ['id', 'cycle_id', 'n', 'rev', 'ts', 'state', 'score', 'position', 'polar', 'confidence',
  'agreement', 'miss_kind', 'placed', 'source', 'corrected_from'];
/** @param {string} member @returns {object} `id` and `score` by name, the rest from the scorer's dart */
function keptDartMember(member) {
  if (member === 'id') return ref('DartId');
  if (member === 'score') return ref('DartScore');
  return scorerRef(`/$defs/dart/properties/${member}`);
}

/** The 15 required property names of `MatchSummary` (baseline v0.2); members added later stay optional. */
export const MATCH_SUMMARY_REQUIRED = Object.freeze([
  'id', 'code', 'status', 'rules', 'rated', 'pool', 'board_types', 'visibility', 'seats', 'score', 'result',
  'created_at', 'started_at', 'finished_at', 'rematch_of',
]);

/** The 17 property schemas of `MatchSummary`, in order (15 baseline required + 2 optional). @returns {Record<string, object>} */
function matchSummaryProperties() {
  return {
    id: ref('MatchId'),
    code: ref('MatchCode'),
    status: oneOfSet(SETS.match_status),
    rules: ref('Rules'),
    rated: boolean(),
    pool: nullable(ref('Pool')),
    board_types: oneOfSet(SETS.board_types),
    visibility: oneOfSet(SETS.match_visibility),
    seats: list(ref('Seat')),
    score: ref('Score'),
    result: nullable(ref('Result')),
    created_at: ref('Time'),
    started_at: nullable(ref('Time')),
    finished_at: nullable(ref('Time')),
    rematch_of: nullable(ref('MatchId')),
    timeouts: ref('Timeouts'),
    play_kind: nullable(ref('PlayKind')),
    placings: nullable(list(ref('Placing'))),
    tournament: nullable(out({
      id: ref('TournamentId'),
      code: ref('TournamentCode'),
      preset: ref('TournamentPreset'),
      round: positive(),
      rounds: positive(),
    })),
    league: nullable(out({ league: ref('LeagueId'), fixture: ref('FixtureId') })),
  };
}

/** The 33 required property names of `MatchView` (baseline v0.2); members added later stay optional. */
export const MATCH_VIEW_REQUIRED = Object.freeze([
  'id', 'code', 'status', 'rules', 'rated', 'pool', 'board_types', 'visibility', 'seats', 'score', 'result',
  'created_at', 'started_at', 'finished_at', 'rematch_of', 'rules_id', 'rules_version', 'home', 'first_seat',
  'state', 'leg_no', 'set_no', 'turn', 'open_visit', 'visits', 'legs', 'boards', 'presence', 'pending_amend',
  'sent_back', 'rematch', 'can_abort', 'viewer',
]);

/** A new object holding the 39 property schemas of `MatchView`, in order (the 17 of `MatchSummary` first).
 *  A call entry that answers the match view plus members of its own spreads it into `out({...})`: the match read
 *  writes `MatchGetResponse` as `out({ ...matchViewProperties(), stats: ... }, [...MATCH_VIEW_REQUIRED, 'stats'])`,
 *  since an `allOf` with `MatchView` would refuse every answer once both parts are closed.
 *  @returns {Record<string, object>} */
export function matchViewProperties() {
  return {
    ...matchSummaryProperties(),
    rules_id: string(),
    rules_version: string(),
    home: string(),
    first_seat: ref('SeatId'),
    state: nullable(ref('State')),
    leg_no: integer(),
    set_no: integer(),
    turn: nullable(ref('Turn')),
    ready_deadline: nullable(ref('Time')),
    idle_deadline: nullable(ref('Time')),
    open_visit: nullable(ref('Visit')),
    visits: list(ref('Visit')),
    legs: list(ref('LegLine')),
    boards: seatMap(ref('BoardReport')),
    presence: seatMap(oneOfSet(SETS.presence)),
    pending_amend: nullable(ref('PendingAmend')),
    sent_back: nullable(ref('SentBack')),
    rematch: nullable(out({ by: ref('SeatId'), expires_at: ref('Time') }, ['by'])),
    can_abort: boolean(),
    viewer: ref('Viewer'),
    board_view: seatMap(nullable(ref('BoardView'))),
    bull_up: nullable(ref('BullUpView')),
  };
}

/** The members of a quick-total entry; `darts_at_double` is optional. */
const quickTotalProperties = () => ({
  points: between(0, 180),
  darts_used: between(1, 3),
  checkout: boolean(),
  bust: boolean(),
  darts_at_double: between(0, 3),
});
const QUICK_TOTAL_REQUIRED = ['points', 'darts_used', 'checkout', 'bust'];

/** The vendor and model pattern of a scorer description. */
const PRODUCT_ID = () => ({ type: 'string', pattern: '^[a-z0-9][a-z0-9._-]{0,39}$' });

/** Shared properties of `TournamentListing` and `TournamentView`. @returns {Record<string, object>} */
function tournamentListingProperties() {
  return {
    id: ref('TournamentId'),
    code: ref('TournamentCode'),
    kind: oneOfSet(SETS.tournament_kind),
    preset: ref('TournamentPreset'),
    band: ref('Band'),
    board_format: ref('BoardFormat'),
    starts_at: ref('Time'),
    status: oneOfSet(SETS.tournament_status),
    entrant_count: count(),
    min_players: positive(),
    cap: positive(),
    mine: nullable(oneOfSet(SETS.tournament_entry_status)),
  };
}

/** Shared properties of `TournamentNode` and `TournamentView.my_node`. @returns {Record<string, object>} */
function tournamentNodeProperties() {
  return {
    id: ref('TournamentNodeId'),
    round: positive(),
    slot: count(),
    status: oneOfSet(SETS.tournament_node_status),
    result_kind: nullable(oneOfSet(SETS.tournament_result_kind)),
    p1: nullable(ref('UserRef')),
    p2: nullable(ref('UserRef')),
    legs: nullable(out({ p1: count(), p2: count() })),
    trust: nullable(out({ p1: nullable(oneOfSet(SETS.match_trust)), p2: nullable(oneOfSet(SETS.match_trust)) })),
    winner: nullable({ enum: ['p1', 'p2'] }),
    match: nullable(ref('MatchRef')),
    decided_at: nullable(ref('Time')),
  };
}

/** name -> JSON Schema; the shared objects. `Capabilities` is built by index.mjs from the capability list of calls-meta.mjs, so that
 *  the schema and the published table cannot differ. @type {Record<string, object>} */
export const objects = {
  Time: { type: 'string', format: 'date-time' },
  Ok: out({ ok: { const: true } }),
  ErrorBody: out({
    error: out(
      { code: string(), reason: string(), message: string(), details: { type: 'object' }, req_id: string() },
      ['code', 'message', 'req_id'],
    ),
  }),

  // Primitives.
  TypeId: typeId('[a-z]{1,3}'),
  UserId: typeId('u'),
  MatchId: typeId('m'),
  ChallengeId: typeId('ch'),
  FriendRequestId: typeId('fr'),
  ChatLineId: typeId('cl'),
  LeagueId: typeId('lea'),
  LeagueInviteId: typeId('li'),
  RigId: typeId('rig'),
  FixtureId: typeId('fx'),
  DisputeId: typeId('dsp'),
  LeagueReportId: typeId('lrp'),
  NoticeId: typeId('nt'),
  TournamentId: typeId('tn'),
  TournamentNodeId: typeId('tm'),
  OpenMatchId: typeId('om'),
  MatchCode: { type: 'string', pattern: `^${CODE_ALPHABET}{8}$` },
  LeagueCode: { type: 'string', pattern: `^${CODE_ALPHABET}{8}$` },
  TournamentCode: { type: 'string', pattern: `^${CODE_ALPHABET}{8}$` },
  ChallengeCode: { type: 'string', pattern: `^${CODE_ALPHABET}{6}$` },
  OpenMatchCode: { type: 'string', pattern: `^${CODE_ALPHABET}{6}$` },
  SeatId: { type: 'string', pattern: '^p[1-9]$' },
  BoardFormat: { enum: SETS.board_format },
  Pool: { enum: SETS.pool },
  Scope: { enum: SETS.scope },
  Game: { enum: SETS.game },
  FriendState: oneOfSet(SETS.friend_state),
  Band: oneOfSet(SETS.band),
  PlayKind: oneOfSet(SETS.play_kind),
  Timeouts: oneOfSet(SETS.match_timeouts),
  QuickPreset: oneOfSet(SETS.quick_preset),
  TournamentPreset: oneOfSet(SETS.tournament_preset),

  // Users. One shape for the three forms of a user reference and the stored form `{ id }`
  //, because events are validated before they are stored.
  UserRef: out(
    {
      id: ref('UserId'),
      handle: string(),
      display_name: string(),
      deleted: { const: true },
      avatar: nullable(ref('AvatarCode')),
    },
    ['id'],
  ),
  Ability: out({ text: nullable(string()), legs: count() }),
  Profile: out(
    {
      id: ref('UserId'),
      handle: string(),
      display_name: string(),
      board_format_default: ref('BoardFormat'),
      games_played: count(),
      ratings: {
        type: 'object', propertyNames: ref('Pool'), additionalProperties: out({ rating: { type: 'number' }, rd: { type: 'number' } }),
      },
      edits: {
        type: 'object', propertyNames: ref('Pool'), additionalProperties: out({ rated_matches: count(), edits: count() }),
      },
      avatar: nullable(ref('AvatarCode')),
      ability: nullable(ref('Ability')),
      band: nullable(ref('Band')),
      tournaments: out({ entered: count(), won: count() }),
    },
    ['id', 'handle', 'display_name', 'board_format_default', 'games_played', 'ratings', 'edits'],
  ),

  // Rules objects.
  RulesX01Input: inputOf(RULES_SCHEMAS.x01),
  RulesCricketInput: inputOf(RULES_SCHEMAS.cricket),
  RulesGotchaInput: inputOf(RULES_SCHEMAS.gotcha),
  RulesAllFivesInput: inputOf(RULES_SCHEMAS['all-fives']),
  RulesBullsAnd20sInput: inputOf(RULES_SCHEMAS['bulls-and-20s']),
  RulesCricketTacticsInput: inputOf(RULES_SCHEMAS['cricket-tactics']),
  RulesWildCardCricketInput: inputOf(RULES_SCHEMAS['wild-card-cricket']),
  RulesBaseballInput: inputOf(RULES_SCHEMAS.baseball),
  RulesBermudaTriangleInput: inputOf(RULES_SCHEMAS['bermuda-triangle']),
  RulesGoldenBullInput: inputOf(RULES_SCHEMAS['golden-bull']),
  RulesX01: completeOf(inputOf(RULES_SCHEMAS.x01)),
  RulesCricket: completeOf(inputOf(RULES_SCHEMAS.cricket)),
  RulesGotcha: completeOf(inputOf(RULES_SCHEMAS.gotcha)),
  RulesAllFives: completeOf(inputOf(RULES_SCHEMAS['all-fives'])),
  RulesBullsAnd20s: completeOf(inputOf(RULES_SCHEMAS['bulls-and-20s'])),
  RulesCricketTactics: completeOf(inputOf(RULES_SCHEMAS['cricket-tactics'])),
  RulesWildCardCricket: completeOf(inputOf(RULES_SCHEMAS['wild-card-cricket']), { prepared: true }),
  RulesBaseball: completeOf(inputOf(RULES_SCHEMAS.baseball)),
  RulesBermudaTriangle: completeOf(inputOf(RULES_SCHEMAS['bermuda-triangle']), { prepared: true }),
  RulesGoldenBull: completeOf(inputOf(RULES_SCHEMAS['golden-bull'])),
  Rules: {
    oneOf: [
      ref('RulesX01'),
      ref('RulesCricket'),
      ref('RulesGotcha'),
      ref('RulesAllFives'),
      ref('RulesBullsAnd20s'),
      ref('RulesCricketTactics'),
      ref('RulesWildCardCricket'),
      ref('RulesBaseball'),
      ref('RulesBermudaTriangle'),
      ref('RulesGoldenBull'),
    ],
  },
  // Open: a rules object that is not offered is `422 rules_invalid` from completeRules, not `422 invalid` from
  // the validator.
  RulesInput: { type: 'object', $comment: 'open' },
  Prepared: { type: 'object', $comment: 'open' },

  // GET /api/v0.
  Limits: out(Object.fromEntries(LIMIT_NAMES.map((n) => [n, integer()]))),
  AvatarCode: { type: 'string', pattern: '^(p[0-9]{2}|m[0-9])$' },
  AvatarPreset: {
    oneOf: [
      out({ code: ref('AvatarCode'), kind: { const: 'icon' }, file: string() }),
      out({ code: ref('AvatarCode'), kind: { const: 'monogram' }, background: HEX_COLOUR, ink: HEX_COLOUR }),
    ],
  },
  ChatPhrase: oneOfSet(SETS.chat_phrase),
  GameCatalogueEntry: out(
    {
      id: ref('Game'),
      rules_id: string(),
      rules_version: string(),
      rules_build: { type: 'string', pattern: '^[0-9a-f]{16}$' },
      family: oneOfSet(SETS.score_family),
      seats: out({ min: between(2, 8), max: between(2, 8) }),
      options: { type: 'object', $comment: 'open' },
      defaults: ref('Rules'),
    },
    ['id', 'rules_id', 'rules_version', 'rules_build', 'options', 'defaults'],
  ),
  PresetEntry: out({
    id: { anyOf: [ref('QuickPreset'), ref('TournamentPreset')] },
    kind: { enum: ['quick', 'tournament'] },
    rules: out({ steel: ref('Rules'), soft: ref('Rules') }),
  }),
  LobbyQuickCount: out({
    preset: ref('QuickPreset'),
    board_format: ref('BoardFormat'),
    count: positive(),
  }),

  // Darts. The scorer schema's parts are referenced, never copied.
  DartScore: scorerRef('/$defs/score'),
  Position: scorerRef('/$defs/position'),
  Polar: scorerRef('/$defs/polar'),
  DartId: { type: 'string', pattern: '^[A-Za-z0-9._:-]{1,64}$' },
  // Member by member: `$defs.dart` as a whole also requires cycle_id, n, rev and ts. A kept dart
  // leaves null members out, so these are the members that are present.
  Dart: {
    type: 'object',
    $comment: 'open',
    required: ['id', 'state', 'score', 'source'],
    properties: Object.fromEntries(KEPT_DART_MEMBERS.map((m) => [m, keptDartMember(m)])),
  },
  // Open: the members are checked by trimDart inside the room, in a fixed order.
  DartInput: { type: 'object', $comment: 'open' },
  DartRecord: out({
    dart: ref('Dart'),
    visit_no: positive(),
    order: positive(),
    counts: boolean(),
    synthetic: boolean(),
    source: oneOfSet(SETS.dart_source),
    corrected_from: nullable(ref('DartScore')),
    input: oneOfSet(SETS.visit_input),
  }),
  StrayRecord: out({ dart: ref('Dart'), seat: ref('SeatId'), visit_no: positive() }),

  // Visits and turns.
  VisitSummary: out(
    {
      visit_no: positive(),
      rev: count(),
      total: count(),
      outcome: nullable(oneOfSet(SETS.visit_outcome)),
      counted: list(ref('DartId')),
      entered_total: nullable(ref('EnteredTotal')),
      closes_at: ref('Time'),
    },
    ['visit_no', 'rev', 'total', 'outcome', 'counted', 'entered_total'],
  ),
  QuickTotal: obj(quickTotalProperties(), QUICK_TOTAL_REQUIRED),
  // Open: checkTotalEntry checks it after the game check, so that Cricket answers per_dart_required.
  QuickTotalInput: { type: 'object', $comment: 'open' },
  EnteredTotal: out(quickTotalProperties(), QUICK_TOTAL_REQUIRED),
  Visit: out(
    {
      visit_no: positive(),
      leg_no: positive(),
      set_no: positive(),
      seat: ref('SeatId'),
      status: oneOfSet(SETS.visit_status),
      rev: count(),
      darts: list(ref('DartRecord')),
      total: count(),
      outcome: nullable(oneOfSet(SETS.visit_outcome)),
      counted: list(ref('DartId')),
      input: oneOfSet(SETS.visit_input),
      entered_total: nullable(ref('EnteredTotal')),
      closed_by: nullable(oneOfSet(SETS.visit_closed_by)),
      closed_at: nullable(ref('Time')),
      closes_at: ref('Time'),
    },
    [
      'visit_no', 'leg_no', 'set_no', 'seat', 'status', 'rev', 'darts', 'total', 'outcome', 'counted',
      'input', 'entered_total', 'closed_by', 'closed_at',
    ],
  ),
  Turn: out(
    {
      seat: ref('SeatId'),
      visit_no: positive(),
      leg_no: positive(),
      set_no: positive(),
      status: { enum: ['waiting_clear', 'open'] },
      deadline: nullable(ref('Time')),
      override: { const: true },
    },
    ['seat', 'visit_no', 'leg_no', 'set_no', 'status', 'deadline'],
  ),

  // Boards and seats.
  NotReadyReason: { type: 'string', pattern: '^[a-z0-9_]{1,40}$' },
  BoardReport: out({
    seat: ref('SeatId'),
    darts_in_board: nullable(between(0, 99)),
    ready: nullable(boolean()),
    not_ready_reason: nullable(ref('NotReadyReason')),
    dirty: boolean(),
    fresh: boolean(),
  }),
  // Closed: it is also a request part.
  ScorerDescription: obj(
    {
      kind: { enum: ['camera_fixed', 'camera_phone', 'electronic_board'] },
      vendor: PRODUCT_ID(),
      model: PRODUCT_ID(),
      version: { type: 'string', pattern: '^[0-9A-Za-z.+-]{1,32}$' },
      board_type: ref('BoardFormat'),
      mode: { enum: ['live', 'sim'] },
      miss_detection: boolean(),
    },
    ['kind', 'vendor', 'model', 'version'],
  ),
  Seat: out(
    {
      seat: ref('SeatId'),
      user: ref('UserRef'),
      board_format: ref('BoardFormat'),
      board_format_source: oneOfSet(SETS.board_format_source),
      input: nullable(oneOfSet(SETS.seat_input)),
      scorer: nullable(ref('ScorerDescription')),
      trust: nullable(oneOfSet(SETS.match_trust)),
      ready: boolean(),
      edits: count(),
      retired: boolean(),
    },
    ['seat', 'user', 'board_format', 'board_format_source', 'input', 'scorer', 'trust', 'ready', 'edits'],
  ),

  // The neutral score and the module state.
  SeatScoreX01: out({
    sets: count(), legs: count(), remaining: count(), opened: boolean(), leg_darts: count(), leg_points: count(),
  }),
  SeatScoreCricket: out({
    sets: count(),
    legs: count(),
    points: count(),
    marks: out(Object.fromEntries(['15', '16', '17', '18', '19', '20', '25'].map((m) => [m, between(0, 3)]))),
  }),
  SeatScoreCricketLike: out({
    sets: count(),
    legs: count(),
    points: count(),
    marks: {
      type: 'object',
      propertyNames: { enum: [...Array.from({ length: 20 }, (_, i) => String(i + 1)), '25'] },
      additionalProperties: between(0, 3),
    },
  }),
  SeatScoreLinescore: out({
    sets: count(),
    legs: count(),
    rounds: list(integer()),
    total: integer(),
    round: positive(),
    target: nullable(string()),
  }),
  SeatScorePoints: out({
    sets: count(),
    legs: count(),
    total: integer(),
    target: nullable(integer()),
    last_points: integer(),
  }),
  SeatScoreLives: out({
    sets: count(),
    legs: count(),
    number: nullable(between(1, 20)),
    lives: count(),
    killer: boolean(),
    out: boolean(),
  }),
  SeatScoreMarch: out(
    {
      sets: count(),
      legs: count(),
      step: count(),
      next: nullable(string()),
      points: count(),
    },
    ['sets', 'legs', 'step', 'next'],
  ),
  GridSquare: out({
    number: between(1, 20),
    owner: nullable(ref('SeatId')),
    marks: seatMap(count()),
  }),
  Score: out(
    {
      game: ref('Game'),
      family: oneOfSet(SETS.score_family),
      set_no: positive(),
      leg_no: positive(),
      up: nullable(ref('SeatId')),
      seats: seatMap({
        anyOf: [
          ref('SeatScoreX01'),
          ref('SeatScoreCricket'),
          ref('SeatScoreCricketLike'),
          ref('SeatScoreLinescore'),
          ref('SeatScorePoints'),
          ref('SeatScoreLives'),
          ref('SeatScoreMarch'),
        ],
      }),
      targets: list(string()),
      phase: string(),
      squares: list(ref('GridSquare')),
    },
    ['game', 'set_no', 'leg_no', 'up', 'seats'],
  ),
  State: { type: 'object', $comment: 'open' },

  // The match.
  Result: out({
    result: oneOfSet(SETS.match_result),
    winner: nullable(ref('SeatId')),
    by: nullable({ anyOf: [ref('SeatId'), { const: 'hub' }] }),
  }),
  Placing: out({ seat: ref('SeatId'), place: positive() }),
  OpenMatch: out(
    {
      id: ref('OpenMatchId'),
      code: ref('OpenMatchCode'),
      url: string(),
      creator: ref('UserRef'),
      rules: ref('Rules'),
      seats: between(2, 8),
      places_taken: between(0, 8),
      listing: oneOfSet(SETS.open_match_listing),
      rated: boolean(),
      board_types: oneOfSet(SETS.board_types),
      status: oneOfSet(SETS.open_match_status),
      created_at: ref('Time'),
      expires_at: ref('Time'),
      match: nullable(ref('MatchSummary')),
    },
    [
      'id', 'code', 'url', 'creator', 'rules', 'seats', 'places_taken', 'listing',
      'rated', 'board_types', 'status', 'created_at', 'expires_at',
    ],
  ),
  OpenMatchState: out({ places_taken: between(1, 8), seats: between(2, 8) }),
  MatchRef: out({ id: ref('MatchId'), code: ref('MatchCode') }),
  MatchSummary: out(matchSummaryProperties(), [...MATCH_SUMMARY_REQUIRED]),
  LegLine: out(
    {
      leg_no: positive(),
      set_no: positive(),
      starter: ref('SeatId'),
      winner: nullable(ref('SeatId')),
      first_visit_no: integer(),
      last_visit_no: nullable(integer()),
      by_limit: boolean(),
      by: { type: 'string', enum: ['round_limit', 'coin'] },
    },
    ['leg_no', 'set_no', 'starter', 'winner', 'first_visit_no', 'last_visit_no'],
  ),
  // The data of amend_requested; one of `darts` and `total` is present.
  PendingAmend: out(
    {
      amend_id: positive(),
      visit_no: positive(),
      by: ref('SeatId'),
      darts: list(ref('Dart')),
      total: ref('EnteredTotal'),
      lapses_at: ref('Time'),
    },
    ['amend_id', 'visit_no', 'by', 'lapses_at'],
  ),
  // The data of visit_sent_back: `seat` is the thrower, `by` the seat that sent the visit back.
  SentBack: out({
    send_back_id: positive(),
    visit_no: positive(),
    seat: ref('SeatId'),
    by: ref('SeatId'),
    lapses_at: ref('Time'),
  }),
  Viewer: out({ seat: nullable(ref('SeatId')), is_input: boolean() }),
  // Board view.
  BoardView: out(
    {
      camera: { enum: ['on', 'off'] },
      viewer: { enum: ['receiving', 'not_receiving', 'none'] },
      received: boolean(),
      at: ref('Time'),
    },
    ['camera', 'viewer'],
  ),
  IceServer: out(
    {
      urls: { anyOf: [string(), list(string())] },
      username: string(),
      credential: string(),
    },
    ['urls'],
  ),
  VideoTokenRequest: obj({
    role: { enum: ['camera', 'viewer'] },
    seat: ref('SeatId'),
  }),
  VideoTokenResponse: out({
    ice_servers: list(ref('IceServer')),
    expires_at: ref('Time'),
  }),
  VideoSignalRequest: obj({
    seat: ref('SeatId'),
    peer: { type: 'string', pattern: '^[A-Za-z0-9_-]{8,64}$' },
    to: { type: 'string', pattern: '^[A-Za-z0-9_-]{8,64}$' },
    kind: { enum: ['offer', 'answer', 'ice', 'bye', 'hello'] },
    payload: nullable({ type: 'object', $comment: 'open' }),
  }),
  VideoStateRequest: obj({
    seat: ref('SeatId'),
    role: { enum: ['camera', 'viewer'] },
    state: { enum: ['on', 'off', 'receiving', 'not_receiving'] },
  }),
  // Bull-up view.
  BullUpRound: out({
    round: between(1, 5),
    darts: out({ p1: ref('Dart'), p2: ref('Dart') }),
    outcome: { anyOf: [ref('SeatId'), { const: 'tie' }] },
  }),
  BullUpView: out(
    {
      mode: { enum: ['measured', 'classic'] },
      rounds: between(1, 5),
      round: between(1, 5),
      thrown: list(ref('SeatId')),
      history: list(ref('BullUpRound')),
      done: boolean(),
      first_seat: nullable(ref('SeatId')),
      by: nullable({ enum: ['bull_up', 'coin'] }),
      contest_by: list(ref('SeatId')),
      contest_until: ref('Time'),
    },
    ['mode', 'rounds', 'round', 'thrown', 'history', 'done', 'first_seat', 'by'],
  ),
  // One flat object built from the same property map as MatchSummary: an allOf of the two would refuse every
  // view once both parts are closed by closedSchemaDocument().
  MatchView: out(matchViewProperties(), [...MATCH_VIEW_REQUIRED]),

  // Challenges.
  Challenge: out({
    id: ref('ChallengeId'),
    code: ref('ChallengeCode'),
    url: string(),
    from: ref('UserRef'),
    to: nullable(ref('UserRef')),
    rules: ref('Rules'),
    rated: boolean(),
    pool: nullable(ref('Pool')),
    board_format: ref('BoardFormat'),
    board_types: oneOfSet(SETS.board_types),
    listed: boolean(),
    status: oneOfSet(SETS.challenge_status),
    match: nullable(ref('MatchRef')),
    created_at: ref('Time'),
    expires_at: ref('Time'),
  }),

  // Social.
  FriendRequest: out({
    id: ref('FriendRequestId'),
    from: ref('UserRef'),
    to: ref('UserRef'),
    match: nullable(ref('MatchRef')),
    status: oneOfSet(SETS.friend_request_status),
    created_at: ref('Time'),
    expires_at: ref('Time'),
  }),
  Friend: out({
    user: ref('UserRef'),
    state: ref('FriendState'),
    since: ref('Time'),
  }),
  FriendsList: out({
    friends: list(ref('Friend')),
    incoming: list(ref('FriendRequest')),
    outgoing: list(ref('FriendRequest')),
  }),
  ChatLine: {
    oneOf: [
      out({ id: ref('ChatLineId'), seat: ref('SeatId'), phrase: ref('ChatPhrase') }),
      out({ id: ref('ChatLineId'), seat: ref('SeatId'), text: string() }),
    ],
  },

  // Leagues & in-app notices.
  LeagueSummaryRef: out({
    id: ref('LeagueId'),
    code: ref('LeagueCode'),
    name: string(),
  }),
  FixtureSummary: out(
    {
      id: ref('FixtureId'),
      league: ref('LeagueSummaryRef'),
      round_no: count(),
      kind: oneOfSet(SETS.fixture_kind),
      status: oneOfSet(SETS.fixture_status),
      p1: ref('UserRef'),
      p2: ref('UserRef'),
      window: out({ opens: ref('Time'), closes: ref('Time') }),
      agreed_at: nullable(ref('Time')),
      match: nullable(ref('MatchRef')),
      checked_in: out({ p1: { type: 'boolean' }, p2: { type: 'boolean' } }),
    },
    ['id', 'league', 'round_no', 'kind', 'status', 'p1', 'p2', 'window', 'agreed_at', 'match'],
  ),
  Notice: out(
    {
      id: ref('NoticeId'),
      kind: oneOfSet(SETS.notice_kind),
      league: nullable(ref('LeagueSummaryRef')),
      fixture: nullable(ref('FixtureId')),
      dispute: nullable(ref('DisputeId')),
      tournament: nullable(out({
        id: ref('TournamentId'),
        code: ref('TournamentCode'),
        preset: ref('TournamentPreset'),
        band: ref('Band'),
        board_format: ref('BoardFormat'),
      })),
      data: { type: 'object', $comment: 'open' },
      created_at: ref('Time'),
      read_at: nullable(ref('Time')),
    },
    ['id', 'kind', 'league', 'fixture', 'dispute', 'data', 'created_at', 'read_at'],
  ),

  // Tournaments 1.
  TournamentRef: out({
    id: ref('TournamentId'),
    code: ref('TournamentCode'),
  }),
  TournamentListing: out(tournamentListingProperties()),
  TournamentEntrant: out({
    user: ref('UserRef'),
    seed: nullable(positive()),
    status: oneOfSet(SETS.tournament_entry_status),
  }),
  TournamentNode: out(tournamentNodeProperties()),
  TournamentMyEntry: out({
    status: oneOfSet(SETS.tournament_entry_status),
    seed: nullable(positive()),
    ability: nullable(string()),
    band_at_entry: ref('Band'),
    joined_at: ref('Time'),
  }),
  TournamentView: out({
    ...tournamentListingProperties(),
    rules: ref('Rules'),
    cancelled_reason: nullable(oneOfSet(SETS.tournament_cancelled_reason)),
    winner: nullable(ref('UserRef')),
    created_at: ref('Time'),
    finished_at: nullable(ref('Time')),
    entrants: list(ref('TournamentEntrant')),
    nodes: list(ref('TournamentNode')),
    my_entry: nullable(ref('TournamentMyEntry')),
    my_node: nullable(out({
      ...tournamentNodeProperties(),
      ready_due_at: nullable(ref('Time')),
      my_ready: { type: 'boolean' },
    }, [...Object.keys(tournamentNodeProperties()), 'ready_due_at'])),
  }),
  TournamentCall: out({
    tournament: ref('TournamentRef'),
    node: ref('TournamentNodeId'),
    match: ref('MatchRef'),
    ready_due_at: ref('Time'),
  }),
  HelloTournament: out({
    tournament: ref('TournamentListing'),
    node: nullable(ref('TournamentNode')),
    ready_due_at: nullable(ref('Time')),
    my_ready: { type: 'boolean' },
  }, ['tournament', 'node', 'ready_due_at']),
};
