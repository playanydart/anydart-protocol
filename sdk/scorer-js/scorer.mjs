// The scorer side of the AnyDart Scorer Protocol (spec/scorer-protocol-v0.md). A host (a game app) connects here, at
// ws://host:port/anydart. Your program reports the board, every dart until the darts are pulled, with dart(),
// takeoutStarted(), takeout() and setState(). The host's corrections (edit_dart, reject_dart, add_dart, takeout) are
// kept here, so your detection does not have to deal with them.
import { randomUUID } from 'node:crypto';
import { WebSocketServer } from 'ws';
import { G, ORDER, representativePoint, score, scoreAt } from './board.mjs';

const RINGS = new Set(['inner_single', 'outer_single', 'single', 'double', 'triple', 'outer_bull', 'inner_bull', 'miss']);
const HIGHLIGHT_RINGS = new Set([...RINGS, 'all']);
const EFFECTS = new Set(['celebrate', 'warn', 'attention', 'idle']);
const BUTTON_NAMES = new Set(['next', 'undo', 'menu']);
const HEX_COLOR = /^#[0-9A-Fa-f]{6}$/;
const PROFILE_HANDLER_TIMEOUT_MS = 1500;
const r2 = (v) => Math.round(v * 100) / 100;
const newId = () => randomUUID().replaceAll('-', '').slice(0, 12);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isHexColor = (v) => typeof v === 'string' && HEX_COLOR.test(v);

export class Scorer {
  /** scorer: { kind?, vendor, model, version, device_id? } as hello says it; log: a line logger (null: quiet);
   *  capabilities: overrides on the defaults (e.g. positions: false, removal_detection: false, confidence: true);
   *  board: optional board config ({ type, radius_mm, board_radius_mm?, sectors?, ... });
   *  profiles: flat profile metadata advertised in hello.profiles (e.g. { health: { v: 1 }, inputs: { v: 1, buttons: ['next'] } });
   *  allowedOrigins: web pages that may connect, e.g. ['https://app.example'] (default: none, so no website can add darts);
   *  onOutput(type, data): handler for outputs profile commands (highlight, play_effect, set_light);
   *  onControl(type, data): handler for control profile commands (restart).
   *  Async handlers should resolve once the work is accepted (not after a slow reconnect completes); handlers
   *  that do not settle within 1500 ms fail with error: internal so the scorer meets rule B4's 2 s reply limit. */
  constructor({ host = '127.0.0.1', port = 8788, path = '/anydart', scorer, log = console.log, capabilities = {},
    board = null, profiles = {}, extensions = [], allowedOrigins = [], onOutput = null, onControl = null } = {}) {
    Object.assign(this, {
      host, port, path, info: scorer, log: log ?? (() => {}),
      extraCapabilities: capabilities,
      capabilities: {
        positions: true, removal_detection: true, miss_detection: true, bounce_out_detection: false,
        fell_out_detection: false, unlocated_events: false, confidence: false, edit_dart: true, reject_dart: true,
        add_dart: true, takeout: true, hints: ['expect_darts'], simulate: false, ...capabilities,
      },
      boardConfig: board,
      profiles: isObj(profiles) ? { ...profiles } : {},
      extensions: Array.isArray(extensions) ? extensions.filter((e) => typeof e === 'string' && e) : [],
      allowedOrigins, onOutput, onControl,
    });
    this.clients = new Set();
    this.state = 'ready';
    this.reason = null;
    this.warnings = [];
    this.cycle = { id: newId(), rev: 0, darts: [] };
    this.previous = [];                       // the ended cycle's darts: still correctable
    this.hints = { expect_darts: null };
  }

  start() {
    return new Promise((resolve, reject) => {
      // No web page may join and add darts, unless allowedOrigins names it: a browser always sends an Origin, the app and
      // the test kit send none.
      this.wss = new WebSocketServer({ host: this.host, port: this.port, path: this.path,
        verifyClient: ({ req }, done) => (req.headers.origin === undefined || this.allowedOrigins.includes(req.headers.origin) ? done(true) : done(false, 403)) });
      this.wss.on('listening', () => { this.port = this.wss.address().port; resolve(this); });
      this.wss.on('error', reject);
      this.wss.on('connection', (ws) => this._connect(ws));
    });
  }

