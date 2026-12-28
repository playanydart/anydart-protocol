// SPDX-License-Identifier: Apache-2.0
// The Match API generator: validates the data of conformance/lib/match-api, builds each
// generated file in memory and either writes the files that differ or, with --check, names the stale ones.
// With the baseline file present it also refuses a change that is not additive.
// Command line: node conformance/gen-match.mjs [--check | --freeze] [--root <dir>]
// Exit codes: 0 up to date, written or frozen; 1 stale (--check); 2 a data problem, a change that is not
// additive, --freeze with a baseline already present, or an unknown argument.

import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** @typedef {{ path: string, text: string }} Artefact   path: repo-relative; text: the whole file */
/** @typedef {{ kind: 'file' } | { kind: 'blocks', names: string[] }} ArtefactKind */

const DATA_MODULE = path.join('conformance', 'lib', 'match-api', 'index.mjs');
const SCHEMA_PATH = 'spec/schema/anydart-match-v0.schema.json';
const SCORER_SCHEMA_PATH = 'spec/schema/anydart-scorer-v2.schema.json';
const TYPES_PATH = 'sdk/js/types.d.ts';
const API_DATA_PATH = 'sdk/js/api-data.js';
const OPENAPI_PATH = 'spec/openapi/anydart-match-v0.json';
const SPEC_PATH = 'spec/match-protocol-v0.md';
const SPEC_SKIPPED = `${SPEC_PATH} has no generated blocks`;
/** The frozen surface of /api/v0, written once by --freeze. */
const BASELINE_PATH = 'conformance/lib/match-api/baseline-v0.2.json';
/** Used when a data set carries no `API_VERSION` (a test's set built with `assemble`). */
const API_VERSION = '0.2';
/** The usage line of the everyday command; `--freeze` is run once and is named in the header above. */
const USAGE = 'usage: node conformance/gen-match.mjs [--check] [--root <dir>]';
const FORMATS = ['date-time', 'email', 'uri'];

/** The keywords the data may use. @type {ReadonlySet<string>} */
export const SUPPORTED_KEYWORDS = new Set([
  '$ref', '$comment', '$schema', 'title', 'description', 'type', 'enum', 'const', 'default', 'properties',
  'required', 'additionalProperties', 'propertyNames', 'items', 'minItems', 'maxItems', 'uniqueItems',
  'minLength', 'maxLength', 'pattern', 'format', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum',
  'multipleOf', 'minProperties', 'maxProperties', 'anyOf', 'oneOf', 'allOf',
]);

