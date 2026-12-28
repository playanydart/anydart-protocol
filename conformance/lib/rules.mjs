// The AnyDart Protocol's requirements, as data: every message, every field, and whether it is required, recommended,
// optional, conditional or forbidden; the behaviour rules; the compatibility levels. ONE source for three things:
//   - the tables in spec/scorer-protocol-v0.md section 18 (node conformance/gen.mjs),
//   - the JSON Schemas in spec/schema/ (node conformance/gen.mjs),
//   - the checks the test kit runs (conformance/lib/check.mjs).
// Change a requirement here, run gen.mjs, and the spec, the schemas and the kit agree.
//
// Requirement words (RFC 2119):  R = MUST be present · S = SHOULD be present · O = MAY be present ·
// X = MUST NOT be present (absent or null). Conditional: "R if positions" (otherwise O), "O if missed else X",
// "R unless ..."; the names after if/unless are the CONDITIONS below.

export const SPEC_VERSION = '0.5';
export const WIRE_VERSION = 2;

// ---- conditions ------------------------------------------------------------------------------------------------
// test(data, ctx): ctx = { caps, profiles: Set, extensions: Set, remote, command (the command a reply answers),
// hello }. `scope: 'message'` conditions depend only on the message itself, so the JSON Schemas can express them.

export const CONDITIONS = {
  // capabilities the scorer declared in hello
  positions: { text: 'capability `positions`', test: (d, c) => !!c.caps.positions },
  removal: { text: 'capability `removal_detection`', test: (d, c) => !!c.caps.removal_detection },
  confidence: { text: 'capability `confidence`', test: (d, c) => !!c.caps.confidence },
  agreement: { text: 'capability `agreement`', test: (d, c) => !!c.caps.agreement },
  placement: { text: 'capability `placement_detection`', test: (d, c) => !!c.caps.placement_detection },
  totals: { text: 'capability `totals_only`', test: (d, c) => !!c.caps.totals_only },
  camera: { text: '`scorer.kind` is a camera kind', test: (d, c) => /^camera_/.test(c.hello?.scorer?.kind ?? '') },
  // profiles active after the handshake
  evidence: { text: 'profile `evidence` active', test: (d, c) => c.profiles.has('evidence') },
  analytics: { text: 'profile `analytics` active', test: (d, c) => c.profiles.has('analytics') },
  health: { text: 'profile `health` active', test: (d, c) => c.profiles.has('health') },
  views: { text: 'profile `views` active', test: (d, c) => c.profiles.has('views') },
  streams: { text: 'profile `evidence` with streams', test: (d, c) => c.profiles.has('evidence') && (c.hello?.profiles?.evidence?.streams ?? []).length > 0 },
  // the binding
  remote: { text: 'remote binding', test: (d, c) => !!c.remote },
  // the message itself
  notReady: { scope: 'message', text: '`state` is `not_ready`', test: (d) => d.state === 'not_ready', schema: { properties: { state: { const: 'not_ready' } }, required: ['state'] } },
  corrected: { scope: 'message', text: '`source` is `corrected`', test: (d) => d.source === 'corrected', schema: { properties: { source: { const: 'corrected' } }, required: ['source'] } },
  missed: { scope: 'message', text: '`score.ring` is `miss`', test: (d) => d.score?.ring === 'miss', schema: { properties: { score: { properties: { ring: { const: 'miss' } }, required: ['ring'] } }, required: ['score'] } },
  bounceOut: { scope: 'message', text: '`miss_kind` is `bounce_out`', test: (d) => d.miss_kind === 'bounce_out', schema: { properties: { miss_kind: { const: 'bounce_out' } }, required: ['miss_kind'] } },
  accepted: { scope: 'message', text: '`accepted` is true', test: (d) => d.accepted === true, schema: { properties: { accepted: { const: true } }, required: ['accepted'] } },
  rejectedHs: { scope: 'message', text: '`accepted` is false', test: (d) => d.accepted === false, schema: { properties: { accepted: { const: false } }, required: ['accepted'] } },
  // the command a reply answers
  nonce: { text: 'the `ping` carried a `nonce`', test: (d, c) => c.command?.data?.nonce != null },
};