  close() {
    for (const c of this.clients) c.ws.close();
    return new Promise((resolve) => (this.wss ? this.wss.close(() => resolve()) : resolve()));
  }

  // ---- the board (your program) ----------------------------------------------------------------------

  /** A dart landed: score (v2) and/or position [x, y] mm (a score alone: drawn mid-bed when capabilities.positions is
   *  true; position and polar are omitted when it is false). A dart outside the doubles keeps its position too.
   *  missKind: 'outside' | 'bounce_out' for a missed dart; agreement: 'unanimous' | 'majority' | 'single_view' |
   *  'none' - how many of the cameras agreed (protocol v0.4, optional). */
  dart({ score: sc = null, position = null, confidence = 1, source = 'auto', missKind = null, agreement = null } = {}) {
    const hasPos = !!this.capabilities.positions;
    const s = sc ?? (hasPos && position ? scoreAt(...position) : score(0, 'miss'));
    const hit = s.ring !== 'miss';
    const d = { id: newId(), cycle_id: this.cycle.id, n: this.cycle.darts.length + 1, rev: 0, ts: new Date().toISOString(),
      state: hit ? 'in_board' : 'missed', score: s, source, corrected_from: null };
    if (hasPos) place(d, hit ? (position ?? representativePoint(s)) : missKind === 'bounce_out' ? null : position);
    if (this.capabilities.confidence) d.confidence = confidence;
    if (!hit && missKind) d.miss_kind = missKind;
    if (agreement) d.agreement = agreement;
    this.cycle.darts.push(d);
    this.cycle.rev += 1;
    if (this.state === 'ready') this.state = 'throwing';
    this._all('dart', d);
    this._status();
    return d;
  }

  /** A hand is at the board: the darts are being pulled. */
  takeoutStarted() {
    if (this.capabilities.removal_detection && this.cycle.darts.length) this._all('takeout_started', { cycle_id: this.cycle.id });
  }

  /** The darts are out (trigger: detected - your program saw it; command - the host said so; reset - hardware button fallback). */
  takeout(trigger = 'detected') {
    if (!this.cycle.darts.length && trigger !== 'command') return;
    const ended = this.cycle.id;
    const removed = this.cycle.darts.filter((d) => d.state === 'in_board').length;
    for (const d of this.cycle.darts) if (d.state === 'in_board') { d.state = 'removed'; d.rev += 1; }
    if (this.cycle.darts.length) this.previous = this.cycle.darts;
    this.cycle = { id: newId(), rev: 0, darts: [] };
    if (this.state === 'throwing') this.state = 'ready';
    this._all('takeout_completed', { cycle_id: ended, removed_count: removed, darts_in_board: 0, trigger });
    this._status();
  }

  /** A hardware button was pressed on the scorer (profile `inputs`). Emits `button` to clients with `inputs` active;
   *  if no ready client has `inputs` active and `name` is `'next'` on a scorer without `removal_detection`, falls back
   *  to `takeout('reset')` when the current cycle has darts. */
  button(name = 'next', ts = new Date().toISOString()) {
    if (typeof name !== 'string' || (!BUTTON_NAMES.has(name) && !/^x_[a-z0-9]+_/.test(name))) {
      throw new Error(`invalid button name: ${name}`);
    }
    let sentInput = false;
    for (const c of this.clients) {
      if (c.ready && c.profiles.has('inputs')) {
        this._send(c, 'button', { name, ts });
        sentInput = true;
      }
    }
    if (!sentInput && name === 'next' && !this.capabilities.removal_detection && this.cycle.darts.length > 0) {
      this.takeout('reset');
    }
  }

  /** Non-fatal unsolicited protocol error/notice (e.g. a held dart awaiting player confirmation). */
  notice(code, message, context = null) {
    this._all('error', { code, message, fatal: false, ...(context ? { context } : {}) });
  }

  /** Update scorer metadata (e.g. firmware version learned after connect) and notify clients with `anydart` extension. */
  updateInfo(patch) {
    if (!isObj(patch)) return;
    let changed = false;
    for (const [k, v] of Object.entries(patch)) {
      if (this.info[k] !== v) {
        this.info[k] = v;
        changed = true;
      }
    }
    if (changed) {
      for (const c of this.clients) {
        if (c.ready && c.extensions.has('anydart')) this._send(c, 'status', this._statusData(c));
      }
    }
  }

