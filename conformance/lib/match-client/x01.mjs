// SPDX-License-Identifier: Apache-2.0
// Minimal self-contained X01 scoring engine for the Match API client conformance mock hub.
// Implements the X01Module interface expected by conformance/lib/quick-total.mjs so quick-total
// decomposition shares the exact same algorithm as the specification.

/**
 * @typedef {{ id: string, name?: string }} PlayerDef
 * @typedef {{ startScore?: number, inMode?: 'single' | 'double' | 'master', outMode?: 'single' | 'double' | 'master', bull?: 'split' | 'fat' }} X01Options
 * @typedef {{ base?: number, segment?: number, multiplier: number, total: number, label: string, ring: string }} DartScoreLike
 */

/** @param {string} ring @param {number} mult @param {'single' | 'double' | 'master'} mode */
function matchesGate(ring, mult, mode) {
  if (mode === 'single') return true;
  if (mode === 'double') return ring === 'double' || ring === 'inner_bull' || mult === 2;
  return ring === 'double' || ring === 'triple' || ring === 'inner_bull' || mult === 2 || mult === 3;
}

/**
 * Creates a fresh X01 leg state compatible with quick-total.mjs.
 * @param {PlayerDef[]} players
 * @param {X01Options} [options]
 */
export function createState(players, options = {}) {
  const startScore = options.startScore ?? 501;
  const inMode = options.inMode ?? 'single';
  const outMode = options.outMode ?? 'double';
  const bull = options.bull ?? 'split';
  /** @type {Record<string, number>} */
  const scores = {};
  /** @type {Record<string, boolean>} */
  const opened = {};
  /** @type {Record<string, { startScore: number, inMode: 'single' | 'double' | 'master', outMode: 'single' | 'double' | 'master', bull: 'split' | 'fat' }>} */
  const rules = {};
  /** @type {Record<string, number>} */
  const legDarts = {};
  /** @type {Record<string, number>} */
  const legPoints = {};
  for (const p of players) {
    scores[p.id] = startScore;
    opened[p.id] = inMode === 'single';
    rules[p.id] = { startScore, inMode, outMode, bull };
    legDarts[p.id] = 0;
    legPoints[p.id] = 0;
  }
  return {
    players: players.map((p) => ({ id: p.id, name: p.name ?? p.id })),
    currentPlayerIndex: 0,
    scores,
    opened,
    rules,
    legDarts,
    legPoints,
    turnStartScore: startScore,
    turnStartOpened: inMode === 'single',
    winner: /** @type {string | null} */ (null),
  };
}

/** @param {ReturnType<typeof createState>} st */
export function cloneState(st) {
  return {
    players: st.players.map((p) => ({ ...p })),
    currentPlayerIndex: st.currentPlayerIndex,
    scores: { ...st.scores },
    opened: { ...st.opened },
    rules: Object.fromEntries(Object.entries(st.rules).map(([k, v]) => [k, { ...v }])),
    legDarts: { ...st.legDarts },
    legPoints: { ...st.legPoints },
    turnStartScore: st.turnStartScore,
    turnStartOpened: st.turnStartOpened,
    winner: st.winner,
  };
}

/**
 * Applies a single dart in the shape expected by quick-total.mjs (`{ hit, score }`).
 * @param {ReturnType<typeof createState>} state
 * @param {{ hit?: boolean, score: DartScoreLike }} dart
 */
export function onDartThrown(state, dart) {
  if (state.winner) return { state, accepted: false, events: [] };
  const st = cloneState(state);
  const pid = st.players[st.currentPlayerIndex].id;
  const r = st.rules[pid];
  const sc = dart.score;
  const hit = dart.hit !== undefined ? dart.hit : (sc.ring !== 'miss' && sc.total > 0);
  const pts = hit ? sc.total : 0;
  /** @type {{ type: string }[]} */
  const events = [];

  if (!st.opened[pid]) {
    if (hit && pts > 0 && matchesGate(sc.ring, sc.multiplier, r.inMode)) {
      st.opened[pid] = true;
    } else {
      st.legDarts[pid] += 1;
      return { state: st, accepted: true, events };
    }
  }

  const next = st.scores[pid] - pts;
  const bust = next < 0 || (r.outMode !== 'single' && next === 1)
    || (next === 0 && !(hit && matchesGate(sc.ring, sc.multiplier, r.outMode)));

  st.legDarts[pid] += 1;
  if (bust) {
    st.scores[pid] = st.turnStartScore;
    st.opened[pid] = st.turnStartOpened;
    events.push({ type: 'bust' });
  } else {
    st.scores[pid] = next;
    st.legPoints[pid] += pts;
    if (next === 0) {
      st.winner = pid;
      events.push({ type: 'checkout' });
    }
  }
  return { state: st, accepted: true, events };
}

/**
 * Scores a whole visit (0..9 darts) for `seat` from the visit's starting leg state.
 * Stops counting after bust or checkout (at most 3 darts count in X01).
 * @param {ReturnType<typeof createState>} baseState
 * @param {string} seat
 * @param {Array<{ id: string, score: DartScoreLike }>} darts
 */
export function scoreVisit(baseState, seat, darts) {
  const st = cloneState(baseState);
  const idx = st.players.findIndex((p) => p.id === seat);
  st.currentPlayerIndex = idx >= 0 ? idx : 0;
  const startRemaining = st.scores[seat];
  const startPoints = st.legPoints[seat];
  st.turnStartScore = startRemaining;
  st.turnStartOpened = st.opened[seat];

  let cur = st;
  /** @type {boolean[]} */
  const dartCounts = [];
  /** @type {string[]} */
  const counted = [];
  /** @type {'bust' | 'checkout' | 'complete' | null} */
  let outcome = null;

  for (let i = 0; i < darts.length; i += 1) {
    const d = darts[i];
    // Match API spec §10: rejected darts keep their place but never count;
    // fell_out and missed darts consume a dart slot and score 0 points.
    if (d.state === 'rejected' || outcome !== null || counted.length >= 3) {
      dartCounts.push(false);
      continue;
    }
    const zeroState = d.state === 'fell_out' || d.state === 'missed';
    const effScore = zeroState
      ? { segment: 0, ring: 'miss', multiplier: 0, total: 0, label: 'MISS' }
      : d.score;
    const hit = !zeroState && effScore.ring !== 'miss' && effScore.total > 0;
    const res = onDartThrown(cur, { hit, score: effScore });
    cur = res.state;
    dartCounts.push(true);
    counted.push(d.id);
    if (res.events.some((e) => e.type === 'bust')) {
      cur.legPoints[seat] = startPoints;
      outcome = 'bust';
    } else if (res.events.some((e) => e.type === 'checkout')) {
      outcome = 'checkout';
    } else if (counted.length === 3) {
      outcome = 'complete';
    }
  }

  const total = outcome === 'bust' ? 0 : (startRemaining - cur.scores[seat]);
  return { state: cur, total, outcome, counted, dartCounts, bust: outcome === 'bust', checkout: outcome === 'checkout' };
}

export const x01Module = Object.freeze({ createState, onDartThrown });
