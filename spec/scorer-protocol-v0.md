# AnyDart Protocol: scorer — draft v0.5

**Status:** draft v0.5, 2026-12-14 (v0.4: 2026-11-11; v0.3: 2026-10-20). The scorer half of the **AnyDart Protocol** (the match half:
[`match-protocol-v0.md`](match-protocol-v0.md)). Its working name was "Open Darts Scorer Protocol" (`odsp`); since
2026-11-12 the wire uses `anydart` too (`protocol: "anydart"`, path `/anydart`, DNS-SD `_anydart._tcp`), changed before
anyone else implemented it, so there is no alias.

**The name in the code.** The word `anydart` in the code is a technical name. If the standard is ever renamed,
products that use it go on working.

**For implementers:** section 18 lists every message and field with what's required, optional or conditional; the
JSON Schema is [`schema/anydart-scorer-v2.schema.json`](schema/anydart-scorer-v2.schema.json) (its `$id` address
serves the same file); the test kit is
[`../conformance/`](../conformance/README.md); listing: https://anydart.com/compatible.

**Licence.** This text is published under CC-BY-4.0. The JSON Schema beside it, the test kit (`conformance/`), the SDK and the starters (`sdk/`) are Apache-2.0.

- **v0.5 (2026-12-14) adds, all optional and backwards compatible:** formalizes three optional profiles in section 18 and the JSON Schema — `inputs` (`button`), `outputs` (`highlight` with per-target `#RRGGBB` colours, `play_effect`, `set_light`), and `control` (`restart`) — and clarifies flat profile metadata under `hello.profiles.<name>`.

- **v0.4 (2026-11-11) adds, all optional and backwards compatible**: `miss_kind` on missed darts (a bounce-out has no position); `agreement`
  (did the cameras agree); `not_ready_reason` `stopped` and `reset_required`; takeout `trigger: reset`; per-camera
  calibration health and the `camera_moved` warning; corrections made in the scorer's own app forwarded as
  `dart_updated` (SHOULD); fair-play guidance (section 11); the `placed` flag and the `views` profile (each camera's
  own call); `seq` per connection; and **section 18**, the requirement tables the test kit checks.

- v0.1 (earlier the same day) kept the turns of wire version 1. **v0.2 removed every game concept**: the scorer reports the
  board, the host applies the rules.
- **v0.3 adds three tiers** (section 15): a small required core, optional standard **profiles** (section 16),
  and **vendor extensions** that shared platforms ignore or pass through untouched. Plus a session log file format
  (section 17).
- Bulls count as 25, positions are in mm with the bull at the origin, and rings have plain names, so little has to be converted.

The words MUST, SHOULD and MAY are used as in RFC 2119.

## 1. Purpose and principles

A standard way for **any dart scorer** to report darts to **any host** (a game app or online platform):

| Scorer kind (`scorer.kind`) | Examples |
|---|---|
| `camera_fixed` | 3-camera DIY rig, commercial camera systems |
| `camera_phone` | Phone or tablet apps that auto-score |
| `electronic_board` | Soft-tip boards |
| `manual` | A separate device where a person enters scores |

