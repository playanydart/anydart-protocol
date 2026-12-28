// SPDX-License-Identifier: Apache-2.0
// The X01 quick total: the one deterministic decomposition of a visit's total into darts,
// as Match API section 11 defines it, with the test vectors. The hub uses the same decomposition. This file
// imports nothing: the X01 game module is an argument.

/**
 * @typedef {{ segment: number, ring: string, multiplier: number, total: number, label: string }} Score
 * @typedef {{ points: number, darts_used: number, checkout: boolean, bust: boolean,
 *             darts_at_double?: number | null }} QuickTotalEntry
 * @typedef {{ label: string, score: Score,
 *             dart: { hit: boolean, score: { base: number, multiplier: number, total: number, label: string, ring: string } } }} Candidate
 * @typedef {{ name: string, options: { startScore: number, inMode: string, outMode: string },
 *             left: number | null, opened: boolean | null, bull: 'split' | 'fat', entry: QuickTotalEntry,
 *             expect: string[] | { impossible: number[] } }} QuickTotalVector
 * @typedef {{ createState: (players: { id: string, name: string }[], options: object) => any,
 *             onDartThrown: (state: any, dart: any) => { state: any, accepted: boolean, events: { type: string }[] } }} X01Module
 */

/** @param {number} n @param {'triple' | 'single' | 'double'} ring @param {number} multiplier @param {string} label @returns {Candidate} */
function ringCandidate(n, ring, multiplier, label) {
  const total = n * multiplier;
  return {
    label,
    score: { segment: n, ring, multiplier, total, label },
    dart: { hit: true, score: { base: n, multiplier, total, label, ring } },
  };
}

/** The candidate darts in their fixed order. @param {'split' | 'fat'} bull @returns {Candidate[]} */
export function quickTotalCandidates(bull) {
  /** @type {Candidate[]} */
  const out = [];
  for (let n = 20; n >= 1; n -= 1) {
    out.push(ringCandidate(n, 'triple', 3, `T${n}`), ringCandidate(n, 'single', 1, `S${n}`), ringCandidate(n, 'double', 2, `D${n}`));
  }
  if (bull !== 'fat') {
    out.push({
      label: '25',
      score: { segment: 25, ring: 'outer_bull', multiplier: 1, total: 25, label: '25' },
      dart: { hit: true, score: { base: 25, multiplier: 1, total: 25, label: '25', ring: 'outer_bull' } },
    });
  }
  out.push({
    label: 'BULL',
    score: { segment: 25, ring: 'inner_bull', multiplier: 2, total: 50, label: 'BULL' },
    dart: { hit: true, score: { base: 50, multiplier: 1, total: 50, label: 'BULL', ring: 'inner_bull' } },
  }, {
    label: 'MISS',
    score: { segment: 0, ring: 'miss', multiplier: 0, total: 0, label: 'MISS' },
    dart: { hit: false, score: { base: 0, multiplier: 0, total: 0, label: 'MISS', ring: 'miss' } },
  });
  return out;
}

/** X01's own test for a checkout attempt. @param {number} left @param {'single' | 'double' | 'master'} outMode @returns {boolean} */
export function oneDartFinish(left, outMode) {
  if (outMode === 'single') return false;
  return left === 50 || (left % 2 === 0 && left > 0 && left <= 40) ||
    (outMode === 'master' && left % 3 === 0 && left > 0 && left <= 60);
}

/**
 * The rules between the members of an entry.
 * @param {QuickTotalEntry} entry
 * @returns {{ path: string, message: string } | null} null when the entry is acceptable
 */
export function checkQuickTotalEntry(entry) {
  if (entry.checkout === true && entry.bust === true) {
    return { path: '/bust', message: 'A visit cannot be both a bust and a checkout.' };
  }
  if (entry.checkout !== true && entry.bust !== true && entry.darts_used !== 3) {
    return { path: '/darts_used', message: 'A visit that is neither a bust nor a checkout has 3 darts.' };
  }
  return null;
}

/** @param {Candidate[]} seq @returns {boolean} three BULL, three 25 or three equal trebles */
function threeOfAFeat(seq) {
  if (seq.length !== 3) return false;
  const [a, b, c] = seq;
  if (a.label !== b.label || b.label !== c.label) return false;
  return a.label === 'BULL' || a.label === '25' || a.score.ring === 'triple';
}