  /** ready | not_ready (reason: calibrating, camera_lost, hardware_fault, ...); optional health warnings array. */
  setState(state, reason = null, warnings = undefined) {
    const next = state === 'not_ready' ? 'not_ready' : this.cycle.darts.length ? 'throwing' : 'ready';
    const nextReason = next === 'not_ready' ? reason : null;
    const nextWarnings = Array.isArray(warnings) ? [...warnings] : this.warnings;
    const sameWarnings = nextWarnings.length === this.warnings.length && nextWarnings.every((w, i) => w === this.warnings[i]);
    if (next === this.state && nextReason === this.reason && sameWarnings) return;
    this.state = next;
    this.reason = nextReason;
    this.warnings = nextWarnings;
    this._status();
  }

  // ---- the host ----------------------------------------------------------------------------------------

  _connect(ws) {
    const c = { ws, id: randomUUID(), ready: false, seq: 0, profiles: new Set(), extensions: new Set() };
    this.clients.add(c);
    ws.on('close', () => this.clients.delete(c));
    ws.on('message', (buf) => {
      let msg;
      try { msg = JSON.parse(buf.toString()); } catch { return this._send(c, 'error', err('bad_command', 'not JSON')); }
      try { this._command(c, msg); } catch (e) { this._send(c, 'error', err('internal', e.message), msg.id); }
    });
    this._send(c, 'hello', this._hello(c));
  }

