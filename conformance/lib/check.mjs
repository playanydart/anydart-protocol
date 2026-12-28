// Checks AnyDart Protocol messages against lib/rules.mjs: each message's fields (required, optional, conditional,
// forbidden) and the session's behaviour (replies, cycles, revs, takeouts, score consistency). Used live (the kit
// talking to a scorer or host) and offline (a session log).
import { BEHAVIOUR, CONDITIONS, DART, ENVELOPE, HOST_BEHAVIOUR, MESSAGES, SCORE, WIRE_VERSION, parseReq } from './rules.mjs';

const SCORER_REPLIES = new Set(['handshake_ack', 'status', 'pong', 'ack', 'error', 'evidence']);
const EVENTS = new Set(['dart', 'dart_updated', 'unlocated', 'takeout_started', 'takeout_completed', 'visit_total', 'button']);
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})$/;
const HEX_COLOR = /^#[0-9A-Fa-f]{6}$/;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const RULE_TEXT = Object.fromEntries([...BEHAVIOUR, ...HOST_BEHAVIOUR].map((b) => [b.id, b]));
const fieldText = (rule) => (rule.startsWith('F:') ? `the field \`${rule.slice(2)}\` as the section 18 table says` : rule === 'U:types' ? 'message types the spec defines' : rule);

/** Does value v have type t? Returns null when fine, else what's wrong. Nested darts/scores report through sub. */
function typeError(t, v, sub) {
  if (t.endsWith('?')) { if (v === null) return null; t = t.slice(0, -1); }
  if (v === null) return 'null';
  if (t.endsWith('[]')) {
    if (!Array.isArray(v)) return 'not an array';
    for (let i = 0; i < v.length; i++) { const e = typeError(t.slice(0, -2), v[i], sub && ((p, ...r) => sub(`[${i}]${p}`, ...r))); if (e) return `[${i}] ${e}`; }
    return null;
  }
  const [base, arg] = t.split(/:(.*)/s);
  switch (base) {
    case 'string': return typeof v === 'string' ? null : 'not a string';
    case 'id': return typeof v === 'string' && v.length ? null : 'not a non-empty string';
    case 'bool': return typeof v === 'boolean' ? null : 'not true/false';
    case 'iso': return typeof v === 'string' && ISO.test(v) && !Number.isNaN(Date.parse(v)) ? null : 'not an ISO-8601 time';
    case 'color': return typeof v === 'string' && HEX_COLOR.test(v) ? null : 'not #RRGGBB';
    case 'object': return isObj(v) ? null : 'not an object';
    case 'array': return Array.isArray(v) ? null : 'not an array';
    case 'int': case 'number': {
      if (typeof v !== 'number' || !Number.isFinite(v)) return 'not a number';
      if (base === 'int' && !Number.isInteger(v)) return 'not a whole number';
      if (arg) { const [lo, hi] = arg.split('..'); if ((lo !== '' && v < +lo) || (hi && v > +hi)) return `outside ${arg}`; }
      return null;
    }
    case 'enum': { const ok = arg.split('|'); return typeof v === 'string' && (ok.includes(v) || (ok.includes('x_*') && /^x_[a-z0-9]+_/.test(v))) ? null : `not one of ${arg.replaceAll('|', ', ')}`; }
    case 'const': return String(v) === arg ? null : `not "${arg}"`;
    case 'position': return isObj(v) && Number.isFinite(v.x_mm) && Number.isFinite(v.y_mm) ? null : 'not {x_mm, y_mm}';
    case 'polar': return isObj(v) && Number.isFinite(v.r_mm) && Number.isFinite(v.theta_deg) ? null : 'not {r_mm, theta_deg}';
    case 'score': if (!isObj(v)) return 'not an object'; sub?.('', SCORE, v); return null;
    case 'dart': if (!isObj(v)) return 'not an object'; sub?.('', DART, v); return null;
    default: throw new Error(`unknown type ${t}`);
  }
}

