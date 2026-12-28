// SPDX-License-Identifier: Apache-2.0
// Zero-dependency JSON Schema Draft 2020-12 subset validator for the Match API v0.2
// and Scorer Protocol v2 schemas, plus explicit Dart, QuickTotal, Rules, and size checks.

import { readFileSync } from 'node:fs';
import { calls, closedSchemaDocument, pascal, SCHEMA_ID } from '../match-api/index.mjs';
import { checkQuickTotalEntry } from '../quick-total.mjs';

export const MATCH_BODY_BYTES = 16384;
export const DEFAULT_BODY_BYTES = 65536;
export const LOCAL_GAMES_BODY_BYTES = 262144;
export const DART_BYTES = 2048;
export const MAX_DARTS_PER_VISIT = 9;
const MAX_FORMAT_LEGS = 35;

export const FORBIDDEN_DART_FIELDS = new Set([
  'x', 'evidence', 'analytics', 'views',
  'camera_id', 'cameras', 'tip_px', 'fit_px', 'fusion', 'raw', 'frames',
]);

// Removed/reserved v0.1 paths: match sub-routes (confirm/dispute/undo, visit/darts without visit_no) and /ws.
// Scoped so valid handles like GET /api/v0/user/undo are not misclassified.
const RESERVED_V01_RE = /^\/api\/v0\/match\/[^/]+\/(?:confirm|dispute|undo|visit\/darts)(?:\/|$)|^\/(?:api\/v0\/)?ws(?:\/|$)/;
const SYNTHETIC_DART_ID_RE = /^[0-9]+\.q[0-9]+\.[0-9]+$/;
const DATE_TIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|([+-])(\d{2}):(\d{2}))$/;
const MONTH_DAYS = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const URI_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:\S+$/;

let cachedScorerSchema = null;
function getScorerSchema() {
  if (!cachedScorerSchema) {
    cachedScorerSchema = JSON.parse(
      readFileSync(new URL('../../../spec/schema/anydart-scorer-v2.schema.json', import.meta.url), 'utf8'),
    );
  }
  return cachedScorerSchema;
}
const getScorerDefs = () => getScorerSchema().$defs ?? {};
const MATCH_SCHEMA = closedSchemaDocument();
const MATCH_DEFS = MATCH_SCHEMA.$defs ?? {};
const KEPT_DART_MEMBERS = Object.keys(MATCH_DEFS.Dart?.properties ?? {});
const REQUIRED_DART_FIELDS = new Set(MATCH_DEFS.Dart?.required ?? ['id', 'state', 'score', 'source']);
const KEPT_NESTED_DART_MEMBERS = Object.freeze({
  score: Object.freeze(['segment', 'ring', 'multiplier', 'total', 'label']),
  corrected_from: Object.freeze(['segment', 'ring', 'multiplier', 'total', 'label']),
  position: Object.freeze(['x_mm', 'y_mm']),
  polar: Object.freeze(['r_mm', 'theta_deg']),
});

// Call IDs checked with route-specific logic in validateRequest (verified against `calls` below).
export const CHECKED_CALL_IDS = Object.freeze([
  'challenge.create',
  'seek.create',
  'local_games.create',
  'match.visit.darts',
  'match.stray',
  'match.visit.dart',
  'match.visit.dart_update',
  'match.visit.total',
  'match.visit.amend',
]);
const KNOWN_CALL_IDS = new Set(calls.map((c) => c.id));
for (const cid of CHECKED_CALL_IDS) {
  if (!KNOWN_CALL_IDS.has(cid)) throw new Error(`schema-check: unknown call id "${cid}"`);
}

/** @param {string} s */
function isValidDateTime(s) {
  const m = DATE_TIME_RE.exec(s);
  if (!m) return false;
  const year = Number(m[1]), month = Number(m[2]), day = Number(m[3]);
  const hour = Number(m[4]), min = Number(m[5]), sec = Number(m[6]);
  if (month < 1 || month > 12) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const maxDay = month === 2 && leap ? 29 : MONTH_DAYS[month];
  if (day < 1 || day > maxDay) return false;
  if (hour > 23 || min > 59 || sec > 59) return false;
  if (m[7]) {
    const tzH = Number(m[8]), tzM = Number(m[9]);
    if (tzH > 23 || tzM > 59) return false;
  }
  return true;
}