/** `JSON.stringify(value, null, 2) + '\n'`. @param {unknown} value @returns {string} */
export function stableJson(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

/** @param {unknown} v @returns {v is Record<string, unknown>} */
function isPlain(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/**
 * Walks a schema and returns one line per keyword outside SUPPORTED_KEYWORDS.
 * @param {object} schema @param {string} where  a name for the messages @returns {string[]}
 */
export function unsupportedKeywords(schema, where) {
  /** @type {string[]} */
  const lines = [];
  /** @param {unknown} node @param {string} at */
  const walk = (node, at) => {
    if (!isPlain(node)) return;
    for (const key of Object.keys(node)) {
      if (!SUPPORTED_KEYWORDS.has(key)) lines.push(`${at}: unsupported keyword ${key}`);
    }
    if ('format' in node && !FORMATS.includes(/** @type {string} */ (node.format))) {
      lines.push(`${at}: unsupported format ${JSON.stringify(node.format)} (format may be ${FORMATS.join(', ')})`);
    }
    if (isPlain(node.properties)) {
      for (const [name, sub] of Object.entries(node.properties)) walk(sub, `${at}/properties/${name}`);
    }
    for (const key of ['additionalProperties', 'propertyNames']) walk(node[key], `${at}/${key}`);
    if (Array.isArray(node.items)) node.items.forEach((sub, i) => walk(sub, `${at}/items/${i}`));
    else walk(node.items, `${at}/items`);
    for (const key of ['anyOf', 'oneOf', 'allOf']) {
      const list = node[key];
      if (Array.isArray(list)) list.forEach((sub, i) => walk(sub, `${at}/${key}/${i}`));
    }
  };
  walk(schema, where);
  return lines;
}

/**
 * Builds every generated file from the data under `repoRoot`.
 * @param {{ repoRoot: string }} opts
 * @returns {Promise<{ artefacts: Artefact[], problems: string[] }>}  problems non-empty: nothing was built
 */
export async function buildArtefacts(opts) {
  // Step 1: the data. Node caches the module by URL, so one process sees one state of the data per root.
  /** @type {any} */
  let data;
  try {
    data = await import(pathToFileURL(path.resolve(opts.repoRoot, DATA_MODULE)).href);
  } catch (err) {
    return { artefacts: [], problems: [`import: ${err instanceof Error ? err.message : String(err)}`] };
  }

  // Step 2: the checks.
  const problems = [...data.validateApiData()];
  for (const [name, schema] of Object.entries(data.schemaDocument.$defs ?? {})) {
    problems.push(...unsupportedKeywords(/** @type {object} */ (schema), name));
  }
  if (problems.length > 0) return { artefacts: [], problems };

  // The scorer schema, which the SDK's types read for the definitions the data references.
  const scorerFile = path.join(opts.repoRoot, ...SCORER_SCHEMA_PATH.split('/'));
  if (!existsSync(scorerFile)) return { artefacts: [], problems: [`${SCORER_SCHEMA_PATH} not found`] };
  /** @type {object} */
  let scorerSchema;
  try {
    scorerSchema = JSON.parse(readFileSync(scorerFile, 'utf8'));
  } catch (err) {
    return { artefacts: [], problems: [`${SCORER_SCHEMA_PATH}: ${err instanceof Error ? err.message : String(err)}`] };
  }

  // Step 3: the artefacts in their fixed order.
  /** @type {Artefact[]} */
  const artefacts = [
    { path: SCHEMA_PATH, text: stableJson(data.schemaDocument) },
    buildOpenApi(data),
    buildTypes(data, scorerSchema),
    buildApiData(data),
  ];

  // The generated blocks of the spec: skipped while the file is absent or holds no marker.
  const specFile = path.join(opts.repoRoot, ...SPEC_PATH.split('/'));
  if (existsSync(specFile)) {
    const text = readFileSync(specFile, 'utf8');
    if (text.includes('BEGIN GENERATED:')) {
      const replaced = replaceBlocks(text, data);
      if (replaced.problems.length > 0) {
        return { artefacts: [], problems: replaced.problems.map((p) => `${SPEC_PATH}: ${p}`) };
      }
      artefacts.push({ path: SPEC_PATH, text: replaced.text });
    }
  }
  return { artefacts, problems: [] };
}

// ---------------------------------------------------------------------------------------------------------
// The generated blocks of spec/match-protocol-v0.md.

/** The block names, in file order. */
export const SPEC_BLOCKS = ['scope-routes', 'not-now-reasons', 'notice-codes', 'errors', 'capabilities',
  'routes', 'events-match', 'events-account', 'events-open-match', 'client-rules'];

const MARKER_RE = /^<!-- (BEGIN|END) GENERATED:(\S*?)(?:\s.*?)?\s*-->\s*$/;
/** @param {string} name */
const beginLine = (name) => `<!-- BEGIN GENERATED:${name} by conformance/gen-match.mjs from conformance/lib/match-api; do not edit -->`;
/** @param {string} name */
const endLine = (name) => `<!-- END GENERATED:${name} -->`;

/** @param {string} line @returns {{ kind: 'BEGIN' | 'END', name: string } | null} */
function markerOf(line) {
  const m = MARKER_RE.exec(line);
  return m ? { kind: /** @type {'BEGIN' | 'END'} */ (m[1]), name: m[2] } : null;
}

/** A Markdown table cell: every `|` written `\|`. @param {unknown} value @returns {string} */
function cellText(value) {
  return String(value).replace(/\|/g, '\\|');
}

/** @param {string} text @returns {string} the text in backticks */
function code(text) {
  return `\`${text}\``;
}

/** @param {string[]} header @param {string[][]} rows @returns {string} a Markdown table, no trailing newline */
function mdTable(header, rows) {
  /** @param {string[]} cells */
  const line = (cells) => `|${cells.map((c) => (c === '' ? ' ' : ` ${c} `)).join('|')}|`;
  return [line(header), `|${header.map(() => '---').join('|')}|`, ...rows.map((r) => line(r.map(cellText)))].join('\n');
}

/** @param {any} data @returns {any[]} the public calls in data order */
function publicCalls(data) {
  return (data.calls ?? []).filter((/** @type {any} */ c) => c.public === true);
}

/** @param {any} c  a call entry @returns {string} the Scope cell of the `routes` block */
function scopeCell(c) {
  if (typeof c.scope === 'string') return code(c.scope);
  if (c.auth === 'member' || c.auth === 'token') return 'any valid token';
  return '-';
}

/**
 * The scopes in order: `data.SCOPES` when the set carries it, then any scope a call names that the list lacks,
 * so that no public call can fall out of the scope-to-route table.
 * @param {any} data @returns {string[]}
 */
function scopeOrder(data) {
  const scopes = Array.isArray(data.SCOPES) ? [...data.SCOPES] : [];
  for (const c of data.calls ?? []) if (typeof c.scope === 'string' && !scopes.includes(c.scope)) scopes.push(c.scope);
  return scopes;
}

/** @param {any} schema @param {Record<string, any>} defs @returns {any} the schema with local `$ref`s followed */
function derefAll(schema, defs) {
  let s = schema;
  for (let i = 0; i < 20 && isPlain(s) && typeof s.$ref === 'string'; i += 1) {
    const next = deref(s, defs);
    if (next === s) break;
    s = next;
  }
  return s;
}

/**
 * The `data` cell of an event table: the member names in braces, an optional one with `?`; `null` for no data;
 * a reference gives the referenced object's members; each alternative of an `anyOf` or `oneOf` in braces,
 * joined by ` or `.
 * @param {any} schema @param {Record<string, any>} defs @returns {string}
 */
function membersText(schema, defs) {
  if (schema === null || schema === undefined) return 'null';
  const s = derefAll(schema, defs);
  if (!isPlain(s)) return 'null';
  for (const key of ['anyOf', 'oneOf']) {
    if (Array.isArray(s[key])) {
      return s[key].filter((/** @type {any} */ alt) => !(isPlain(alt) && alt.type === 'null'))
        .map((/** @type {any} */ alt) => membersText(alt, defs)).join(' or ');
    }
  }
  if (isPlain(s.properties)) {
    const required = Array.isArray(s.required) ? s.required : [];
    const names = Object.keys(s.properties).map((n) => (required.includes(n) ? n : `${n}?`));
    return names.length === 0 ? '{}' : `{ ${names.join(', ')} }`;
  }
  if (s.type === 'null') return 'null';
  return typeof s.type === 'string' ? s.type : 'object';
}

/** @param {boolean | 'either'} durable @returns {string} */
function durableCell(durable) {
  if (durable === 'either') return 'yes; no when sent to one viewer';
  return durable === true ? 'yes' : 'no';
}

/** @param {string} group @returns {string} */
function groupRow(group) {
  return `**${group.charAt(0).toUpperCase()}${group.slice(1)}**`;
}

/** Markdown of one block. @param {string} name @param {object} data  an ApiDataSet @returns {string} */
export function specBlock(name, data) {
  const set = /** @type {any} */ (data);
  /** @type {Record<string, any>} */
  const defs = set.schemaDocument?.$defs ?? {};
  const errors = set.errors ?? {};
  /** @param {string} stream */
  const eventsOf = (stream) => (set.events ?? []).filter((/** @type {any} */ e) => e.stream === stream || (e.also ?? []).includes(stream));
  switch (name) {
    case 'routes': {
      /** @type {string[][]} */
      const rows = [];
      let group = null;
      for (const c of publicCalls(set)) {
        if (c.group !== group) {
          group = c.group;
          rows.push([groupRow(String(group)), '', '', '', '', '', '']);
        }
        rows.push([c.method, code(urlOf(c.path)), c.auth, scopeCell(c), c.device === true ? 'yes' : 'no', c.when, c.summary]);
      }
      return mdTable(['Method', 'Path', 'Auth', 'Scope', 'Device', 'When', 'What it does'], rows);
    }
    case 'scope-routes': {
      const pub = publicCalls(set);
      /** @type {[string, any[]][]} */
      const sections = scopeOrder(set).map((scope) => [code(scope),
        pub.filter((c) => c.scope === scope && (c.auth === 'scope' || c.auth === 'token'))]);
      sections.push(['any valid token', pub.filter((c) => c.auth === 'member' || (c.auth === 'token' && typeof c.scope !== 'string'))]);
      sections.push(['no token', pub.filter((c) => ['none', 'input', 'secret'].includes(c.auth))]);
      /** @type {string[][]} */
      const rows = [];
      for (const [label, list] of sections) {
        if (list.length === 0) rows.push([label, '-', '-', '-']);
        for (const c of list) rows.push([label, c.method, code(urlOf(c.path)), c.device === true ? 'yes' : 'no']);
      }
      return mdTable(['Scope', 'Method', 'Path', 'Callable with a device token'], rows);
    }
    case 'events-match':
      return mdTable(['Event', 'Durable', '`data`', 'Sent when'], eventsOf('match').map((/** @type {any} */ e) => [
        code(e.type), durableCell(e.durable), code(membersText(e.data, defs)), e.summary,
      ]));
    case 'events-account':
      return mdTable(['Event', '`data`', 'Sent when'], eventsOf('account').map((/** @type {any} */ e) => [
        code(e.type), code(membersText(e.data, defs)), e.summary,
      ]));
    case 'events-open-match':
      return mdTable(['Event', '`data`', 'Sent when'], eventsOf('open_match').map((/** @type {any} */ e) => [
        code(e.type), code(membersText(e.data, defs)), e.summary,
      ]));
    case 'errors': {
      const rows = Object.entries(errors.codes ?? {}).map(([c, entry]) => {
        const e = /** @type {any} */ (entry);
        const details = isPlain(e.details) && Object.keys(e.details).length > 0 ? Object.keys(e.details).map(code).join(', ') : '-';
        return [String(e.status), code(c), e.meaning, details];
      });
      for (const [c, entry] of Object.entries(errors.clientCodes ?? {})) {
        rows.push(['(client side)', code(c), /** @type {any} */ (entry).meaning, '-']);
      }
      return mdTable(['Status', '`code`', 'Meaning', '`details`'], rows);
    }
    case 'not-now-reasons':
      return mdTable(['`reason`', 'Meaning', 'Returned by'], Object.entries(errors.reasons ?? {}).map(([r, entry]) => {
        const e = /** @type {any} */ (entry);
        return [code(r), e.meaning, e.returned_by];
      }));
    case 'notice-codes':
      return mdTable(['`code`', 'Stream', 'Durable', 'Meaning'], Object.entries(errors.notices ?? {}).map(([c, entry]) => {
        const e = /** @type {any} */ (entry);
        return [code(c), e.stream, e.durable === true ? 'yes' : 'no', e.meaning];
      }));
    case 'capabilities':
      return mdTable(['Capability', 'When', 'Meaning'], (set.capabilities ?? []).map((/** @type {any} */ c) => [
        code(c.name), c.v1 === true ? 'now' : c.turns_true_at, c.meaning,
      ]));
    case 'client-rules':
      return mdTable(
        ['Rule', 'Level', 'Applies', 'Spec', 'Requirement', 'Exercised when'],
        (set.CLIENT_RULES ?? []).map((/** @type {any} */ r) => [
          `**${r.id}**`, r.level, code(r.applies), r.spec, r.summary, r.exercised,
        ]),
      );
    default:
      throw new Error(`specBlock: unknown block name ${name}`);
  }
}

/**
 * Replaces every block of `text`: the lines between a marker pair become a blank line, `specBlock(name, data)`
 * and a blank line, and the marker lines are written in their canonical form.
 * Problems: a `BEGIN` without its `END`, a name outside SPEC_BLOCKS, a name used twice, a name missing.
 * @param {string} text @param {object} data  an ApiDataSet
 * @returns {{ text: string, problems: string[] }}
 */
export function replaceBlocks(text, data) {
  const lines = text.split('\n');
  /** @type {string[]} */
  const out = [];
  /** @type {string[]} */
  const problems = [];
  /** @type {Set<string>} */
  const seen = new Set();
  for (let i = 0; i < lines.length; i += 1) {
    const begin = markerOf(lines[i]);
    if (begin === null || begin.kind !== 'BEGIN') {
      out.push(lines[i]);
      continue;
    }
    const { name } = begin;
    let j = i + 1;
    while (j < lines.length && markerOf(lines[j]) === null) j += 1;
    const end = j < lines.length ? markerOf(lines[j]) : null;
    const known = SPEC_BLOCKS.includes(name);
    if (end === null || end.kind !== 'END' || end.name !== name) {
      problems.push(`BEGIN GENERATED:${name} has no END GENERATED:${name}`);
      if (known) seen.add(name);
      out.push(lines[i]);
      continue;
    }
    let ok = true;
    if (!known) {
      problems.push(`unknown block name ${name} (the names are ${SPEC_BLOCKS.join(', ')})`);
      ok = false;
    } else if (seen.has(name)) {
      problems.push(`block ${name} is used twice`);
      ok = false;
    }
    if (known) seen.add(name);
    if (ok) out.push(beginLine(name), '', specBlock(name, data), '', endLine(name));
    else out.push(...lines.slice(i, j + 1));
    i = j;
  }
  for (const name of SPEC_BLOCKS) if (!seen.has(name)) problems.push(`block ${name} is missing`);
  return { text: out.join('\n'), problems };
}

// ---------------------------------------------------------------------------------------------------------
// sdk/js/types.d.ts and sdk/js/api-data.js.

const GENERATED_LINE = '// Generated by conformance/gen-match.mjs from conformance/lib/match-api. Do not edit.';
// REUSE-IgnoreStart
const SPDX_LINE = '// SPDX-License-Identifier: Apache-2.0';
// REUSE-IgnoreEnd
const IDENT_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const STREAM_NAMES = ['match', 'account', 'seek', 'open_match'];

/** `auth.logout_all` -> `AuthLogoutAll` (the naming of index.mjs). @param {string} id @returns {string} */
function pascalName(id) {
  return id.split(/[._]/).map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join('');
}

/** `auth.logout_all` -> `authLogoutAll`. @param {string} id @returns {string} */
function camelName(id) {
  const p = pascalName(id);
  return p.charAt(0).toLowerCase() + p.slice(1);
}

/** @param {string} p @returns {string[]} the `{name}` parameters of a call path, in path order */
function pathParamNames(p) {
  return [...p.matchAll(/\{([^}]*)\}/g)].map((m) => m[1]);
}

/**
 * Resolves a JSON pointer (`/$defs/dart/properties/position`) inside `doc`.
 * @param {any} doc @param {string} pointer @returns {any} undefined when it does not resolve
 */
function resolvePointer(doc, pointer) {
  if (pointer === '') return doc;
  if (!pointer.startsWith('/')) return undefined;
  let node = doc;
  for (const raw of pointer.slice(1).split('/')) {
    const key = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    if (!isPlain(node) && !Array.isArray(node)) return undefined;
    node = /** @type {any} */ (node)[key];
    if (node === undefined) return undefined;
  }
  return node;
}

/** @param {string} text @returns {string} the text safe inside a block comment */
function commentText(text) {
  return text.replace(/\*\//g, '*\\/');
}

/** A `/** ... *\/` comment, one line or several. @param {string} text @param {string} pad @returns {string} */
function docComment(text, pad) {
  const lines = commentText(text).split('\n').map((l) => l.trimEnd());
  if (lines.length === 1) return `${pad}/** ${lines[0]} */\n`;
  return `${pad}/**\n${lines.map((l) => `${pad} *${l === '' ? '' : ` ${l}`}`).join('\n')}\n${pad} */\n`;
}

/** @param {string} name @returns {string} the member name, quoted when it is not an identifier */
function memberName(name) {
  return IDENT_RE.test(name) ? name : JSON.stringify(name);
}

/**
 * @typedef {{ t: string, prec: 0 | 1 | 2 }} TypeText  prec: 0 a union, 1 an intersection, 2 anything tighter
 * @typedef {{ scorer: any, inScorer?: boolean, used?: Set<string> }} TypeContext
 *   used: filled with the scorer `$defs` names that a converted schema refers to (buildTypes declares them)
 */

/** @param {TypeText} x @param {0 | 1 | 2} min @returns {string} */
function paren(x, min) {
  return x.prec < min ? `(${x.t})` : x.t;
}

/** @param {string[]} parts @returns {string[]} the parts without repeats, in first-seen order */
function unique(parts) {
  return [...new Set(parts)];
}

/** @param {TypeText[]} members @returns {TypeText} */
function unionOf(members) {
  const parts = unique(members.map((m) => m.t));
  if (parts.length === 0) return { t: 'never', prec: 2 };
  if (parts.length === 1) return members.find((m) => m.t === parts[0]) ?? { t: parts[0], prec: 2 };
  return { t: parts.join(' | '), prec: 0 };
}

/**
 * The type mapping rows, first matching row.
 * @param {any} schema @param {TypeContext} ctx @returns {TypeText}
 */
function convert(schema, ctx) {
  if (!isPlain(schema)) return { t: 'unknown', prec: 2 };
  const scorerId = typeof ctx.scorer?.$id === 'string' ? ctx.scorer.$id : null;

  if (typeof schema.$ref === 'string') {
    const target = schema.$ref;
    /** @param {string} pointer @returns {TypeText} */
    const scorerPointer = (pointer) => {
      const named = /^\/\$defs\/([^/]+)$/.exec(pointer);
      if (named && isPlain(ctx.scorer?.$defs?.[named[1]])) {
        ctx.used?.add(named[1]);
        return { t: `Scorer${pascalName(named[1])}`, prec: 2 };
      }
      const sub = resolvePointer(ctx.scorer, pointer);
      return sub === undefined ? { t: 'unknown', prec: 2 } : convert(sub, { ...ctx, inScorer: true });
    };
    if (scorerId !== null && target.startsWith(`${scorerId}#`)) return scorerPointer(target.slice(scorerId.length + 1));
    if (ctx.inScorer && target.startsWith('#')) return scorerPointer(target.slice(1));
    const local = /#\/\$defs\/([^/]+)$/.exec(target);
    if (local && !target.startsWith('#')) return { t: local[1], prec: 2 };
    return { t: 'unknown', prec: 2 };
  }
  if ('const' in schema) return { t: JSON.stringify(schema.const), prec: 2 };
  if (Array.isArray(schema.enum)) return unionOf(schema.enum.map((v) => ({ t: JSON.stringify(v), prec: /** @type {2} */ (2) })));
  for (const key of ['anyOf', 'oneOf']) {
    if (Array.isArray(schema[key])) return unionOf(schema[key].map((s) => convert(s, ctx)));
  }
  if (Array.isArray(schema.allOf)) {
    const parts = schema.allOf.map((s) => convert(s, ctx));
    if (parts.length === 1) return parts[0];
    return { t: parts.map((p) => paren(p, 1)).join(' & '), prec: 1 };
  }
  if (Array.isArray(schema.type)) return unionOf(schema.type.map((t) => convert({ ...schema, type: t }, ctx)));

  switch (schema.type) {
    case 'object':
      return objectType(schema, ctx);
    case 'array': {
      const item = 'items' in schema ? convert(schema.items, ctx) : { t: 'unknown', prec: /** @type {2} */ (2) };
      return { t: `${paren(item, 2)}[]`, prec: 2 };
    }
    case 'string':
      return { t: 'string', prec: 2 };
    case 'integer':
    case 'number':
      return { t: 'number', prec: 2 };
    case 'boolean':
      return { t: 'boolean', prec: 2 };
    case 'null':
      return { t: 'null', prec: 2 };
    default:
      return { t: 'unknown', prec: 2 };
  }
}

/** @param {any} schema  `type: 'object'` @param {TypeContext} ctx @returns {TypeText} */
function objectType(schema, ctx) {
  const extra = schema.additionalProperties;
  const extraSchema = isPlain(extra) ? convert(extra, ctx) : null;
  if (!isPlain(schema.properties)) {
    if (extraSchema) return { t: mapType(extraSchema.t), prec: 2 };
    return { t: 'Record<string, unknown>', prec: 2 };
  }
  const required = Array.isArray(schema.required) ? schema.required : [];
  /** @type {string[]} */
  const lines = [];
  for (const [name, sub] of Object.entries(schema.properties)) {
    if (isPlain(sub) && typeof sub.description === 'string') lines.push(docComment(sub.description, '  ').trimEnd());
    const optional = required.includes(name) ? '' : '?';
    lines.push(`  ${memberName(name)}${optional}: ${indent(convert(sub, ctx).t)};`);
  }
  if (extra !== false && extraSchema === null) lines.push('  [key: string]: unknown;');
  const body = lines.length === 0 ? '{}' : `{\n${lines.join('\n')}\n}`;
  if (extraSchema) return { t: `${body} & ${mapType(extraSchema.t)}`, prec: 1 };
  return { t: body, prec: 2 };
}

/** @param {string} value  the type of every member @returns {string} `{ [key: string]: value }` */
function mapType(value) {
  return value.includes('\n') ? `{\n  [key: string]: ${indent(value)};\n}` : `{ [key: string]: ${value} }`;
}

/** @param {string} text @returns {string} every line after the first indented by two spaces */
function indent(text) {
  return text.replace(/\n/g, '\n  ');
}

/** JSON Schema -> a TypeScript type expression.
 *  @param {object} schema
 *  @param {{ scorer: object, inScorer?: boolean }} ctx  scorer: the parsed scorer schema file; inScorer: true
 *    while converting a sub-schema of it (a `$ref` that starts with `#` is then a scorer reference)
 *  @returns {string} */
export function tsType(schema, ctx) {
  return convert(schema, /** @type {TypeContext} */ (ctx)).t;
}

/** @param {any} schema @param {Record<string, any>} defs @returns {any} the schema, a local `$ref` resolved */
function deref(schema, defs) {
  if (isPlain(schema) && typeof schema.$ref === 'string') {
    const local = /#\/\$defs\/([^/]+)$/.exec(schema.$ref);
    if (local && isPlain(defs[local[1]])) return defs[local[1]];
  }
  return schema;
}

/** @param {any} schema @returns {boolean} the schema has a non-empty `required` */
function hasRequired(schema) {
  return isPlain(schema) && Array.isArray(schema.required) && schema.required.length > 0;
}

/** @param {import('./lib/match-api/objects.mjs').CallEntry[]} calls */
function sdkCalls(calls) {
  return calls.filter((c) => c.produces !== 'html');
}

/** @param {object} data @param {object} scorerSchema @returns {Artefact} sdk/js/types.d.ts */
export function buildTypes(data, scorerSchema) {
  const set = /** @type {any} */ (data);
  /** @type {Record<string, any>} */
  const defs = set.schemaDocument.$defs ?? {};
  /** @type {Set<string>} */
  const used = new Set();
  /** @type {TypeContext} */
  const ctx = { scorer: scorerSchema, used };

  // One exported type per $defs name, in order.
  /** @type {string[]} */
  const defLines = [];
  for (const [name, schema] of Object.entries(defs)) {
    if (isPlain(schema) && typeof schema.description === 'string') defLines.push(docComment(schema.description, '').trimEnd());
    defLines.push(`export type ${name} = ${convert(schema, ctx).t};`);
  }

  // CallArgs, CallResults, Client.
  /** @type {string[]} */
  const args = [];
  /** @type {string[]} */
  const results = [];
  /** @type {string[]} */
  const methods = [];
  for (const c of sdkCalls(set.calls)) {
    const n = pascalName(c.id);
    const key = `'${c.id}'`;
    const request = /** @type {Record<string, any>} */ (c.request ?? {});
    /** @type {string[]} */
    const members = pathParamNames(c.path).map((p) => `${memberName(p)}: string | number`);
    let required = members.length > 0;
    if (request.query !== undefined) members.push(`query?: ${n}Query`);
    if (request.body !== undefined) {
      const bodyRequired = hasRequired(deref(request.body, defs));
      members.push(`body${bodyRequired ? '' : '?'}: ${n}Request`);
      if (bodyRequired) required = true;
    }
    args.push(`  ${key}: ${members.length === 0 ? '{}' : `{ ${members.join('; ')} }`};`);

    /** @type {string} */
    let result;
    if (c.produces === 'binary') result = 'Response';
    else if (c.produces === 'ndjson') result = c.stream === 'log' ? 'MatchStreamEvent[]' : 'never';
    else {
      const statuses = Object.keys(c.responses ?? {}).sort((a, b) => Number(a) - Number(b));
      result = unique(statuses.map((s) => (s === '200' ? `${n}Response` : `${n}Response${s}`))).join(' | ') || 'never';
    }
    results.push(`  ${key}: ${result};`);

    if (c.stream === 'open_match') continue;
    const argText = `args${required ? '' : '?'}: CallArgs[${key}]`;
    if (typeof c.summary === 'string') methods.push(docComment(c.summary, '  ').trimEnd());
    if (c.stream === 'match' || c.stream === 'account' || c.stream === 'seek') {
      // The options follow, so `args` is never optional here (TS1016); a call without members takes `{}`.
      methods.push(`  ${camelName(c.id)}(args: CallArgs[${key}], options: ClientStreamOptions): StreamHandle;`);
    } else {
      methods.push(`  ${camelName(c.id)}(${argText}, opts?: CallOptions): Promise<CallResults[${key}]>;`);
    }
  }

  // The scorer types that are referenced, from that schema's own definitions; converting one may reach more.
  /** @type {Map<string, string>} */
  const scorerTypes = new Map();
  for (let pending = [...used]; pending.length > 0; pending = [...used].filter((name) => !scorerTypes.has(name))) {
    for (const name of pending) scorerTypes.set(name, convert(scorerSchema.$defs[name], { ...ctx, inScorer: true }).t);
  }
  const scorerOrder = Object.keys(/** @type {any} */ (scorerSchema).$defs ?? {}).filter((name) => scorerTypes.has(name));
  const scorerLines = scorerOrder.map((name) => {
    const schema = /** @type {any} */ (scorerSchema).$defs[name];
    const doc = typeof schema.description === 'string' ? docComment(schema.description, '') : '';
    return `${doc}export type Scorer${pascalName(name)} = ${scorerTypes.get(name)};`;
  });

  const sections = [
    `${SPDX_LINE}\n${GENERATED_LINE}`,
    "import type { ClientCore, CallOptions, ClientStreamOptions } from './index.js';\n"
      + "import type { StreamHandle } from './stream.js';",
    ...(scorerLines.length > 0 ? [`// The scorer protocol types that the Match API refers to.\n${scorerLines.join('\n')}`] : []),
    defLines.join('\n'),
    `/** The arguments of each call: its path parameters by name, \`query\` and \`body\`. */\nexport interface CallArgs {\n${args.join('\n')}\n}`,
    `/** The value each call resolves. */\nexport interface CallResults {\n${results.join('\n')}\n}`,
    `/** The client: the hand-written members of \`ClientCore\` and one function per call. */\nexport interface Client extends ClientCore {\n${methods.join('\n')}\n}`,
  ];
  return { path: TYPES_PATH, text: `${sections.join('\n\n')}\n` };
}

/** @param {object} data @returns {Artefact} sdk/js/api-data.js */
export function buildApiData(data) {
  const set = /** @type {any} */ (data);
  /** @type {Record<string, any>} */
  const defs = set.schemaDocument?.$defs ?? {};
  /** @type {Record<string, object>} */
  const calls = {};
  for (const c of sdkCalls(set.calls)) {
    const request = /** @type {Record<string, any>} */ (c.request ?? {});
    const query = request.query === undefined ? undefined : deref(request.query, defs);
    calls[c.id] = {
      method: c.method,
      path: c.path,
      params: pathParamNames(c.path),
      query: isPlain(query) && isPlain(query.properties) ? Object.keys(query.properties) : [],
      queryOpen: query !== undefined && !(isPlain(query) && query.additionalProperties === false),
      body: request.body !== undefined,
      idempotency: c.idempotency === true,
      produces: c.produces,
      stream: c.stream ?? null,
    };
  }
  const errors = set.errors ?? {};
  /** @type {Record<string, string[]>} */
  const eventTypes = Object.fromEntries(STREAM_NAMES.map((s) => [s, []]));
  for (const e of set.events ?? []) {
    for (const s of [e.stream, ...(e.also ?? [])]) eventTypes[s]?.push(e.type);
  }
  /** @param {string} doc @param {string} name @param {unknown} value @returns {string} */
  const constant = (doc, name, value) => `${doc}\nexport const ${name} = ${stableJson(value).trimEnd()};`;
  const lines = [
    `${SPDX_LINE}\n// @ts-check\n${GENERATED_LINE}`,
    `/** The Match API version these calls belong to. */\nexport const API_VERSION = ${JSON.stringify(set.API_VERSION ?? API_VERSION)};`,
    constant(
      "/** @type {Record<string, { method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, params: string[],\n"
        + " *   query: string[], queryOpen: boolean, body: boolean, idempotency: boolean, produces: 'json' | 'ndjson' | 'binary',\n"
        + " *   stream: 'match' | 'account' | 'seek' | 'open_match' | 'log' | null }>} */",
      'CALLS', calls,
    ),
    constant('/** Error code -> HTTP status. @type {Record<string, number>} */', 'ERROR_CODES',
      Object.fromEntries(Object.entries(errors.codes ?? {}).map(([code, entry]) => [code, /** @type {any} */ (entry).status]))),
    constant('/** The `not_now` reasons. @type {string[]} */', 'NOT_NOW_REASONS', Object.keys(errors.reasons ?? {})),
    constant('/** The `notice` codes. @type {string[]} */', 'NOTICE_CODES', Object.keys(errors.notices ?? {})),
    constant('/** The codes the SDK produces itself. @type {string[]} */', 'CLIENT_CODES', Object.keys(errors.clientCodes ?? {})),
    constant('/** The capability names of `GET /api/v0`. @type {string[]} */', 'CAPABILITIES',
      (set.capabilities ?? []).map((/** @type {{ name: string }} */ c) => c.name)),
    constant("/** Stream -> the event types it sends. @type {Record<'match' | 'account' | 'seek' | 'open_match', string[]>} */",
      'EVENT_TYPES', eventTypes),
    constant('/** The stored (durable) event types. @type {string[]} */', 'DURABLE_EVENTS',
      (set.events ?? []).filter((/** @type {{ stored?: boolean }} */ e) => e.stored === true).map((/** @type {{ type: string }} */ e) => e.type)),
  ];
  return { path: API_DATA_PATH, text: `${lines.join('\n\n')}\n` };
}

// ---------------------------------------------------------------------------------------------------------
// spec/openapi/anydart-match-v0.json.

const COMPONENT_REF = '#/components/schemas/';
/** The event union of each stream; `log` lines are match events. */
const STREAM_UNION = {
  match: 'MatchStreamEvent',
  log: 'MatchStreamEvent',
  account: 'AccountStreamEvent',
  seek: 'SeekStreamEvent',
  open_match: 'OpenMatchStreamEvent',
};
/** Keywords whose values are data, never schemas: their contents are neither walked nor rewritten. */
const VALUE_KEYWORDS = new Set(['const', 'enum', 'default', 'examples']);
/** Keywords whose values map names to schemas: every value is a schema, whatever its name. */
const NAME_TO_SCHEMA = new Set(['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas']);

/**
 * A deep copy of `node` in which every schema `$ref` passes through `map`.
 * @param {unknown} node @param {(ref: string) => string} map @returns {any}
 */
function mapRefs(node, map) {
  if (Array.isArray(node)) return node.map((v) => mapRefs(v, map));
  if (!isPlain(node)) return node;
  /** @type {Record<string, unknown>} */
  const copy = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === '$ref' && typeof value === 'string') copy[key] = map(value);
    else if (VALUE_KEYWORDS.has(key)) copy[key] = structuredClone(value);
    else if (NAME_TO_SCHEMA.has(key) && isPlain(value)) copy[key] = mapSchemaMap(value, map);
    else copy[key] = mapRefs(value, map);
  }
  return copy;
}

