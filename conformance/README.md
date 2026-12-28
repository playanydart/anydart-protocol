# AnyDart test kit

Checks a scorer (camera rig, electronic board, app) or a host (game app, platform) against the AnyDart Protocol
([`../spec/scorer-protocol-v0.md`](../spec/scorer-protocol-v0.md), requirements in section 18) and writes a report that
a maker sends in to be listed on https://anydart.com/compatible.
The kit is Apache-2.0 (the spec text it checks is CC-BY-4.0). Node 20 or later; `npm install` here once.

## Try it first

    node anydart-conform.mjs demo-scorer                          # a reference scorer on port 8777
    node anydart-conform.mjs scorer ws://localhost:8777/anydart   # in a second terminal: a passing run

The run ends with "All checks without darts passed". It names no level yet: a level needs a session with real darts too
(`--throw`, below), and what only that session can show is listed as "not checked".

The demo scorer is the kit's own scorer; it passes every core step, and throws no darts by itself. [`examples/`](examples/) holds a passing
session log of it (`demo-scorer.anydart.jsonl`, the session log format of spec section 17) and the report the kit
wrote for it. `node anydart-conform.mjs --help` lists every mode.

## Test a scorer

    node anydart-conform.mjs scorer ws://<device>:8777/anydart --out report.json --log session.anydart.jsonl

The kit plays the host. It needs no darts for the core:

| Step | Checks (rule) |
|---|---|
| `hello` first, `handshake`, `get_status`, `ping` with a nonce | B1, B4, B7, fields |
| An unknown command; commands whose capability is false | B5, B6 |
| `add_dart` T20, a miss beside the 5, and a position (T20 at 103 mm) | B14, B9, B10 |
| `edit_dart` T20 → S19, `reject_dart`, an unknown id | B15, B16 |
| `takeout`, then a correction to the previous cycle's dart | B17, B13, B16 |
| Disconnect and reconnect: the same cycle | B18 |
| `get_evidence` (if the `evidence` profile is on) | Level 3 |

Every message is also checked against its table in section 18 (required, optional, conditional and forbidden
fields) and the session rules (replies within 2 s, `seq`, cycle revisions, `dart_updated` revisions, takeouts).

**Real darts** (`--throw`): the kit then talks you through 4 darts left in the board (all 4 must be reported), pulling
them (with `removal_detection`: seen as a takeout), and a dart that misses the board. A level needs this session.

**The remote binding** (`--listen 9780`): the kit waits for the scorer to dial out to `ws://<this computer>:9780/anydart`,
as it will to a hub that accepts dial-in (on the internet the scorer MUST use `wss://` and `hello.auth`). It is a
listed quality, not a level requirement. No hub accepts dial-in yet: today a scorer plays online through an app
that uses the Match API (the SDK in [`../sdk/js/`](../sdk/js/README.md)).

The report also lists the **listed qualities** (takeout and miss detection, confidence, dialling out): what the
scorer has, and the workaround players use for the rest. No level requires them.

The report says which rules failed (with the messages that broke them), which weren't checked and why, and the level
reached, with what's missing for the next one. `--out` writes it as JSON with the SHA-256 of the session log (`--log`).
Exit code 0 when no MUST rule failed.

## Check a recorded session

    node anydart-conform.mjs log session.anydart.jsonl

The session log format (spec section 17): one protocol message per line, both directions, `hello` first. It's how we
re-check a vendor's report, and how a bug report reproduces a dispute.

## Test a host

    node anydart-conform.mjs host --port 8777

The kit is a scorer at `ws://<this computer>:8777/anydart` and throws the darts; point the host at it. This is also the
quickest way to see darts in an app that you are writing. It checks the host's `handshake` and
every command it sends, then plays a scenario and asks what the host showed: a 180; a visit corrected at the scorer
(S20 + T19 → S19 must give 39, not 77: the host has to replay the visit); a bounce-out (a dart scoring 0, **not** a
bull); a phantom the scorer rejects; a 4th dart; a scorer that gets stuck (`not_ready: reset_required`). `--auto` plays
it without asking (checks the protocol side only).

## Test a Match API client

    node anydart-conform.mjs match-client [--port 8780] [--host 127.0.0.1] [--token <tok>] [--mode auto|manual|both] [--auto] [--oauth] [--headless] [--test-stall] [--fatal revoked|426|401|unknown] [--out report.json] [--log session.match.jsonl]

**This hub makes errors on purpose.** A 409 on the first close of a visit (Next) and a 429 on visit 3 are part of the test,
not a fault of your app: it has to wait and try again. No option turns them off yet.