  _command(c, msg) {
    const data = isObj(msg.data) ? msg.data : {};
    const reply = (type, d) => this._send(c, type, d, msg.id);
    const ack = (applied) => reply('ack', { ok: true, command: msg.type, applied, resulting_state: this.state });
    const hasPos = !!this.capabilities.positions;
    switch (msg.type) {
      case 'handshake': {
        const ok = Array.isArray(data.accept_protocol_versions) ? data.accept_protocol_versions.includes(2) : true;
        const active = {};
        c.profiles = new Set();
        c.extensions = new Set();
        const activeExt = [];
        if (ok && Array.isArray(data.use_profiles)) {
          for (const name of data.use_profiles) {
            if (typeof name === 'string' && Object.hasOwn(this.profiles, name)) {
              active[name] = this.profiles[name];
              c.profiles.add(name);
            }
          }
        }
        if (ok && Array.isArray(data.use_extensions)) {
          for (const ext of data.use_extensions) {
            if (typeof ext === 'string' && this.extensions.includes(ext) && !c.extensions.has(ext)) {
              c.extensions.add(ext);
              activeExt.push(ext);
            }
          }
        }
        reply('handshake_ack', ok ? { accepted: true, negotiated_version: 2, profiles: active, extensions: activeExt, reason: null }
          : { accepted: false, negotiated_version: null, profiles: {}, extensions: [], reason: 'this scorer speaks v2 only' });
        c.ready = ok;
        if (ok) this._send(c, 'status', this._statusData(c));
        return;
      }
      case 'get_status': return reply('status', this._statusData(c));
      case 'ping': return reply('pong', { echo: data.nonce ?? null, server_time: new Date().toISOString() });
      case 'set_hints':
        if ('expect_darts' in data) this.hints.expect_darts = data.expect_darts;
        return ack({ hints: { ...this.hints } });
      case 'takeout': {
        if (!this.capabilities.takeout) return reply('error', err('not_supported', 'takeout is not supported by this scorer'));
        const had = this.cycle.darts.length > 0;
        ack({ ended_cycle: had });
        this.takeout('command');
        return;
      }
      case 'add_dart': {
        if (!this.capabilities.add_dart) return reply('error', err('not_supported', 'add_dart is not supported by this scorer'));
        const parsed = parseSet(data, { hasPositions: hasPos, defaultField: 'score' });
        if (parsed.error) return reply('error', parsed.error);
        const d = this.dart({ score: parsed.score, position: parsed.position, source: 'entered' });
        return ack({ dart_id: d.id });
      }
      case 'edit_dart':
      case 'reject_dart': {
        if (msg.type === 'edit_dart' && !this.capabilities.edit_dart) return reply('error', err('not_supported', 'edit_dart is not supported by this scorer'));
        if (msg.type === 'reject_dart' && !this.capabilities.reject_dart) return reply('error', err('not_supported', 'reject_dart is not supported by this scorer'));
        const d = [...this.cycle.darts, ...this.previous].find((x) => x.id === data.dart_id);
        if (!d) return reply('error', err('unknown_dart', 'no dart with that id in this cycle or the previous one', 'dart_id'));
        if (msg.type === 'reject_dart') {
          if (d.state !== 'rejected') { d.state = 'rejected'; d.rev += 1; this.cycle.rev += 1; this._all('dart_updated', d); }
        } else {
          const parsed = parseSet(data.set, { hasPositions: hasPos, keepNear: hasPos && d.position && d.score.ring !== 'miss' ? [d.position.x_mm, d.position.y_mm] : null, defaultField: 'set' });
          if (parsed.error) return reply('error', parsed.error);
          d.corrected_from = d.score;
          d.score = parsed.score;
          d.source = 'corrected';
          if (d.state !== 'removed') d.state = parsed.score.ring === 'miss' ? 'missed' : 'in_board';
          if (parsed.score.ring !== 'miss') delete d.miss_kind;
          if (hasPos) place(d, parsed.position ?? (parsed.score.ring === 'miss' ? null : representativePoint(parsed.score)));
          d.rev += 1;
          this.cycle.rev += 1;
          this._all('dart_updated', d);
        }
        ack({ dart_id: d.id, rev: d.rev });
        this._status();
        return;
      }
      case 'highlight': {
        if (!c.profiles.has('outputs')) return reply('error', err('not_supported', 'highlight requires active profile outputs'));
        const bad = validateHighlight(data);
        if (bad) return reply('error', bad);
        return this._runProfileHandler(c, msg, this.onOutput, { targets: data.targets.length });
      }
      case 'play_effect': {
        if (!c.profiles.has('outputs')) return reply('error', err('not_supported', 'play_effect requires active profile outputs'));
        const bad = validatePlayEffect(data);
        if (bad) return reply('error', bad);
        return this._runProfileHandler(c, msg, this.onOutput, { name: data.name });
      }
      case 'set_light': {
        if (!c.profiles.has('outputs')) return reply('error', err('not_supported', 'set_light requires active profile outputs'));
        const bad = validateSetLight(data);
        if (bad) return reply('error', bad);
        return this._runProfileHandler(c, msg, this.onOutput, { light: data.light, on: data.on });
      }
      case 'restart': {
        const cmds = this.profiles.control?.commands;
        if (!c.profiles.has('control') || (Array.isArray(cmds) && !cmds.includes('restart'))) {
          return reply('error', err('not_supported', 'restart requires active profile control'));
        }
        return this._runProfileHandler(c, msg, this.onControl, {});
      }
      case 'get_evidence': case 'simulate_throw': case 'simulate_remove':
        return reply('error', err('not_supported', `${msg.type} is not supported by this scorer`));
      default:
        return reply('error', err('unknown_command', `${msg.type} is not a command this scorer knows`));
    }
  }

  _runProfileHandler(c, msg, fn, defaultApplied) {
    const reply = (type, d) => this._send(c, type, d, msg.id);
    const ack = (applied) => reply('ack', { ok: true, command: msg.type, applied, resulting_state: this.state });
    if (!fn) return ack(defaultApplied);
    const res = fn(msg.type, isObj(msg.data) ? msg.data : {});
    if (res && typeof res.then === 'function') {
      let timer;
      const late = new Promise((_, no) => {
        timer = setTimeout(() => no(new Error('handler timed out')), PROFILE_HANDLER_TIMEOUT_MS);
        timer.unref?.();
      });
      Promise.race([Promise.resolve(res), late])
        .then((val) => ack(isObj(val) ? val : defaultApplied))
        .catch((e) => reply('error', err('internal', e?.message ?? String(e))))
        .finally(() => clearTimeout(timer));
      return;
    }
    return ack(isObj(res) ? res : defaultApplied);
  }

