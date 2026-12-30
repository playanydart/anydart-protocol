# The AnyDart Protocol

An open standard for darts, so that a scorer (a camera system, an electronic board, a phone app), a game app and a
hub (a server that runs online matches) can work together, whoever made them. Here are the specifications, their JSON
Schemas and OpenAPI document, the test kit, a JavaScript SDK and two starters for scorer builders.

**Status: v0, a draft.** The Scorer Protocol only gets additions within wire version 2. The Match API may still change until
the first hub is open to the public; from then on `/api/v0` only gets additions. A breaking change gets a new wire version or
a new address (`/api/v1`).

| Part | Where it stands |
|---|---|
| **AnyDart Scorer Protocol** v0.5 | A draft, ready to use. The test kit checks scorers and apps |
| **AnyDart Match API** v0.2 | A draft, ready to build on. The test kit checks apps, against its own stand-in hub. X01 and Cricket matches are specified. The kit plays X01; Cricket is not in it yet |
| Hubs | None is open to the public yet, and there is no test for hubs yet |
| **Hub API** v0.2 | A draft for comment. Nobody runs it yet, there is no test for it, and anything in it may change. Section 13 holds our questions to makers |

No product has been reviewed for the Compatible listing yet.

## The three parts

| Part | Between | Spec | Machine-readable |
|---|---|---|---|
| **AnyDart Scorer Protocol** | A scorer and a host (a game app or platform), over WebSocket | [`spec/scorer-protocol-v0.md`](spec/scorer-protocol-v0.md) | [`spec/schema/anydart-scorer-v2.schema.json`](spec/schema/anydart-scorer-v2.schema.json) |
| **AnyDart Match API** | A **Match App** and an online hub, over HTTPS with NDJSON streams | [`spec/match-protocol-v0.md`](spec/match-protocol-v0.md) | [`spec/schema/anydart-match-v0.schema.json`](spec/schema/anydart-match-v0.schema.json), [`spec/openapi/anydart-match-v0.json`](spec/openapi/anydart-match-v0.json) |
| **Hub API** | Two services: the one that has the player's account, and the hub that runs the match | [`spec/hub-api-v0.md`](spec/hub-api-v0.md) | None yet |

The scorer reports physical facts (a dart landed at this point, the darts were pulled); the host applies every
rule. A scorer needs no idea of turns, players or games. Section 18 of the scorer spec lists every message and
field with what is required, and the test kit checks exactly those rules.

## Which part do I need?

- **You make a scorer** (a camera system, an electronic board, a phone that sees the darts, a separate device for entry by
  hand): implement the **AnyDart Scorer Protocol** on
  its local binding (`ws://<device>:8777/anydart`) and test it with the kit. Any app
  that speaks the protocol can then use your scorer. Start from [`sdk/scorer-js/`](sdk/scorer-js/README.md) or
  [`sdk/scorer-python/`](sdk/scorer-python/README.md).
- **You make a game app or a platform** that reads a scorer: implement the host side of the **AnyDart Scorer Protocol**. Start
  with the kit's host mode: it throws the darts, so you need no hardware, and it checks what your app sends.
- **Your players type their scores?** Then you do not need the Scorer Protocol: an app with its own keypad is an app, not a
  scorer. The **AnyDart Match API** takes typed scores, dart by dart or, in X01, as the total of a visit. No hub is open yet,
  so today you can build and test it, and your players get nothing from it until a hub opens.
- **You want your players online**: your app plays on a hub through the **AnyDart Match API** (and the SDK here). It
  claims a seat for the player with `input: "auto"` and forwards the scorer's darts (match spec section 11). You choose
  the hub: the SDK takes its address. Each player needs an account on that hub and signs in on its own page. No hub
  accepts a scorer's own connection yet.
- **You run a hub, or want to**: serve the **AnyDart Match API**. Anyone may. The kit has a small mock hub to read
  (`conformance/lib/match-client/mock-hub.mjs`), but no test for hubs yet.
- **Your players have accounts with you**, and you want them to play people from other services: read the draft of the
  **Hub API** and tell us what does not fit. You would not have to run matches yourself. Section 1.3 shows three ways to connect
  an app; two of them need no server.