// ---- types ----------------------------------------------------------------------------------------------------
// string · id (non-empty string) · int · number · bool · iso (ISO-8601 UTC time) · color (#RRGGBB) · object · array · T[] ·
// enum:a|b · const:x · int:lo..hi · number:lo..hi · T? (null allowed) · dart (a dart object) · score.

export const ENUMS = {
  kind: 'camera_fixed|camera_phone|electronic_board|manual',
  boardType: 'steel_tip_standard|soft_tip_15_5|custom',
  state: 'ready|throwing|busy|takeout_in_progress|not_ready',
  notReady: 'not_calibrated|calibrating|camera_lost|hardware_fault|setup_required|stopped|reset_required|x_*',
  dartState: 'in_board|missed|fell_out|rejected|removed',
  ring: 'inner_single|outer_single|single|triple|double|outer_bull|inner_bull|miss',
  highlightRing: 'inner_single|outer_single|single|triple|double|outer_bull|inner_bull|miss|all',
  source: 'auto|entered|corrected',
  missKind: 'outside|bounce_out|unknown',
  agreement: 'unanimous|majority|single_view|none',
  trigger: 'detected|inferred|command|reset',
  buttonName: 'next|undo|menu|x_*',
  effectName: 'celebrate|warn|attention|idle',
  warning: 'camera_moved|low_light|calibration_old|camera_lost|x_*',
  error: 'bad_command|invalid_args|unknown_command|unsupported_version|not_calibrated|board_busy|hardware_fault|camera_lost|simulate_disabled|internal|unknown_dart|unauthorized|not_supported|not_ready|x_*',
  profile: 'evidence|analytics|control|outputs|inputs|integrity|health|setup|views',
};

export const ERROR_CODES = ENUMS.error.split('|').filter((c) => c !== 'x_*');

// ---- the envelope (section 3) -----------------------------------------------------------------------------------

export const ENVELOPE = [
  ['type', 'string', 'R', 'Message type, snake_case.'],
  ['v', 'const:2', 'R', 'Wire version: 2 for this protocol.'],
  ['ts', 'iso', 'R', 'Send time, ISO-8601 UTC.'],
  ['seq', 'int:0..', 'R', 'Per-sender, per-connection counter: +1 per message.'],
  ['id', 'id', 'R', 'Unique message id (ULID or UUID).'],
  ['in_reply_to', 'id?', 'R', 'The `id` of the command a reply answers; `null` on events.'],
  ['data', 'object', 'R', 'The payload: the tables below.'],
];

// ---- the dart object (section 7) --------------------------------------------------------------------------------

export const SCORE = [
  ['segment', 'int:0..25', 'R', '1-20, **25 for either bull**, 0 for a miss with no wedge.'],
  ['ring', `enum:${ENUMS.ring}`, 'R', '`single` only for scorers that can\'t tell the two singles apart.'],
  ['multiplier', 'int:0..3', 'R', 'Outer bull 1, inner bull 2, miss 0.'],
  ['total', 'int:0..60', 'R', '`segment` × `multiplier`.'],
  ['label', 'string', 'R', '`S5`, `D16`, `T20`, `25`, `BULL`, `M5` (a miss beside the 5), `MISS`.'],
];

export const DART = [
  ['id', 'id', 'R', 'Stable through every edit. Commands name darts by `id`.'],
  ['cycle_id', 'id', 'R', 'The cycle it landed in.'],
  ['n', 'int:1..', 'R', 'Landing order in the cycle, from 1.'],
  ['rev', 'int:0..', 'R', '+1 on every change to this dart.'],
  ['ts', 'iso', 'R', 'When it landed (not when sent).'],
  ['state', `enum:${ENUMS.dartState}`, 'R', 'Section 4.2.'],
  ['score', 'score', 'R', 'As it landed (or as corrected). Table "score" below.'],
  ['position', 'position?', 'R if positions', '`{x_mm, y_mm}` in board mm (bull origin, y up). `null` only when there is no landing point (a bounce-out, an entered score).'],
  ['polar', 'polar?', 'O if positions else X', '`{r_mm, theta_deg}`; the same point.'],
  ['confidence', 'number:0..1', 'R if confidence', 'The scorer\'s own estimate, 0..1.'],
  ['agreement', `enum:${ENUMS.agreement}`, 'R if agreement', 'v0.4. Multi-view scorers: did the views agree? `unanimous`, `majority`, `single_view`, `none`.'],
  ['miss_kind', `enum:${ENUMS.missKind}`, 'O if missed else X', 'v0.4. A missed dart: `outside` (hit outside the doubles; may keep its position and wedge), `bounce_out` (never stayed in: **no position**), `unknown`.'],
  ['placed', 'bool', 'O if placement else X', 'v0.4. true: pushed in by hand, not thrown (the scorer saw a hand put it there).'],
  ['source', `enum:${ENUMS.source}`, 'R', '`auto` (detected), `entered` (`add_dart`), `corrected` (`edit_dart`, or corrected in the scorer\'s own app).'],
  ['corrected_from', 'score', 'R if corrected else X', 'The score before the last correction.'],
  ['evidence', 'object', 'O if evidence else X', 'What `get_evidence` can return for it (section 9).'],
  ['analytics', 'object', 'O if analytics else X', 'Section 16.2.'],
  ['views', 'array', 'O if views else X', 'v0.4, section 16.9: each camera\'s own call.'],
  ['x', 'object', 'O', 'Vendor fields, only for extensions active on this connection.'],
];