  _hello(c) {
    const kind = this.info?.kind ?? 'camera_fixed';
    const isCamera = /^camera_/.test(kind);
    const hasPos = !!this.capabilities.positions;
    const bc = this.boardConfig;
    const board = {
      type: bc?.type ?? 'steel_tip_standard',
      radius_mm: bc?.radius_mm ?? G.double_outer,
      ...(bc?.board_radius_mm !== undefined ? { board_radius_mm: bc.board_radius_mm } : !bc ? { board_radius_mm: G.board_radius } : {}),
      ...(hasPos ? {
        bull_inner_mm: bc?.bull_inner_mm ?? G.inner_bull,
        bull_outer_mm: bc?.bull_outer_mm ?? G.outer_bull,
        triple_inner_mm: bc?.triple_inner_mm ?? G.triple_inner,
        triple_outer_mm: bc?.triple_outer_mm ?? G.triple_outer,
        double_inner_mm: bc?.double_inner_mm ?? G.double_inner,
        double_outer_mm: bc?.double_outer_mm ?? G.double_outer,
      } : {}),
      sectors: bc?.sectors ?? ORDER,
    };
    const out = {
      role: 'scorer', protocol: 'anydart', protocol_versions: [2], session_id: c.id,
      scorer: { kind, device_id: this.info?.device_id ?? null, ...(isCamera ? { cameras: null } : {}), ...this.info },
      setup_url: this.info?.setup_url ?? null,
      capabilities: { ...this.capabilities },
      profiles: { ...this.profiles }, extensions: [...this.extensions],
      board,
    };
    if (hasPos) {
      out.coordinate_frame = { origin: 'bull_centre', x: 'right', y: 'up', units: 'mm', theta_zero: '+x', theta_dir: 'ccw' };
    }
    return out;
  }

  _statusData(c = null) {
    const inBoard = this.cycle.darts.filter((d) => d.state === 'in_board').length;
    const out = { state: this.state, not_ready_reason: this.reason, cycle: { id: this.cycle.id, rev: this.cycle.rev, darts: this.cycle.darts },
      darts_in_board: inBoard, health: { ok: this.state !== 'not_ready', warnings: [...this.warnings] } };
    if (c?.extensions?.has('anydart')) {
      out.x = { anydart: { scorer: { version: this.info?.version ?? null } } };
    }
    return out;
  }

  _status() {
    for (const c of this.clients) if (c.ready) this._send(c, 'status', this._statusData(c));
  }

  _all(type, data) { for (const c of this.clients) if (c.ready) this._send(c, type, data); }

  _send(c, type, data = {}, inReplyTo = null) {
    if (c.ws.readyState !== c.ws.OPEN) return;
    const nextSeq = c.seq + 1;
    const raw = JSON.stringify({ type, v: 2, ts: new Date().toISOString(), seq: nextSeq, id: randomUUID(), in_reply_to: inReplyTo, data });
    c.seq = nextSeq;
    c.ws.send(raw);
  }
}

function place(d, pos) {
  d.position = pos ? { x_mm: r2(pos[0]), y_mm: r2(pos[1]) } : null;
  d.polar = pos ? { r_mm: r2(Math.hypot(...pos)), theta_deg: r2((((Math.atan2(pos[1], pos[0]) * 180) / Math.PI) % 360 + 360) % 360) } : null;
}

/** {position} | {score:{segment, ring}} | {missed:true, segment?} -> { score, position } or { error }.
 *  keepNear: a dart's position, kept when a score edit leaves its number the same (when hasPositions is true). */