/** Values at a path ('a.b', 'a[].b'): [{ path, parent, key, present, value }], skipping missing parents. */
function at(data, path) {
  let nodes = [{ path: '', value: data }];
  const parts = path.split('.');
  parts.forEach((part, i) => {
    const arr = part.endsWith('[]');
    const key = arr ? part.slice(0, -2) : part;
    const next = [];
    for (const n of nodes) {
      if (!isObj(n.value)) continue;
      const p = n.path ? `${n.path}.${key}` : key;
      const present = key in n.value && n.value[key] !== undefined;
      if (arr) { if (Array.isArray(n.value[key])) n.value[key].forEach((v, j) => next.push({ path: `${p}[${j}]`, value: v, present: true })); }
      else next.push({ path: p, value: n.value[key], present, last: i === parts.length - 1 });
    }
    nodes = next;
  });
  return nodes;
}

export class Checker {
  /** subject: 'scorer' (the kit is the host) or 'host' (the kit is the scorer). */
  constructor({ subject = 'scorer', remote = false, replyMs = 2000 } = {}) {
    Object.assign(this, { subject, remote, replyMs });
    this.results = new Map();          // rule -> { rule, level, section, text, pass, fail, warn, examples[] }
    this.ctx = { caps: {}, profiles: new Set(), extensions: new Set(), remote, hello: null, command: null };
    this.seen = { count: 0, ids: new Set(), lastSeq: null, handshook: false };
    this.pending = new Map();          // command id -> { type, data, at }
    this.cycle = null;                 // { id, rev, darts: Map id -> {rev, n} , order: [] }
    this.previous = null;
    this.awaitNewCycle = null;         // the cycle id a takeout ended
    this.darts = new Map();            // every dart seen: id -> { cycle_id, rev, score }
  }

  // ---- results ---------------------------------------------------------------------------------------------------

  note(rule, level, ok, detail = '', where = null) {
    const b = RULE_TEXT[rule];
    const r = this.results.get(rule) ?? { rule, level, section: b?.section ?? (rule.startsWith('F:') ? '18' : null), text: b?.text ?? fieldText(rule), pass: 0, fail: 0, examples: [] };
    if (b) r.level = b.level;
    if (ok) r.pass += 1; else { r.fail += 1; if (r.examples.length < 5) r.examples.push(where ? `${where}: ${detail}` : detail); }
    this.results.set(rule, r);
    return ok;
  }

  /** Mark a rule as not checked in this run (with why). */
  skip(rule, why) { if (!this.results.has(rule)) this.results.set(rule, { rule, level: RULE_TEXT[rule]?.level ?? 'MUST', section: RULE_TEXT[rule]?.section, text: RULE_TEXT[rule]?.text ?? rule, pass: 0, fail: 0, skipped: why, examples: [] }); }

  summary() {
    const all = [...this.results.values()];
    const failed = all.filter((r) => r.fail > 0);
    return { must_failed: failed.filter((r) => r.level === 'MUST'), should_failed: failed.filter((r) => r.level === 'SHOULD'),
      passed: all.filter((r) => !r.fail && r.pass), skipped: all.filter((r) => r.skipped && !r.pass && !r.fail), all };
  }

  // ---- fields ------------------------------------------------------------------------------------------------------