/**
 * `mapRefs` over each value of a name-to-schema map, so a property named `default`, `enum` or `$ref` is a schema.
 * @param {Record<string, unknown>} names @param {(ref: string) => string} map @returns {Record<string, unknown>}
 */
function mapSchemaMap(names, map) {
  /** @type {Record<string, unknown>} */
  const copy = {};
  for (const [name, schema] of Object.entries(names)) copy[name] = mapRefs(schema, map);
  return copy;
}

/** @param {unknown} node @returns {string[]} every schema `$ref` inside `node` */
function refsIn(node) {
  /** @type {string[]} */
  const refs = [];
  mapRefs(node, (r) => {
    refs.push(r);
    return r;
  });
  return refs;
}

/** @param {string} p  a call path @returns {string} its URL: `/api/v0` plus the path, or the root path */
function urlOf(p) {
  if (p.startsWith('/')) return p;
  return p === '' ? '/api/v0' : `/api/v0/${p}`;
}

/** @param {any} c  a call entry @returns {object[]} the `security` of its operation */
function securityOf(c) {
  if (['none', 'input', 'secret'].includes(c.auth)) return [];
  return [{ bearer: typeof c.scope === 'string' ? [c.scope] : [] }];
}

/** @param {object} data @returns {Artefact} spec/openapi/anydart-match-v0.json */
export function buildOpenApi(data) {
  const set = /** @type {any} */ (data);
  /** @type {Record<string, any>} */
  const defs = set.schemaDocument?.$defs ?? {};
  const local = `${set.schemaDocument?.$id ?? ''}#/$defs/`;
  /** Every reference the document holds, by `$defs` name: the roots of the closure. @type {Set<string>} */
  const reached = new Set();
  /** @param {string} r @returns {string} */
  const toComponent = (r) => {
    if (!r.startsWith(local)) return r;
    const name = r.slice(local.length);
    reached.add(name);
    return `${COMPONENT_REF}${name}`;
  };
  /** @param {string} name @returns {{ $ref: string }} */
  const component = (name) => ({ $ref: toComponent(`${local}${name}`) });

  const errorDefault = {
    description: 'An error.', content: { 'application/json': { schema: component('ErrorBody') } },
  };
  /** @type {string[]} */
  const tags = [];
  /** @type {Record<string, Record<string, object>>} */
  const paths = {};
  for (const c of set.calls.filter((/** @type {any} */ e) => e.public === true && e.produces !== 'html')) {
    const n = pascalName(c.id);
    const request = /** @type {Record<string, any>} */ (c.request ?? {});
    if (!tags.includes(c.group)) tags.push(c.group);

    /** @type {object[]} */
    const parameters = [];
    const params = deref(request.params, defs);
    for (const name of pathParamNames(c.path)) {
      parameters.push({ name, in: 'path', required: true, schema: mapRefs(params?.properties?.[name] ?? {}, toComponent) });
    }
    const query = deref(request.query, defs);
    if (isPlain(query) && isPlain(query.properties)) {
      const required = Array.isArray(query.required) ? query.required : [];
      for (const [name, schema] of Object.entries(query.properties)) {
        parameters.push({ name, in: 'query', required: required.includes(name), schema: mapRefs(schema, toComponent) });
      }
    }
    parameters.push({ $ref: '#/components/parameters/AnyDartClient' });
    if (c.method !== 'GET') parameters.push({ $ref: '#/components/parameters/IdempotencyKey' });

    /** @type {Record<string, object>} */
    const responses = {};
    if (c.produces === 'ndjson') {
      responses['200'] = {
        description: 'A stream of events, one JSON object per line.',
        content: { 'application/x-ndjson': { schema: component(STREAM_UNION[/** @type {'match'} */ (c.stream)]) } },
      };
    } else if (c.produces === 'binary') {
      responses['200'] = { description: 'A file.', content: { 'application/octet-stream': {} } };
    } else {
      for (const status of Object.keys(c.responses ?? {}).sort((a, b) => Number(a) - Number(b))) {
        responses[status] = {
          description: status === '202' ? 'Accepted.' : 'OK.',
          content: { 'application/json': { schema: component(status === '200' ? `${n}Response` : `${n}Response${status}`) } },
        };
      }
    }
    responses.default = errorDefault;

    /** @type {Record<string, unknown>} */
    const op = { operationId: c.id, summary: c.summary, tags: [c.group], security: securityOf(c), parameters };
    if (request.body !== undefined) {
      op.requestBody = {
        required: hasRequired(deref(request.body, defs)),
        content: { 'application/json': { schema: component(`${n}Request`) } },
      };
    }
    op.responses = responses;
    op['x-anydart-device'] = c.device === true;
    op['x-anydart-hub'] = c.when;
    if ((c.errors ?? []).length > 0) op['x-anydart-errors'] = c.errors;
    if ((c.reasons ?? []).length > 0) op['x-anydart-reasons'] = c.reasons;

    const url = urlOf(c.path);
    paths[url] ??= {};
    paths[url][c.method.toLowerCase()] = op;
  }

  // The transitive closure of the references, in `$defs` order.
  for (let pending = [...reached]; pending.length > 0;) {
    const name = /** @type {string} */ (pending.pop());
    for (const r of refsIn(defs[name])) {
      if (!r.startsWith(local)) continue;
      const next = r.slice(local.length);
      if (!reached.has(next)) {
        reached.add(next);
        pending.push(next);
      }
    }
  }
  /** @type {Record<string, object>} */
  const schemas = {};
  for (const [name, schema] of Object.entries(defs)) {
    if (reached.has(name)) schemas[name] = mapRefs(schema, toComponent);
  }

  const document = {
    openapi: '3.1.0',
    info: {
      title: 'AnyDart Match API',
      version: set.API_VERSION ?? API_VERSION,
      summary: 'The client API of a hub.',
      license: { name: 'Apache-2.0', identifier: 'Apache-2.0' },
    },
    jsonSchemaDialect: 'https://json-schema.org/draft/2020-12/schema',
    servers: [{ url: 'https://hub.example' }],
    tags: tags.map((name) => ({ name })),
    paths,
    components: {
      schemas,
      parameters: {
        IdempotencyKey: {
          name: 'Idempotency-Key', in: 'header', required: false,
          schema: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,64}$' },
        },
        AnyDartClient: {
          name: 'AnyDart-Client', in: 'header', required: false,
          schema: { type: 'string', pattern: '^[a-z0-9_-]{1,40}/[A-Za-z0-9._-]{1,40}$' },
        },
      },
      securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } },
    },
  };
  return { path: OPENAPI_PATH, text: stableJson(document) };
}