Starts a local Match API v0.2 conformance server on `http://127.0.0.1:8780` with CORS enabled, a printed Bearer token,
and core auto-approving Device Flow pairing. Point your Match App at the printed URL, accept challenge `TEST01` to play
a 6-phase 501 match (injecting `503`/`502`/`504`/drop scoring faults, `409` and `429` visit-close probes, stream restart
with `?since=`, a durable `seq` gap, a `match_full { reset: true }` reconnect, opponent send-back and amend events, and
auto-seat `waiting_clear` / stray / manual-recovery steps), then open `TEST02` (or `TEST03`–`TEST05` via `--fatal`) for
the fatal-end probe.

- `--host` / `--token` / `--mode` configure the listen interface, a fixed Bearer token, and the declared client mode.
- `--oauth` turns on strict OAuth 2.0 checks (`O1` PKCE `S256` and `O2` Device Flow `interval`/`slow_down`/terminal errors).
- `--headless` skips the interactive switch-to-manual UI step (`M19` step 3) for headless clients.
- `--test-stall` advertises a 2 s dead-stream limit (`keepalive_seconds: 1`, `stream_dead_seconds: 2`) and stalls
  keep-alives after Phase 3a to verify `?since=` stall recovery.
- `--out` writes the scrubbed JSON report (`pass`, `incomplete`, or `fail`) with `log_sha256`; `--log` writes the
  redacted NDJSON session log (tokens and OAuth secrets are scrubbed before serialization).
- Exit code `0` on `pass`, `1` on `fail` or `incomplete`, `2` for bad arguments.

### Check a Match API client log offline

    node anydart-conform.mjs match-log session.match.jsonl [--out report.json]

Re-checks a redacted Match API session log offline (verdict `log_ok` exits `0`; `incomplete` or `fail` exits `1`).
Logs alone cannot prove live fault injection; run `match-client` live for a full `pass`.

### Reference Match App (`demo-match-client`)

Try the Match API conformance kit end to end in two terminals before wiring your own Match App (`--mode` accepts `auto`, `manual`, or `quick-total`):

    # Terminal 1: start the mock hub in automated mode
    node anydart-conform.mjs match-client --auto

    # Terminal 2: run the reference Match App using the printed token
    node anydart-conform.mjs demo-match-client --url http://127.0.0.1:8780 --token <printed> --mode manual

## For implementers in other languages

- [`../spec/schema/anydart-scorer-v2.schema.json`](../spec/schema/anydart-scorer-v2.schema.json): JSON Schema 2020-12
  for every message (Ajv, `jsonschema`, NJsonSchema, ...). Conditions on the message itself (a corrected dart needs
  `corrected_from`, `not_ready` needs a reason) are in the schema; conditions on capabilities and profiles are in the
  descriptions, and the kit checks them.
- The kit is the reference: if the kit and the spec disagree, it's a bug in one of them; tell us.

## Files

| File | What |
|---|---|
| `lib/rules.mjs` | **The requirements as data**: every message and field, the behaviour rules, the levels. |
| `lib/check.mjs` | Checks messages and sessions against them. |
| `anydart-conform.mjs` | The command line: `scorer`, `log`, `host`, `demo-scorer`, `match-client`, `match-log`, and `demo-match-client` modes. |
| `gen.mjs` | Writes spec section 18 and the JSON Schema from `lib/rules.mjs` (`--check`: are they current?). |
| `lib/match-api/` | The Match API as data: every call, event, object, error and client rule of `../spec/match-protocol-v0.md`. |
| `lib/match-client/` | Match API client schema validator, stateful live/offline checker, local mock hub, `--oauth` checks, and 6-phase scenario driver. |
| `gen-match.mjs` | Writes the Match API's JSON Schema, OpenAPI document, generated spec tables and the SDK's types from `lib/match-api/` (`--check`: are they current?). |
| `test/` | The kit's own tests (`npm test`). |
| `examples/` | A passing session log of the demo scorer and its report. |

Tests: `npm test` here runs all conformance test suites under [`test/`](test/) (including [`test/kit.test.mjs`](test/kit.test.mjs), the Match API checker, mock hub, OAuth, and scenario suites): the Scorer and Match API rules agree with the specs and schemas, the kit passes both its demo scorer and `demo-match-client` (auto, manual, quick-total, `--test-stall`, live and offline logs), the command line runs through a symlink and from a folder with a space, it catches broken messages, OAuth faults, and Match API MUST-rule violations, and its host mode drives a host.