/**
 * @param {X01Module} x01
 * @param {object} state  the X01 module state at the start of the visit; the seat that is up is the thrower
 * @param {QuickTotalEntry} entry  one that passed checkQuickTotalEntry
 * @param {{ bull: 'split' | 'fat' }} opts
 * @returns {{ ok: true, darts: Score[], darts_at_double: number }
 *         | { ok: false, darts_at_double_allowed: number[] }}
 */
export function decomposeQuickTotal(x01, state, entry, opts) {
  const st0 = /** @type {any} */ (state);
  const candidates = quickTotalCandidates(opts.bull);
  const pid = st0.players[st0.currentPlayerIndex].id;
  /** @param {any} st @returns {number} */
  const left = (st) => st.scores[pid];
  /** @param {any} st @returns {'single' | 'double' | 'master'} */
  const out = (st) => st.rules[pid].outMode;
  const start = left(st0);
  const n = entry.darts_used;
  const kind = entry.bust ? 'bust' : entry.checkout ? 'checkout' : 'plain';
  const featAllowed = !entry.bust && entry.points === 180;

  /**
   * @param {number | null} wantDad
   * @param {boolean} collect
   * @returns {{ found: { darts: Candidate[], dad: number } | null, seen: Set<number> }}
   */
  function search(wantDad, collect) {
    /** @type {{ darts: Candidate[], dad: number } | null} */
    let found = null;
    /** @type {Set<number>} */
    const seen = new Set();

    /** @param {any} st @param {number} k @param {Candidate[]} seq @param {number} dad @returns {boolean} */
    function node(st, k, seq, dad) {
      const r = n - k - 1;
      const dadNow = dad + (st.opened[pid] && oneDartFinish(left(st), out(st)) ? 1 : 0);
      if (wantDad !== null && (dadNow > wantDad || dadNow + r < wantDad)) return false;
      const need = entry.points - (start - left(st));
      if (kind === 'plain' && (need < 0 || need > 60 * (r + 1))) return false;
      if (kind === 'checkout' && left(st) > 60 * (r + 1)) return false;
      if (kind === 'bust' && left(st) - 60 * (r + 1) > 1) return false;
      for (const c of candidates) {
        if (r === 0) {
          if (kind === 'plain' && need > 0 && c.score.total !== need) continue;
          if (kind === 'checkout' && c.score.total !== left(st)) continue;
        }
        const res = x01.onDartThrown(st, c.dart);
        if (res.accepted === false) continue;
        const bust = res.events.some((e) => e.type === 'bust');
        const co = res.events.some((e) => e.type === 'checkout');
        if (r > 0) {
          if (bust || co) continue;
          if (node(res.state, k + 1, [...seq, c], dadNow)) return true;
          continue;
        }
        const passes = kind === 'bust' ? bust
          : kind === 'checkout' ? co
            : !bust && !co && start - left(res.state) === entry.points;
        if (!passes) continue;
        const darts = [...seq, c];
        if (!featAllowed && threeOfAFeat(darts)) continue;
        if (!collect) {
          found = { darts, dad: dadNow };
          return true;
        }
        seen.add(dadNow);
        return seen.size === 4;
      }
      return false;
    }

    if (!(kind === 'checkout' && entry.points !== start)) node(st0, 0, [], 0);
    return { found, seen };
  }

  const want = entry.darts_at_double ?? null;
  const { found } = search(want, false);
  if (found !== null) {
    return { ok: true, darts: found.darts.map((c) => ({ ...c.score })), darts_at_double: found.dad };
  }
  const { seen } = search(null, true);
  return { ok: false, darts_at_double_allowed: [...seen].sort((a, b) => a - b) };
}