  /** Check data against a field table. msgType names the rule: F:<type>.<path>. */
  fields(msgType, table, data, where, prefix = '') {
    for (const [path, type, reqText] of table) {
      const req = parseReq(reqText);
      const nodes = at(data, path);
      for (const n of nodes) {
        const cond = req.cond ? CONDITIONS[req.cond].test(data, this.ctx) : true;
        const level = (req.negate ? !cond : cond) ? req.level : req.otherwise;
        const rule = `F:${msgType}.${prefix}${path}`;
        const nullable = type.endsWith('?');
        if (n.present && n.value === null && !nullable && level !== 'R') n.present = false;   // null = absent
        const empty = (Array.isArray(n.value) && !n.value.length) || (isObj(n.value) && !Object.keys(n.value).length);
        const has = n.present && n.value !== null && !empty;
        if (level === 'R' && !n.present) this.note(rule, 'MUST', false, `missing ${prefix}${n.path}${req.cond ? ` (${CONDITIONS[req.cond].text})` : ''}`, where);
        else if (level === 'S' && !n.present) this.note(rule, 'SHOULD', false, `missing ${prefix}${n.path}`, where);
        else if (level === 'X' && has) this.note(rule, 'MUST', false, `${prefix}${n.path} must not be sent${req.cond ? ` unless ${CONDITIONS[req.cond].text}` : ''}`, where);
        else if (n.present) {
          const nested = (p, tbl, v) => this.fields(msgType, tbl, v, where, `${prefix}${n.path}${p}.`);
          const e = typeError(type, n.value, nested);
          this.note(rule, 'MUST', !e, e ? `${prefix}${n.path} ${e} (got ${JSON.stringify(n.value)?.slice(0, 60)})` : '', where);
        }
      }
    }
  }

  // ---- messages from the subject -------------------------------------------------------------------------------------

  /** A message the implementation under test sent. Returns the parsed message or null. */
  receive(raw, now = Date.now()) {
    let m = raw;
    if (typeof raw === 'string') { try { m = JSON.parse(raw); } catch { this.note('B2', 'MUST', false, `not JSON: ${raw.slice(0, 60)}`); return null; } }
    const where = `#${this.seen.count + 1} ${m?.type ?? '?'}${m?.seq != null ? ` seq ${m.seq}` : ''}`;
    this.seen.count += 1;
    // envelope
    this.fields('envelope', ENVELOPE, m, where);
    this.note('B2', 'MUST', m?.v === WIRE_VERSION, `v is ${m?.v}`, where);
    if (m?.id) this.note('B2', 'MUST', !this.seen.ids.has(m.id), `id ${m.id} used twice`, where);
    this.seen.ids.add(m?.id);
    if (Number.isInteger(m?.seq)) {
      if (this.seen.lastSeq !== null) this.note('B3', 'SHOULD', m.seq === this.seen.lastSeq + 1, `seq ${m.seq} after ${this.seen.lastSeq}`, where);
      this.seen.lastSeq = m.seq;
    }
    if (this.subject === 'scorer') this._fromScorer(m, where, now);
    else this._fromHost(m, where);
    return m;
  }

