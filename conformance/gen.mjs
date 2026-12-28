#!/usr/bin/env node
// Writes, from lib/rules.mjs:
//   - spec/scorer-protocol-v0.md section 18 (between the GENERATED markers): every message's required/optional
//     fields, the behaviour rules and the levels;
//   - spec/schema/anydart-scorer-v2.schema.json: JSON Schema (2020-12) for every message, for vendors' own tests.
// node gen.mjs          write both
// node gen.mjs --check  exit 1 when either is out of date (the unit tests run this)
import { readFileSync, writeFileSync } from 'node:fs';
import { BEHAVIOUR, CONDITIONS, DART, ENVELOPE, HOST_BEHAVIOUR, LEVELS, MESSAGES, QUALITIES, SCORE, SPEC_VERSION, WORDS, parseReq } from './lib/rules.mjs';

const SPEC = new URL('../spec/scorer-protocol-v0.md', import.meta.url);
const SCHEMA = new URL('../spec/schema/anydart-scorer-v2.schema.json', import.meta.url);
const BEGIN = '<!-- BEGIN GENERATED: conformance/gen.mjs from conformance/lib/rules.mjs - edit those, not this -->';
const END = '<!-- END GENERATED -->';

// ---- markdown ----------------------------------------------------------------------------------------------------

function typeText(t) {
  const nullable = t.endsWith('?');
  if (nullable) t = t.slice(0, -1);
  let s;
  if (t.endsWith('[]')) s = `array of ${typeText(t.slice(0, -2)).replace(/^an? /, '')}s`;
  else {
    const [b, a] = t.split(/:(.*)/s);
    const range = (x) => { const [lo, hi] = x.split('..'); return hi ? `${lo}-${hi}` : `≥ ${lo}`; };
    s = { string: 'string', id: 'string', bool: 'true/false', iso: 'ISO-8601 time', color: '`#RRGGBB`', object: 'object', array: 'array', position: '`{x_mm, y_mm}`', polar: '`{r_mm, theta_deg}`',
      score: 'score object', dart: 'dart object' }[b]
      ?? (b === 'int' ? (a ? `integer ${range(a)}` : 'integer') : b === 'number' ? (a ? `number ${range(a)}` : 'number')
        : b === 'const' ? `\`${a}\`` : b === 'enum' ? a.split('|').map((x) => `\`${x}\``).join(' · ') : t);
  }
  return nullable ? `${s}, or \`null\`` : s;
}

function reqText(r) {
  const p = parseReq(r);
  const w = (l) => (l === 'R' ? '**MUST**' : l === 'X' ? '**MUST NOT**' : WORDS[l]);
  if (!p.cond) return w(p.level);
  const c = CONDITIONS[p.cond].text;
  const main = `${w(p.level)} ${p.negate ? 'unless' : 'if'} ${c}`;
  return p.otherwise === 'O' ? main : `${main}; otherwise ${w(p.otherwise)}`;
}

const esc = (s) => s.replaceAll('|', '\\|');
const table = (rows) => ['| Field | Type | Present? | Notes |', '|---|---|---|---|',
  ...rows.map(([f, t, r, n]) => `| \`${f}\` | ${esc(typeText(t))} | ${reqText(r)} | ${esc(n ?? '')} |`)].join('\n');

