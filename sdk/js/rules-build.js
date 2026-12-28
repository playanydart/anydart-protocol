// SPDX-License-Identifier: Apache-2.0
// @ts-check
// `rules_build` as the hub computes it: the first 8 bytes of SHA-256 over the hub's five rules files,
// concatenated in a fixed order with nothing between them. The files are part of the source a hub serves at
// `GET /source`; a client compares the result with `rules_build` of `GET /api/v0`.

/** The five rules files by role, in the order rulesBuild takes their bytes. */
export const RULES_FILE_ROLES = Object.freeze(['x01 rules', 'cricket rules', 'stats', 'bull', 'bull-off']);

/** @param {Uint8Array | ArrayBuffer | string} file @param {number} i @returns {Uint8Array} */
function toBytes(file, i) {
  if (typeof file === 'string') return new TextEncoder().encode(file);
  if (file instanceof Uint8Array) return file;
  if (file instanceof ArrayBuffer) return new Uint8Array(file);
  throw new TypeError(`rulesBuild: file ${i} is not a string, a Uint8Array or an ArrayBuffer`);
}

/**
 * @param {(Uint8Array | ArrayBuffer | string)[]} files  the bytes of the five files, in RULES_FILE_ROLES order
 *   (a string is taken as UTF-8)
 * @returns {Promise<string>} 16 lower-case hex characters
 */
export async function rulesBuild(files) {
  if (!Array.isArray(files) || files.length !== RULES_FILE_ROLES.length) {
    throw new TypeError(`rulesBuild needs exactly ${RULES_FILE_ROLES.length} files`);
  }
  const parts = files.map(toBytes);
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error('rulesBuild needs WebCrypto');
  const all = new Uint8Array(parts.reduce((sum, p) => sum + p.byteLength, 0));
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.byteLength;
  }
  const digest = new Uint8Array(await subtle.digest('SHA-256', all));
  let hex = '';
  for (const byte of digest.subarray(0, 8)) hex += byte.toString(16).padStart(2, '0');
  return hex;
}