// ---------------------------------------------------------------------------------------------------------
// The additive-only check. `--freeze` writes the baseline once; with the baseline
// present every run compares the data with it and refuses a change that is not additive.

/** Changes the design itself schedules after the freeze; a difference at a listed place is not reported.
 *  An entry is added only in a pull request that cites the design section that schedules the change.
 *  @type {{ def: string, pointer: string, why: string }[]} */
export const ADDITIVE_ALLOW = [
  { def: 'RulesX01Input', pointer: '/properties/visit_seconds', why: 'visit_seconds: a rules field scheduled for a later 0.2 release' },
  { def: 'RulesCricketInput', pointer: '/properties/visit_seconds', why: 'visit_seconds: a rules field scheduled for a later 0.2 release' },
  { def: 'RulesX01', pointer: '/properties/visit_seconds', why: 'visit_seconds: a rules field scheduled for a later 0.2 release' },
  { def: 'RulesCricket', pointer: '/properties/visit_seconds', why: 'visit_seconds: a rules field scheduled for a later 0.2 release' },
  { def: 'ReportCreateRequest', pointer: '/properties/target/oneOf', why: 'chat target and optional match on player target' },
  { def: 'EventLegWon', pointer: '/properties/data/properties/winner', why: 'leg_won.winner: null for a tied leg' },
  { def: 'MatchView', pointer: '/properties/state', why: 'state: null during play of a game with a secret prepare member' },
  { def: 'MatchGetResponse', pointer: '/properties/state', why: 'state: null during play of a game with a secret prepare member' },
  { def: 'EventDart', pointer: '/properties/data/properties/state', why: 'state: null during play of a game with a secret prepare member' },
  { def: 'EventDartUpdated', pointer: '/properties/data/properties/state', why: 'state: null during play of a game with a secret prepare member' },
  { def: 'EventDartRemoved', pointer: '/properties/data/properties/state', why: 'state: null during play of a game with a secret prepare member' },
  { def: 'EventLegStarted', pointer: '/properties/data/properties/state', why: 'state: null during play of a game with a secret prepare member' },
  { def: 'EventVisitClosed', pointer: '/properties/data/properties/state', why: 'state: null during play of a game with a secret prepare member' },
  { def: 'EventVisitAmended', pointer: '/properties/data/properties/state', why: 'state: null during play of a game with a secret prepare member' },
];