/** @param {string} name @param {number} startScore @param {'single' | 'double'} inMode @param {'single' | 'double' | 'master'} outMode @param {number | null} left @param {'split' | 'fat'} bull @param {QuickTotalEntry} entry @param {QuickTotalVector['expect']} expect @returns {QuickTotalVector} */
function vec(name, startScore, inMode, outMode, left, bull, entry, expect) {
  return Object.freeze({
    name,
    options: Object.freeze({ startScore, inMode, outMode }),
    left,
    opened: null,
    bull,
    entry: Object.freeze(entry),
    expect: Object.freeze(Array.isArray(expect) ? [...expect] : { impossible: Object.freeze([...expect.impossible]) }),
  });
}
/** @param {number} points @param {number} dartsUsed @param {Partial<QuickTotalEntry>} [more] @returns {QuickTotalEntry} */
const plain = (points, dartsUsed, more = {}) => ({ points, darts_used: dartsUsed, checkout: false, bust: false, ...more });
/** @param {number} points @param {number} dartsUsed @param {Partial<QuickTotalEntry>} [more] @returns {QuickTotalEntry} */
const co = (points, dartsUsed, more = {}) => ({ points, darts_used: dartsUsed, checkout: true, bust: false, ...more });
/** @param {number} dartsUsed @returns {QuickTotalEntry} */
const bust = (dartsUsed) => ({ points: 0, darts_used: dartsUsed, checkout: false, bust: true });
/** @param {string} labels @returns {string[]} */
const L = (labels) => labels.split(' ');
/** @param {number[]} allowed */
const none = (...allowed) => ({ impossible: allowed });

/** @type {readonly QuickTotalVector[]} */
export const QUICK_TOTAL_VECTORS = Object.freeze([
  vec('worked-180', 501, 'single', 'double', null, 'split', plain(180, 3), L('T20 T20 T20')),
  vec('worked-100', 501, 'single', 'double', null, 'split', plain(100, 3), L('T20 S20 S20')),
  vec('worked-60', 501, 'single', 'double', null, 'split', plain(60, 3), L('T20 MISS MISS')),
  vec('zero', 501, 'single', 'double', null, 'split', plain(0, 3), L('MISS MISS MISS')),
  ...[163, 166, 169, 172, 173, 175, 176, 178, 179].map((p) => vec(`no-${p}`, 501, 'single', 'double', null, 'split', plain(p, 3), none())),
  vec('double-in-1', 501, 'double', 'double', null, 'split', plain(1, 3), none()),
  vec('double-in-60', 501, 'double', 'double', null, 'split', plain(60, 3), L('T20 D20 S20')),
  vec('double-in-0', 501, 'double', 'double', null, 'split', plain(0, 3), L('T20 T20 S20')),
  vec('checkout-170-in-2', 501, 'single', 'double', 170, 'split', co(170, 2), none()),
  vec('checkout-170-in-3', 501, 'single', 'double', 170, 'split', co(170, 3), L('T20 T20 BULL')),
  vec('checkout-159', 501, 'single', 'double', 159, 'split', co(159, 3), none()),
  vec('checkout-141', 501, 'single', 'double', 141, 'split', co(141, 3), L('T20 T19 D12')),
  vec('checkout-40-in-1', 501, 'single', 'double', 40, 'split', co(40, 1), L('D20')),
  vec('checkout-40-in-3', 501, 'single', 'double', 40, 'split', co(40, 3, { darts_at_double: 3 }), L('S20 S18 D1')),
  vec('checkout-wrong-points', 501, 'single', 'double', 40, 'split', co(36, 1), none()),
  vec('checkout-master-57', 501, 'single', 'master', 57, 'split', co(57, 1), L('T19')),
  vec('checkout-single-20', 501, 'single', 'single', 20, 'split', co(20, 1), L('S20')),
  vec('single-out-no-doubles', 501, 'single', 'single', 20, 'split', co(20, 1, { darts_at_double: 1 }), none(0)),
  vec('checkout-25-split', 501, 'single', 'single', 25, 'split', co(25, 1), L('25')),
  vec('checkout-25-fat', 501, 'single', 'single', 25, 'fat', co(25, 1), none()),
  vec('bust-40-in-1', 501, 'single', 'double', 40, 'split', bust(1), L('T20')),
  vec('bust-40-in-3', 501, 'single', 'double', 40, 'split', bust(3), L('S20 S18 T20')),
  vec('bust-170-in-3', 501, 'single', 'double', 170, 'split', bust(3), L('T20 T20 T19')),
  vec('bust-2-in-2', 501, 'single', 'double', 2, 'split', bust(2), L('MISS T20')),
  vec('bust-501', 501, 'single', 'double', null, 'split', bust(3), none()),
  vec('flow9-81', 101, 'single', 'double', null, 'split', plain(81, 3, { darts_at_double: 0 }), L('T20 S20 S1')),
  vec('flow9-60', 101, 'single', 'double', null, 'split', plain(60, 3), L('T20 MISS MISS')),
  vec('flow9-100', 101, 'single', 'double', null, 'split', plain(100, 3), none()),
  vec('36-from-40-dad-0', 501, 'single', 'double', 40, 'split', plain(36, 3, { darts_at_double: 0 }), none(1, 2, 3)),
  vec('36-from-40-dad-1', 501, 'single', 'double', 40, 'split', plain(36, 3, { darts_at_double: 1 }), L('S19 S16 S1')),
  vec('36-from-40-dad-2', 501, 'single', 'double', 40, 'split', plain(36, 3, { darts_at_double: 2 }), L('S20 S15 S1')),
  vec('36-from-40-dad-3', 501, 'single', 'double', 40, 'split', plain(36, 3, { darts_at_double: 3 }), L('S20 S16 MISS')),
  vec('36-from-40', 501, 'single', 'double', 40, 'split', plain(36, 3), L('S20 S16 MISS')),
  vec('0-from-32-dad-3', 501, 'single', 'double', 32, 'split', plain(0, 3, { darts_at_double: 3 }), L('MISS MISS MISS')),
  vec('0-from-32-dad-0', 501, 'single', 'double', 32, 'split', plain(0, 3, { darts_at_double: 0 }), none(3)),
  vec('41-from-81-dad-1', 501, 'single', 'double', 81, 'split', plain(41, 3, { darts_at_double: 1 }), L('S20 S11 S10')),
  vec('fat-25', 501, 'single', 'double', null, 'fat', plain(25, 3), L('S20 S5 MISS')),
  vec('fat-75', 501, 'single', 'double', null, 'fat', plain(75, 3), L('T20 S15 MISS')),
  vec('171', 501, 'single', 'double', null, 'split', plain(171, 3), L('T20 T20 T17')),
  vec('150', 501, 'single', 'double', null, 'split', plain(150, 3), L('T20 T20 D15')),
]);

