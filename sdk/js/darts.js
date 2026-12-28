// SPDX-License-Identifier: Apache-2.0
// @ts-check
// The dart helpers: strip a dart to the kept members before sending, and mint and check dart
// ids.

/** The members of a dart the hub keeps, in the order the stripped copy has them. */
export const KEPT_DART_MEMBERS = ['id', 'cycle_id', 'n', 'rev', 'ts', 'state', 'score', 'position', 'polar',
  'confidence', 'agreement', 'miss_kind', 'placed', 'source', 'corrected_from'];

const DART_ID = /^[A-Za-z0-9._:-]{1,64}$/;
/** The hub's synthetic id form, which the hub refuses from a client. */
const SYNTHETIC_ID = /^\d+\.q\d+\.\d+$/;
/** The bytes that `mapScorerId` writes as themselves: A-Z a-z 0-9 . - */
const PLAIN_BYTE = /^[A-Za-z0-9.-]$/;

/**
 * A copy with only the kept members that are not null or undefined (drops `x`, `evidence`, `analytics`,
 * `views` and every unknown member). Nested objects are not copied or filtered.
 * @param {object} dart @returns {object}
 */
export function stripDart(dart) {
  const source = /** @type {Record<string, unknown>} */ (dart);
  /** @type {Record<string, unknown>} */
  const kept = {};
  for (const member of KEPT_DART_MEMBERS) {
    const value = Object.hasOwn(source, member) ? source[member] : undefined;
    if (value !== null && value !== undefined) kept[member] = value;
  }
  return kept;
}

/** 1 to 64 characters of A-Z a-z 0-9 . _ : -  @param {unknown} id @returns {boolean} */
export function isDartId(id) {
  return typeof id === 'string' && DART_ID.test(id);
}

/** @param {string} name @param {unknown} value */
function positiveInteger(name, value) {
  if (!Number.isInteger(value) || /** @type {number} */ (value) < 1) {
    throw new TypeError(`${name} must be a positive integer, got ${String(value)}`);
  }
}

/** `<visit_no>.<k>`  @param {number} visitNo @param {number} k @returns {string} */
export function visitDartId(visitNo, k) {
  positiveInteger('visitNo', visitNo);
  positiveInteger('k', k);
  return `${visitNo}.${k}`;
}

/** `s<visit_no>.<k>`  @param {number} visitNo @param {number} k @returns {string} */
export function strayDartId(visitNo, k) {
  positiveInteger('visitNo', visitNo);
  positiveInteger('k', k);
  return `s${visitNo}.${k}`;
}

/**
 * 1 + the highest k among ids of the form `<visitNo>.<k>`; 1 when there is none.
 * @param {number} visitNo @param {string[]} ids @returns {number}
 */
export function nextK(visitNo, ids) {
  const prefix = `${visitNo}.`;
  let highest = 0;
  for (const id of ids) {
    if (typeof id !== 'string' || !id.startsWith(prefix)) continue;
    const rest = id.slice(prefix.length);
    if (!/^\d+$/.test(rest)) continue;
    highest = Math.max(highest, Number(rest));
  }
  return highest + 1;
}

/** FNV-1a, 32 bits, as 8 lower-case hex digits. @param {Uint8Array} bytes @returns {string} */
function fnv1a32(bytes) {
  let hash = 0x811c9dc5;
  for (const byte of bytes) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * A scorer's own dart id as a Match API dart id, one to one. An id that is already a valid
 * dart id, does not start with `x:` and is not of the hub's synthetic form is kept; any other is escaped
 * under `x:`, and an escape longer than 64 characters is cut and given a hash.
 * @param {string} id @returns {string}
 */
export function mapScorerId(id) {
  if (DART_ID.test(id) && !id.startsWith('x:') && !SYNTHETIC_ID.test(id)) return id;
  const bytes = new TextEncoder().encode(id);
  let enc = '';
  for (const byte of bytes) {
    const ch = String.fromCharCode(byte);
    enc += PLAIN_BYTE.test(ch) ? ch : '_' + byte.toString(16).padStart(2, '0');
  }
  if (2 + enc.length <= 64) return 'x:' + enc;
  return 'x:' + enc.slice(0, 46) + ':' + fnv1a32(bytes);
}
