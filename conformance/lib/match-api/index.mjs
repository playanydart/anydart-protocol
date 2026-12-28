// SPDX-License-Identifier: Apache-2.0
// The Match API as data: assembles the group files into the calls, the events and the one
// JSON Schema document that the hub reads at run time and the generator reads at build time. Also the
// naming helpers and the data checks (rules V1 to V19).

import { errors } from './errors.mjs';
import {
  objects as sharedObjects, GROUPS, AUTH_CLASSES, WHEN, SCOPES, DEVICE_SCOPES, SCHEMA_ID, RESERVED, ref, out,
} from './objects.mjs';
import { calls as metaCalls, capabilities as capabilityList } from './calls-meta.mjs';
import { calls as authCalls } from './calls-auth.mjs';
import { calls as accountCalls } from './calls-account.mjs';
import { calls as challengeCalls } from './calls-challenge.mjs';
import { calls as matchCalls } from './calls-match.mjs';
import { calls as statsCalls } from './calls-stats.mjs';
import { calls as socialCalls } from './calls-social.mjs';
import { calls as tournamentCalls } from './calls-tournament.mjs';
import { calls as leagueCalls } from './calls-league.mjs';
import { calls as openMatchCalls } from './calls-open-match.mjs';
import { events as matchEvents } from './events-match.mjs';
import { events as accountEvents } from './events-account.mjs';

export { errors } from './errors.mjs';
export { CLIENT_RULES, CLIENT_RULE_BY_ID } from './client-rules.mjs';
export { SCOPES, DEVICE_SCOPES, API_VERSION, SCHEMA_ID } from './objects.mjs';

/** @typedef {import('./objects.mjs').CallEntry} CallEntry */
/** @typedef {import('./objects.mjs').EventEntry} EventEntry */
/**
 * @typedef {{ calls: CallEntry[], events: EventEntry[], errors: object, objects: Record<string, object>,
 *             capabilities: object[], schemaDocument: object }} ApiDataSet
 *   What the generator's build functions take as `data`. The exports of this module are one such set.
 */

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
const STREAMS = ['match', 'account', 'seek', 'open_match'];
const PRODUCES = ['json', 'ndjson', 'binary', 'html'];
const ID_RE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;
const PATH_RE = /^\/?([a-z0-9._-]+|\{[a-z_]+\})(\/([a-z0-9._-]+|\{[a-z_]+\}))*$/;
const EVENT_TYPE_RE = /^[a-z][a-z0-9_]*$/;
const RESERVED_PARAMS = ['body', 'query', 'signal'];
const LOCAL_REF = `${SCHEMA_ID}#/$defs/`;
const SEQ_DURABLE = () => ({ type: 'integer', minimum: 1 });

/** `auth.logout_all` -> `AuthLogoutAll`. @param {string} id @returns {string} */
export function pascal(id) {
  return id
    .split(/[._]/)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');
}

/** `auth.logout_all` -> `authLogoutAll`. @param {string} id @returns {string} */
export function camel(id) {
  const p = pascal(id);
  return p.charAt(0).toLowerCase() + p.slice(1);
}

/** The `$defs` names of one call. @param {CallEntry} c
 *  @returns {{ params?: string, query?: string, body?: string, responses: Record<string, string> }} */
export function schemaNames(c) {
  const n = pascal(c.id);
  /** @type {{ params?: string, query?: string, body?: string, responses: Record<string, string> }} */
  const names = { responses: {} };
  const request = /** @type {Record<string, object | undefined>} */ (c.request ?? {});
  if (request.params !== undefined) names.params = `${n}Params`;
  if (request.query !== undefined) names.query = `${n}Query`;
  if (request.body !== undefined) names.body = `${n}Request`;
  for (const status of sortedStatuses(c.responses ?? {})) {
    names.responses[status] = status === '200' ? `${n}Response` : `${n}Response${status}`;
  }
  return names;
}

/** @param {Record<string, object>} responses @returns {string[]} */
function sortedStatuses(responses) {
  return Object.keys(responses).sort((a, b) => Number(a) - Number(b));
}