// ---- messages ---------------------------------------------------------------------------------------------------
// from: scorer | host. reply: what a command gets back. needs: the capability (or profile) a command needs; without
// it the scorer answers error not_supported.

export const MESSAGES = {
  // ---------------- scorer -> host
  hello: { from: 'scorer', section: '5', when: 'First message on every connection, before anything else, whoever connected.', fields: [
    ['role', 'const:scorer', 'R', ''],
    ['protocol', 'const:anydart', 'R', 'The wire name.'],
    ['protocol_versions', 'int[]', 'R', 'Must include 2.'],
    ['session_id', 'id', 'O', 'This connection, for logs.'],
    ['scorer', 'object', 'R', ''],
    ['scorer.kind', `enum:${ENUMS.kind}`, 'R', 'Self-declared.'],
    ['scorer.vendor', 'id', 'R', 'A registered vendor name (`vendors.md`), lowercase.'],
    ['scorer.model', 'id', 'R', ''],
    ['scorer.version', 'id', 'R', 'Firmware or software version: listings name it.'],
    ['scorer.device_id', 'id', 'R', 'Stable across restarts. Remote binding: the paired device.'],
    ['scorer.cameras', 'int:0..', 'S if camera', 'How many cameras.'],
    ['auth', 'object', 'R if remote', 'Remote binding: the device token. Local: MAY carry a pairing code.'],
    ['setup_url', 'string?', 'S if camera', 'The scorer\'s own set-up page.'],
    ['capabilities', 'object', 'R', 'Every flag absent = false.'],
    ['capabilities.positions', 'bool', 'S', 'Darts carry board positions.'],
    ['capabilities.removal_detection', 'bool', 'S', 'Sees takeouts itself.'],
    ['capabilities.miss_detection', 'bool', 'S', 'Reports darts that missed the board.'],
    ['capabilities.bounce_out_detection', 'bool', 'O', ''],
    ['capabilities.fell_out_detection', 'bool', 'O', ''],
    ['capabilities.unlocated_events', 'bool', 'O', ''],
    ['capabilities.confidence', 'bool', 'S', ''],
    ['capabilities.agreement', 'bool', 'O', 'v0.4: darts carry `agreement`.'],
    ['capabilities.placement_detection', 'bool', 'O', 'v0.4: darts may carry `placed`.'],
    ['capabilities.app_corrections', 'bool', 'O', 'v0.4: corrections made in the scorer\'s own app arrive as `dart_updated`.'],
    ['capabilities.edit_dart', 'bool', 'S', ''],
    ['capabilities.reject_dart', 'bool', 'S', ''],
    ['capabilities.add_dart', 'bool', 'S', ''],
    ['capabilities.takeout', 'bool', 'S', ''],
    ['capabilities.hints', 'string[]', 'O', 'The `set_hints` keys it uses.'],
    ['capabilities.simulate', 'bool', 'O', 'Test scorers only.'],
    ['capabilities.totals_only', 'bool', 'O', 'Section 8.'],
    ['profiles', 'object', 'O', 'Profiles it supports, flat per profile: `{ name: { v, ... } }` (e.g. `{ inputs: { v: 1, buttons: ["next"] } }`).'],
    ['extensions', 'string[]', 'O', 'Vendor namespaces it speaks.'],
    ['board', 'object', 'R', ''],
    ['board.type', `enum:${ENUMS.boardType}`, 'R', ''],
    ['board.radius_mm', 'number', 'R', 'Outer edge of the double.'],
    ['board.board_radius_mm', 'number', 'O', ''],
    ['board.bull_inner_mm', 'number', 'R if positions', 'Ring edges: how it scores a position.'],
    ['board.bull_outer_mm', 'number', 'R if positions', ''],
    ['board.triple_inner_mm', 'number', 'R if positions', ''],
    ['board.triple_outer_mm', 'number', 'R if positions', ''],
    ['board.double_inner_mm', 'number', 'R if positions', ''],
    ['board.double_outer_mm', 'number', 'R if positions', ''],
    ['board.sectors', 'int[]', 'R', 'Numbers clockwise from the top: 20 of them.'],
    ['coordinate_frame', 'object', 'R if positions', 'Fixed: `{origin: bull_centre, x: right, y: up, units: mm, theta_zero: +x, theta_dir: ccw}`.'],
  ] },
  handshake_ack: { from: 'scorer', section: '5', when: 'Reply to `handshake`.', fields: [
    ['accepted', 'bool', 'R', ''],
    ['negotiated_version', 'int?', 'R if accepted', '2.'],
    ['profiles', 'object', 'R', 'The profiles now active (both sides support them and the host asked); `{}` for none.'],
    ['extensions', 'string[]', 'R', 'The vendor namespaces now active.'],
    ['reason', 'string?', 'R if rejectedHs', 'Why not.'],
  ] },
  status: { from: 'scorer', section: '5', when: 'After every change, in reply to `get_status`, and right after `handshake_ack` (SHOULD).', fields: [
    ['state', `enum:${ENUMS.state}`, 'R', ''],
    ['not_ready_reason', `enum:${ENUMS.notReady}`, 'R if notReady else X', 'v0.4 adds `stopped` (detection stopped on purpose) and `reset_required` (stuck: clear the board and reset the scorer).'],
    ['cycle', 'object', 'R', ''],
    ['cycle.id', 'id', 'R', 'New for each cycle.'],
    ['cycle.rev', 'int:0..', 'R', '+1 on every change to the cycle. Hosts apply only the highest.'],
    ['cycle.darts', 'dart[]', 'R', 'Every dart of the cycle in landing order, including missed, fell-out and rejected ones.'],
    ['darts_in_board', 'int:0..', 'R', 'Darts physically in the board now.'],
    ['health', 'object', 'S', ''],
    ['health.ok', 'bool', 'R', ''],
    ['health.warnings', 'string[]', 'O', 'Codes; standard: `camera_moved` (v0.4), `low_light`, `calibration_old`, `camera_lost`; vendor codes `x_<vendor>_<code>`.'],
    ['health.cameras', 'array', 'O if health else X', 'v0.4: `[{id, connected, fps, calibration_error_px, calibrated_at}]`.'],
    ['health.cameras[].id', 'id', 'R', 'Generic: `cam1`, `cam2`, ...'],
    ['health.cameras[].calibration_error_px', 'number', 'O', 'v0.4: the fit error of its last calibration.'],
    ['health.cameras[].calibrated_at', 'iso', 'O', 'v0.4.'],
    ['health.calibration_drift_mm', 'number', 'O if health else X', 'How far the board seems to have moved since calibration.'],
    ['streams', 'array', 'O if streams else X', 'Section 9.'],
    ['x', 'object', 'O', 'Vendor fields, only for extensions active on this connection.'],
  ] },
  dart: { from: 'scorer', section: '5', when: 'A new dart, as it lands (or as `add_dart` adds it). `data` is a dart object.', dart: true, fields: [] },
  dart_updated: { from: 'scorer', section: '5', when: 'A dart changed: edited, rejected, fell out, removed. `data` is the whole dart object, `rev` higher.', dart: true, fields: [] },
  unlocated: { from: 'scorer', section: '5', when: 'Something changed that looks like a dart, but it has no location. No dart is added.', needs: 'unlocated_events', fields: [
    ['id', 'id', 'R', 'For `get_evidence`.'],
    ['cycle_id', 'id', 'R', ''],
    ['ts', 'iso', 'R', ''],
    ['evidence', 'object', 'O if evidence else X', ''],
  ] },
  takeout_started: { from: 'scorer', section: '5', when: 'A hand is pulling darts. Only scorers with `removal_detection`.', needs: 'removal_detection', fields: [
    ['cycle_id', 'id', 'R', 'The cycle being pulled.'],
  ] },
  takeout_completed: { from: 'scorer', section: '5', when: 'Ends every cycle, whatever ended it. A new cycle starts with the next dart.', fields: [
    ['cycle_id', 'id', 'R', 'The cycle that ended.'],
    ['removed_count', 'int:0..', 'R', ''],
    ['darts_in_board', 'int:0..', 'R', 'Normally 0.'],
    ['trigger', `enum:${ENUMS.trigger}`, 'R', '`detected`, `inferred`, `command` (the host\'s `takeout`), `reset` (v0.4: the scorer\'s own reset or clear button).'],
  ] },
  evidence: { from: 'scorer', section: '9', when: 'Reply to `get_evidence`.', fields: [
    ['dart_id', 'id', 'O', 'One of `dart_id`, `unlocated_id`, `cycle_id`, as asked.'],
    ['unlocated_id', 'id', 'O', ''],
    ['cycle_id', 'id', 'R', ''],
    ['stills', 'array', 'O', '`[{camera_id, ts, mime, width, height, data_base64 | url, mark_px}]`.'],
    ['board_view', 'object', 'O', '`{ts, mime, width, height, data_base64 | url, extent_mm, mm_per_px, mark_px}`.'],
    ['items', 'array', 'O', 'For a `cycle_id` request.'],
  ] },
  ack: { from: 'scorer', section: '5', when: 'Reply to a command that has no reply of its own.', fields: [
    ['ok', 'bool', 'R', ''],
    ['command', 'string', 'R', 'The command\'s `type`.'],
    ['applied', 'object', 'O', 'What changed, e.g. `{dart_id}`.'],
    ['resulting_state', `enum:${ENUMS.state}`, 'O', ''],
  ] },
  error: { from: 'scorer', section: '6', when: 'Reply to a command that failed (or, with `in_reply_to: null`, a problem on its own).', fields: [
    ['code', `enum:${ENUMS.error}`, 'R', 'Section 6.'],
    ['message', 'string', 'R', 'For people.'],
    ['fatal', 'bool', 'S', 'true: the connection will close.'],
    ['field', 'string?', 'O', 'The field at fault.'],
    ['context', 'object?', 'O', ''],
  ] },
  pong: { from: 'scorer', section: '5', when: 'Reply to `ping`.', fields: [
    ['echo', 'string?', 'R if nonce', 'The ping\'s `nonce`.'],
    ['server_time', 'iso', 'S', 'The scorer\'s clock (clock sync).'],
  ] },
  visit_total: { from: 'scorer', section: '8', when: 'Totals-only devices, instead of darts.', needs: 'totals_only', fields: [
    ['cycle_id', 'id', 'R', ''],
    ['total', 'int:0..180', 'R', ''],
    ['darts_used', 'int:1..3', 'R', ''],
    ['checkout', 'bool', 'R', ''],
    ['darts_at_double', 'int:0..3', 'O', ''],
  ] },
  button: { from: 'scorer', section: '16.5', when: 'v0.5: a hardware button on the scorer was pressed.', needs: 'profile:inputs', fields: [
    ['name', `enum:${ENUMS.buttonName}`, 'R', 'Standard button name, or vendor name `x_<vendor>_<name>`.'],
    ['ts', 'iso', 'S', 'When the button was pressed (not when sent).'],
  ] },
  // ---------------- host -> scorer
  handshake: { from: 'host', section: '6', reply: 'handshake_ack', when: 'The host\'s first message, after `hello`.', fields: [
    ['role', 'const:host', 'R', ''],
    ['client_version', 'id', 'R', ''],
    ['accept_protocol_versions', 'int[]', 'R', ''],
    ['use_profiles', 'string[]', 'O', 'Profiles it wants on.'],
    ['use_extensions', 'string[]', 'O', 'Vendor namespaces it wants on.'],
  ] },
  get_status: { from: 'host', section: '6', reply: 'status', when: 'Any time.', fields: [] },
  ping: { from: 'host', section: '6', reply: 'pong', when: 'Any time.', fields: [['nonce', 'string', 'O', '']] },
  edit_dart: { from: 'host', section: '6', reply: 'ack', needs: 'edit_dart', when: 'Correct a dart (current or previous cycle).', fields: [
    ['dart_id', 'id', 'R', ''],
    ['set', 'object', 'R', 'Exactly one of `{position}`, `{score: {segment, ring}}`, `{missed: true, segment?}`.'],
  ] },
  reject_dart: { from: 'host', section: '6', reply: 'ack', needs: 'reject_dart', when: 'Not a real dart (a phantom).', fields: [['dart_id', 'id', 'R', '']] },
  add_dart: { from: 'host', section: '6', reply: 'ack', needs: 'add_dart', when: 'A dart the scorer didn\'t see.', fields: [
    ['score', 'object', 'O', 'Exactly one of `score: {segment, ring}`, `position`, `missed: true` (+ `segment?`).'],
    ['position', 'object', 'O', ''],
    ['missed', 'bool', 'O', ''],
    ['segment', 'int:0..20', 'O', 'With `missed`.'],
  ] },
  takeout: { from: 'host', section: '6', reply: 'ack', needs: 'takeout', when: '"The board is empty now": end the cycle.', fields: [] },
  set_hints: { from: 'host', section: '6', reply: 'ack', when: 'Detection hints, never rules.', fields: [
    ['expect_darts', 'int?', 'O', ''],
  ] },
  get_evidence: { from: 'host', section: '9', reply: 'evidence', needs: 'profile:evidence', when: 'Images of a dart, an unlocated change or a cycle.', fields: [
    ['dart_id', 'id', 'O', 'One of the three.'],
    ['unlocated_id', 'id', 'O', ''],
    ['cycle_id', 'id', 'O', ''],
    ['max_width', 'int:1..', 'O', ''],
  ] },
  simulate_throw: { from: 'host', section: '6', reply: 'ack', needs: 'simulate', when: 'Test scorers only: a simulated dart, reported as an ordinary `dart`. Its data is the scorer\'s own.', fields: [] },
  simulate_remove: { from: 'host', section: '6', reply: 'ack', needs: 'simulate', when: 'Test scorers only: simulated pulling of darts, reported as a takeout. Its data is the scorer\'s own.', fields: [] },
  highlight: { from: 'host', section: '16.4', reply: 'ack', needs: 'profile:outputs', when: 'v0.5: light up target segments or rings on boards with segment LEDs (`targets: []` clears highlights).', fields: [
    ['targets', 'object[]', 'R', 'Segments to highlight; empty array `[]` clears all highlights.'],
    ['targets[].segment', 'int:0..25', 'R', '1-20, 25 for bull, 0 for no wedge.'],
    ['targets[].ring', `enum:${ENUMS.highlightRing}`, 'O', 'Ring to highlight, or `all`.'],
    ['targets[].color', 'color', 'O', 'Per-target `#RRGGBB` colour, overriding `data.color`.'],
    ['color', 'color', 'O', 'Default `#RRGGBB` colour for targets that omit `color`.'],
  ] },
  play_effect: { from: 'host', section: '16.4', reply: 'ack', needs: 'profile:outputs', when: 'v0.5: play a generic light or sound effect on the scorer.', fields: [
    ['name', `enum:${ENUMS.effectName}`, 'R', 'Generic effect name, not a game event.'],
    ['duration_ms', 'int:0..', 'O', 'Optional duration in milliseconds.'],
  ] },
  set_light: { from: 'host', section: '16.4', reply: 'ack', needs: 'profile:outputs', when: 'v0.5: control an integrated board or ring light.', fields: [
    ['light', 'id', 'R', 'Light name, e.g. `board` or `ring`.'],
    ['on', 'bool', 'R', 'Turn the light on or off.'],
    ['brightness', 'number:0..1', 'O', '0..1.'],
    ['color', 'color', 'O', '`#RRGGBB` colour.'],
  ] },
  restart: { from: 'host', section: '16.3', reply: 'ack', needs: 'profile:control', when: 'v0.5: ask the scorer to restart its hardware link.', fields: [] },
};

