// SPDX-License-Identifier: Apache-2.0
// The HOST_SCENARIO dart script as plain data, its single source: the kit (conformance/anydart-conform.mjs)
// reads it and plays each step list on its scorer by toKitStep, and other tests read it directly. Each dart
// label is a score object by the kit's parseLabel rules. A unit test checks the scores, the X01 arithmetic and
// that the kit holds no second copy of the script. Edit the script here, not in the kit.
// An `update` with a `score` means: the dart keeps its id, gets the new score, `source: 'corrected'` and
// `corrected_from` = the score it had. This file holds data only.

/**
 * @typedef {{ segment: number, ring: string, multiplier: number, total: number, label: string }} ScenarioScore
 * @typedef {{ op: 'dart', score: ScenarioScore, ref?: string, miss_kind?: 'bounce_out' }
 *         | { op: 'wait', ms: number }
 *         | { op: 'update', ref: string, score?: ScenarioScore, state?: 'rejected' }
 *         | { op: 'takeout' }
 *         | { op: 'not_ready', reason: string | null }} ScenarioOp
 * @type {{ say: string, expect?: string, steps: ScenarioOp[] }[]}
 */
export const HOST_SCENARIO = [
  {
    say: 'Start a 501 game for one player (double out), then press Enter.',
    steps: [],
  },
  {
    say: 'Visit 1: T20 T20 T20, then the darts are pulled.',
    expect: '180 scored, 321 left; the next visit starts.',
    steps: [
      { op: 'dart', score: { segment: 20, ring: 'triple', multiplier: 3, total: 60, label: 'T20' } },
      { op: 'wait', ms: 400 },
      { op: 'dart', score: { segment: 20, ring: 'triple', multiplier: 3, total: 60, label: 'T20' } },
      { op: 'wait', ms: 400 },
      { op: 'dart', score: { segment: 20, ring: 'triple', multiplier: 3, total: 60, label: 'T20' } },
      { op: 'wait', ms: 400 },
      { op: 'takeout' },
    ],
  },
  {
    say: 'Visit 2: S20 and T19; then the scorer corrects the T19 to S19 (a correction made in the scorer\'s own app).',
    expect: '39 this visit (20 + 19), not 77: the host replayed the visit (section 12).',
    steps: [
      { op: 'dart', score: { segment: 20, ring: 'outer_single', multiplier: 1, total: 20, label: 'S20' } },
      { op: 'wait', ms: 400 },
      { op: 'dart', ref: 'd', score: { segment: 19, ring: 'triple', multiplier: 3, total: 57, label: 'T19' } },
      { op: 'wait', ms: 800 },
      { op: 'update', ref: 'd', score: { segment: 19, ring: 'outer_single', multiplier: 1, total: 19, label: 'S19' } },
    ],
  },
  {
    say: 'A bounce-out (a missed dart with no position), then the darts are pulled.',
    expect: 'The bounce-out counts as the 3rd dart, scoring 0 (not a bull!): 39 for the visit, 282 left.',
    steps: [
      { op: 'dart', miss_kind: 'bounce_out', score: { segment: 0, ring: 'miss', multiplier: 0, total: 0, label: 'MISS' } },
      { op: 'wait', ms: 400 },
      { op: 'takeout' },
    ],
  },
  {
    say: 'Visit 3: T20 then a phantom S5 that the scorer rejects, then T20 and a 4th dart S1 before the pull.',
    expect: '120 (the rejected S5 doesn\'t count; the 4th dart is ignored or flagged by the host\'s rule), 162 left.',
    steps: [
      { op: 'dart', score: { segment: 20, ring: 'triple', multiplier: 3, total: 60, label: 'T20' } },
      { op: 'wait', ms: 400 },
      { op: 'dart', ref: 'p', score: { segment: 5, ring: 'outer_single', multiplier: 1, total: 5, label: 'S5' } },
      { op: 'wait', ms: 600 },
      { op: 'update', ref: 'p', state: 'rejected' },
      { op: 'wait', ms: 400 },
      { op: 'dart', score: { segment: 20, ring: 'triple', multiplier: 3, total: 60, label: 'T20' } },
      { op: 'wait', ms: 400 },
      { op: 'dart', score: { segment: 1, ring: 'outer_single', multiplier: 1, total: 1, label: 'S1' } },
      { op: 'wait', ms: 400 },
      { op: 'takeout' },
    ],
  },
  {
    say: 'The scorer gets stuck (not_ready: reset_required), then recovers.',
    expect: 'The host says the scorer needs attention (clear the board, reset it), then carries on.',
    steps: [
      { op: 'not_ready', reason: 'reset_required' },
      { op: 'wait', ms: 2500 },
      { op: 'not_ready', reason: null },
    ],
  },
];

/** What a 501 double-out host shows after the visits the script completes: remaining 321, 282, 162. */
export const HOST_SCENARIO_X01 = { start: 501, out: 'double', remaining_after_visits: [321, 282, 162] };