/**
 * Builds a data set the way this module builds the real one: `calls` is the concatenation of
 * `callsByFile` in `GROUPS` order, and `schemaDocument` is built from the parts given. It does not validate
 * (that is `validateEntries`).
 * @param {{ callsByFile: Partial<Record<string, CallEntry[]>>, events: EventEntry[], errors: object,
 *           objects: Record<string, object>, capabilities?: object[] }} parts  capabilities default []
 * @returns {ApiDataSet}
 */
export function assemble(parts) {
  const calls = GROUPS.flatMap((g) => parts.callsByFile[g] ?? []);
  const events = [...parts.events];

  // Step 1.
  /** @type {Record<string, object>} */
  const $defs = { ...parts.objects };
  /** @param {string} name @param {object} schema */
  const add = (name, schema) => {
    if (Object.hasOwn($defs, name)) throw new Error(`match-api: duplicate schema name ${name}`);
    $defs[name] = schema;
  };

  // Step 2.
  for (const c of calls) {
    const names = schemaNames(c);
    const request = /** @type {Record<string, object>} */ (c.request);
    if (names.params) add(names.params, request.params);
    if (names.query) add(names.query, request.query);
    if (names.body) add(names.body, request.body);
    for (const [status, name] of Object.entries(names.responses)) add(name, c.responses[status]);
  }

  // Step 3.
  for (const e of events) {
    const also = e.also ?? [];
    let seq;
    if (e.durable === true && also.length === 0) seq = SEQ_DURABLE();
    else if (e.durable === false) seq = { type: 'null' };
    else seq = { anyOf: [SEQ_DURABLE(), { type: 'null' }] };
    add(`Event${pascal(e.type)}`, {
      type: 'object',
      required: ['type', 'at', 'seq', 'data'],
      properties: { type: { const: e.type }, at: ref('Time'), seq, data: e.data ?? { type: 'null' } },
    });
  }

  // Step 4.
  for (const s of STREAMS) {
    const members = events.filter((e) => e.stream === s || (e.also ?? []).includes(s));
    if (members.length === 0) continue;
    add(`${pascal(s)}StreamEvent`, { oneOf: members.map((e) => ref(`Event${pascal(e.type)}`)) });
  }

  // Step 5.
  const schemaDocument = {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: SCHEMA_ID,
    title: 'AnyDart Match API v0.2',
    description: 'Generated from conformance/lib/match-api by conformance/gen-match.mjs. Clients must ignore '
      + 'members and event types they do not know.',
    $defs,
  };
  return {
    calls, events, errors: parts.errors, objects: parts.objects, capabilities: parts.capabilities ?? [],
    schemaDocument,
  };
}

// Schema keywords whose value is one schema, a list of schemas, or a map of name -> schema.
const ONE_SCHEMA = ['items', 'additionalProperties', 'propertyNames', 'not', 'if', 'then', 'else', 'contains',
  'unevaluatedProperties', 'unevaluatedItems', 'contentSchema'];
const SCHEMA_LIST = ['anyOf', 'oneOf', 'allOf', 'prefixItems'];
const SCHEMA_MAP = ['properties', '$defs', 'patternProperties', 'dependentSchemas'];

/**
 * Visits every subschema of `schema` (the schema itself first), through the keywords that hold schemas only,
 * so that `const`, `enum` and `default` values are never taken for schemas.
 * @param {unknown} schema @param {(s: Record<string, unknown>) => void} visit
 */
function walkSchema(schema, visit) {
  if (schema === null || typeof schema !== 'object' || Array.isArray(schema)) return;
  const s = /** @type {Record<string, unknown>} */ (schema);
  visit(s);
  for (const key of ONE_SCHEMA) if (key in s) walkSchema(s[key], visit);
  for (const key of SCHEMA_LIST) {
    if (Array.isArray(s[key])) for (const sub of /** @type {unknown[]} */ (s[key])) walkSchema(sub, visit);
  }
  for (const key of SCHEMA_MAP) {
    const map = s[key];
    if (map !== null && typeof map === 'object' && !Array.isArray(map)) {
      for (const sub of Object.values(map)) walkSchema(sub, visit);
    }
  }
}

/** A deep copy of `document` in which every object schema that has `properties`, no `additionalProperties`
 *  and no `$comment: 'open'` gets `additionalProperties: false`. The copy keeps the `$id` of the original.
 *  @param {object} [document]  default `schemaDocument`  @returns {object} */