## What is here

| Path | What |
|---|---|
| [`spec/`](spec/) | The three specs, the vendor namespace registry ([`spec/vendors.md`](spec/vendors.md)), the JSON Schemas and the OpenAPI document |
| [`conformance/`](conformance/README.md) | The test kit: checks a scorer or a host against the scorer spec and writes a report; also the Match API as data and the generators of the schemas and tables |
| [`sdk/js/`](sdk/js/README.md) | The JavaScript client of the Match API: every call, streams with reconnect and resume, and `matchReducer` |
| [`sdk/scorer-js/`](sdk/scorer-js/README.md) | A starter for scorer builders: the scorer side of the protocol in JavaScript, with an example |
| [`sdk/scorer-python/`](sdk/scorer-python/README.md) | A very small scorer in Python, in one file |
| [`GOVERNANCE.md`](GOVERNANCE.md) | Who runs AnyDart, what it promises, and how changes are decided |

## Run the test kit

Node 20 or later.

    cd conformance
    npm ci
    node anydart-conform.mjs demo-scorer                          # try it: a reference scorer on port 8777
    node anydart-conform.mjs scorer ws://localhost:8777/anydart   # in a second terminal: "All checks without darts passed"
    node anydart-conform.mjs scorer ws://<device>:8777/anydart --out report.json --log session.anydart.jsonl

The kit plays the host and drives the scorer through the core with no darts thrown. Such a run names no level yet: add
`--throw` for the guided session with real darts. `node anydart-conform.mjs host --port 8777` turns it around: the kit is a
scorer, throws the darts and checks your host. `node anydart-conform.mjs log session.anydart.jsonl` checks a recorded
session. Details: [`conformance/README.md`](conformance/README.md). `npm test` runs the kit's own tests.

## Use the SDK

The SDK is plain ES modules with no dependencies (Node 24 or a current browser). It is not on npm yet: copy
`sdk/js/` into your project and import it from there.

Read `GET /api/v0` first: its `capabilities` say what the hub serves (a feature not yet enabled on a given hub is
`false`), and [`CHANGELOG.md`](CHANGELOG.md) tracks spec and kit releases. A Match App signs in with OAuth (match spec
section 4); a personal token can be used for your own scripts and testing.

```js
import { createClient } from './sdk/js/index.js';

const client = createClient({ baseUrl: 'https://hub.example', client: 'my-board/1', token: process.env.ANYDART_TOKEN });
const { match } = await client.challengeAccept({ code: 'ABCD2345', body: { board_format: 'steel' } });
client.watchMatch(match.id, { onView: (view) => console.log(view.match.status, view.match.score) });
```

`https://hub.example` stands for the hub you choose.

More: [`sdk/js/README.md`](sdk/js/README.md).

## Questions, issues, changes

Open an issue for a question, a gap in the spec, a bug in the kit or the SDK, or a proposal:
https://github.com/playanydart/anydart-protocol/issues. Pull requests are welcome ([`CONTRIBUTING.md`](CONTRIBUTING.md)). Makers register
the name of their own additions with an issue too ([`spec/vendors.md`](spec/vendors.md)).

Issues are public. For anything confidential, and to get a product listed, write to hello@anydart.com. Security reports:
[`SECURITY.md`](SECURITY.md). How we treat each other: [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md).

## Licences

- The specification text (`spec/*.md`) and the documentation: [CC-BY-4.0](LICENSES/CC-BY-4.0.txt), attribution
  "AnyDart LLC".
- The JSON Schemas, the OpenAPI document, the test kit, the SDK and the starters: [Apache-2.0](LICENSES/Apache-2.0.txt).

The licences cover the text and the files. They do not cover the name AnyDart or its logo. For those there is a rule:

> You may truthfully say that your product implements the AnyDart Scorer Protocol v0.5. "AnyDart Compatible" is only for
> listed products and versions. Please ask before you use the logo.

The listed products are on https://anydart.com/compatible.

Every file's licence is recorded in [`REUSE.toml`](REUSE.toml) ([REUSE](https://reuse.software/) format).