/** The keywords that are not compared (descriptions are not compared). */
const DOC_KEYWORDS = ['description', 'title'];
/** Keywords whose value is one schema, a list of schemas, or a map of name -> schema. */
const SUB_ONE = ['items', 'additionalProperties', 'propertyNames'];
const SUB_LIST = ['anyOf', 'oneOf', 'allOf'];

/**
 * A deep copy of a schema without its `description` and `title` keywords. A member named `title` inside
 * `properties` is a property, not a keyword, and stays.
 * @param {unknown} schema @returns {unknown}
 */
function withoutDocs(schema) {
  if (!isPlain(schema)) return structuredClone(schema);
  /** @type {Record<string, unknown>} */
  const copy = {};
  for (const [key, value] of Object.entries(schema)) {
    if (DOC_KEYWORDS.includes(key)) continue;
    if (key === 'properties' && isPlain(value)) {
      copy[key] = Object.fromEntries(Object.entries(value).map(([name, sub]) => [name, withoutDocs(sub)]));
    } else if (SUB_ONE.includes(key)) copy[key] = withoutDocs(value);
    else if (SUB_LIST.includes(key) && Array.isArray(value)) copy[key] = value.map(withoutDocs);
    else copy[key] = structuredClone(value);
  }
  return copy;
}