export function closedSchemaDocument(document = schemaDocument) {
  const copy = structuredClone(document);
  walkSchema(copy, (s) => {
    if ('properties' in s && !('additionalProperties' in s) && s.$comment !== 'open') s.additionalProperties = false;
  });
  return copy;
}

/** @param {string} path @returns {string[]} the `{name}` parameters of a call path */
function pathParams(path) {
  return [...path.matchAll(/\{([^}]*)\}/g)].map((m) => m[1]);
}

/** @param {unknown} v @returns {v is Record<string, unknown>} */
function isPlain(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/**
 * The pure check behind validateApiData, for tests.
 * @param {Partial<Record<string, CallEntry[]>>} callsByFile  key: the group of the file the entries came from
 *   (`auth` for `calls-auth.mjs`); rule V4 compares it with each entry's `group`
 * @param {EventEntry[]} events
 * @param {{ codes: Record<string, unknown>, reasons: Record<string, unknown> }} errorData
 * @param {Record<string, object>} objectData
 * @returns {string[]} one line per problem
 */
export function validateEntries(callsByFile, events, errorData, objectData) {
  /** @type {string[]} */
  const problems = [];
  const keys = [...GROUPS.filter((g) => g in callsByFile), ...Object.keys(callsByFile).filter((k) => !GROUPS.includes(k))];
  /** @type {[string, CallEntry][]} */
  const all = keys.flatMap((k) => (callsByFile[k] ?? []).map((c) => /** @type {[string, CallEntry]} */ ([k, c])));
  const ids = new Set();
  const camels = new Set();
  const routes = new Set();
  const generated = new Set();
  const codes = errorData.codes ?? {};
  const reasonSet = errorData.reasons ?? {};

  for (const [file, c] of all) {
    const say = (/** @type {string} */ rule) => problems.push(`${c.id}: ${rule}`);
    const request = /** @type {Record<string, unknown>} */ (c.request ?? {});
    const responses = c.responses ?? {};
    const names = schemaNames(c);
    for (const n of [names.params, names.query, names.body, ...Object.values(names.responses)]) {
      if (n) generated.add(n);
    }

    // V1.
    if (typeof c.id !== 'string' || !ID_RE.test(c.id)) say('V1 id is not dotted lower case');
    else if (ids.has(c.id)) say('V1 id is not unique');
    else if (camels.has(camel(c.id))) say(`V1 ${camel(c.id)} is the camel form of another id`);
    ids.add(c.id);
    if (typeof c.id === 'string') camels.add(camel(c.id));

    // V2.
    if (!METHODS.includes(c.method)) say(`V2 method ${c.method} is not one of ${METHODS.join(', ')}`);
    else if (routes.has(`${c.method} ${c.path}`)) say(`V2 ${c.method} '${c.path}' is not unique`);
    routes.add(`${c.method} ${c.path}`);

    // V3.
    const params = typeof c.path === 'string' ? pathParams(c.path) : [];
    if (typeof c.path !== 'string' || (c.path !== '' && !PATH_RE.test(c.path))) say(`V3 path '${c.path}' is malformed`);
    else if (params.some((p) => RESERVED_PARAMS.includes(p))) say(`V3 a path parameter is named ${RESERVED_PARAMS.join(', ')}`);

    // V4.
    if (!GROUPS.includes(c.group)) say(`V4 group ${c.group} is not one of ${GROUPS.join(', ')}`);
    else if (c.group !== file) say(`V4 group ${c.group} is in the file of group ${file}`);

    // V5.
    if (!AUTH_CLASSES.includes(c.auth)) say(`V5 auth ${c.auth} is not an auth class`);
    if (!WHEN.includes(c.when)) say(`V5 ${c.when} is not one of now, later`);

    // V6.
    if (c.scope !== null && !SCOPES.includes(/** @type {string} */ (c.scope))) say(`V6 scope ${c.scope} is not a scope`);
    else if (c.auth === 'scope' && c.scope === null) say("V6 auth 'scope' needs a scope");
    else if (c.scope !== null && c.auth !== 'scope' && c.auth !== 'token') say(`V6 a scope is not allowed with auth '${c.auth}'`);

    // V7.
    if (c.device === true) {
      if (['pre', 'session', 'session+sudo'].includes(c.auth)) say(`V7 a device token cannot call an auth '${c.auth}' route`);
      else if (c.scope !== null && !DEVICE_SCOPES.includes(/** @type {string} */ (c.scope))) say(`V7 ${c.scope} is not a device scope`);
    }

    // V8.
    if (['pre', 'session', 'session+sudo'].includes(c.auth) && c.public !== false) say(`V8 an auth '${c.auth}' route is not public`);

    // V9.
    if (c.idempotency === true && c.method === 'GET') say('V9 idempotency on a GET');

    // V10.
    const p = request.params;
    if (params.length === 0 && p !== undefined) say('V10 params without path parameters');
    else if (params.length > 0) {
      const props = isPlain(p) && isPlain(p.properties) ? Object.keys(p.properties) : null;
      const required = isPlain(p) && Array.isArray(p.required) ? p.required : [];
      const same = props !== null && props.length === params.length && params.every((n) => props.includes(n));
      if (!same || !params.every((n) => required.includes(n))) {
        say(`V10 params do not match the path parameters ${params.join(', ')}`);
      }
    }

    // V11.
    if (request.body !== undefined && (c.method === 'GET' || c.method === 'DELETE')) say(`V11 a body on a ${c.method}`);

    // V12.
    const statuses = Object.keys(responses);
    const empty = statuses.length === 0;
    if (!PRODUCES.includes(c.produces)) say(`V12 produces ${c.produces} is not one of ${PRODUCES.join(', ')}`);
    else if (statuses.some((s) => s !== '200' && s !== '202')) say('V12 a response status other than 200 or 202');
    else if (c.produces === 'json' && !('200' in responses)) say("V12 produces 'json' needs a 200 response");
    else if (c.produces === 'ndjson' && (c.stream === null || !empty)) say("V12 produces 'ndjson' needs a stream and no responses");
    else if (c.produces === 'ndjson' && c.stream !== 'log' && !STREAMS.includes(/** @type {string} */ (c.stream))) say(`V14 stream ${c.stream} is not a stream`);
    else if ((c.produces === 'binary' || c.produces === 'html') && !empty) say(`V12 produces '${c.produces}' needs no responses`);
    else if (c.stream !== null && c.produces !== 'ndjson') say("V12 a stream needs produces 'ndjson'");

    // V13.
    const callErrors = c.errors ?? [];
    const callReasons = c.reasons ?? [];
    for (const code of callErrors) if (!Object.hasOwn(codes, code)) say(`V13 unknown error code ${code}`);
    for (const reason of callReasons) if (!Object.hasOwn(reasonSet, reason)) say(`V13 unknown not_now reason ${reason}`);
    if (callReasons.length > 0 && !callErrors.includes('not_now')) say("V13 reasons without 'not_now' in errors");

    // V17.
    checkSummary(c.summary, say);

    // V18.
    if (typeof c.path === 'string' && RESERVED.routes.some((re) => re.test(c.path))) {
      say(`V18 path '${c.path}' is a reserved name (Match API section 15)`);
    }
  }

  const types = new Set();
  for (const e of events) {
    const say = (/** @type {string} */ rule) => problems.push(`${e.type}: ${rule}`);
    generated.add(`Event${pascal(String(e.type))}`);
    // V14.
    if (typeof e.type !== 'string' || !EVENT_TYPE_RE.test(e.type)) say('V14 type is not snake_case');
    else if (types.has(e.type)) say('V14 type is not unique');
    types.add(e.type);
    const also = e.also ?? [];
    if (!STREAMS.includes(e.stream)) say(`V14 stream ${e.stream} is not a stream`);
    for (const s of also) if (!STREAMS.includes(s)) say(`V14 also: ${s} is not a stream`);
    if (also.includes(e.stream)) say(`V14 also repeats the stream ${e.stream}`);
    // V15.
    if (e.data === null && e.type !== 'hidden') say("V15 data is null on an event other than 'hidden'");
    if (e.first_line === true && e.durable !== false) say('V15 a first-line event is not ephemeral');
    // V5 for events.
    if (!WHEN.includes(e.when)) say(`V5 ${e.when} is not one of now, later`);
    // V17.
    checkSummary(e.summary, say);
    // V19.
    if (RESERVED.events.includes(e.type)) say(`V19 type ${e.type} is a reserved name (Match API section 15)`);
  }
  for (const s of STREAMS) {
    if (events.some((e) => e.stream === s || (e.also ?? []).includes(s))) generated.add(`${pascal(s)}StreamEvent`);
  }

  // V16.
  /** @type {(name: string) => boolean} */
  const known = (name) => Object.hasOwn(objectData, name) || generated.has(name);
  /** @param {string} owner @param {unknown} schema */
  const checkRefs = (owner, schema) => {
    walkSchema(schema, (s) => {
      if (typeof s.$ref === 'string' && s.$ref.startsWith(LOCAL_REF)) {
        const name = s.$ref.slice(LOCAL_REF.length);
        if (!known(name)) problems.push(`${owner}: V16 ref to an unknown name ${name}`);
      }
    });
  };
  for (const [name, schema] of Object.entries(objectData)) checkRefs(name, schema);
  for (const [, c] of all) {
    const request = /** @type {Record<string, unknown>} */ (c.request ?? {});
    for (const part of ['params', 'query', 'body']) checkRefs(c.id, request[part]);
    for (const schema of Object.values(c.responses ?? {})) checkRefs(c.id, schema);
  }
  for (const e of events) checkRefs(e.type, e.data);

  return problems;
}

/** V17. @param {unknown} summary @param {(rule: string) => void} say */
function checkSummary(summary, say) {
  if (typeof summary !== 'string' || summary.trim() === '') say('V17 summary is empty');
  else if (/[\r\n]/.test(summary)) say('V17 summary is more than one line');
  else if (summary.length > 400) say('V17 summary is longer than 400 characters');
}

/** `true` in the public repository: it holds the public calls only. */
const PUBLIC_ONLY = true;

/** The nine call files' entries, keyed by group. */
const CALLS_BY_FILE = {
  meta: metaCalls, auth: authCalls, account: accountCalls, challenge: challengeCalls, match: matchCalls,
  stats: statsCalls, social: socialCalls, tournament: tournamentCalls, league: leagueCalls,
  'open-match': openMatchCalls,
};
const PUBLIC_CALLS_BY_FILE = Object.fromEntries(
  Object.entries(CALLS_BY_FILE).map(([group, list]) => [group, list.filter((c) => c.public === true)]),
);
const ACTIVE_CALLS_BY_FILE = PUBLIC_ONLY ? PUBLIC_CALLS_BY_FILE : CALLS_BY_FILE;
const EVENTS = [...matchEvents, ...accountEvents];

/** The shared objects of objects.mjs plus `Capabilities`, built from the capability list of calls-meta.mjs so
 *  that the schema and the published table cannot differ: the 27 names as required
 *  booleans, and a new capability is an additive change. @type {Record<string, object>} */
export const objects = {
  ...sharedObjects,
  Capabilities: {
    ...out(Object.fromEntries(capabilityList.map((c) => [c.name, { type: 'boolean' }]))),
    additionalProperties: { type: 'boolean' },
  },
};

const data = assemble({ callsByFile: ACTIVE_CALLS_BY_FILE, events: EVENTS, errors, objects, capabilities: capabilityList });

/** Assembles the strictly public (`public === true`) Match API data set and JSON Schema document. */
export function publicMatchApiData() {
  return assemble({ callsByFile: PUBLIC_CALLS_BY_FILE, events: EVENTS, errors, objects, capabilities: capabilityList });
}

/** Every call: meta, auth, account, challenge, match, stats, each file in its own order. @type {CallEntry[]} */
export const calls = data.calls;
/** Every event: events-match then events-account. @type {EventEntry[]} */
export const events = data.events;
/** The capability list, the 27 rows of calls-meta.mjs.
 *  @type {{ name: string, v1: boolean, turns_true_at: string, meaning: string }[]} */
export const capabilities = /** @type {any} */ (data.capabilities);
/** The JSON Schema 2020-12 document the generator writes. @type {object} */
export const schemaDocument = data.schemaDocument;

/** `validateEntries` over the real data. An empty array means the data is sound. @returns {string[]} */
export function validateApiData() {
  return validateEntries(ACTIVE_CALLS_BY_FILE, EVENTS, errors, objects);
}

/** The `type` of every event of `list` with `stored: true`, in order: for the real data the durable match event
 *  types. @param {EventEntry[]} [list]  default `events` @returns {string[]} */
export function durableEventTypes(list = events) {
  return list.filter((e) => e.stored === true).map((e) => e.type);
}