/** Drops null/undefined ONLY for known optional properties declared in `schema.properties` (never unknown or required keys). */
function stripNullOptionals(obj, schema) {
  const props = isPlain(schema?.properties) ? schema.properties : {};
  const req = new Set(Array.isArray(schema?.required) ? schema.required : []);
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined) continue;
    if (v === null && Object.hasOwn(props, k) && !req.has(k)) continue;
    out[k] = v;
  }
  return out;
}

const PUBLIC_CALLS = calls.filter((c) => c.public === true).map((c) => {
  const fullPath = c.path.startsWith('/') ? c.path : (c.path === '' ? '/api/v0' : `/api/v0/${c.path}`);
  const paramNames = [];
  const pattern = fullPath.replace(/\{([a-z_]+)\}/g, (_, name) => {
    paramNames.push(name);
    return '([^/]+)';
  });
  return { call: c, fullPath, paramNames, re: new RegExp(`^${pattern}$`) };
});

/** @param {unknown} v @returns {v is Record<string, unknown>} */
function isPlain(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** @param {any} root @param {string} pointer */
function followPointer(root, pointer) {
  const parts = pointer.replace(/^#\//, '').split('/').filter(Boolean);
  let cur = root;
  for (const part of parts) {
    const key = part.replace(/~1/g, '/').replace(/~0/g, '~');
    if (cur === null || typeof cur !== 'object' || !Object.hasOwn(cur, key)) return null;
    cur = cur[key];
  }
  return cur;
}

/** @param {string} ref @param {'match' | 'scorer'} scope */
function resolveRef(ref, scope) {
  const hashIdx = ref.indexOf('#');
  const pointer = hashIdx >= 0 ? ref.slice(hashIdx) : '';
  if (ref.includes('anydart-scorer-v2.schema.json#')) {
    return { schema: followPointer(getScorerSchema(), pointer), scope: /** @type {'scorer'} */ ('scorer') };
  }
  if (ref.startsWith(`${SCHEMA_ID}#`)) {
    return { schema: followPointer(MATCH_SCHEMA, pointer), scope: /** @type {'match'} */ ('match') };
  }
  if (ref.startsWith('#/')) {
    const root = scope === 'scorer' ? getScorerSchema() : MATCH_SCHEMA;
    return { schema: followPointer(root, pointer), scope };
  }
  return { schema: null, scope };
}

/** @param {unknown} value @param {string} t */
function matchesType(value, t) {
  if (t === 'null') return value === null;
  if (t === 'boolean') return typeof value === 'boolean';
  if (t === 'string') return typeof value === 'string';
  if (t === 'number') return typeof value === 'number' && Number.isFinite(value);
  if (t === 'integer') return typeof value === 'number' && Number.isInteger(value);
  if (t === 'array') return Array.isArray(value);
  if (t === 'object') return isPlain(value);
  return false;
}

/**
 * Validates `value` against a JSON Schema Draft 2020-12 subset node.
 * @param {unknown} value
 * @param {any} schema
 * @param {{ path?: string, scope?: 'match' | 'scorer' }} [opts]
 * @returns {string[]}
 */
export function validateSchema(value, schema, { path = '$', scope = 'match' } = {}) {
  if (!schema || typeof schema !== 'object') return [];
  if (typeof schema.$ref === 'string') {
    const resolved = resolveRef(schema.$ref, scope);
    if (!resolved.schema) return [`${path}: unresolved $ref ${schema.$ref}`];
    return validateSchema(value, resolved.schema, { path, scope: resolved.scope });
  }
  /** @type {string[]} */
  const errs = [];
  if ('const' in schema && JSON.stringify(value) !== JSON.stringify(schema.const)) {
    errs.push(`${path}: must equal ${JSON.stringify(schema.const)}`);
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((e) => JSON.stringify(e) === JSON.stringify(value))) {
    errs.push(`${path}: must be one of ${schema.enum.map((e) => JSON.stringify(e)).join(', ')}`);
  }
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((t) => matchesType(value, t))) {
      errs.push(`${path}: expected type ${types.join('|')}`);
      return errs;
    }
  }
  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) errs.push(`${path}: length < ${schema.minLength}`);
    if (schema.maxLength !== undefined && value.length > schema.maxLength) errs.push(`${path}: length > ${schema.maxLength}`);
    if (schema.pattern !== undefined && !new RegExp(schema.pattern).test(value)) errs.push(`${path}: does not match ${schema.pattern}`);
    if (schema.format === 'date-time' && !isValidDateTime(value)) errs.push(`${path}: invalid date-time`);
    if (schema.format === 'email' && !EMAIL_RE.test(value)) errs.push(`${path}: invalid email`);
    if (schema.format === 'uri' && !URI_RE.test(value)) errs.push(`${path}: invalid uri`);
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) errs.push(`${path}: < ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) errs.push(`${path}: > ${schema.maximum}`);
    if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) errs.push(`${path}: <= ${schema.exclusiveMinimum}`);
    if (schema.exclusiveMaximum !== undefined && value >= schema.exclusiveMaximum) errs.push(`${path}: >= ${schema.exclusiveMaximum}`);
    if (schema.multipleOf !== undefined && Math.abs(value / schema.multipleOf - Math.round(value / schema.multipleOf)) > 1e-9) {
      errs.push(`${path}: not multiple of ${schema.multipleOf}`);
    }
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) errs.push(`${path}: items < ${schema.minItems}`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) errs.push(`${path}: items > ${schema.maxItems}`);
    if (schema.uniqueItems === true) {
      const seen = new Set(value.map((x) => JSON.stringify(x)));
      if (seen.size !== value.length) errs.push(`${path}: items must be unique`);
    }
    if (isPlain(schema.items)) {
      for (let i = 0; i < value.length; i += 1) {
        errs.push(...validateSchema(value[i], schema.items, { path: `${path}[${i}]`, scope }));
      }
    }
  }
  if (isPlain(value)) {
    const keys = Object.keys(value);
    if (schema.minProperties !== undefined && keys.length < schema.minProperties) errs.push(`${path}: properties < ${schema.minProperties}`);
    if (schema.maxProperties !== undefined && keys.length > schema.maxProperties) errs.push(`${path}: properties > ${schema.maxProperties}`);
    if (Array.isArray(schema.required)) {
      for (const req of schema.required) {
        if (!Object.hasOwn(value, req)) errs.push(`${path}: missing required field "${req}"`);
      }
    }
    const props = isPlain(schema.properties) ? schema.properties : {};
    for (const k of keys) {
      if (schema.propertyNames) errs.push(...validateSchema(k, schema.propertyNames, { path: `${path}.<key:${k}>`, scope }));
      if (Object.hasOwn(props, k)) {
        errs.push(...validateSchema(value[k], props[k], { path: `${path}.${k}`, scope }));
      } else if (schema.additionalProperties === false) {
        errs.push(`${path}.${k}: unknown property not allowed`);
      } else if (isPlain(schema.additionalProperties)) {
        errs.push(...validateSchema(value[k], schema.additionalProperties, { path: `${path}.${k}`, scope }));
      }
    }
  }
  if (Array.isArray(schema.allOf)) {
    for (const sub of schema.allOf) errs.push(...validateSchema(value, sub, { path, scope }));
  }
  if (Array.isArray(schema.anyOf)) {
    const ok = schema.anyOf.some((sub) => validateSchema(value, sub, { path, scope }).length === 0);
    if (!ok) errs.push(`${path}: did not match anyOf branch`);
  }
  if (Array.isArray(schema.oneOf)) {
    const matches = schema.oneOf.filter((sub) => validateSchema(value, sub, { path, scope }).length === 0).length;
    if (matches !== 1) errs.push(`${path}: matched ${matches} oneOf branches (expected 1)`);
  }
  if (schema.not && validateSchema(value, schema.not, { path, scope }).length === 0) {
    errs.push(`${path}: matched forbidden "not" schema`);
  }
  if (schema.if) {
    const condOk = validateSchema(value, schema.if, { path, scope }).length === 0;
    if (condOk && schema.then) errs.push(...validateSchema(value, schema.then, { path, scope }));
    if (!condOk && schema.else) errs.push(...validateSchema(value, schema.else, { path, scope }));
  }
  return errs;
}

/** Validates a DartScore against scorer $defs.score + semantic ring/segment/multiplier/total/label rules. */
export function validateDartScore(score, path = '$.score') {
  const errs = validateSchema(score, getScorerDefs().score, { path, scope: 'scorer' });
  if (errs.length > 0 || !isPlain(score)) return errs;
  const { segment, ring, multiplier, total, label } = /** @type {any} */ (score);
  if (total !== segment * multiplier) {
    errs.push(`${path}: total (${total}) !== segment (${segment}) * multiplier (${multiplier})`);
  }
  if (ring === 'miss') {
    if (multiplier !== 0 || total !== 0) errs.push(`${path}: miss must have multiplier 0 and total 0`);
    if (segment < 0 || segment > 20) errs.push(`${path}: miss segment must be 0..20`);
    const want = segment === 0 ? 'MISS' : `M${segment}`;
    if (label !== want) errs.push(`${path}: expected label ${want}, got ${label}`);
  } else if (ring === 'outer_bull') {
    if (segment !== 25 || multiplier !== 1 || total !== 25) errs.push(`${path}: outer_bull must be segment 25, multiplier 1, total 25`);
    if (label !== '25') errs.push(`${path}: outer_bull label must be "25"`);
  } else if (ring === 'inner_bull') {
    if (segment !== 25 || multiplier !== 2 || total !== 50) errs.push(`${path}: inner_bull must be segment 25, multiplier 2, total 50`);
    if (label !== 'BULL') errs.push(`${path}: inner_bull label must be "BULL"`);
  } else if (ring === 'single' || ring === 'inner_single' || ring === 'outer_single') {
    if (segment < 1 || segment > 20 || multiplier !== 1) errs.push(`${path}: single must be segment 1..20, multiplier 1`);
    if (label !== `S${segment}`) errs.push(`${path}: expected label S${segment}, got ${label}`);
  } else if (ring === 'double') {
    if (segment < 1 || segment > 20 || multiplier !== 2) errs.push(`${path}: double must be segment 1..20, multiplier 2`);
    if (label !== `D${segment}`) errs.push(`${path}: expected label D${segment}, got ${label}`);
  } else if (ring === 'triple') {
    if (segment < 1 || segment > 20 || multiplier !== 3) errs.push(`${path}: triple must be segment 1..20, multiplier 3`);
    if (label !== `T${segment}`) errs.push(`${path}: expected label T${segment}, got ${label}`);
  }
  return errs;
}

/** Validates a raw DartInput object (including pre-trim forbidden field detection for M15). */
export function validateDart(raw, { seatInput = null, path = '$' } = {}) {
  /** @type {string[]} */
  const errors = [];
  /** @type {string[]} */
  const forbiddenFields = [];
  if (!isPlain(raw)) return { errors: [`${path}: dart must be an object`], forbiddenFields };
  // M15: check raw dart BEFORE hub-side trimming
  for (const k of Object.keys(raw)) {
    if (FORBIDDEN_DART_FIELDS.has(k)) forbiddenFields.push(`${path}.${k}`);
  }
  // Build kept dart (section 3: keep only known Dart members, drop optional nulls, keep required nulls as errors;
  // also trim nested score, corrected_from, position, polar to their known members before measuring DART_BYTES)
  /** @type {Record<string, unknown>} */
  const kept = {};
  for (const member of KEPT_DART_MEMBERS) {
    if (!Object.hasOwn(raw, member)) continue;
    const v = raw[member];
    if (v === undefined) continue;
    if (v === null && !REQUIRED_DART_FIELDS.has(member)) continue;
    const nested = KEPT_NESTED_DART_MEMBERS[member];
    if (nested && isPlain(v)) {
      /** @type {Record<string, unknown>} */
      const trimmed = {};
      for (const nk of nested) {
        if (Object.hasOwn(v, nk) && v[nk] !== undefined) trimmed[nk] = v[nk];
      }
      kept[member] = trimmed;
    } else {
      kept[member] = v;
    }
  }
  // Section 3 dart size limit applies after dropping unkept members and nulls
  const bytes = Buffer.byteLength(JSON.stringify(kept), 'utf8');
  if (bytes > DART_BYTES) errors.push(`${path}: dart exceeds ${DART_BYTES} bytes (${bytes} B)`);
  errors.push(...validateSchema(kept, MATCH_DEFS.Dart, { path, scope: 'match' }));
  if (typeof kept.id === 'string' && SYNTHETIC_DART_ID_RE.test(kept.id)) {
    errors.push(`${path}.id: reserved synthetic dart id "${kept.id}"`);
  }
  // Check strict scorer-schema types on kept fields (state, source, miss_kind, etc.)
  const allowedStates = getScorerDefs().dart?.properties?.state?.enum ?? [];
  if (typeof kept.state === 'string' && !allowedStates.includes(kept.state)) {
    errors.push(`${path}.state: invalid state "${kept.state}"`);
  }
  if (kept.score !== undefined) errors.push(...validateDartScore(kept.score, `${path}.score`));
  if (seatInput === 'manual' && kept.source === 'auto') {
    errors.push(`${path}.source: "auto" is forbidden on a manual seat`);
  }
  if (kept.source === 'corrected') {
    if (!isPlain(kept.corrected_from)) errors.push(`${path}.corrected_from: required when source is "corrected"`);
    else errors.push(...validateDartScore(kept.corrected_from, `${path}.corrected_from`));
  } else if (kept.corrected_from !== undefined) {
    errors.push(`${path}.corrected_from: only allowed when source is "corrected"`);
  }
  return { errors, forbiddenFields };
}

/** Validates a list of DartInput objects (max 9, unique IDs, strict dart validation). */
export function validateDartList(list, { seatInput = null, path = '$.darts' } = {}) {
  /** @type {string[]} */
  const errors = [];
  /** @type {string[]} */
  const forbiddenFields = [];
  if (!Array.isArray(list)) return { errors: [`${path}: must be an array`], forbiddenFields };
  if (list.length > MAX_DARTS_PER_VISIT) {
    errors.push(`${path}: at most ${MAX_DARTS_PER_VISIT} darts allowed (got ${list.length})`);
  }
  const ids = new Set();
  for (let i = 0; i < list.length; i += 1) {
    const d = list[i];
    const r = validateDart(d, { seatInput, path: `${path}[${i}]` });
    errors.push(...r.errors);
    forbiddenFields.push(...r.forbiddenFields);
    if (isPlain(d) && typeof d.id === 'string') {
      if (ids.has(d.id)) errors.push(`${path}[${i}].id: duplicate dart id "${d.id}" in visit`);
      ids.add(d.id);
    }
  }
  return { errors, forbiddenFields };
}

/** Validates QuickTotalInput against QuickTotal schema + quick-total.mjs entry rules. */
export function validateQuickTotal(raw, { path = '$' } = {}) {
  if (!isPlain(raw)) return [`${path}: expected type object`];
  const cleaned = stripNullOptionals(raw, MATCH_DEFS.QuickTotal);
  const errs = validateSchema(cleaned, MATCH_DEFS.QuickTotal, { path, scope: 'match' });
  if (errs.length > 0) return errs;
  const problem = checkQuickTotalEntry(/** @type {any} */ (cleaned));
  if (problem) errs.push(`${path}${problem.path}: ${problem.message}`);
  return errs;
}

/** Validates partial RulesInput against per-game closed schema (rejects unknown/module-internal keys). */
export function validateRules(raw, game = undefined, { path = '$.rules' } = {}) {
  if (!isPlain(raw)) return [`${path}: rules must be an object`];
  const g = game ?? raw.game;
  const defName = g === 'x01' ? 'RulesX01Input' : g === 'cricket' ? 'RulesCricketInput' : null;
  if (!defName || !MATCH_DEFS[defName]) return [`${path}: unsupported game "${String(g)}"`];
  const schema = MATCH_DEFS[defName];
  const cleaned = stripNullOptionals(raw, schema);
  if (isPlain(cleaned.format)) cleaned.format = stripNullOptionals(cleaned.format, schema.properties?.format);
  const errs = validateSchema(cleaned, schema, { path, scope: 'match' });
  if (isPlain(cleaned.format)) {
    const legs = cleaned.format.legs_to_win ?? 1;
    const sets = cleaned.format.sets_to_win ?? 1;
    if (typeof legs === 'number' && typeof sets === 'number'
      && Number.isInteger(legs) && Number.isInteger(sets)
      && (2 * legs - 1) * (2 * sets - 1) > MAX_FORMAT_LEGS) {
      errs.push(`${path}.format: maximum legs exceeds ${MAX_FORMAT_LEGS}`);
    }
  }
  return errs;
}

/** @param {string} pathname */
export function isReservedV01Path(pathname) {
  return RESERVED_V01_RE.test(pathname);
}

/** Matches a method + pathname against public Match API v0.2 calls. */
export function matchPublicCall(method, pathname) {
  const m = method.toUpperCase();
  const clean = pathname.length > 1 ? pathname.replace(/\/$/, '') : pathname;
  for (const entry of PUBLIC_CALLS) {
    if (entry.call.method !== m) continue;
    const hit = entry.re.exec(clean);
    if (!hit) continue;
    /** @type {Record<string, string>} */
    const params = {};
    try {
      entry.paramNames.forEach((name, idx) => { params[name] = decodeURIComponent(hit[idx + 1]); });
    } catch {
      return { call: entry.call, params: null, decodeError: `malformed percent-encoding in path: ${pathname}` };
    }
    return { call: entry.call, params, decodeError: null };
  }
  return null;
}

/** Returns the body byte limit for a matched public call. */
export function bodyLimitForCall(call) {
  if (!call) return DEFAULT_BODY_BYTES;
  if (call.id === 'local_games.create') return LOCAL_GAMES_BODY_BYTES;
  if (call.group === 'match') return MATCH_BODY_BYTES;
  return DEFAULT_BODY_BYTES;
}

/**
 * Full Match API request validation (M3 + M15): byte limit, reserved v0.1 check, matched schema,
 * plus strict Dart/QuickTotal/Rules validation on open-input fields.
 */
export function validateRequest({ method, pathname, query = {}, body = undefined, rawBodyBytes = 0, seatInput = null }) {
  /** @type {string[]} */
  const errors = [];
  /** @type {string[]} */
  const forbiddenFields = [];
  if (isReservedV01Path(pathname)) {
    errors.push(`reserved or removed v0.1 path: ${pathname}`);
    return { matched: null, errors, forbiddenFields };
  }
  const matched = matchPublicCall(method, pathname);
  if (!matched) {
    errors.push(`unknown or non-public Match API route: ${method.toUpperCase()} ${pathname}`);
    return { matched: null, errors, forbiddenFields };
  }
  if (matched.decodeError) {
    errors.push(matched.decodeError);
    return { matched, errors, forbiddenFields };
  }
  const maxBodyBytes = bodyLimitForCall(matched.call);
  if (rawBodyBytes > maxBodyBytes) {
    errors.push(`request body exceeds limit for ${matched.call.id} (${rawBodyBytes} > ${maxBodyBytes})`);
  }
  const id = matched.call.id;
  const base = pascal(id);
  if (MATCH_DEFS[`${base}Params`]) {
    errors.push(...validateSchema(matched.params, MATCH_DEFS[`${base}Params`], { path: '$params' }));
  }
  if (MATCH_DEFS[`${base}Query`]) {
    errors.push(...validateSchema(query, MATCH_DEFS[`${base}Query`], { path: '$query' }));
  }
  const hasRequestSchema = Boolean(MATCH_DEFS[`${base}Request`]);
  // Absent body on a route with a request schema is validated as {}
  const effectiveBody = hasRequestSchema && body === undefined ? {} : body;
  if (hasRequestSchema) {
    errors.push(...validateSchema(effectiveBody, MATCH_DEFS[`${base}Request`], { path: '$' }));
  }
  // Open-input strict checks
  if (isPlain(effectiveBody)) {
    if ((id === 'challenge.create' || id === 'seek.create') && effectiveBody.rules !== undefined) {
      errors.push(...validateRules(effectiveBody.rules, undefined, { path: '$.rules' }));
    }
    if (id === 'match.visit.darts' || id === 'match.stray') {
      const r = validateDartList(effectiveBody.darts, { seatInput, path: '$.darts' });
      errors.push(...r.errors);
      forbiddenFields.push(...r.forbiddenFields);
    }
    if (id === 'match.visit.dart' || id === 'match.visit.dart_update') {
      const r = validateDart(effectiveBody.dart, { seatInput, path: '$.dart' });
      errors.push(...r.errors);
      forbiddenFields.push(...r.forbiddenFields);
      if (id === 'match.visit.dart_update' && isPlain(effectiveBody.dart)
        && typeof effectiveBody.dart.id === 'string' && effectiveBody.dart.id !== matched.params?.dart_id) {
        errors.push(`$.dart.id: body id "${effectiveBody.dart.id}" does not match path dart_id "${matched.params?.dart_id}"`);
      }
    }
    if (id === 'match.visit.total') {
      errors.push(...validateQuickTotal(effectiveBody, { path: '$' }));
    }
    if (id === 'match.visit.amend') {
      const hasDarts = effectiveBody.darts !== undefined && effectiveBody.darts !== null;
      const hasTotal = effectiveBody.total !== undefined && effectiveBody.total !== null;
      if (hasDarts === hasTotal) {
        errors.push('$.amend: must supply exactly one of "darts" or "total"');
      }
      if (hasDarts) {
        const r = validateDartList(effectiveBody.darts, { seatInput, path: '$.darts' });
        errors.push(...r.errors);
        forbiddenFields.push(...r.forbiddenFields);
      }
      if (hasTotal) {
        errors.push(...validateQuickTotal(effectiveBody.total, { path: '$.total' }));
      }
    }
  }
  return { matched, errors, forbiddenFields };
}