/**
 * The frozen form of the data: calls, events, error codes, reasons, notice codes, capabilities, $defs.
 * Messages, summaries, descriptions and `when` are left out (they are not compared).
 * @param {object} data  an ApiDataSet
 * @returns {object}
 */
export function baselineOf(data) {
  const set = /** @type {any} */ (data);
  /** @type {Record<string, object>} */
  const calls = {};
  for (const c of set.calls) {
    const n = pascalName(c.id);
    const request = /** @type {Record<string, unknown>} */ (c.request ?? {});
    calls[c.id] = {
      method: c.method, path: c.path, auth: c.auth, scope: c.scope ?? null, device: c.device === true,
      public: c.public === true, produces: c.produces ?? 'json', stream: c.stream ?? null,
      idempotency: c.idempotency === true,
      request: Object.fromEntries([['params', 'Params'], ['query', 'Query'], ['body', 'Request']]
        .filter(([part]) => request[part] !== undefined).map(([part, tail]) => [part, `${n}${tail}`])),
      responses: Object.fromEntries(Object.keys(c.responses ?? {}).sort((a, b) => Number(a) - Number(b))
        .map((status) => [status, status === '200' ? `${n}Response` : `${n}Response${status}`])),
    };
  }
  /** @type {Record<string, object>} */
  const events = {};
  for (const e of set.events) {
    events[e.type] = {
      stream: e.stream, durable: e.durable, first_line: e.first_line === true, also: [...(e.also ?? [])],
      schema: `Event${pascalName(e.type)}`,
    };
  }
  const errors = set.errors ?? {};
  return {
    $comment: 'Written once by node conformance/gen-match.mjs --freeze. Changes within /api/v0 are '
      + 'additive only: a breaking change goes under /api/v1, not into a new freeze.',
    api_version: set.API_VERSION ?? API_VERSION,
    schema_id: set.schemaDocument?.$id ?? null,
    calls,
    events,
    codes: Object.fromEntries(Object.entries(errors.codes ?? {}).map(([code, e]) => [code, /** @type {any} */ (e).status])),
    reasons: Object.keys(errors.reasons ?? {}),
    notices: Object.keys(errors.notices ?? {}),
    capabilities: (set.capabilities ?? []).map((/** @type {any} */ c) => c.name),
    $defs: Object.fromEntries(Object.entries(set.schemaDocument?.$defs ?? {}).map(([name, s]) => [name, withoutDocs(s)])),
  };
}

/** @param {unknown} value @returns {string} JSON with the members of every object in name order */
function canonicalJson(value) {
  return JSON.stringify(value, (_key, v) => (isPlain(v)
    ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]]))
    : v));
}

/** Equal as JSON, member order aside. @param {unknown} a @param {unknown} b @returns {boolean} */
function sameJson(a, b) {
  return canonicalJson(a) === canonicalJson(b);
}