// ---- behaviour rules ---------------------------------------------------------------------------------------------
// level: MUST | SHOULD. kit: how the test kit checks it (auto: every session; step: a scripted step; throw: needs
// real darts; none: not checkable from outside).

export const BEHAVIOUR = [
  { id: 'B1', level: 'MUST', section: '2', kit: 'auto', text: 'The scorer speaks first: `hello` is its first message on every connection (within 5 s).' },
  { id: 'B2', level: 'MUST', section: '3', kit: 'auto', text: 'Every message carries the envelope; `v` is 2; `id`s are unique.' },
  { id: 'B3', level: 'SHOULD', section: '3', kit: 'auto', text: '`seq` goes up by exactly 1 per message on each connection, so a host can tell a message was lost. (v0.3 said per sender; v0.4 makes it per connection.)' },
  { id: 'B4', level: 'MUST', section: '6', kit: 'auto', text: 'Every command gets exactly one reply, with `in_reply_to` set to the command\'s `id` (within 2 s): its own reply type, `ack`, or `error`. Events carry `in_reply_to: null`.' },
  { id: 'B5', level: 'MUST', section: '3', kit: 'step', text: 'An unknown command gets `error` `unknown_command`, and the connection stays open.' },
  { id: 'B6', level: 'MUST', section: '6', kit: 'step', text: 'A command the scorer doesn\'t support (its capability false) gets `error` `not_supported`.' },
  { id: 'B7', level: 'SHOULD', section: '5', kit: 'auto', text: 'No dart or takeout events before the handshake is accepted (a `status` snapshot is fine); a `status` right after `handshake_ack`.' },
  { id: 'B8', level: 'MUST', section: '15.2', kit: 'auto', text: 'No messages or fields for profiles or extensions that aren\'t active on this connection.' },
  { id: 'B9', level: 'MUST', section: '7', kit: 'auto', text: 'A dart\'s score is consistent: ring, multiplier, total and label agree (bulls are segment 25; the inner bull 25 × 2).' },
  { id: 'B10', level: 'SHOULD', section: '7', kit: 'auto', text: 'A dart\'s position scores the same as its score on the board declared in `hello` (corrected and entered darts excepted).' },
  { id: 'B11', level: 'MUST', section: '5', kit: 'auto', text: '`cycle.rev` never goes down within a cycle; `status.cycle.darts` holds every dart reported in that cycle, in landing order (`n` = 1, 2, 3...).' },
  { id: 'B12', level: 'MUST', section: '5', kit: 'auto', text: '`dart_updated` names a known dart, keeps its `id` and `cycle_id`, and has a higher `rev`.' },
  { id: 'B13', level: 'MUST', section: '5', kit: 'auto', text: '`takeout_completed` names the current cycle; the next `status` shows a new, empty cycle.' },
  { id: 'B14', level: 'MUST', section: '6', kit: 'step', text: '`add_dart` adds a dart to the current cycle with `source: entered`.' },
  { id: 'B15', level: 'MUST', section: '6', kit: 'step', text: '`edit_dart` keeps the dart\'s `id`, sets `source: corrected` and `corrected_from`, and raises `rev`; `reject_dart` sets `state: rejected` and the dart stays in the cycle.' },
  { id: 'B16', level: 'MUST', section: '6', kit: 'step', text: 'Darts of the previous cycle can still be edited and rejected; other ids get `error` `unknown_dart`.' },
  { id: 'B17', level: 'MUST', section: '6', kit: 'step', text: '`takeout` ends the cycle with `takeout_completed` `trigger: command`.' },
  { id: 'B18', level: 'MUST', section: '12', kit: 'step', text: 'After a reconnect, a fresh `hello`; `get_status` shows the same cycle and darts as before.' },
  { id: 'B19', level: 'MUST', section: '7', kit: 'auto', text: 'A bounce-out has no position (`position: null`). v0.4.' },
  { id: 'B20', level: 'MUST', section: '4.1', kit: 'throw', text: 'Every dart that lands is reported, however many: no turn size, no dropped 4th dart.' },
  { id: 'B21', level: 'MUST', section: '4.1', kit: 'throw', text: 'With `removal_detection`: pulling the darts gives `takeout_started` (optional) then `takeout_completed` `trigger: detected`.' },
  { id: 'B22', level: 'SHOULD', section: '5', kit: 'none', text: 'Corrections made in the scorer\'s own app arrive as `dart_updated` (`source: corrected`) and set `capabilities.app_corrections`. v0.4.' },
  { id: 'B23', level: 'SHOULD', section: '10', kit: 'none', text: 'With the `health` profile: a camera or board that moved since calibration raises the `camera_moved` warning before play goes on. v0.4.' },
  { id: 'B24', level: 'SHOULD', section: '11', kit: 'none', text: 'A scorer that can\'t score (stopped, stuck, calibrating) says so with `not_ready` and a reason rather than staying silent. v0.4.' },
];