  _fromScorer(m, where, now) {
    const first = this.seen.count === 1;
    if (first) this.note('B1', 'MUST', m.type === 'hello', `first message is ${m.type}`, where);
    const data = isObj(m.data) ? m.data : {};
    // replies
    let command = null;
    if (m.in_reply_to != null) {
      const p = this.pending.get(m.in_reply_to);
      if (!p) this.note('B4', 'MUST', false, `in_reply_to ${m.in_reply_to} answers no open command`, where);
      else {
        const spec = MESSAGES[p.type];
        const okType = m.type === 'error' || m.type === (spec?.reply ?? 'ack') || (m.type === 'ack' && !spec?.reply);
        this.note('B4', 'MUST', okType, `${p.type} answered with ${m.type} (expected ${spec?.reply ?? 'ack'} or error)`, where);
        this.note('B4', 'MUST', now - p.at <= this.replyMs, `${p.type} answered after ${now - p.at} ms`, where);
        this.pending.delete(m.in_reply_to);
        command = p;
      }
    } else if (SCORER_REPLIES.has(m.type) && !['status', 'error'].includes(m.type)) {
      this.note('B4', 'MUST', false, `${m.type} without in_reply_to`, where);
    }
    if (EVENTS.has(m.type) && m.in_reply_to != null) this.note('B4', 'MUST', false, `the event ${m.type} carries in_reply_to`, where);
    this.ctx.command = command;
    // before the handshake
    if (!first && !this.seen.handshook && EVENTS.has(m.type))
      this.note('B7', 'SHOULD', false, `${m.type} before the handshake was accepted`, where);
    // the message's own fields
    const spec = MESSAGES[m.type];
    if (/^x_[a-z0-9]+_/.test(m.type ?? '')) {
      const ns = m.type.split('_')[1];
      this.note('B8', 'MUST', this.ctx.extensions.has(ns) || ns === 'exp', `extension message ${m.type}, but ${ns} is not active`, where);
    } else if (!spec || spec.from !== 'scorer') {
      this.note('U:types', 'SHOULD', false, `unknown message type ${m.type} (hosts ignore it)`, where);
    } else {
      if (spec.needs) {
        if (spec.needs.startsWith('profile:')) {
          const prof = spec.needs.slice(8);
          if (!this.ctx.profiles.has(prof))
            this.note('B8', 'MUST', false, `${m.type} needs active profile ${prof}`, where);
        } else if (!this.ctx.caps[spec.needs]) {
          this.note('B8', 'MUST', false, `${m.type} needs capability ${spec.needs}`, where);
        }
      }
      if (m.type === 'hello') this._hello(data);
      this.fields(m.type, spec.dart ? DART : spec.fields, data, where);
      if (isObj(data.x)) for (const ns of Object.keys(data.x)) this.note('B8', 'MUST', this.ctx.extensions.has(ns), `x.${ns} sent but not active`, where);
      if (this.seen.handshook) this.note('B8', 'MUST', true);
    }
    // behaviour
    switch (m.type) {
      case 'handshake_ack':
        if (data.accepted) {
          this.seen.handshook = true;
          this.ctx.profiles = new Set(Object.keys(isObj(data.profiles) ? data.profiles : {}));
          this.ctx.extensions = new Set(Array.isArray(data.extensions) ? data.extensions : []);
          this.statusAfterHandshake = 'waiting';
        }
        break;
      case 'status': this._status(data, where, command); break;
      case 'dart': this._dart(data, where, true); break;
      case 'dart_updated': this._dart(data, where, false); break;
      case 'takeout_completed':
        if (this.cycle) this.note('B13', 'MUST', data.cycle_id === this.cycle.id, `ended ${data.cycle_id}, the current cycle is ${this.cycle.id}`, where);
        this.awaitNewCycle = data.cycle_id;
        this.lastTakeout = data;
        break;
      default: break;
    }
    if (m.type !== 'handshake_ack' && this.statusAfterHandshake === 'waiting') {
      this.note('B7', 'SHOULD', m.type === 'status', `the first message after handshake_ack is ${m.type}, not status`, where);
      this.statusAfterHandshake = 'done';
    }
  }

  _hello(d) {
    this.ctx.hello = d;
    this.ctx.caps = isObj(d.capabilities) ? d.capabilities : {};
    this.board = isObj(d.board) ? d.board : null;
  }

  _status(d, where, command) {
    const c = isObj(d.cycle) ? d.cycle : null;
    if (!c || typeof c.id !== 'string' || !Array.isArray(c.darts)) return;
    for (const dart of c.darts) if (isObj(dart)) this._dartFacts(dart, where);
    if (this.awaitNewCycle) {
      if (this.note('B13', 'MUST', c.id !== this.awaitNewCycle, `status after takeout_completed still shows cycle ${c.id}`, where)) {
        this.note('B13', 'MUST', c.darts.every((x) => x?.cycle_id === c.id), 'the new cycle holds darts of another cycle', where);
      }
      this.awaitNewCycle = null;
    }
    if (this.cycle && this.cycle.id === c.id) {
      this.note('B11', 'MUST', c.rev >= this.cycle.rev, `cycle.rev went from ${this.cycle.rev} to ${c.rev}`, where);
      const ids = c.darts.map((x) => x?.id);
      const missing = this.cycle.order.filter((id) => !ids.includes(id));
      this.note('B11', 'MUST', !missing.length, `status.cycle.darts lacks ${missing.join(', ')}`, where);
    } else if (this.cycle) {
      this.previous = this.cycle;
    }
    c.darts.forEach((x, i) => this.note('B11', 'MUST', x?.n === i + 1, `dart ${x?.id} has n ${x?.n} at position ${i + 1}`, where));
    this.cycle = { id: c.id, rev: c.rev, order: c.darts.map((x) => x?.id) };
    for (const x of c.darts) if (x?.id) this.darts.set(x.id, { cycle_id: x.cycle_id, rev: x.rev, score: x.score, source: x.source, state: x.state });
  }