export function markdown() {
  const out = [];
  const p = (...l) => out.push(...l);
  p('## 18. Requirements: every message, every field (normative)', '',
    `Generated from [\`conformance/lib/rules.mjs\`](../conformance/lib/rules.mjs) (spec ${SPEC_VERSION}); the test kit checks exactly these, and`,
    '[`schema/anydart-scorer-v2.schema.json`](schema/anydart-scorer-v2.schema.json) has them as JSON Schema.', '',
    '**Present?** **MUST**: always there. SHOULD: there unless there\'s a good reason. MAY: optional. **MUST NOT**: absent or',
    '`null` (or empty). "if ...": the condition decides: a capability the scorer declared in `hello`, a profile active after',
    'the handshake, or the message\'s own content. A field\'s requirement applies when its parent object is there.',
    '`null` counts as absent unless the type allows `null`. Receivers MUST ignore fields they don\'t know (section 3).', '');
  p('### 18.1 Envelope (every message)', '', table(ENVELOPE), '');
  p('### 18.2 Scorer → host', '');
  for (const [type, m] of Object.entries(MESSAGES).filter(([, x]) => x.from === 'scorer')) {
    const needsText = !m.needs ? '' : m.needs.startsWith('profile:') ? ` Only with profile \`${m.needs.slice(8)}\` active.` : ` Only with capability \`${m.needs}\`.`;
    p(`#### \`${type}\``, '', `${m.when}${needsText} (Section ${m.section}.)`, '');
    if (m.dart) p('`data`: a dart object (18.4).', '');
    else if (m.fields.length) p(table(m.fields), '');
  }
  p('### 18.3 Host → scorer', '', '| Command | Reply | Needs | When |', '|---|---|---|---|',
    ...Object.entries(MESSAGES).filter(([, x]) => x.from === 'host').map(([t, m]) =>
      `| \`${t}\` | \`${m.reply}\` or \`error\` | ${m.needs ? (m.needs.startsWith('profile:') ? `profile \`${m.needs.slice(8)}\`` : `capability \`${m.needs}\``) : 'every scorer'} | ${esc(m.when)} |`),
    '', 'A scorer without the capability answers `error` `not_supported`; a command it doesn\'t know, `error` `unknown_command`.', '');
  for (const [type, m] of Object.entries(MESSAGES).filter(([, x]) => x.from === 'host' && x.fields.length)) p(`#### \`${type}\``, '', table(m.fields), '');
  p('### 18.4 The dart object', '', table(DART), '', '#### `score`', '', table(SCORE), '');
  p('### 18.5 Behaviour', '', '"Kit": how the test kit checks it: every session (auto), a scripted step (step), real darts (`--throw`), or',
    'not from outside (declare it).', '', '| Rule | Level | What | Section | Kit |', '|---|---|---|---|---|',
    ...BEHAVIOUR.map((b) => `| ${b.id} | ${b.level} | ${esc(b.text)} | ${b.section} | ${b.kit === 'none' ? 'declare' : b.kit === 'throw' ? '`--throw`' : b.kit} |`), '',
    'A host (the kit\'s host mode checks these, and every command against its table in 18.3):', '',
    '| Rule | Level | What | Section |', '|---|---|---|---|',
    ...HOST_BEHAVIOUR.map((b) => `| ${b.id} | ${b.level} | ${esc(b.text)} | ${b.section} |`), '');
  p('### 18.6 Compatibility levels', '', 'Each level includes the ones below it. Every level: no MUST rule failing in the test kit',
    '(section 13).', '', '| Level | Name | What it means | Needs |', '|---|---|---|---|',
    ...LEVELS.map((L) => `| ${L.n} | AnyDart ${L.name} | ${esc(L.text)} | ${[`capabilities ${L.needs.map((c) => `\`${c}\``).join(', ')}`,
      L.cameraNeeds ? `camera scorers also ${L.cameraNeeds.map((c) => `\`${c}\``).join(', ')}` : null,
      L.profiles.length ? `profiles ${L.profiles.map((c) => `\`${c}\``).join(', ')}` : null, L.remote ? 'the remote binding' : null, 'a session with real darts'].filter(Boolean).join('; ')} |`), '',
    'Levels need only two things: every dart is reported and can be corrected, and a match can always carry on. Anything',
    'with a reasonable workaround is a **listed quality** instead: the kit reports it, but no level requires it. The kit',
    'does not measure how accurate a scorer is.', '',
    '| Listed quality | Workaround when missing |', '|---|---|',
    ...QUALITIES.map((q) => `| ${esc(q.text)}${q.camera ? ' (camera scorers)' : ''} | ${esc(q.workaround)} |`), '');
  return out.join('\n');
}

// ---- JSON Schema ----------------------------------------------------------------------------------------------------

function typeSchema(t) {
  const nullable = t.endsWith('?');
  if (nullable) t = t.slice(0, -1);
  let s;
  if (t.endsWith('[]')) s = { type: 'array', items: typeSchema(t.slice(0, -2)) };
  else {
    const [b, a] = t.split(/:(.*)/s);
    const range = (x) => { const [lo, hi] = (a ?? '').split('..'); return { ...x, ...(lo !== undefined && lo !== '' ? { minimum: +lo } : {}), ...(hi ? { maximum: +hi } : {}) }; };
    if (b === 'enum') { const vals = a.split('|'); s = vals.includes('x_*') ? { anyOf: [{ enum: vals.filter((v) => v !== 'x_*') }, { type: 'string', pattern: '^x_[a-z0-9]+_' }] } : { enum: vals }; }
    else s = { string: { type: 'string' }, id: { type: 'string', minLength: 1 }, bool: { type: 'boolean' }, iso: { type: 'string', format: 'date-time' }, color: { type: 'string', pattern: '^#[0-9A-Fa-f]{6}$' }, object: { type: 'object' }, array: { type: 'array' },
      position: { $ref: '#/$defs/position' }, polar: { $ref: '#/$defs/polar' }, score: { $ref: '#/$defs/score' }, dart: { $ref: '#/$defs/dart' },
      int: range({ type: 'integer' }), number: range({ type: 'number' }), const: { const: /^\d+$/.test(a ?? '') ? +a : a } }[b];
  }
  return nullable ? { anyOf: [s, { type: 'null' }] } : s;
}