// Rules for a host under test (host mode: the kit is the scorer). HR, not H: H-codes are not used here.
export const HOST_BEHAVIOUR = [
  { id: 'HR1', level: 'MUST', section: '6', kit: 'auto', text: 'The host\'s first message is `handshake`.' },
  { id: 'HR2', level: 'MUST', section: '6', kit: 'auto', text: 'A host sends only host commands (section 18.3) or vendor messages (`x_<name>_...`).' },
  { id: 'HR3', level: 'MUST', section: '6', kit: 'auto', text: 'Commands carry `in_reply_to: null`.' },
];

// ---- compatibility levels (spec sections 13 and 18.6) --------------------------------------------------------
// Each level includes the ones below. `needs`: capabilities (true in hello), `profiles` (supported and checked),
// `kinds`: only for these scorer kinds. Behaviour: every MUST rule the kit can check passes, at every level.

// Levels gate on two things only: every dart is reported and can be corrected, and a match can always carry on. A feature with a
// reasonable workaround is a listed QUALITY (below), never a level requirement.
export const LEVELS = [
  { n: 1, name: 'Compatible', short: 'Plays', text: 'Scores games with any app that supports AnyDart: the whole core, with corrections.',
    needs: ['edit_dart', 'reject_dart', 'add_dart', 'takeout'], profiles: [], throws: true },
  { n: 2, name: 'Online', short: 'Online', text: 'Ready for online play: dart positions (camera scorers) and camera health on top of Compatible. It plays online through an app that uses the Match API; direct dial-in to a hub comes later.',
    needs: ['edit_dart', 'reject_dart', 'add_dart', 'takeout'], cameraNeeds: ['positions'],
    profiles: ['health'], throws: true },
  { n: 3, name: 'Tournament', short: 'Tournament', text: 'Ready for refereed and prize play: evidence for every dart (stills or a board view) on top of Online. (Signed darts join this level when the `integrity` profile is final.)',
    needs: ['edit_dart', 'reject_dart', 'add_dart', 'takeout'], cameraNeeds: ['positions'],
    profiles: ['health', 'evidence'], throws: true },
];