  _dart(d, where, isNew) {
    this._dartFacts(d, where);
    const known = this.darts.get(d.id);
    if (isNew) {
      if (this.cycle && this.awaitNewCycle == null && d.cycle_id !== this.cycle.id && this.cycle.order.length)
        this.note('B11', 'MUST', false, `dart in cycle ${d.cycle_id} while ${this.cycle.id} is still open`, where);
      if (!this.cycle || this.cycle.id !== d.cycle_id) { if (this.cycle) this.previous = this.cycle; this.cycle = { id: d.cycle_id, rev: 0, order: [] }; this.awaitNewCycle = null; }
      if (!this.cycle.order.includes(d.id)) this.cycle.order.push(d.id);
    } else if (this.note('B12', 'MUST', !!known, `dart_updated for unknown dart ${d.id}`, where)) {
      this.note('B12', 'MUST', known.cycle_id === d.cycle_id, `dart ${d.id} moved from cycle ${known.cycle_id} to ${d.cycle_id}`, where);
      this.note('B12', 'MUST', d.rev > known.rev, `dart ${d.id} rev ${d.rev} after ${known.rev}`, where);
    }
    this.darts.set(d.id, { cycle_id: d.cycle_id, rev: d.rev, score: d.score, source: d.source, state: d.state });
    this.lastDart = d;
  }

  /** B9 (score consistency), B10 (position scores the same), B19 (bounce-outs have no position). */
  _dartFacts(d, where) {
    const s = d.score;
    if (isObj(s)) {
      const e = scoreProblem(s);
      this.note('B9', 'MUST', !e, `${s.label}: ${e}`, `${where} dart ${d.id}`);
    }
    if (d.miss_kind === 'bounce_out') this.note('B19', 'MUST', d.position == null, 'a bounce-out with a position', `${where} dart ${d.id}`);
    if (isObj(d.position) && isObj(s) && d.source === 'auto' && this.board && Number.isFinite(d.position.x_mm)) {
      const got = scoreOn(this.board, d.position.x_mm, d.position.y_mm);
      if (got && !got.nearEdge) {
        const same = got.segment === s.segment && sameRing(got.ring, s.ring);
        const seenMiss = s.ring === 'miss' && got.ring === 'miss';
        this.note('B10', 'SHOULD', same || seenMiss, `position (${d.position.x_mm}, ${d.position.y_mm}) scores ${got.label} on the declared board, the dart says ${s.label}`, `${where} dart ${d.id}`);
      }
    }
  }

  // ---- messages from a host under test ------------------------------------------------------------------------------

  _fromHost(m, where) {
    if (this.seen.count === 1) this.note('HR1', 'MUST', m.type === 'handshake', `the host's first message is ${m.type}`, where);
    const spec = MESSAGES[m.type];
    if (/^x_[a-z0-9]+_/.test(m.type ?? '')) return;
    if (!spec || spec.from !== 'host') { this.note('HR2', 'MUST', false, `${m.type} is not a host command`, where); return; }
    this.fields(m.type, spec.fields, isObj(m.data) ? m.data : {}, where);
    this.note('HR3', 'MUST', m.in_reply_to == null, 'commands carry in_reply_to: null', where);
  }

  // ---- what the kit sends -----------------------------------------------------------------------------------------

