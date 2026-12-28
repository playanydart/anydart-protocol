// A standard steel-tip board in protocol v2 terms (spec/scorer-protocol-v0.md): board mm, the bull at the origin,
// x right, y up, 20 at the top.

export const ORDER = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5];
export const G = { inner_bull: 6.35, outer_bull: 15.9, triple_inner: 99, triple_outer: 107, double_inner: 162,
  double_outer: 170, board_radius: 225.5 };
export const SOFT_15_5_BOARD = { type: 'soft_tip_15_5', radius_mm: 196.85, board_radius_mm: 245 };

const label = (seg, mult) => `${['S', 'D', 'T'][mult - 1]}${seg}`;

/** A v2 score {segment, ring, multiplier, total, label}: bulls are segment 25 (the inner bull 25 x 2). */
export function score(segment, ring) {
  if (ring === 'inner_bull') return { segment: 25, ring, multiplier: 2, total: 50, label: 'BULL' };
  if (ring === 'outer_bull') return { segment: 25, ring, multiplier: 1, total: 25, label: '25' };
  if (ring === 'miss' || !ORDER.includes(segment)) {
    return { segment: ORDER.includes(segment) ? segment : 0, ring: 'miss', multiplier: 0, total: 0,
      label: ORDER.includes(segment) ? `M${segment}` : 'MISS' };
  }
  const mult = ring === 'triple' ? 3 : ring === 'double' ? 2 : 1;
  return { segment, ring, multiplier: mult, total: segment * mult, label: label(segment, mult) };
}

/** The wedge a board point is in (20 centred at the top, numbers clockwise). */
export function segmentAt(x, y) {
  const cw = (((90 - (Math.atan2(y, x) * 180) / Math.PI) % 360) + 360) % 360;
  return ORDER[Math.floor((cw + 9) / 18) % 20];
}

/** The score of a dart at board point (x, y) mm. */
export function scoreAt(x, y) {
  const r = Math.hypot(x, y);
  if (r <= G.inner_bull) return score(25, 'inner_bull');
  if (r <= G.outer_bull) return score(25, 'outer_bull');
  const seg = segmentAt(x, y);
  if (r > G.double_outer) return score(seg, 'miss');
  if (r >= G.triple_inner && r <= G.triple_outer) return score(seg, 'triple');
  if (r >= G.double_inner) return score(seg, 'double');
  return score(seg, r < G.triple_inner ? 'inner_single' : 'outer_single');
}

/** Where to draw a dart entered by score only: the middle of its bed. */
export function representativePoint({ segment, ring }) {
  if (ring === 'inner_bull') return [0, 0];
  if (ring === 'outer_bull') return [G.outer_bull * 0.6, 0];
  const a = ((90 - ORDER.indexOf(segment) * 18) * Math.PI) / 180;
  const r = ring === 'triple' ? (G.triple_inner + G.triple_outer) / 2
    : ring === 'double' ? (G.double_inner + G.double_outer) / 2
    : ring === 'outer_single' ? (G.triple_outer + G.double_inner) / 2
    : (G.outer_bull + G.triple_inner) / 2;
  return [r * Math.cos(a), r * Math.sin(a)];
}