function parseSet(s, { hasPositions = true, keepNear = null, defaultField = 'score' } = {}) {
  if (!isObj(s)) return { error: err('invalid_args', 'need {position}, {score:{segment, ring}} or {missed:true, segment?}', defaultField) };
  const hasPositionField = s.position !== undefined && s.position !== null;
  const hasMissedField = s.missed === true;
  const hasScoreField = s.score !== undefined && s.score !== null;
  if (hasPositionField) {
    if (!hasPositions) return { error: err('not_supported', 'scorer does not support position edits', defaultField === 'set' ? 'set' : 'position') };
    if (hasMissedField || hasScoreField) return { error: err('invalid_args', 'provide only one of position, score, or missed', defaultField) };
    if (!isObj(s.position) || !Number.isFinite(s.position.x_mm) || !Number.isFinite(s.position.y_mm)) {
      return { error: err('invalid_args', 'position must be {x_mm, y_mm}', defaultField === 'set' ? 'set' : 'position') };
    }
    const p = [s.position.x_mm, s.position.y_mm];
    return { score: scoreAt(...p), position: p };
  }
  if (hasMissedField) {
    if (hasScoreField) return { error: err('invalid_args', 'provide only one of position, score, or missed', defaultField) };
    if (s.segment !== undefined && s.segment !== null && (!Number.isInteger(s.segment) || s.segment < 0 || s.segment > 20)) {
      return { error: err('invalid_args', 'miss segment must be an integer 0..20', 'segment') };
    }
    return { score: score(s.segment ?? 0, 'miss'), position: null };
  }
  if (hasScoreField) {
    if (!isObj(s.score) || !RINGS.has(s.score.ring)) {
      return { error: err('invalid_args', 'score must have valid {segment, ring}', defaultField) };
    }
    const { segment, ring } = s.score;
    if (ring === 'inner_bull' || ring === 'outer_bull') {
      if (segment !== undefined && segment !== 25) return { error: err('invalid_args', 'bull segment must be 25', defaultField) };
      return { score: score(25, ring), position: null };
    }
    if (ring === 'miss') {
      if (segment !== undefined && segment !== null && (!Number.isInteger(segment) || segment < 0 || segment > 20)) {
        return { error: err('invalid_args', 'miss segment must be an integer 0..20', defaultField) };
      }
      return { score: score(segment ?? 0, 'miss'), position: null };
    }
    if (!Number.isInteger(segment) || !ORDER.includes(segment)) {
      return { error: err('invalid_args', 'segment must be an integer 1..20', defaultField) };
    }
    const sc = score(segment, ring);
    const keep = hasPositions && keepNear && scoreAt(...keepNear).segment === sc.segment;
    return { score: sc, position: keep ? keepNear : null };
  }
  return { error: err('invalid_args', 'need {position}, {score:{segment, ring}} or {missed:true, segment?}', defaultField) };
}

function validateHighlight(data) {
  if (!Array.isArray(data.targets)) return err('invalid_args', 'highlight.targets must be an array', 'targets');
  if (data.color !== undefined && data.color !== null && !isHexColor(data.color)) {
    return err('invalid_args', 'highlight.color must be #RRGGBB', 'color');
  }
  for (const t of data.targets) {
    if (!isObj(t) || !Number.isInteger(t.segment) || t.segment < 0 || t.segment > 25 || (t.segment > 20 && t.segment !== 25)) {
      return err('invalid_args', 'each highlight target must have segment 0..20 or 25', 'targets');
    }
    if (t.ring !== undefined && t.ring !== null && !HIGHLIGHT_RINGS.has(t.ring)) {
      return err('invalid_args', `invalid highlight ring: ${t.ring}`, 'targets');
    }
    if (t.color !== undefined && t.color !== null && !isHexColor(t.color)) {
      return err('invalid_args', 'target color must be #RRGGBB', 'targets');
    }
  }
  return null;
}

function validatePlayEffect(data) {
  if (typeof data.name !== 'string' || !EFFECTS.has(data.name)) {
    return err('invalid_args', 'play_effect.name must be celebrate, warn, attention, or idle', 'name');
  }
  if (data.duration_ms !== undefined && data.duration_ms !== null && (!Number.isInteger(data.duration_ms) || data.duration_ms < 0)) {
    return err('invalid_args', 'play_effect.duration_ms must be an integer >= 0', 'duration_ms');
  }
  return null;
}

function validateSetLight(data) {
  if (typeof data.light !== 'string' || !data.light.length) {
    return err('invalid_args', 'set_light.light must be a non-empty string', 'light');
  }
  if (typeof data.on !== 'boolean') {
    return err('invalid_args', 'set_light.on must be true or false', 'on');
  }
  if (data.brightness !== undefined && data.brightness !== null
    && (typeof data.brightness !== 'number' || !Number.isFinite(data.brightness) || data.brightness < 0 || data.brightness > 1)) {
    return err('invalid_args', 'set_light.brightness must be a number 0..1', 'brightness');
  }
  if (data.color !== undefined && data.color !== null && !isHexColor(data.color)) {
    return err('invalid_args', 'set_light.color must be #RRGGBB', 'color');
  }
  return null;
}

const err = (code, message, field = null) => ({ code, message, fatal: false, field, context: null });