  /** A command the kit sent to the scorer: a reply is now due. */
  sent(m, now = Date.now()) { if (MESSAGES[m.type]?.from === 'host' || !MESSAGES[m.type]) this.pending.set(m.id, { type: m.type, data: m.data, at: now }); }

  /** Commands still unanswered after replyMs fail B4. */
  overdue(now = Date.now()) {
    for (const [id, p] of this.pending) if (now - p.at > this.replyMs) { this.note('B4', 'MUST', false, `no reply to ${p.type} (${id}) within ${this.replyMs} ms`); this.pending.delete(id); }
  }
}

// ---- score helpers --------------------------------------------------------------------------------------------------

const MULT = { inner_single: 1, outer_single: 1, single: 1, double: 2, triple: 3, outer_bull: 1, inner_bull: 2, miss: 0 };

/** What's wrong with a score object, or null. */
export function scoreProblem(s) {
  if (!(s.ring in MULT)) return `unknown ring ${s.ring}`;
  const bull = s.ring === 'outer_bull' || s.ring === 'inner_bull';
  if (bull && s.segment !== 25) return 'bulls are segment 25';
  if (!bull && s.ring !== 'miss' && !(s.segment >= 1 && s.segment <= 20)) return `segment ${s.segment} for a ${s.ring}`;
  if (s.ring === 'miss' && !(s.segment >= 0 && s.segment <= 20)) return 'a miss is segment 0-20';
  if (s.multiplier !== MULT[s.ring]) return `multiplier ${s.multiplier} for a ${s.ring} (expected ${MULT[s.ring]})`;
  if (s.total !== s.segment * s.multiplier) return `total ${s.total}, expected ${s.segment * s.multiplier}`;
  const label = expectedLabel(s);
  if (s.label !== label) return `label ${s.label}, expected ${label}`;
  return null;
}

export function expectedLabel(s) {
  if (s.ring === 'miss') return s.segment ? `M${s.segment}` : 'MISS';
  if (s.ring === 'inner_bull') return 'BULL';
  if (s.ring === 'outer_bull') return '25';
  return `${{ triple: 'T', double: 'D' }[s.ring] ?? 'S'}${s.segment}`;
}

const sameRing = (a, b) => a === b || (['inner_single', 'outer_single', 'single'].includes(a) && ['inner_single', 'outer_single', 'single'].includes(b));

/** Score a point on a declared board ({bull_inner_mm, ..., sectors}); nearEdge when within 0.5 mm of a ring or wire. */
export function scoreOn(b, x, y) {
  const R = ['bull_inner_mm', 'bull_outer_mm', 'triple_inner_mm', 'triple_outer_mm', 'double_inner_mm', 'double_outer_mm'].map((k) => b[k]);
  if (!R.every(Number.isFinite) || !Array.isArray(b.sectors) || b.sectors.length !== 20) return null;
  const [bi, bo, ti, to, di, dout] = R;
  const r = Math.hypot(x, y);
  const cw = (((90 - (Math.atan2(y, x) * 180) / Math.PI) % 360) + 360) % 360;
  const k = Math.floor((cw + 9) / 18) % 20;
  const segment = b.sectors[k];
  const off = Math.abs(((cw + 9) % 18) - 9);                          // degrees from the wedge's centre line
  const wire = r * Math.sin(((9 - off) * Math.PI) / 180);             // mm to the nearest radial wire
  const nearEdge = R.some((e) => Math.abs(r - e) < 0.5) || (r > bo && wire < 0.5);
  let ring;
  if (r <= bi) return { segment: 25, ring: 'inner_bull', label: 'BULL', nearEdge };
  if (r <= bo) return { segment: 25, ring: 'outer_bull', label: '25', nearEdge };
  if (r > dout) ring = 'miss';
  else if (r >= ti && r <= to) ring = 'triple';
  else if (r >= di) ring = 'double';
  else ring = r < ti ? 'inner_single' : 'outer_single';
  return { segment, ring, label: expectedLabel({ segment, ring }), nearEdge };
}