(A host's own manual-scoring screen doesn't need this protocol; it's already inside the host.)

**Principle: the scorer reports physical facts; the host applies every rule.**

| The scorer says | The host decides |
|---|---|
| A dart landed at (x, y), T20 | Whose dart it is, and which turn |
| The dart fell out | Whether it scores (standard rules: 0) |
| Something changed, no dart found | Whether to count a missed dart, or ask |
| A 4th dart landed | Whether to ignore it |
| The darts were pulled | Next player |

**Not in this protocol:** turns, turn sizes, players, games, scores beyond a single dart, matches, chat.
Calibration and camera set-up are the vendor's own business (section 10).

## 2. Roles and connections

- **Scorer:** reports one board. One board per connection.
- **Host:** runs games. MAY connect to several scorers.

**The scorer always speaks first** (`hello`), whoever connected to whom.

| Binding | Who listens | Use |
|---|---|---|
| **Local** | The scorer, at `ws://<device>:8777/anydart` . Optional discovery: DNS-SD service `_anydart._tcp`. | Host on the same network. |
| **Remote** | The host, at `wss://...`; the scorer dials out. | Online platforms; no open ports or certificates on the device. |

**Local security.** Without authentication, anything on the network can stop detection or spoof darts. A local scorer SHOULD require a one-time pairing code (shown on its
set-up page) before accepting commands; read-only `status` MAY stay open. How the host sends that code is not defined yet
(section 14, item 13): `hello.auth` goes from the scorer to the host. Until it is, open a scorer to a network only when you
trust the devices in it.

**Web pages.** Browsers do not let a page that was loaded over `https` open the `ws://` address of another device. An
installed app can, and so can a page that a device in the local network serves over `http` (section 14, item 14).

Remote connections MUST use TLS and MUST carry `hello.auth`. Pairing a device to an account (e.g. RFC 8628 device
codes) happens beforehand and is out of scope.

## 3. Envelope

Every message, both ways, has this envelope (wire version 1 had the same):

```json
{ "type": "dart", "v": 2, "ts": "2026-10-20T20:30:00.000Z", "seq": 42,
  "id": "01JB...", "in_reply_to": null, "data": { } }
```

| Field | Meaning |
|---|---|
| `type` | Message type (snake_case). |
| `v` | Protocol major version (the wire version): `2` for this draft (wire version 1 = an earlier, unpublished version). |
| `ts` | ISO-8601 UTC send time. |
| `seq` | Per-sender counter, +1 per message. |
| `id` | Unique message id (ULID or UUID). |
| `in_reply_to` | The `id` of the command this answers, or `null`. |
| `data` | The payload. |

**Extensibility:** receivers MUST ignore unknown fields and unknown **event** types; an unknown **command** gets
`error` `unknown_command`. Optional profiles and vendor extensions: section 15.

## 4. The board model

### 4.1 Cycles

A **cycle** runs from an empty board until the darts are pulled (takeout). Every dart that lands joins the
current cycle, **however many there are** — the scorer has no idea how many darts a turn is. Takeout ends the
cycle; the next dart starts a new one.

```
 empty ──dart──▶ throwing ──dart──▶ throwing ──hand──▶ takeout_in_progress ──board empty──▶ empty (new cycle)
```

A host maps cycles to turns. Usually one cycle = one turn, but not always: in a bull-off several players throw
before pulling; after a bust the player may pull early. Scorers without removal detection (electronic boards)
start a new cycle when the host sends `takeout` (section 6).

### 4.2 Dart states

| `state` | Meaning |
|---|---|
| `in_board` | Landed and still there. |
| `missed` | Thrown, but not in the board: outside the scoring area, or a bounce-out the scorer saw. v0.4: `miss_kind` says which (`outside` may keep its position and wedge; `bounce_out` has **no position**: a `0,0` would read as a bull). |
| `fell_out` | Was in the board, then fell out without a hand pulling it. **Keeps its original score**; the host applies its rule. |
| `rejected` | Not a real dart (a phantom detection), on the host's `reject_dart`. |
| `removed` | Pulled at takeout (set when the cycle ends; informative). |

## 5. Scorer → host

### `hello`

Sent first, as soon as the connection is open.

```json
{
  "role": "scorer",
  "protocol": "anydart",
  "protocol_versions": [2],
  "scorer": { "kind": "camera_fixed", "vendor": "acme", "model": "diy-3cam", "version": "0.4.0",
              "device_id": "b7c1...", "cameras": 3 },
  "auth": { "token": "..." },
  "setup_url": "http://192.168.1.20:8777/setup/",
  "capabilities": {
    "positions": true,
    "removal_detection": true,
    "miss_detection": true,
    "bounce_out_detection": false,
    "fell_out_detection": true,
    "unlocated_events": true,
    "confidence": true,
    "agreement": true,
    "placement_detection": false,
    "app_corrections": false,
    "edit_dart": true,
    "reject_dart": true,
    "add_dart": true,
    "takeout": true,
    "hints": ["expect_darts"],
    "simulate": false
  },
  "profiles": {
    "evidence": { "v": 1, "stills": true, "board_view": true, "streams": [] },
    "analytics": { "v": 1 },
    "control": { "v": 1 },
    "outputs": { "v": 1, "lights": ["board"], "display": false },
    "health": { "v": 1 }
  },
  "extensions": ["acme"],
  "board": {
    "type": "steel_tip_standard",
    "radius_mm": 170.0, "board_radius_mm": 225.5,
    "bull_inner_mm": 6.35, "bull_outer_mm": 15.9,
    "triple_inner_mm": 99.0, "triple_outer_mm": 107.0,
    "double_inner_mm": 162.0, "double_outer_mm": 170.0,
    "sectors": [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5]
  },
  "coordinate_frame": { "origin": "bull_centre", "x": "right", "y": "up", "units": "mm",
                        "theta_zero": "+x", "theta_dir": "ccw" }
}
```

| Field | Notes |
|---|---|
| `scorer.kind` | Self-declared, so a claim, not proof (section 11). |
| `scorer.device_id` | Stable across restarts; in the remote binding it MUST match the paired device. |
| `auth` | Remote: REQUIRED. Local: MAY carry a pairing code. |
| `setup_url` | The scorer's own set-up page (calibration, cameras). Hosts link to it rather than building set-up screens (section 10). |
| `capabilities.positions` | Darts carry board positions (camera scorers). |
| `capabilities.removal_detection` | The scorer sees takeouts. If false, the host sends `takeout`. |
| `capabilities.miss_detection` / `bounce_out_detection` / `fell_out_detection` | Which `missed` / `fell_out` darts the scorer can report itself. |
| `capabilities.unlocated_events` | The scorer reports changes it couldn't locate (`unlocated`). |
| `capabilities.hints` | Which `set_hints` keys it uses (section 6). |
| `capabilities.agreement` | v0.4: darts carry `agreement` (multi-camera scorers). |
| `capabilities.placement_detection` | v0.4: the scorer can tell a dart pushed in by hand from a thrown one (`placed`). |
| `capabilities.app_corrections` | v0.4: corrections made in the scorer's own app or screen arrive as `dart_updated` (section 5, "Corrections made at the scorer"). |
| `profiles` | Optional standard profiles it supports, each with its version and options (section 16). |
| `extensions` | Vendor namespaces it speaks (section 15.3). |
| `board` | Ring radii in mm (edges of the coloured areas); `radius_mm` = the outer edge of the double, `board_radius_mm` = the whole board. Soft-tip: `soft_tip_15_5` or `custom`. `sectors`: numbers clockwise from the top. |
| `coordinate_frame` | Fixed by the spec: mm, bull origin, +x right, +y up, angles CCW from +x (the 20 at 90°). |

### `handshake_ack`

Reply to `handshake`. `data`: `accepted`, `negotiated_version`, `profiles` and `extensions` (what's active:
what both sides support and the host asked for), `reason` (when not accepted).

### `status`

The **authoritative snapshot** of the board. Sent after every change and in reply to `get_status`.

```json
{
  "state": "throwing",
  "not_ready_reason": null,
  "cycle": { "id": "01JB...C", "rev": 4, "darts": [ { "...": "dart objects, section 7" } ] },
  "darts_in_board": 2,
  "health": { "ok": true, "warnings": [] },
  "streams": [],
  "x": { "acme": { "camera": { "connected": true, "count": 3, "fps": 30.0 } } }
}
```

| Field | Notes |
|---|---|
| `state` | `ready` (empty board, waiting) · `throwing` (darts in, more may come) · `busy` (something in front of the board) · `takeout_in_progress` · `not_ready` (section 10). |
| `cycle.id` | New for each cycle. |
| `cycle.rev` | +1 on **every** change to the cycle (new dart, edit, state change, reject). Hosts apply only the highest `rev` seen. |
| `cycle.darts` | Every dart of the cycle in landing order, **including** `missed`, `fell_out` and `rejected` ones. The source of truth (section 12). |
| `darts_in_board` | Darts physically in the board now. |
| `health.warnings` | Codes. Standard (v0.4): `camera_moved` (a camera or the board moved since calibration: recalibrate before playing on), `low_light`, `calibration_old`, `camera_lost`. Vendor codes: `x_<vendor>_<code>`. |
| `streams` | Live video offers (section 9). |

### `dart`

A new dart, as it lands. `data` is a dart object (section 7). For quick feedback (sound, animation); hosts
reconcile from `status`.

### `dart_updated`

A dart changed: edited, fell out, rejected, removed. `data`: the full dart object, with `rev` incremented.

**Corrections made at the scorer (v0.4, SHOULD).** When a person corrects a dart in the scorer's own app or screen
(edits it, marks it a bounce-out, deletes a phantom), the scorer SHOULD send it as `dart_updated` (`source:
corrected`, `corrected_from`) and set `capabilities.app_corrections`. Otherwise the host and the scorer's app disagree
about the visit and nobody can tell.

### `unlocated`

Something changed on the board that looks like a dart, but the scorer couldn't locate one. `data`:
`{ "id", "cycle_id", "ts", "evidence"? }` (`id` names it for `get_evidence`). **No dart is added**: the host decides (typically: ask the player, or count a
thrown dart that missed via `add_dart`).

### `takeout_started` / `takeout_completed`

`takeout_started` only with `removal_detection`. `takeout_completed` ends every cycle, whatever ended it. `data`: `cycle_id` (the cycle that ended), `removed_count`,
`darts_in_board` (normally 0; more if some were left in), `trigger`:

| `trigger` | The cycle ended because |
|---|---|
| `detected` | The scorer saw the darts being pulled. |
| `inferred` | The scorer concluded they were pulled (e.g. a new dart arrived while a takeout was still open); it may be wrong. |
| `command` | The host sent `takeout` (the only trigger for scorers without removal detection). |
| `reset` | v0.4: the scorer's own reset or clear button (a person cleared a stuck scorer). |

### `evidence`

Reply to `get_evidence` (section 9).

### `ack` / `error` / `pong`

The replies to commands. `ack`: `ok`, `command`, `applied` (e.g. the `dart_id` a command made or changed),
`resulting_state`. `error`: `code` (below), `message`, `fatal`, `field`, `context`. `pong`: `echo` (the ping's
`nonce`), `server_time`. All carry `in_reply_to`: the command's `id`. Section 18.2 has every field.

## 6. Host → scorer

| Type | `data` | Effect | Required? |
|---|---|---|---|
| `handshake` | `role:"host"`, `client_version`, `accept_protocol_versions`, `use_profiles?`, `use_extensions?` | Negotiate; scorer replies `handshake_ack`. The host lists the profiles and vendor namespaces it wants; the scorer sends nothing for the others (section 15). | MUST |
| `get_status` | — | Scorer replies `status`. | MUST |
| `ping` | `nonce?` | Scorer replies `pong`. | MUST |
| `edit_dart` | `dart_id`, `set:{ position } \| { score:{segment, ring} } \| { missed:true, segment? }` | Correct a dart (the person saw it elsewhere). Becomes `source:"corrected"`. | if `edit_dart` |
| `reject_dart` | `dart_id` | Not a real dart: state `rejected`. | if `reject_dart` |
| `add_dart` | `score:{segment, ring}` \| `position` \| `missed:true, segment?` | A dart the scorer didn't see. Joins the current cycle with `source:"entered"`. | if `add_dart` |
| `takeout` | — | "The board is empty now": end the cycle. For scorers without removal detection, or when a takeout wasn't seen. | if `takeout` |
| `set_hints` | e.g. `{ "expect_darts": 3 }` | **Detection hints only, never rules.** `expect_darts`: how many darts usually land before takeout, which helps tell darts being pulled from darts falling out. A scorer MUST still report every dart. | optional |
| `get_evidence` | `dart_id`, `unlocated_id` or `cycle_id`; `max_width?` | Scorer replies `evidence` (section 9). | if the `evidence` profile is active |
| `simulate_throw` / `simulate_remove` | The scorer's own (a test scorer documents what it takes) | Test scorers only: a simulated dart, reported as an ordinary `dart`; simulated pulling, reported as a takeout. | if `simulate` |

**There is deliberately no "undo", "next player", "reset turn" or "restore turn".** Those are game actions; the
host does them in its own state. (A player changing their mind about a dart that *was* thrown is not
`reject_dart`; `reject_dart` means the scorer was wrong.)

### Error codes

The codes: `bad_command`, `invalid_args`, `unknown_command`, `unsupported_version`, `not_calibrated`, `board_busy`,
`hardware_fault`, `camera_lost`, `simulate_disabled`, `internal` (as in wire version 1), plus `unknown_dart` (no dart with that id in
the current or previous cycle), `unauthorized`, `not_supported`, `not_ready`.

## 7. The dart object

```json
{
  "id": "01JB...D",
  "cycle_id": "01JB...C",
  "n": 2,
  "rev": 1,
  "ts": "2026-10-20T20:30:01.250Z",
  "state": "in_board",
  "score": { "segment": 20, "ring": "triple", "multiplier": 3, "total": 60, "label": "T20" },
  "position": { "x_mm": 1.8, "y_mm": 103.2 },
  "polar": { "r_mm": 103.2, "theta_deg": 89.0 },
  "confidence": 0.94,
  "source": "auto",
  "corrected_from": null,
  "evidence": { "stills": 3, "board_view": true },
  "x": { "acme": { } }
}
```

| Field | Required | Notes |
|---|---|---|
| `id` | yes | Stable for the dart's life, through every edit. **Commands name darts by `id`.** |
| `cycle_id`, `n` | yes | `n` = landing order within the cycle (1-based); informative only. |
| `rev` | yes | +1 on every change to this dart. |
| `ts` | yes | When it landed (not when the message was sent). |
| `state` | yes | Section 4.2. |
| `score.segment` | yes | 1-20 for the numbers, **25 for either bull**, 0 for a miss with no wedge. |
| `score.ring` | yes | `inner_single` (bull side) · `outer_single` · `triple` · `double` · `outer_bull` · `inner_bull` · `miss`. A scorer that can't tell the two singles apart uses `single`. |
| `score.multiplier` | yes | 1, 2 or 3; **outer bull 1, inner bull 2**; 0 for a miss. |
| `score.total` | yes | `segment` × `multiplier` (outer bull 25, inner bull 50). For the dart as it landed — a host scores `fell_out` and `rejected` darts by its own rules. |
| `score.label` | yes | `T20`, `D16`, `S5`, `25`, `BULL`, `M5` (a miss outside the double beside the 5), `MISS`. |
| `position`, `polar` | if `positions` | Board coordinates (section 5 frame); `null` when there's no landing point. |
| `confidence` | if `confidence` | 0..1, the scorer's own estimate. |
| `agreement` | if `agreement` | v0.4: `unanimous` (every view agreed) · `majority` · `single_view` (one camera's call) · `none` (no position). Hosts MAY flag non-unanimous darts for a look. |
| `miss_kind` | no; only on a miss | v0.4: `outside` · `bounce_out` (MUST have `position: null`) · `unknown`. |
| `placed` | if `placement_detection` | v0.4: true when the dart was pushed in by hand, not thrown. |
| `source` | yes | `auto` · `entered` (`add_dart`) · `corrected` (`edit_dart`). |
| `corrected_from` | if `corrected` | The `score` before the last edit. |
| `evidence` | if the `evidence` profile is active | What `get_evidence` can return (e.g. the number of stills). |
| `x` | no | Vendor detail. |

**Why 25 × 2 for the inner bull:** every rule set treats it as a double (it finishes double-out games; it's
2 marks in cricket). With multiplier 2, "is it a double" is `multiplier === 2` everywhere, with no special case.

## 8. Scorers without positions or removal detection

- **Electronic boards:** each hit is a `dart` with a segment and ring, no position. Usually no takeout detection,
  so the host sends `takeout` at the end of each turn. Many boards can't see misses: the host or player adds them
  with `add_dart`.
- **Manual devices:** each entered dart is a `dart` with `source:"entered"`.
- **Totals only (optional, `capabilities.totals_only: true`):** some manual devices enter one total per visit
  ("100"). They send `visit_total` `{ cycle_id, total, darts_used, checkout, darts_at_double? }` instead of darts.
  Only games that need nothing but totals (x01) can use them; hosts MUST refuse them for per-dart games (cricket,
  Around the Clock, most training).

## 9. Evidence

Lets a person check a score: a referee, an opponent, a dispute.

**Stills** (`profiles.evidence.stills: true`): one image per camera for each dart, taken just after it landed, kept for at
least the current and previous cycle. A dart entered with `add_dart` gets the stills taken when it was entered.

**Board view** (`profiles.evidence.board_view: true`): a top-down image of the board in board millimetres, rendered
from the cameras just after the dart landed. One picture a referee can read at a glance, where three angled camera
views need explaining. Its geometry (`extent_mm`, `mm_per_px`) maps board positions onto it.

`get_evidence` `{ dart_id }` (or `{ unlocated_id }`) returns:

```json
{ "dart_id": "01JB...D", "cycle_id": "01JB...C",
  "stills": [ { "camera_id": "cam1", "ts": "...", "mime": "image/jpeg", "width": 1280, "height": 720,
                "data_base64": "...", "mark_px": { "x": 640.2, "y": 301.7 } } ],
  "board_view": { "ts": "...", "mime": "image/jpeg", "width": 800, "height": 800, "data_base64": "...",
                  "extent_mm": 230.0, "mm_per_px": 0.575, "mark_px": { "x": 386.9, "y": 216.3 } } }
```

- **Images are never drawn on.** `mark_px` is where the scorer puts the dart **now** (after any correction), in that
  image's pixels; the host draws it. `null` when the dart has no landing point or it's outside that camera's view.
- On the board view, a board position (x, y) in mm is at `((x + extent_mm) / mm_per_px, (extent_mm − y) / mm_per_px)`.
- `max_width` asks for smaller images (marks and `mm_per_px` scale with them).
- `{ cycle_id }` returns `{ "cycle_id", "items": [ { "dart_id", "n", "stills", "board_view" } | { "unlocated_id", ... } ] }`.
- A dart with no evidence kept (another cycle, or none taken) gets `error` `unknown_dart`.

Remote scorers SHOULD upload stills to the host and send a `url` instead. About 100 KB × 3 cameras per dart, plus
about 120 KB for the board view, is roughly 420 KB a dart, or 20 MB for 45 darts: cheap enough to keep for disputes.
`unlocated` events carry `evidence` too, so a player can see what changed when no dart was found.

**Streams** (`profiles.evidence.streams`): live board-camera video, advertised in `status.streams`:
`[{ "id": "board", "view": "board", "transport": "whep", "url": "https://..." }]`. v0 names WebRTC via WHIP/WHEP
(the IETF's HTTP-based WebRTC ingest and playback). In the remote binding the scorer pushes to the host's media
server. **Open:** negotiation details.

## 10. Readiness and set-up

`status.state` is `not_ready` when the scorer can't score, with `not_ready_reason`: `not_calibrated`,
`calibrating`, `camera_lost`, `hardware_fault`, `setup_required`, `stopped` (v0.4: detection stopped on purpose, e.g.
to free the cameras), `reset_required` (v0.4: stuck, e.g. waiting for a takeout it can't finish; the host tells the
player to clear the board and reset the scorer), or `x_<vendor>_<code>`.

A scorer that can't score SHOULD say so (rule B24): silence looks like a player who isn't throwing.

How a scorer gets ready is the vendor's business. It SHOULD serve its own set-up page and advertise it as
`setup_url`; hosts link to it. Vendor-specific set-up commands MAY exist as `x_<vendor>_*` messages.

## 11. Trust (hosts' concern; informative)

The protocol carries the facts; hosts decide what to trust. Suggested levels, most trusted first:

| Level | Needs |
|---|---|
| `verified_auto` | `camera_fixed`, `source: auto`, stills or stream |
| `auto` | Any auto scorer without evidence |
| `verified_manual` | Entered darts plus a board-camera stream the opponent can watch |
| `manual` | Entered darts, no camera |

`scorer.kind` is self-declared. **Reserved for later:** `hello.attestation`, a vendor-signed statement of the
device's kind and id. Hosts SHOULD show `corrected` and `entered` darts as such, and MAY limit them in ranked play.

**Fair play (v0.4, informative).** Things a host can watch for, all seen on a real rig:

- **Darts already in the board when a visit starts.** A scorer that's stopped (`not_ready: stopped`) sees nothing; a
  dart pushed in meanwhile becomes part of its "empty board" when it starts again. Hosts in ranked play MAY ask for
  an empty-board check after any `not_ready`, and SHOULD treat `darts_in_board > 0` at the start of a visit as a
  flag.
- **Darts placed by hand.** Scorers that can tell (`placement_detection`) mark them `placed: true`; hosts MUST NOT
  count them in ranked play.
- **A moved camera.** Scores drift without warning after a bump. The `health` profile's `camera_moved` warning lets a
  host pause the match for a recalibration.
- **Non-unanimous darts** (`agreement` other than `unanimous`) near a wire are where disputes start; `evidence` settles
  them.

## 12. Reconciliation contract (normative)

- Darts change after the fact (`edit_dart`, `reject_dart`, fell out), so a host MUST NOT update game state
  incrementally from single `dart` events.
- The host keeps **its own** turns as lists of dart ids. When a `status` with a higher `cycle.rev` (or a
  `dart_updated`) arrives, it re-reads those darts by id and **replays the affected turn** through its rules, from
  that turn's starting state.
- Whether a change still counts once a turn has ended (e.g. a correction after the next player started) is a host
  rule.
- After a reconnect: `get_status`, then replay. Darts from a cycle that ended while disconnected can be fetched
  with `get_evidence` `{ cycle_id }` if evidence is supported; otherwise the host asks the player.

## 13. Versioning and conformance

- **Two numbers.** The **wire version** `v` (2) changes only for breaking changes. The **spec version** (0.5 now; 1.0
  when it's final) changes with every addition. Additions are new capabilities, optional fields or profiles, so
  every v0.x scorer works with every v0.x host.
- `hello.protocol_versions` / `handshake.accept_protocol_versions` / `handshake_ack.negotiated_version` choose the
  wire version.
- **Requirements:** section 18, generated from the test kit's own rules, so the spec and the kit can't disagree.
- **The test kit** ([`../conformance/`](../conformance/README.md)): drives a scorer through the core (handshake, status,
  add, edit, reject, takeout, previous-cycle edits, unknown commands, reconnect) and a guided session with real darts;
  plays a scripted scenario at a host; checks recorded session logs. It writes a report with the session log's hash.
- **Compatibility levels** (section 18.6): **AnyDart Compatible**, **Online**, **Tournament**. Products that we have reviewed are listed on https://anydart.com/compatible when their maker agrees, with the version they were tested against.
- **Planned:** the open accuracy benchmark from labelled throws.

## 14. Open questions

1. ~~Name and home of the spec~~ Decided: the AnyDart Protocol, published at https://anydart.com/protocol/.
2. A Bluetooth LE binding for electronic boards and phones.
3. Stream negotiation details; whether player-camera video belongs here or in layer 2.
4. `attestation` format.
5. Several boards per scorer device, or always one connection per board.
6. ~~Display hints for scorers with screens~~ — v0.3: the `outputs` profile's `display_text` carries plain text
   only, so the scorer never interprets game state.
7. How long scorers keep previous cycles (for reconnects and late corrections).
8. Which profiles a shared platform should require for ranked play (likely `evidence` + `integrity`).
9. A vendor registry process: who approves names, and whether to use reverse-DNS names instead.
10. A dart the scorer sees in the board but can't score: an `unlocated` event (today), or a dart with
    `score.ring: "unknown"` so the dart count matches the board.
11. ~~The wire name~~ Decided 2026-11-12: `anydart` everywhere now (`protocol`, the path, DNS-SD, `.anydart.jsonl`); no `odsp` alias, as no one else had implemented it.
12. `seq` per connection (v0.4) instead of per sender (v0.3).
13. How a host sends the pairing code of section 2, and what a scorer answers when it is missing or wrong.
14. A secure local connection, so that a page loaded over `https` can reach a scorer in the same network.

## 15. Tiers: core, optional profiles, vendor extensions

Three tiers, so vendors can keep proprietary features without breaking shared platforms.

| Tier | What | Who must support it | On a shared platform |
|---|---|---|---|
| **Core** | Sections 3-12: connection, darts, cycles, takeout, corrections. | Every scorer and host. | Always. |
| **Optional profiles** | Standard, documented add-ons (section 16), each versioned on its own. | Whoever wants to. | Used when both sides support them. |
| **Vendor extensions** | Anything a vendor wants: `x_<vendor>_*` messages, `x.<vendor>` fields. | Only that vendor's own scorers and apps. | **Ignored, or passed through untouched** (15.4). |

### 15.1 The no-harm rule (normative)

**A host that ignores every optional profile and every vendor extension MUST still get correct, complete
scores.** So:

- Profiles and extensions MUST NOT change the meaning of core messages or fields (an extension can't redefine
  `score`, hide a dart, or delay a `dart` until a vendor message arrives).
- Anything needed to score a dart is core. If a vendor feature turns out to be necessary for that, it becomes core
  in the next version.
- No "must-understand" flags: every profile and extension is safe to ignore.

### 15.2 Negotiation

- The scorer lists what it supports (`hello.profiles`, `hello.extensions`).
- The host lists what it wants (`handshake.use_profiles`, `handshake.use_extensions`).
- `handshake_ack` confirms what's active. The scorer MUST NOT send messages or fields for inactive profiles or
  extensions: this saves bandwidth (per-camera debug data is large) and keeps shared platforms clean.
- A profile's options in `hello.profiles` (e.g. `outputs.lights`) say what the hardware can do.

### 15.3 Vendor namespaces

- A vendor uses one short lowercase name (`acme`, `exampleco`, ...) for messages (`x_<name>_<message>`) and
  fields (`"x": { "<name>": { ... } }`).
- Names are listed in [`vendors.md`](vendors.md) to avoid collisions. Unregistered names MAY be used for
  experiments with the prefix `x_exp_`.
- Extension messages use the core envelope. Replies use `in_reply_to` as usual.
- The namespace `anydart` belongs to the standard: `status.x.anydart.scorer` carries scorer metadata fields learned after `hello` (for example `version` / firmware).

### 15.4 Vendor extensions on shared platforms

A **shared platform** (an open platform or a layer 2 hub) carries players of several vendors. For vendor data:

1. It MUST NOT need it: scores come from core only (15.1).
2. It MUST NOT interpret it or show it as fact (an extension's "confidence 99 %" is the vendor's claim).
3. It MAY pass it through **opaquely** between two endpoints that both declared the same vendor namespace. Example:
   two players on one vendor's hardware in a match on the shared platform keep a vendor-only feature (a premium caller
   cue, a custom animation) — the platform only carries the bytes. This is a **vendor channel**.
4. It MAY drop it, and MAY limit its size and rate.
5. It MUST NOT use it to decide disputes; evidence for disputes is the `evidence` profile.
6. Vendors MUST NOT put personal data in extensions that travel through shared platforms.

This answers how vendors keep paid features: inside their own apps, and between their own users through vendor
channels, while the match itself stays core and open to everyone.

### 15.5 How things become standard

**Vendor extension → optional profile → core**, like web-browser prefixes or graphics-API vendor extensions:

1. A vendor ships `x_<vendor>_thing`.
2. When a second vendor wants it, it's written up as a profile (with the first vendor's experience).
3. If every host ends up needing it, it moves into core at the next major version.

## 16. Optional profiles (drafts)

Each is a short spec of its own; these are outlines. Profiles marked ★ are new in this protocol.

### 16.1 `evidence`

Section 9: per-dart stills and a top-down board view, `get_evidence`, and live streams in `status.streams`.

### 16.2 ★ `analytics`: richer data per dart

Extra fields on the dart object, under `analytics`:

```json
"analytics": {
  "uncertainty_mm": 1.6,
  "nearest_edge": { "kind": "wire", "between": ["T20", "S20"], "distance_mm": 0.8 },
  "alternatives": [ { "label": "T20", "p": 0.71 }, { "label": "S20", "p": 0.29 } ],
  "tilt_deg": 14.2, "azimuth_deg": 96.0,
  "interval_ms": 2140
}
```

| Field | Use |
|---|---|
| `uncertainty_mm` | How far off the position might be (more useful than a 0..1 confidence). |
| `nearest_edge` | A **close call**: the dart is 0.8 mm from the T20/S20 wire. Hosts can flag it or ask. |
| `alternatives` | The likely other scores, so a correction is **one tap** ("S20, not T20"). |
| `tilt_deg`, `azimuth_deg` | The dart's angle in the board — for coaching and grouping stats. |
| `interval_ms` | Time since the previous dart landed — throwing rhythm. |

Positions plus these fields give **heatmaps, grouping and consistency stats on any platform**, not only on the
hardware vendor's app.

### 16.3 `control`: run the scorer

Advertised flat in `hello.profiles.control`, e.g. `{ "v": 1, "commands": ["restart"] }`.

Host → scorer: `restart` (v0.5, section 18.3: ask the scorer to restart its hardware link, replying `ack` or
`error`). Draft outlines for later versions: `pause_detection` / `resume_detection` (match paused, people walking past)
and `request_calibration` (the vendor's own procedure starts; progress shows as `not_ready: calibrating`).

### 16.4 `outputs`: lights, display, sound on the scorer

Advertised flat in `hello.profiles.outputs`, e.g. `{ "v": 1, "lights": ["ring"], "effects": ["celebrate", "warn", "attention", "idle"], "highlight_rings": false, "highlight_colors": true }` (all capability properties optional).

Host → scorer (`set_light`, `play_effect`, and `highlight` are formalized in v0.5, section 18.3; `display_text` and `play_sound` remain draft outlines):

| Message | Data | Notes |
|---|---|---|
| `set_light` | `light` (`board`, `ring`, ...), `on`, `brightness?` (`0..1`), `color?` (`#RRGGBB`) | Board lighting. Integrated lights are common on camera systems; home-automation users already script it. |
| `play_effect` | `name` (`celebrate` · `warn` · `attention` · `idle`), `duration_ms?` | **Generic effects, not game events.** The host decides a 180 deserves `celebrate`; the scorer just plays it. |
| `highlight` | `targets: [{ segment, ring?, color? }]`, `color?` (`#RRGGBB`) | Light up segments or rings on boards with segment LEDs — for training games or Cricket status. Empty `targets: []` clears all highlights. Per-target `color` overrides `data.color`; boards with a fixed colour palette map `#RRGGBB` to their nearest colour. |
| `display_text` | `text`, `duration_ms?` | Draft outline. Plain text for scorers with a screen. The scorer never interprets it. |
| `play_sound` | `name` or `url` | Draft outline. Scorers with a speaker (phones). |

Keeping effects generic keeps the scorer game-independent while still letting lights react to the game: the host sends the effect.

### 16.5 `inputs`: buttons and presence

Advertised flat in `hello.profiles.inputs`, e.g. `{ "v": 1, "buttons": ["next"] }`.

Scorer → host: `button` `{ "name": "next" | "undo" | "menu" | "x_<vendor>_<name>", "ts"?: "<iso>" }` (v0.5, section 18.2)
for hardware buttons (many electronic boards have a player-change button); draft outline `presence` `{ "at_oche": bool }`
for scorers that can see the player.

The scorer reports the button press and does not decide game rules. When `inputs` is active, the host handles `"next"`
(e.g. ending the turn) and sends `takeout` to reset the cycle. When a host does not activate `inputs`, a hardware
`"next"` button on a scorer without `removal_detection` SHOULD fall back to emitting `takeout_completed`
(`trigger: "reset"`) if a cycle has darts, preserving compatibility with Level 1 hosts.

### 16.6 ★ `integrity`: anti-cheat for online and prize play

- **Signed darts.** Each `dart` and `dart_updated` carries a signature from the device's key (Ed25519), chained
  over the cycle (each signature covers the previous one). Nobody can add, drop or alter a dart afterwards
  without it showing.
- **Attestation.** A vendor-signed certificate binds the device key to the scorer kind and model (the reserved
  `hello.attestation`, section 11).
- **Clock sync.** Hosts estimate the scorer's clock offset from `ping`/`pong` round trips, so dart timestamps are
  comparable across both players' boards.
- **Correction log.** Every `edit_dart`, `reject_dart` and `add_dart` is signed too and kept with the cycle.

It is meant for matches between players who cannot see each other's board.

### 16.7 `health`: diagnostics

`status.health` gains `cameras: [{id, connected, fps, exposure_ok, calibration_error_px, calibrated_at}]` (v0.4: each
camera's fit error and when it was calibrated), `light_level`, `calibration_age_s` and **★ `calibration_drift_mm`**:
the board was bumped or moved since calibration, so ask for recalibration *before* darts get mis-scored. When that
happens the scorer raises the **`camera_moved`** warning (v0.4, SHOULD, rule B23).

### 16.8 `setup`

`setup_url`, `not_ready_reason: setup_required`, and a generic `setup_progress` event `{step, progress, message}`
so a host can show progress without knowing the vendor's procedure.

### 16.9 `views` (v0.4): each camera's own call

`dart.views`: `[{ camera_id, saw: bool, label?, position?, mark_px? }]`, one per camera: what each view made of the
dart before they were combined. With `agreement`, it shows *why* a dart was close ("cam3 said S11, the others T11").

## 17. ★ Session log format (data portability)

A **file format** for recording a scorer session: **JSON Lines** (`.anydart.jsonl`), one protocol message per line,
in order, with the session's `hello` first. Stills are referenced by file name inside a zip (`.anydart.zip`).

| Use | Why it matters |
|---|---|
| **Players own their throw history** | Move every dart ever thrown to another platform, or keep it when a vendor shuts down (also covers GDPR data portability). |
| **Conformance tests** | Replay recorded sessions against a host and check its results (section 13). |
| **Benchmarks** | The open accuracy benchmark is a set of logs with human labels added. |
| **Bug reports** | "Here's the log" reproduces a scoring dispute exactly. |

A host MAY also export a player's history as logs filtered to their darts. Matches and players are layer 2 and
host data, so they go in a separate file, not in the scorer log.

<!-- BEGIN GENERATED: conformance/gen.mjs from conformance/lib/rules.mjs - edit those, not this -->

## 18. Requirements: every message, every field (normative)

Generated from [`conformance/lib/rules.mjs`](../conformance/lib/rules.mjs) (spec 0.5); the test kit checks exactly these, and
[`schema/anydart-scorer-v2.schema.json`](schema/anydart-scorer-v2.schema.json) has them as JSON Schema.

**Present?** **MUST**: always there. SHOULD: there unless there's a good reason. MAY: optional. **MUST NOT**: absent or
`null` (or empty). "if ...": the condition decides: a capability the scorer declared in `hello`, a profile active after
the handshake, or the message's own content. A field's requirement applies when its parent object is there.
`null` counts as absent unless the type allows `null`. Receivers MUST ignore fields they don't know (section 3).

### 18.1 Envelope (every message)

| Field | Type | Present? | Notes |
|---|---|---|---|
| `type` | string | **MUST** | Message type, snake_case. |
| `v` | `2` | **MUST** | Wire version: 2 for this protocol. |
| `ts` | ISO-8601 time | **MUST** | Send time, ISO-8601 UTC. |
| `seq` | integer ≥ 0 | **MUST** | Per-sender, per-connection counter: +1 per message. |
| `id` | string | **MUST** | Unique message id (ULID or UUID). |
| `in_reply_to` | string, or `null` | **MUST** | The `id` of the command a reply answers; `null` on events. |
| `data` | object | **MUST** | The payload: the tables below. |

### 18.2 Scorer → host

#### `hello`

First message on every connection, before anything else, whoever connected. (Section 5.)

| Field | Type | Present? | Notes |
|---|---|---|---|
| `role` | `scorer` | **MUST** |  |
| `protocol` | `anydart` | **MUST** | The wire name. |
| `protocol_versions` | array of integers | **MUST** | Must include 2. |
| `session_id` | string | MAY | This connection, for logs. |
| `scorer` | object | **MUST** |  |
| `scorer.kind` | `camera_fixed` · `camera_phone` · `electronic_board` · `manual` | **MUST** | Self-declared. |
| `scorer.vendor` | string | **MUST** | A registered vendor name (`vendors.md`), lowercase. |
| `scorer.model` | string | **MUST** |  |
| `scorer.version` | string | **MUST** | Firmware or software version: listings name it. |
| `scorer.device_id` | string | **MUST** | Stable across restarts. Remote binding: the paired device. |
| `scorer.cameras` | integer ≥ 0 | SHOULD if `scorer.kind` is a camera kind | How many cameras. |
| `auth` | object | **MUST** if remote binding | Remote binding: the device token. Local: MAY carry a pairing code. |
| `setup_url` | string, or `null` | SHOULD if `scorer.kind` is a camera kind | The scorer's own set-up page. |
| `capabilities` | object | **MUST** | Every flag absent = false. |
| `capabilities.positions` | true/false | SHOULD | Darts carry board positions. |
| `capabilities.removal_detection` | true/false | SHOULD | Sees takeouts itself. |
| `capabilities.miss_detection` | true/false | SHOULD | Reports darts that missed the board. |
| `capabilities.bounce_out_detection` | true/false | MAY |  |
| `capabilities.fell_out_detection` | true/false | MAY |  |
| `capabilities.unlocated_events` | true/false | MAY |  |
| `capabilities.confidence` | true/false | SHOULD |  |
| `capabilities.agreement` | true/false | MAY | v0.4: darts carry `agreement`. |
| `capabilities.placement_detection` | true/false | MAY | v0.4: darts may carry `placed`. |
| `capabilities.app_corrections` | true/false | MAY | v0.4: corrections made in the scorer's own app arrive as `dart_updated`. |
| `capabilities.edit_dart` | true/false | SHOULD |  |
| `capabilities.reject_dart` | true/false | SHOULD |  |
| `capabilities.add_dart` | true/false | SHOULD |  |
| `capabilities.takeout` | true/false | SHOULD |  |
| `capabilities.hints` | array of strings | MAY | The `set_hints` keys it uses. |
| `capabilities.simulate` | true/false | MAY | Test scorers only. |
| `capabilities.totals_only` | true/false | MAY | Section 8. |
| `profiles` | object | MAY | Profiles it supports, flat per profile: `{ name: { v, ... } }` (e.g. `{ inputs: { v: 1, buttons: ["next"] } }`). |
| `extensions` | array of strings | MAY | Vendor namespaces it speaks. |
| `board` | object | **MUST** |  |
| `board.type` | `steel_tip_standard` · `soft_tip_15_5` · `custom` | **MUST** |  |
| `board.radius_mm` | number | **MUST** | Outer edge of the double. |
| `board.board_radius_mm` | number | MAY |  |
| `board.bull_inner_mm` | number | **MUST** if capability `positions` | Ring edges: how it scores a position. |
| `board.bull_outer_mm` | number | **MUST** if capability `positions` |  |
| `board.triple_inner_mm` | number | **MUST** if capability `positions` |  |
| `board.triple_outer_mm` | number | **MUST** if capability `positions` |  |
| `board.double_inner_mm` | number | **MUST** if capability `positions` |  |
| `board.double_outer_mm` | number | **MUST** if capability `positions` |  |
| `board.sectors` | array of integers | **MUST** | Numbers clockwise from the top: 20 of them. |
| `coordinate_frame` | object | **MUST** if capability `positions` | Fixed: `{origin: bull_centre, x: right, y: up, units: mm, theta_zero: +x, theta_dir: ccw}`. |

#### `handshake_ack`

Reply to `handshake`. (Section 5.)

| Field | Type | Present? | Notes |
|---|---|---|---|
| `accepted` | true/false | **MUST** |  |
| `negotiated_version` | integer, or `null` | **MUST** if `accepted` is true | 2. |
| `profiles` | object | **MUST** | The profiles now active (both sides support them and the host asked); `{}` for none. |
| `extensions` | array of strings | **MUST** | The vendor namespaces now active. |
| `reason` | string, or `null` | **MUST** if `accepted` is false | Why not. |

#### `status`

After every change, in reply to `get_status`, and right after `handshake_ack` (SHOULD). (Section 5.)

| Field | Type | Present? | Notes |
|---|---|---|---|
| `state` | `ready` · `throwing` · `busy` · `takeout_in_progress` · `not_ready` | **MUST** |  |
| `not_ready_reason` | `not_calibrated` · `calibrating` · `camera_lost` · `hardware_fault` · `setup_required` · `stopped` · `reset_required` · `x_*` | **MUST** if `state` is `not_ready`; otherwise **MUST NOT** | v0.4 adds `stopped` (detection stopped on purpose) and `reset_required` (stuck: clear the board and reset the scorer). |
| `cycle` | object | **MUST** |  |
| `cycle.id` | string | **MUST** | New for each cycle. |
| `cycle.rev` | integer ≥ 0 | **MUST** | +1 on every change to the cycle. Hosts apply only the highest. |
| `cycle.darts` | array of dart objects | **MUST** | Every dart of the cycle in landing order, including missed, fell-out and rejected ones. |
| `darts_in_board` | integer ≥ 0 | **MUST** | Darts physically in the board now. |
| `health` | object | SHOULD |  |
| `health.ok` | true/false | **MUST** |  |
| `health.warnings` | array of strings | MAY | Codes; standard: `camera_moved` (v0.4), `low_light`, `calibration_old`, `camera_lost`; vendor codes `x_<vendor>_<code>`. |
| `health.cameras` | array | MAY if profile `health` active; otherwise **MUST NOT** | v0.4: `[{id, connected, fps, calibration_error_px, calibrated_at}]`. |
| `health.cameras[].id` | string | **MUST** | Generic: `cam1`, `cam2`, ... |
| `health.cameras[].calibration_error_px` | number | MAY | v0.4: the fit error of its last calibration. |
| `health.cameras[].calibrated_at` | ISO-8601 time | MAY | v0.4. |
| `health.calibration_drift_mm` | number | MAY if profile `health` active; otherwise **MUST NOT** | How far the board seems to have moved since calibration. |
| `streams` | array | MAY if profile `evidence` with streams; otherwise **MUST NOT** | Section 9. |
| `x` | object | MAY | Vendor fields, only for extensions active on this connection. |

#### `dart`

A new dart, as it lands (or as `add_dart` adds it). `data` is a dart object. (Section 5.)

`data`: a dart object (18.4).

#### `dart_updated`

A dart changed: edited, rejected, fell out, removed. `data` is the whole dart object, `rev` higher. (Section 5.)

`data`: a dart object (18.4).

#### `unlocated`

Something changed that looks like a dart, but it has no location. No dart is added. Only with capability `unlocated_events`. (Section 5.)

| Field | Type | Present? | Notes |
|---|---|---|---|
| `id` | string | **MUST** | For `get_evidence`. |
| `cycle_id` | string | **MUST** |  |
| `ts` | ISO-8601 time | **MUST** |  |
| `evidence` | object | MAY if profile `evidence` active; otherwise **MUST NOT** |  |

#### `takeout_started`

A hand is pulling darts. Only scorers with `removal_detection`. Only with capability `removal_detection`. (Section 5.)

| Field | Type | Present? | Notes |
|---|---|---|---|
| `cycle_id` | string | **MUST** | The cycle being pulled. |

#### `takeout_completed`

Ends every cycle, whatever ended it. A new cycle starts with the next dart. (Section 5.)

| Field | Type | Present? | Notes |
|---|---|---|---|
| `cycle_id` | string | **MUST** | The cycle that ended. |
| `removed_count` | integer ≥ 0 | **MUST** |  |
| `darts_in_board` | integer ≥ 0 | **MUST** | Normally 0. |
| `trigger` | `detected` · `inferred` · `command` · `reset` | **MUST** | `detected`, `inferred`, `command` (the host's `takeout`), `reset` (v0.4: the scorer's own reset or clear button). |

#### `evidence`

Reply to `get_evidence`. (Section 9.)

| Field | Type | Present? | Notes |
|---|---|---|---|
| `dart_id` | string | MAY | One of `dart_id`, `unlocated_id`, `cycle_id`, as asked. |
| `unlocated_id` | string | MAY |  |
| `cycle_id` | string | **MUST** |  |
| `stills` | array | MAY | `[{camera_id, ts, mime, width, height, data_base64 \| url, mark_px}]`. |
| `board_view` | object | MAY | `{ts, mime, width, height, data_base64 \| url, extent_mm, mm_per_px, mark_px}`. |
| `items` | array | MAY | For a `cycle_id` request. |

#### `ack`

Reply to a command that has no reply of its own. (Section 5.)

| Field | Type | Present? | Notes |
|---|---|---|---|
| `ok` | true/false | **MUST** |  |
| `command` | string | **MUST** | The command's `type`. |
| `applied` | object | MAY | What changed, e.g. `{dart_id}`. |
| `resulting_state` | `ready` · `throwing` · `busy` · `takeout_in_progress` · `not_ready` | MAY |  |

#### `error`

Reply to a command that failed (or, with `in_reply_to: null`, a problem on its own). (Section 6.)

| Field | Type | Present? | Notes |
|---|---|---|---|
| `code` | `bad_command` · `invalid_args` · `unknown_command` · `unsupported_version` · `not_calibrated` · `board_busy` · `hardware_fault` · `camera_lost` · `simulate_disabled` · `internal` · `unknown_dart` · `unauthorized` · `not_supported` · `not_ready` · `x_*` | **MUST** | Section 6. |
| `message` | string | **MUST** | For people. |
| `fatal` | true/false | SHOULD | true: the connection will close. |
| `field` | string, or `null` | MAY | The field at fault. |
| `context` | object, or `null` | MAY |  |

#### `pong`

Reply to `ping`. (Section 5.)

| Field | Type | Present? | Notes |
|---|---|---|---|
| `echo` | string, or `null` | **MUST** if the `ping` carried a `nonce` | The ping's `nonce`. |
| `server_time` | ISO-8601 time | SHOULD | The scorer's clock (clock sync). |

#### `visit_total`

Totals-only devices, instead of darts. Only with capability `totals_only`. (Section 8.)

| Field | Type | Present? | Notes |
|---|---|---|---|
| `cycle_id` | string | **MUST** |  |
| `total` | integer 0-180 | **MUST** |  |
| `darts_used` | integer 1-3 | **MUST** |  |
| `checkout` | true/false | **MUST** |  |
| `darts_at_double` | integer 0-3 | MAY |  |

#### `button`

v0.5: a hardware button on the scorer was pressed. Only with profile `inputs` active. (Section 16.5.)

| Field | Type | Present? | Notes |
|---|---|---|---|
| `name` | `next` · `undo` · `menu` · `x_*` | **MUST** | Standard button name, or vendor name `x_<vendor>_<name>`. |
| `ts` | ISO-8601 time | SHOULD | When the button was pressed (not when sent). |

### 18.3 Host → scorer

| Command | Reply | Needs | When |
|---|---|---|---|
| `handshake` | `handshake_ack` or `error` | every scorer | The host's first message, after `hello`. |
| `get_status` | `status` or `error` | every scorer | Any time. |
| `ping` | `pong` or `error` | every scorer | Any time. |
| `edit_dart` | `ack` or `error` | capability `edit_dart` | Correct a dart (current or previous cycle). |
| `reject_dart` | `ack` or `error` | capability `reject_dart` | Not a real dart (a phantom). |
| `add_dart` | `ack` or `error` | capability `add_dart` | A dart the scorer didn't see. |
| `takeout` | `ack` or `error` | capability `takeout` | "The board is empty now": end the cycle. |
| `set_hints` | `ack` or `error` | every scorer | Detection hints, never rules. |
| `get_evidence` | `evidence` or `error` | profile `evidence` | Images of a dart, an unlocated change or a cycle. |
| `simulate_throw` | `ack` or `error` | capability `simulate` | Test scorers only: a simulated dart, reported as an ordinary `dart`. Its data is the scorer's own. |
| `simulate_remove` | `ack` or `error` | capability `simulate` | Test scorers only: simulated pulling of darts, reported as a takeout. Its data is the scorer's own. |
| `highlight` | `ack` or `error` | profile `outputs` | v0.5: light up target segments or rings on boards with segment LEDs (`targets: []` clears highlights). |
| `play_effect` | `ack` or `error` | profile `outputs` | v0.5: play a generic light or sound effect on the scorer. |
| `set_light` | `ack` or `error` | profile `outputs` | v0.5: control an integrated board or ring light. |
| `restart` | `ack` or `error` | profile `control` | v0.5: ask the scorer to restart its hardware link. |

A scorer without the capability answers `error` `not_supported`; a command it doesn't know, `error` `unknown_command`.

#### `handshake`

| Field | Type | Present? | Notes |
|---|---|---|---|
| `role` | `host` | **MUST** |  |
| `client_version` | string | **MUST** |  |
| `accept_protocol_versions` | array of integers | **MUST** |  |
| `use_profiles` | array of strings | MAY | Profiles it wants on. |
| `use_extensions` | array of strings | MAY | Vendor namespaces it wants on. |

#### `ping`

| Field | Type | Present? | Notes |
|---|---|---|---|
| `nonce` | string | MAY |  |

#### `edit_dart`

| Field | Type | Present? | Notes |
|---|---|---|---|
| `dart_id` | string | **MUST** |  |
| `set` | object | **MUST** | Exactly one of `{position}`, `{score: {segment, ring}}`, `{missed: true, segment?}`. |

#### `reject_dart`

| Field | Type | Present? | Notes |
|---|---|---|---|
| `dart_id` | string | **MUST** |  |

#### `add_dart`

| Field | Type | Present? | Notes |
|---|---|---|---|
| `score` | object | MAY | Exactly one of `score: {segment, ring}`, `position`, `missed: true` (+ `segment?`). |
| `position` | object | MAY |  |
| `missed` | true/false | MAY |  |
| `segment` | integer 0-20 | MAY | With `missed`. |

#### `set_hints`

| Field | Type | Present? | Notes |
|---|---|---|---|
| `expect_darts` | integer, or `null` | MAY |  |

#### `get_evidence`

| Field | Type | Present? | Notes |
|---|---|---|---|
| `dart_id` | string | MAY | One of the three. |
| `unlocated_id` | string | MAY |  |
| `cycle_id` | string | MAY |  |
| `max_width` | integer ≥ 1 | MAY |  |

#### `highlight`

| Field | Type | Present? | Notes |
|---|---|---|---|
| `targets` | array of objects | **MUST** | Segments to highlight; empty array `[]` clears all highlights. |
| `targets[].segment` | integer 0-25 | **MUST** | 1-20, 25 for bull, 0 for no wedge. |
| `targets[].ring` | `inner_single` · `outer_single` · `single` · `triple` · `double` · `outer_bull` · `inner_bull` · `miss` · `all` | MAY | Ring to highlight, or `all`. |
| `targets[].color` | `#RRGGBB` | MAY | Per-target `#RRGGBB` colour, overriding `data.color`. |
| `color` | `#RRGGBB` | MAY | Default `#RRGGBB` colour for targets that omit `color`. |

#### `play_effect`

| Field | Type | Present? | Notes |
|---|---|---|---|
| `name` | `celebrate` · `warn` · `attention` · `idle` | **MUST** | Generic effect name, not a game event. |
| `duration_ms` | integer ≥ 0 | MAY | Optional duration in milliseconds. |

#### `set_light`

| Field | Type | Present? | Notes |
|---|---|---|---|
| `light` | string | **MUST** | Light name, e.g. `board` or `ring`. |
| `on` | true/false | **MUST** | Turn the light on or off. |
| `brightness` | number 0-1 | MAY | 0..1. |
| `color` | `#RRGGBB` | MAY | `#RRGGBB` colour. |

### 18.4 The dart object

| Field | Type | Present? | Notes |
|---|---|---|---|
| `id` | string | **MUST** | Stable through every edit. Commands name darts by `id`. |
| `cycle_id` | string | **MUST** | The cycle it landed in. |
| `n` | integer ≥ 1 | **MUST** | Landing order in the cycle, from 1. |
| `rev` | integer ≥ 0 | **MUST** | +1 on every change to this dart. |
| `ts` | ISO-8601 time | **MUST** | When it landed (not when sent). |
| `state` | `in_board` · `missed` · `fell_out` · `rejected` · `removed` | **MUST** | Section 4.2. |
| `score` | score object | **MUST** | As it landed (or as corrected). Table "score" below. |
| `position` | `{x_mm, y_mm}`, or `null` | **MUST** if capability `positions` | `{x_mm, y_mm}` in board mm (bull origin, y up). `null` only when there is no landing point (a bounce-out, an entered score). |
| `polar` | `{r_mm, theta_deg}`, or `null` | MAY if capability `positions`; otherwise **MUST NOT** | `{r_mm, theta_deg}`; the same point. |
| `confidence` | number 0-1 | **MUST** if capability `confidence` | The scorer's own estimate, 0..1. |
| `agreement` | `unanimous` · `majority` · `single_view` · `none` | **MUST** if capability `agreement` | v0.4. Multi-view scorers: did the views agree? `unanimous`, `majority`, `single_view`, `none`. |
| `miss_kind` | `outside` · `bounce_out` · `unknown` | MAY if `score.ring` is `miss`; otherwise **MUST NOT** | v0.4. A missed dart: `outside` (hit outside the doubles; may keep its position and wedge), `bounce_out` (never stayed in: **no position**), `unknown`. |
| `placed` | true/false | MAY if capability `placement_detection`; otherwise **MUST NOT** | v0.4. true: pushed in by hand, not thrown (the scorer saw a hand put it there). |
| `source` | `auto` · `entered` · `corrected` | **MUST** | `auto` (detected), `entered` (`add_dart`), `corrected` (`edit_dart`, or corrected in the scorer's own app). |
| `corrected_from` | score object | **MUST** if `source` is `corrected`; otherwise **MUST NOT** | The score before the last correction. |
| `evidence` | object | MAY if profile `evidence` active; otherwise **MUST NOT** | What `get_evidence` can return for it (section 9). |
| `analytics` | object | MAY if profile `analytics` active; otherwise **MUST NOT** | Section 16.2. |
| `views` | array | MAY if profile `views` active; otherwise **MUST NOT** | v0.4, section 16.9: each camera's own call. |
| `x` | object | MAY | Vendor fields, only for extensions active on this connection. |

#### `score`

| Field | Type | Present? | Notes |
|---|---|---|---|
| `segment` | integer 0-25 | **MUST** | 1-20, **25 for either bull**, 0 for a miss with no wedge. |
| `ring` | `inner_single` · `outer_single` · `single` · `triple` · `double` · `outer_bull` · `inner_bull` · `miss` | **MUST** | `single` only for scorers that can't tell the two singles apart. |
| `multiplier` | integer 0-3 | **MUST** | Outer bull 1, inner bull 2, miss 0. |
| `total` | integer 0-60 | **MUST** | `segment` × `multiplier`. |
| `label` | string | **MUST** | `S5`, `D16`, `T20`, `25`, `BULL`, `M5` (a miss beside the 5), `MISS`. |

### 18.5 Behaviour

"Kit": how the test kit checks it: every session (auto), a scripted step (step), real darts (`--throw`), or
not from outside (declare it).

| Rule | Level | What | Section | Kit |
|---|---|---|---|---|
| B1 | MUST | The scorer speaks first: `hello` is its first message on every connection (within 5 s). | 2 | auto |
| B2 | MUST | Every message carries the envelope; `v` is 2; `id`s are unique. | 3 | auto |
| B3 | SHOULD | `seq` goes up by exactly 1 per message on each connection, so a host can tell a message was lost. (v0.3 said per sender; v0.4 makes it per connection.) | 3 | auto |
| B4 | MUST | Every command gets exactly one reply, with `in_reply_to` set to the command's `id` (within 2 s): its own reply type, `ack`, or `error`. Events carry `in_reply_to: null`. | 6 | auto |
| B5 | MUST | An unknown command gets `error` `unknown_command`, and the connection stays open. | 3 | step |
| B6 | MUST | A command the scorer doesn't support (its capability false) gets `error` `not_supported`. | 6 | step |
| B7 | SHOULD | No dart or takeout events before the handshake is accepted (a `status` snapshot is fine); a `status` right after `handshake_ack`. | 5 | auto |
| B8 | MUST | No messages or fields for profiles or extensions that aren't active on this connection. | 15.2 | auto |
| B9 | MUST | A dart's score is consistent: ring, multiplier, total and label agree (bulls are segment 25; the inner bull 25 × 2). | 7 | auto |
| B10 | SHOULD | A dart's position scores the same as its score on the board declared in `hello` (corrected and entered darts excepted). | 7 | auto |
| B11 | MUST | `cycle.rev` never goes down within a cycle; `status.cycle.darts` holds every dart reported in that cycle, in landing order (`n` = 1, 2, 3...). | 5 | auto |
| B12 | MUST | `dart_updated` names a known dart, keeps its `id` and `cycle_id`, and has a higher `rev`. | 5 | auto |
| B13 | MUST | `takeout_completed` names the current cycle; the next `status` shows a new, empty cycle. | 5 | auto |
| B14 | MUST | `add_dart` adds a dart to the current cycle with `source: entered`. | 6 | step |
| B15 | MUST | `edit_dart` keeps the dart's `id`, sets `source: corrected` and `corrected_from`, and raises `rev`; `reject_dart` sets `state: rejected` and the dart stays in the cycle. | 6 | step |
| B16 | MUST | Darts of the previous cycle can still be edited and rejected; other ids get `error` `unknown_dart`. | 6 | step |
| B17 | MUST | `takeout` ends the cycle with `takeout_completed` `trigger: command`. | 6 | step |
| B18 | MUST | After a reconnect, a fresh `hello`; `get_status` shows the same cycle and darts as before. | 12 | step |
| B19 | MUST | A bounce-out has no position (`position: null`). v0.4. | 7 | auto |
| B20 | MUST | Every dart that lands is reported, however many: no turn size, no dropped 4th dart. | 4.1 | `--throw` |
| B21 | MUST | With `removal_detection`: pulling the darts gives `takeout_started` (optional) then `takeout_completed` `trigger: detected`. | 4.1 | `--throw` |
| B22 | SHOULD | Corrections made in the scorer's own app arrive as `dart_updated` (`source: corrected`) and set `capabilities.app_corrections`. v0.4. | 5 | declare |
| B23 | SHOULD | With the `health` profile: a camera or board that moved since calibration raises the `camera_moved` warning before play goes on. v0.4. | 10 | declare |
| B24 | SHOULD | A scorer that can't score (stopped, stuck, calibrating) says so with `not_ready` and a reason rather than staying silent. v0.4. | 11 | declare |

A host (the kit's host mode checks these, and every command against its table in 18.3):

| Rule | Level | What | Section |
|---|---|---|---|
| HR1 | MUST | The host's first message is `handshake`. | 6 |
| HR2 | MUST | A host sends only host commands (section 18.3) or vendor messages (`x_<name>_...`). | 6 |
| HR3 | MUST | Commands carry `in_reply_to: null`. | 6 |

### 18.6 Compatibility levels

Each level includes the ones below it. Every level: no MUST rule failing in the test kit
(section 13).

| Level | Name | What it means | Needs |
|---|---|---|---|
| 1 | AnyDart Compatible | Scores games with any app that supports AnyDart: the whole core, with corrections. | capabilities `edit_dart`, `reject_dart`, `add_dart`, `takeout`; a session with real darts |
| 2 | AnyDart Online | Ready for online play: dart positions (camera scorers) and camera health on top of Compatible. It plays online through an app that uses the Match API; direct dial-in to a hub comes later. | capabilities `edit_dart`, `reject_dart`, `add_dart`, `takeout`; camera scorers also `positions`; profiles `health`; a session with real darts |
| 3 | AnyDart Tournament | Ready for refereed and prize play: evidence for every dart (stills or a board view) on top of Online. (Signed darts join this level when the `integrity` profile is final.) | capabilities `edit_dart`, `reject_dart`, `add_dart`, `takeout`; camera scorers also `positions`; profiles `health`, `evidence`; a session with real darts |

Levels need only two things: every dart is reported and can be corrected, and a match can always carry on. Anything
with a reasonable workaround is a **listed quality** instead: the kit reports it, but no level requires it. The kit
does not measure how accurate a scorer is.

| Listed quality | Workaround when missing |
|---|---|
| Sees the board cleared by itself (takeout) (camera scorers) | Next player in the app, or the scorer's own Reset |
| Reports darts that missed the board (camera scorers) | Next player counts the darts not thrown as misses; a player can add a miss |
| Gives a confidence value with each dart (camera scorers) | Referees look at the evidence instead |
| Connects to the hub by itself (remote binding) | An app on the same computer or network that uses the Match API |

<!-- END GENERATED -->