/**
 * The X01 module state a vector starts from.
 * @param {X01Module} x01 @param {QuickTotalVector} vector @returns {object}
 */
export function quickTotalVectorState(x01, vector) {
  const fresh = x01.createState([{ id: 'p1', name: 'p1' }, { id: 'p2', name: 'p2' }], { ...vector.options });
  if (vector.left === null && vector.opened === null) return fresh;
  const s = structuredClone(fresh);
  s.scores.p1 = vector.left ?? s.scores.p1;
  s.opened.p1 = vector.opened ?? s.opened.p1;
  s.turn = { score: s.scores.p1, scored: 0, opened: s.opened.p1 };
  return s;
}

/** @param {{ ok: true, darts: Score[] } | { ok: false, darts_at_double_allowed: number[] }} result @returns {string} */
const describe = (result) => (result.ok ? result.darts.map((d) => d.label).join(' ')
  : `impossible [${result.darts_at_double_allowed.join(', ')}]`);

/** Runs every vector. @param {X01Module} x01 @returns {{ passed: number, failures: string[] }} */
export function runQuickTotalVectors(x01) {
  let passed = 0;
  /** @type {string[]} */
  const failures = [];
  for (const vector of QUICK_TOTAL_VECTORS) {
    const expected = Array.isArray(vector.expect) ? vector.expect.join(' ')
      : `impossible [${vector.expect.impossible.join(', ')}]`;
    let got;
    try {
      got = describe(decomposeQuickTotal(x01, quickTotalVectorState(x01, vector), vector.entry, { bull: vector.bull }));
    } catch (err) {
      got = `an exception: ${err instanceof Error ? err.message : String(err)}`;
    }
    if (got === expected) passed += 1;
    else failures.push(`${vector.name}: expected ${expected}, got ${got}`);
  }
  return { passed, failures };
}