/** @param {string} segment @returns {string} a JSON pointer segment */
function pointerSegment(segment) {
  return segment.replaceAll('~', '~0').replaceAll('/', '~1');
}

/** @param {unknown} value @returns {string} */
function shown(value) {
  return value === undefined ? '(none)' : JSON.stringify(value);
}

/**
 * The `$defs` names that a request schema reaches and those that a response or event schema reaches, following
 * the local `$ref`s of the frozen form.
 * @param {any} frozen @returns {{ request: Set<string>, response: Set<string> }}
 */
function reachOf(frozen) {
  const defs = /** @type {Record<string, unknown>} */ (frozen.$defs ?? {});
  const local = `${frozen.schema_id ?? ''}#/$defs/`;
  /** @param {unknown[]} roots @returns {Set<string>} */
  const close = (roots) => {
    /** @type {Set<string>} */
    const seen = new Set();
    const queue = roots.filter((r) => typeof r === 'string' && Object.hasOwn(defs, r));
    while (queue.length > 0) {
      const name = /** @type {string} */ (queue.pop());
      if (seen.has(name)) continue;
      seen.add(name);
      for (const m of JSON.stringify(defs[name]).matchAll(/"\$ref":"([^"]*)"/g)) {
        const target = m[1].startsWith(local) ? m[1].slice(local.length) : null;
        if (target !== null && Object.hasOwn(defs, target)) queue.push(target);
      }
    }
    return seen;
  };
  const calls = Object.values(/** @type {Record<string, any>} */ (frozen.calls ?? {}));
  return {
    request: close(calls.flatMap((c) => Object.values(c.request ?? {}))),
    response: close([
      ...calls.flatMap((c) => Object.values(c.responses ?? {})),
      ...Object.values(/** @type {Record<string, any>} */ (frozen.events ?? {})).map((e) => e.schema),
      ...Object.keys(defs).filter((n) => n.endsWith('StreamEvent')),
    ]),
  };
}

/**
 * Compares one schema under the request rule: a removed property, a property's schema changed
 * other than by a longer `enum`, a new `required` member or a changed `additionalProperties` is a problem.
 * @param {unknown} a  baseline @param {unknown} b  current @param {string} at  JSON pointer
 * @param {(at: string, what: string) => void} problem
 */
function compareRequest(a, b, at, problem) {
  if (!isPlain(a) || !isPlain(b)) {
    if (!sameJson(a, b)) problem(at, `changed from ${shown(a)} to ${shown(b)}`);
    return;
  }
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) {
    const x = a[key];
    const y = b[key];
    const here = `${at}/${key}`;
    if (key === 'properties' && isPlain(x) && isPlain(y)) {
      for (const [name, sub] of Object.entries(x)) {
        const place = `${here}/${pointerSegment(name)}`;
        if (!Object.hasOwn(y, name)) problem(place, 'property removed');
        else compareRequest(sub, y[name], place, problem);
      }
    } else if (key === 'required') {
      const before = Array.isArray(x) ? x : [];
      for (const name of Array.isArray(y) ? y : []) {
        if (!before.includes(name)) problem(here, `new required member ${name}`);
      }
    } else if (key === 'additionalProperties') {
      if (!sameJson(x, y)) problem(here, `additionalProperties changed from ${shown(x)} to ${shown(y)}`);
    } else if (key === 'enum' && Array.isArray(x) && Array.isArray(y)) {
      const lost = x.filter((v) => !y.some((w) => sameJson(v, w)));
      if (lost.length > 0) problem(here, `enum lost ${lost.map(shown).join(', ')}`);
    } else if ((key === 'items' || key === 'propertyNames') && isPlain(x) && isPlain(y)) {
      compareRequest(x, y, here, problem);
    } else if (SUB_LIST.includes(key) && Array.isArray(x) && Array.isArray(y) && x.length === y.length) {
      x.forEach((sub, i) => compareRequest(sub, y[i], `${here}/${i}`, problem));
    } else if (!sameJson(x, y)) {
      problem(here, `${key} changed from ${shown(x)} to ${shown(y)}`);
    }
  }
}

/**
 * Compares one schema under the response rule: a removed property, a changed `type`, `const`,
 * `pattern` or `$ref`, a member removed from `required` or an `enum` that lost a value is a problem; an `enum`
 * that gained values, or a new alternative of `anyOf` / `oneOf`, is a note.
 * @param {unknown} a  baseline @param {unknown} b  current @param {string} at  JSON pointer
 * @param {(at: string, what: string) => void} problem @param {(at: string, what: string) => void} note
 */
function compareResponse(a, b, at, problem, note) {
  if (!isPlain(a) || !isPlain(b)) {
    if (!sameJson(a, b)) problem(at, `changed from ${shown(a)} to ${shown(b)}`);
    return;
  }
  for (const key of ['type', 'const', 'pattern', '$ref']) {
    if (!sameJson(a[key], b[key])) problem(`${at}/${key}`, `${key} changed from ${shown(a[key])} to ${shown(b[key])}`);
  }
  if (Array.isArray(a.required)) {
    const after = Array.isArray(b.required) ? b.required : [];
    for (const name of a.required) {
      if (!after.includes(name)) problem(`${at}/required`, `member ${name} removed from required`);
    }
  }
  if (Array.isArray(a.enum)) {
    if (Array.isArray(b.enum)) {
      const lost = a.enum.filter((v) => !b.enum.some((/** @type {unknown} */ w) => sameJson(v, w)));
      const gained = b.enum.filter((/** @type {unknown} */ w) => !a.enum.some((v) => sameJson(v, w)));
      if (lost.length > 0) problem(`${at}/enum`, `enum lost ${lost.map(shown).join(', ')}`);
      if (gained.length > 0) note(`${at}/enum`, `enum gained ${gained.map(shown).join(', ')}`);
    } else {
      note(`${at}/enum`, 'enum removed: any value of the type may appear');
    }
  }
  if (isPlain(a.properties)) {
    const after = isPlain(b.properties) ? b.properties : {};
    for (const [name, sub] of Object.entries(a.properties)) {
      const place = `${at}/properties/${pointerSegment(name)}`;
      if (!Object.hasOwn(after, name)) problem(place, 'property removed');
      else compareResponse(sub, after[name], place, problem, note);
    }
  }
  for (const key of SUB_ONE) {
    if (isPlain(a[key]) && isPlain(b[key])) compareResponse(a[key], b[key], `${at}/${key}`, problem, note);
  }
  for (const key of SUB_LIST) {
    const x = a[key];
    const y = b[key];
    if (!Array.isArray(x)) continue;
    const list = Array.isArray(y) ? y : [];
    x.forEach((sub, i) => {
      if (i < list.length) compareResponse(sub, list[i], `${at}/${key}/${i}`, problem, note);
      else problem(`${at}/${key}/${i}`, `${key} alternative removed`);
    });
    if (list.length > x.length) note(`${at}/${key}`, `${list.length - x.length} new ${key} alternative(s)`);
  }
}

/**
 * The comparison behind `additiveProblems`, with the notes (changes clients must tolerate) kept apart.
 * @param {object} baseline  the frozen form (`baselineOf`) @param {object} current  the same of the current data
 * @returns {{ problems: string[], notes: string[] }}
 */