// Listed qualities: reported by the kit, never required for a level, because each has a reasonable workaround.
// `cap` = the capability the kit reads (remote = this run used the remote binding).
export const QUALITIES = [
  { id: 'removal_detection', cap: 'removal_detection', camera: true, text: 'Sees the board cleared by itself (takeout)', workaround: 'Next player in the app, or the scorer\'s own Reset' },
  { id: 'miss_detection', cap: 'miss_detection', camera: true, text: 'Reports darts that missed the board', workaround: 'Next player counts the darts not thrown as misses; a player can add a miss' },
  { id: 'confidence', cap: 'confidence', camera: true, text: 'Gives a confidence value with each dart', workaround: 'Referees look at the evidence instead' },
  { id: 'remote', cap: 'remote', camera: false, text: 'Connects to the hub by itself (remote binding)', workaround: 'An app on the same computer or network that uses the Match API' },
];

// ---- parsing helpers (used by check.mjs and gen.mjs) ------------------------------------------------------------

/** 'R if positions else X' -> { level: 'R', cond: 'positions', negate: false, otherwise: 'X' } */
export function parseReq(s) {
  const m = /^(R|S|O|X)(?: (if|unless) (\w+))?(?: else (R|S|O|X))?$/.exec(s);
  if (!m) throw new Error(`bad requirement: ${s}`);
  if (m[3] && !CONDITIONS[m[3]]) throw new Error(`unknown condition: ${m[3]}`);
  return { level: m[1], cond: m[3] ?? null, negate: m[2] === 'unless', otherwise: m[4] ?? (m[3] ? 'O' : m[1]) };
}

export const WORDS = { R: 'MUST', S: 'SHOULD', O: 'MAY', X: 'MUST NOT' };