function objectSchema(fields) {
  const root = { type: 'object', properties: {}, required: [] };
  const conditional = [];
  for (const [path, t, r, notes] of fields) {
    const p = parseReq(r);
    const parts = path.split('.');
    let node = root;
    for (const part of parts.slice(0, -1)) {
      const key = part.replace('[]', '');
      node.properties[key] ??= { type: part.endsWith('[]') ? 'array' : 'object' };
      if (part.endsWith('[]')) node.properties[key].items ??= { type: 'object' };
      node = part.endsWith('[]') ? node.properties[key].items : node.properties[key];
      node.properties ??= {}; node.required ??= [];
    }
    const key = parts.at(-1);
    const existing = node.properties[key];
    const s = { ...typeSchema(!(p.level === 'R' && !p.cond) && !t.endsWith('?') ? `${t}?` : t), ...(existing?.properties ? { properties: existing.properties, required: existing.required } : {}), ...(existing?.items ? { items: existing.items } : {}) };
    const cond = p.cond ? CONDITIONS[p.cond] : null;
    s.description = [notes, p.cond || p.level !== 'O' ? `Present: ${reqText(r).replaceAll('**', '').replaceAll('`', '')}.` : null].filter(Boolean).join(' ');
    node.properties[key] = s;
    if (p.level === 'R' && !p.cond) node.required.push(key);
    if (cond?.scope === 'message' && parts.length === 1) {
      const when = p.negate ? { not: cond.schema } : cond.schema;
      const rule = (l) => (l === 'R' ? { required: [key], ...(t.endsWith('?') ? {} : { properties: { [key]: { not: { type: 'null' } } } }) } : l === 'X' ? { properties: { [key]: { type: 'null' } } } : null);
      const then = rule(p.level); const otherwise = rule(p.otherwise);
      if (then || otherwise) conditional.push({ if: when, ...(then ? { then } : {}), ...(otherwise ? { else: otherwise } : {}) });
    }
  }
  const clean = (n) => { if (n.required && !n.required.length) delete n.required; for (const v of Object.values(n.properties ?? {})) { clean(v); if (v.items) clean(v.items); } return n; };
  clean(root);
  if (conditional.length) root.allOf = conditional;
  return root;
}

export function schema() {
  const $defs = {
    position: { type: 'object', properties: { x_mm: { type: 'number' }, y_mm: { type: 'number' } }, required: ['x_mm', 'y_mm'] },
    polar: { type: 'object', properties: { r_mm: { type: 'number' }, theta_deg: { type: 'number' } }, required: ['r_mm', 'theta_deg'] },
    score: objectSchema(SCORE),
    dart: objectSchema(DART),
  };
  for (const [type, m] of Object.entries(MESSAGES)) $defs[`data_${type}`] = m.dart ? { $ref: '#/$defs/dart' } : objectSchema(m.fields);
  const envelope = objectSchema(ENVELOPE);
  envelope.allOf = Object.keys(MESSAGES).map((type) => ({ if: { properties: { type: { const: type } }, required: ['type'] }, then: { properties: { data: { $ref: `#/$defs/data_${type}` } } } }));
  return { $schema: 'https://json-schema.org/draft/2020-12/schema', $id: 'https://anydart.com/protocol/schema/anydart-scorer-v2.schema.json',
    title: `AnyDart Protocol (scorer), wire version 2, spec ${SPEC_VERSION}`,
    description: 'One message (the envelope and its data). Generated from conformance/lib/rules.mjs. Conditions that depend on hello capabilities or active profiles are in the descriptions only: the test kit (conformance/) checks those.',
    ...envelope, $defs };
}

// ---- write / check ----------------------------------------------------------------------------------------------------

const spec = readFileSync(SPEC, 'utf8');
const a = spec.indexOf(BEGIN); const b = spec.indexOf(END);
if (a < 0 || b < a) { console.error(`spec: the markers are missing (${BEGIN.slice(0, 30)}...)`); process.exit(2); }
const nextSpec = `${spec.slice(0, a + BEGIN.length)}\n\n${markdown()}\n${spec.slice(b)}`;
const nextSchema = `${JSON.stringify(schema(), null, 2)}\n`;
let oldSchema = ''; try { oldSchema = readFileSync(SCHEMA, 'utf8'); } catch { /* new */ }
if (process.argv.includes('--check')) {
  const stale = [nextSpec !== spec && 'spec section 18', nextSchema !== oldSchema && 'the JSON Schema'].filter(Boolean);
  if (stale.length) { console.error(`out of date: ${stale.join(', ')} - run node conformance/gen.mjs`); process.exit(1); }
  console.log('spec section 18 and the JSON Schema match lib/rules.mjs');
} else {
  writeFileSync(SPEC, nextSpec); writeFileSync(SCHEMA, nextSchema);
  console.log('wrote spec section 18 and spec/schema/anydart-scorer-v2.schema.json');
}