export function additiveCompare(baseline, current) {
  const old = /** @type {any} */ (baseline);
  const now = /** @type {any} */ (current);
  /** @type {string[]} */
  const problems = [];
  /** @type {string[]} */
  const notes = [];
  const allowed = (/** @type {string} */ def, /** @type {string} */ at) => ADDITIVE_ALLOW
    .some((e) => e.def === def && (at === e.pointer || at.startsWith(`${e.pointer}/`)));

  // Calls.
  const CALL_FIELDS = ['method', 'path', 'auth', 'scope', 'device', 'public', 'produces', 'stream'];
  for (const [id, c] of Object.entries(/** @type {Record<string, any>} */ (old.calls ?? {}))) {
    const d = now.calls?.[id];
    if (d === undefined) {
      problems.push(`call ${id}: removed`);
      continue;
    }
    for (const field of CALL_FIELDS) {
      if (!sameJson(c[field], d[field])) problems.push(`call ${id}: ${field} changed from ${shown(c[field])} to ${shown(d[field])}`);
    }
    if (c.idempotency === true && d.idempotency !== true) problems.push(`call ${id}: idempotency changed from true to false`);
    for (const part of ['params', 'query', 'body']) {
      const before = c.request?.[part];
      const after = d.request?.[part];
      if (before !== undefined && after === undefined) problems.push(`call ${id}: request ${part} removed`);
      if (before === undefined && after !== undefined) {
        const required = now.$defs?.[after]?.required;
        if (Array.isArray(required) && required.length > 0) {
          problems.push(`call ${id}: new request ${part} with required members ${required.join(', ')}`);
        }
      }
    }
    const before = Object.keys(c.responses ?? {});
    const after = Object.keys(d.responses ?? {});
    for (const status of before) if (!after.includes(status)) problems.push(`call ${id}: response ${status} removed`);
    for (const status of after) if (!before.includes(status)) problems.push(`call ${id}: new response status ${status}`);
  }

  // Events.
  for (const [type, e] of Object.entries(/** @type {Record<string, any>} */ (old.events ?? {}))) {
    const d = now.events?.[type];
    if (d === undefined) {
      problems.push(`event ${type}: removed`);
      continue;
    }
    for (const field of ['stream', 'durable', 'first_line']) {
      if (!sameJson(e[field], d[field])) problems.push(`event ${type}: ${field} changed from ${shown(e[field])} to ${shown(d[field])}`);
    }
    for (const s of e.also ?? []) if (!(d.also ?? []).includes(s)) problems.push(`event ${type}: also ${s} removed`);
  }

  // Error codes, reasons, notice codes, capabilities.
  for (const [code, status] of Object.entries(/** @type {Record<string, number>} */ (old.codes ?? {}))) {
    const after = now.codes?.[code];
    if (after === undefined) problems.push(`error code ${code}: removed`);
    else if (after !== status) problems.push(`error code ${code}: status changed from ${status} to ${after}`);
  }
  for (const [list, label] of [['reasons', 'not_now reason'], ['notices', 'notice code'], ['capabilities', 'capability']]) {
    for (const name of old[list] ?? []) if (!(now[list] ?? []).includes(name)) problems.push(`${label} ${name}: removed`);
  }

  // $defs, each under the rule of what reaches it in the baseline. The `<Stream>StreamEvent` unions and the
  // `type`, `at` and `seq` of an `Event<Type>` follow from the event entries, compared above (a new event or a
  // new `also` entry changes them); of an event only its `data` is compared here.
  const reach = reachOf(old);
  const eventDefs = new Set(Object.values(/** @type {Record<string, any>} */ (old.events ?? {})).map((e) => e.schema));
  for (const [name, schema] of Object.entries(/** @type {Record<string, any>} */ (old.$defs ?? {}))) {
    if (name.endsWith('StreamEvent')) continue;
    if (!Object.hasOwn(now.$defs ?? {}, name)) {
      problems.push(`$defs/${name}: removed`);
      continue;
    }
    const say = (/** @type {string[]} */ into) => (/** @type {string} */ at, /** @type {string} */ what) => {
      if (allowed(name, at)) return;
      const line = `$defs/${name}${at}: ${what}`;
      if (!into.includes(line)) into.push(line);
    };
    if (eventDefs.has(name)) {
      const data = '/properties/data';
      compareResponse(schema.properties?.data, now.$defs[name].properties?.data, data, say(problems), say(notes));
      continue;
    }
    const isRequest = reach.request.has(name);
    if (isRequest) compareRequest(schema, now.$defs[name], '', say(problems));
    if (reach.response.has(name) || !isRequest) compareResponse(schema, now.$defs[name], '', say(problems), say(notes));
  }
  return { problems, notes };
}

/**
 * One line per change that is not additive.
 * @param {object} baseline  the frozen form (`baselineOf`) @param {object} current  the same of the current data
 * @returns {string[]}
 */
export function additiveProblems(baseline, current) {
  return additiveCompare(baseline, current).problems;
}

/**
 * @param {{ repoRoot: string, check: boolean, freeze?: boolean, log?: (line: string) => void }} opts
 *   freeze: write the baseline file from the current data instead of the artefacts
 * @returns {Promise<{ code: 0 | 1 | 2, stale: string[], written: string[], problems: string[] }>}
 */
export async function run(opts) {
  const log = opts.log ?? ((/** @type {string} */ line) => console.log(line));
  const baselineFile = path.join(opts.repoRoot, ...BASELINE_PATH.split('/'));
  if (opts.freeze && existsSync(baselineFile)) {
    const line = `${BASELINE_PATH} exists: /api/v0 is frozen, a breaking change goes under /api/v1`;
    process.stderr.write(`${line}\n`);
    return { code: 2, stale: [], written: [], problems: [line] };
  }
  const { artefacts, problems } = await buildArtefacts({ repoRoot: opts.repoRoot });
  if (problems.length > 0) {
    for (const line of problems) process.stderr.write(`${line}\n`);
    return { code: 2, stale: [], written: [], problems };
  }
  // The data module that buildArtefacts imported and validated: Node returns the cached module for the URL.
  const current = baselineOf(await import(pathToFileURL(path.resolve(opts.repoRoot, DATA_MODULE)).href));
  if (opts.freeze) {
    writeFileSync(baselineFile, stableJson(current));
    log(`wrote ${BASELINE_PATH}`);
    return { code: 0, stale: [], written: [BASELINE_PATH], problems: [] };
  }

  // With the baseline present, a change that is not additive stops the run.
  if (existsSync(baselineFile)) {
    /** @type {object} */
    let baseline;
    try {
      baseline = JSON.parse(readFileSync(baselineFile, 'utf8'));
    } catch (err) {
      const line = `${BASELINE_PATH}: ${err instanceof Error ? err.message : String(err)}`;
      process.stderr.write(`${line}\n`);
      return { code: 2, stale: [], written: [], problems: [line] };
    }
    const compared = additiveCompare(baseline, current);
    // Notes go to standard error, so that the lines a caller compares (`log`) do not change when an output
    // enum gains a value, a change the additive rule allows.
    for (const line of compared.notes) process.stderr.write(`note: ${line} (clients must tolerate it)\n`);
    if (compared.problems.length > 0) {
      for (const line of compared.problems) process.stderr.write(`not additive: ${line}\n`);
      return { code: 2, stale: [], written: [], problems: compared.problems };
    }
  }
  if (!artefacts.some((a) => a.path === SPEC_PATH)) log(SPEC_SKIPPED);

  // Step 4: compare with the files on disk.
  /** @type {string[]} */
  const stale = [];
  /** @type {string[]} */
  const written = [];
  for (const artefact of artefacts) {
    const file = path.join(opts.repoRoot, ...artefact.path.split('/'));
    const current = existsSync(file) ? readFileSync(file, 'utf8') : null;
    if (current === artefact.text) continue;
    if (opts.check) {
      stale.push(artefact.path);
    } else {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, artefact.text);
      written.push(artefact.path);
    }
  }

  // Step 5.
  if (opts.check && stale.length > 0) {
    for (const p of stale) log(`stale: ${p}`);
    log('run: node conformance/gen-match.mjs');
    return { code: 1, stale, written, problems: [] };
  }
  if (written.length > 0) for (const p of written) log(`wrote ${p}`);
  else log('up to date');
  return { code: 0, stale, written, problems: [] };
}

/** @param {string[]} args @returns {{ check: boolean, freeze: boolean, root: string } | null}  null: not understood */
function parseArgs(args) {
  let check = false;
  let freeze = false;
  let root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--check') check = true;
    else if (args[i] === '--freeze') freeze = true;
    else if (args[i] === '--root' && i + 1 < args.length) root = path.resolve(args[(i += 1)]);
    else return null;
  }
  if (check && freeze) return null;
  return { check, freeze, root };
}

// import.meta.main where Node has it (22.18, 24.2). Older Node: argv[1] resolved through symlinks and compared
// as a path (a plain compare of URLs fails through a symlink, a space in the folder or a Windows path, and the
// CLI would do nothing and exit 0).
const isMain = import.meta.main ?? (() => {
  try {
    return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (isMain) {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed === null) {
    process.stderr.write(`${USAGE}\n`);
    process.exitCode = 2;
  } else {
    const result = await run({ repoRoot: parsed.root, check: parsed.check, freeze: parsed.freeze });
    process.exitCode = result.code;
  }
}
