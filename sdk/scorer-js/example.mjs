// SPDX-License-Identifier: Apache-2.0
// A complete AnyDart scorer on top of scorer.mjs. Type what the board sees, one word per line:
//   T20, D16, S5, 25, BULL   a dart landed       MISS   a dart missed the board       OUT   the darts were pulled
// In your scorer, call board.dart() and board.takeout() where you detect these things.
//   node example.mjs [port] [address of a web app that may connect ...]
import { createInterface } from 'node:readline';
import { Scorer } from './scorer.mjs';

const RINGS = { S: 'single', D: 'double', T: 'triple' };
const board = new Scorer({
  port: Number(process.argv[2] ?? 8777),
  scorer: { kind: 'electronic_board', vendor: 'exp', model: 'js-example', version: '1.0.0', device_id: 'js-example-1' },
  capabilities: { positions: false, miss_detection: false },
  allowedOrigins: process.argv.slice(3),
});
await board.start();
console.log(`ready at ws://127.0.0.1:${board.port}/anydart`);

function dart(segment, ring) {
  const multiplier = { single: 1, double: 2, triple: 3, outer_bull: 1, inner_bull: 2, miss: 0 }[ring];
  const label = { outer_bull: '25', inner_bull: 'BULL', miss: 'MISS' }[ring] ?? `${ring[0].toUpperCase()}${segment}`;
  board.dart({ score: { segment, ring, multiplier, total: segment * multiplier, label } });
}

for await (const line of createInterface({ input: process.stdin })) {
  const word = line.trim().toUpperCase();
  const [, bed, number] = /^([SDT])([1-9]|1\d|20)$/.exec(word) ?? [];
  if (word === 'OUT') board.takeout();
  else if (word === 'MISS') dart(0, 'miss');
  else if (word === '25') dart(25, 'outer_bull');
  else if (word === 'BULL') dart(25, 'inner_bull');
  else if (bed) dart(Number(number), RINGS[bed]);
  else if (word) console.log(`not a dart: ${word}`);
}
await board.close();
