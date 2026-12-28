# AnyDart Match API v0.2

## 1. Status, names, licence

**Status:** v0.2, a draft that is ready to build on. `GET /api/v0` reports `"version": "0.2"`.

**Names.** The **AnyDart Protocol** is a family of two parts. The scorer part, "AnyDart Protocol: scorer"
(its JSON Schema has the `$id` `https://anydart.com/protocol/schema/anydart-scorer-v2.schema.json`), is spoken
between a scorer (a camera system, an electronic board) and an app. The **Match API** (this document) is spoken
between any client and a **hub**, the server that runs online matches. This document reuses the scorer
protocol's dart object and its score object.

**The name in the code.** The word `anydart` in the code is a technical name. If the standard is ever renamed,
products that use it go on working.

**Licence.** This text is published under CC-BY-4.0. The machine-readable files beside it are Apache-2.0:

| File | Content |
|---|---|
| [`schema/anydart-match-v0.schema.json`](schema/anydart-match-v0.schema.json) | JSON Schema 2020-12 of every object, request, response and event |
| [`openapi/anydart-match-v0.json`](openapi/anydart-match-v0.json) | OpenAPI 3.1 description of the public calls |

The tables marked "generated" below, the JSON Schema and the OpenAPI document are all produced from one
definition of the API as data. Where a table and the prose disagree, the table and the schema win. The schemas' `$id` URLs
(`https://anydart.com/protocol/schema/...`) serve the same files.

**Words.** MUST, SHOULD and MAY are used as in RFC 2119. A "client" is any program that calls the API; a
"player" is a person with an account; a "seat" is one side of a match.

## 2. Principles

1. **The hub is the authority.** It holds the match log, applies the rules of the game and decides every
   result. Clients display that state their own way.
2. **Clients report what happened at their board**: darts (a scorer or per-dart entry) or a visit total (X01
   quick entry). No call accepts a remaining score, a leg result or a match result from a client.
3. **Everything is resumable.** A match stream starts with the full current state or resumes after a known
   sequence number. A client that missed something replays; it never patches its state from memory across a
   gap.
4. **One API for every client.** The hub's own web app, game apps and third-party clients use the same calls and
   streams. The exception is the sign-in and account pages of section 4. Leagues, tournaments and friends are not part
   of this version.
5. **English only.** `message` texts are a display fallback; clients switch on `code`, `reason` and `type`.

## 3. Transport

**Base path.** Every call and stream is under `/api/v0` on the hub's origin, for example
`https://hub.example/api/v0`. TLS is required. A path in this document written without a leading slash
(`match/{id}/stream`) is under `/api/v0`; a path with a leading slash is at the root of the origin.

**Root paths a client uses:**

| Path | What it is |
|---|---|
| `/.well-known/oauth-authorization-server` | OAuth 2.0 server metadata (RFC 8414) |
| `/oauth/authorize`, `/oauth/token`, `/oauth/device`, `/oauth/revoke` | The OAuth 2.0 server (section 4) |
| `/version` | Build and environment of the running hub |
| `/source` | The source code of the running hub, as a tarball (no sign-in) |
| `/healthz` | Liveness: answers while the process runs |

Every other root path belongs to the hub's own web app and is not part of the Match API.

A hub does not have to be open source. `/source`, and the members `commit`, `source_url` and `licence` of `/version` and
`GET /api/v0`, still assume that it is. They will become optional.

**JSON.** Request and response bodies are UTF-8 JSON with `Content-Type: application/json`. A request body with
another content type is `400 bad_request`. The OAuth endpoints follow their RFCs and also accept
`application/x-www-form-urlencoded`.

**Names and nulls.** Member names are `snake_case`. On input an absent optional member and `null` mean the same;
on output a known member with no value is `null`, and members that do not apply are left out.

**Times** are RFC 3339 UTC strings with milliseconds and `Z`: `2026-11-20T10:11:12.345Z`. Durations are
integers whose unit is in the name: `expires_in` (seconds, as in OAuth), `*_seconds`, `*_ms`, `*_hours`.

**Ids** are opaque strings of the form `<prefix>_<26 characters>`: `u_01kafq7c2h8v5xj3m9w4t6ada0` is a user,
`m_01kag2x4h7n9q3s5v8y0b2d4f6` a match, `ch_01kag2w1c3e5g7j9m2p4r6t8v0` a challenge. Clients MUST NOT parse
them. A malformed id, or one with the wrong prefix, is `404 not_found`. Besides its id a match has an
8-character code (`7K2M9QXD`) and a challenge a 6-character code (`H4T9KP`); `match/{id}` accepts either the
match id or its code, and codes are read without regard to case.

**Seats** are `p1`, `p2`, ... (`p1` is the challenger) and are fixed for the match. A per-seat value in a
response is a JSON object keyed by seat id: `{ "p1": "auto", "p2": "manual" }`.

**Validation.** Every request body, path parameter and query is checked against the JSON Schema. Nothing is
coerced, no default is filled in and nothing is stripped. A body with a member the schema does not know is
`422 invalid`, with three exceptions that the hub checks itself, member by member: the rules object
(`422 rules_invalid`), the quick-total entry and the dart object (section 10).

**Body size.** A match call's body is at most `limits.match_body_bytes` (default 16384) bytes; one dart is at
most `limits.dart_bytes` (default 2048) bytes after the hub drops the members it does not keep. An upload of
local games (`POST local-games`, `stats:write`) takes at most 256 KiB; every other call takes at most 64 KiB. A
larger body is `413 too_large`.

**Paging.** Lists that can grow are paged with `?limit=` (default 20, at most 100) and `?before=<cursor>`. The
answer is `{ "items": [...], "next": <cursor or null> }`; pass `next` as `before` to get the following page.

**Success statuses.** Every successful call answers `200` with a JSON body, except the streams and
`GET match/{id}/log` (NDJSON, section 5) and `/source` (a tarball). `202` is used only for a visit call whose darts
were stored as strays (`{ "stray": true }`), for an amend that became a request (`{ "amend_id", "lapses_at" }`)
and for a send back (`{ "send_back_id", "lapses_at" }`). No call answers `204`.

**Headers a client sends:** `Authorization: Bearer <token>` (section 4), `Content-Type: application/json` on
bodies, `Idempotency-Key` on every call that is not a GET (section 7), `AnyDart-Client` and `User-Agent`
(section 8).

**Cross-origin use.** The API and the OAuth token, device and revoke endpoints answer
`Access-Control-Allow-Origin: *` and allow the request headers `Authorization`, `Content-Type`,
`Idempotency-Key` and `AnyDart-Client`. They never allow credentials (cookies), and the request `Origin` is never
reflected: a page on another origin uses the API with a Bearer token only. Every response carries
`Cache-Control: no-store`.

## 4. Signing in as a third-party client

A hub has its own sign-in pages (for example email codes or passkeys) and its own account settings. They are
first-party pages for people, **not part of the Match API**; a client never calls them. A third-party client
gets a **Bearer token** in one of three ways, and sends it in the `Authorization` header on every call.

**Credentials travel only in the `Authorization` header.** A client MUST NOT put a token in a URL, a query string
or a body; `access_token=` in a query is ignored and a member `access_token` in a body is `422 invalid`. A request
with an `Authorization` header is authenticated by that header alone; an invalid, expired or revoked token is
`401 unauthorized` (with `WWW-Authenticate: Bearer`).

**1. Authorization code with PKCE (unregistered public clients).** Any web, desktop or mobile app can use it
without registering. The client sends the user to `/oauth/authorize` with `response_type=code`, a `client_id`
of its choice (1 to 200 printable characters; it is shown to the user as an unverified label), `redirect_uri`,
`code_challenge` with `code_challenge_method=S256` (`plain` is refused), `scope` and `state` (required, echoed).

- The redirect URI MUST be `https`, or `http` on `127.0.0.1`, `[::1]` or `localhost` (any port), or a custom
  scheme that contains a dot. It has no fragment and no user info.
- The user signs in if needed and sees a consent page every time; there is no silent approval. Allow sends the
  browser to the redirect URI with `code`, `state` and `iss`; Cancel with `error=access_denied`, `state` and
  `iss`. A request error is shown on a hub page and never redirected.
- The client exchanges the code at `POST /oauth/token` with `grant_type=authorization_code`, `code`,
  `code_verifier` (43 to 128 characters), `redirect_uri` and `client_id`, both equal to those of the request. A
  code lives 60 seconds and is single use.
- The answer is `{ "access_token", "token_type": "Bearer", "expires_in", "scope" }`. The token lives 12 months.
  There are no refresh tokens: a returning app runs the flow again.
- Loopback and custom-scheme clients are shown as "An app on this device (not verified)" and may not request
  `account:read`.

**2. Personal access tokens.** A player creates a token in the hub's settings, picks its scopes and an optional
expiry, and pastes it into a script or a tool. The token is shown once.

**3. Device flow (RFC 8628)**, for a rig, a kiosk or any client without a convenient browser:

1. `POST /oauth/device` with `client_id`, `scope`, an optional `device_name` (plain text, at most 40
   characters) and an optional `installation_id`. No credential. The answer is `{ device_code, user_code,
   verification_uri, verification_uri_complete, expires_in, interval }`.
2. The client shows `user_code` (8 letters, shown as `XXXX-XXXX`) and, for example, a QR code of
   `verification_uri_complete`. The player opens it on a phone, signs in and approves with an explicit tap.
3. Meanwhile the client polls `POST /oauth/token` with
   `grant_type=urn:ietf:params:oauth:grant-type:device_code`, `device_code` and `client_id`, no faster than
   `interval` seconds. Until the approval it gets the RFC 8628 errors `authorization_pending` or `slow_down`;
   then a token, or `access_denied` or `expired_token`. A request lives 15 minutes.

A device token may carry only the device scopes (the "Callable with a device token" column below shows what it
can reach). The player chooses at approval whether the link lasts 12 hours or until 90 days without use.

**Tokens.** Every token is a prefix and 32 random bytes in base62 and matches `^[A-Za-z0-9_]+$`; example
`adp_EXAMPLEadaPersonalToken00000000000000000001`. Clients MUST NOT parse the prefix and MUST accept values up
to 512 characters. A token revokes itself with `DELETE token` or with `POST /oauth/revoke` (RFC 7009).

**OAuth errors.** `/oauth/token`, `/oauth/device` and `/oauth/revoke` answer errors in the RFC form
`{ "error", "error_description" }`; they are the one exception to the error body of section 6.

**Scopes.** A token carries one or more scopes. No scope ever lets a token change the account, read or create
tokens, or read sessions; there is no `account:write`.

| Scope | Lets the token |
|---|---|
| `match:play` | Act for the user in their matches: every state-changing call under `match/{id}/` |
| `match:read` | Read the user's matches: `GET match/{id}`, its stream and log; the account stream `stream/events` |
| `challenge:write` | Create, accept, decline and cancel challenges; read the Favourites and recent opponents |
| `seek:write` | Open seeks and read the lobby |
| `profile:read` | Read the user's id, handle, display name, default board format and ratings; never the email |
| `account:read` | Adds the email address and the sign-in methods to `GET account`; never on a device token |
| `stats:write` | Upload finished local games |
| `board:device` | Mark the token as a board device and keep its device record current |

A call of class `member` takes any valid token, whatever its scopes. A call of class `scope` needs the scope
named in the table; a token without it gets `403 insufficient_scope` with `details.scope`.

**Scope to route (generated).** Every public call, once, under the scope it needs; "any valid token" and "no
token" close the table. "Callable with a device token" says whether a device token can make the call.

<!-- BEGIN GENERATED:scope-routes by conformance/gen-match.mjs from conformance/lib/match-api; do not edit -->

| Scope | Method | Path | Callable with a device token |
|---|---|---|---|
| `match:play` | POST | `/api/v0/match/{id}/seat/claim` | yes |
| `match:play` | POST | `/api/v0/match/{id}/ready` | yes |
| `match:play` | POST | `/api/v0/match/{id}/bull-up` | yes |
| `match:play` | PUT | `/api/v0/match/{id}/board` | yes |
| `match:play` | POST | `/api/v0/match/{id}/presence` | yes |
| `match:play` | POST | `/api/v0/match/{id}/stray` | yes |
| `match:play` | PUT | `/api/v0/match/{id}/visit/{visit_no}/darts` | yes |
| `match:play` | POST | `/api/v0/match/{id}/visit/{visit_no}/dart` | yes |
| `match:play` | POST | `/api/v0/match/{id}/visit/{visit_no}/dart/{dart_id}` | yes |
| `match:play` | POST | `/api/v0/match/{id}/visit/{visit_no}/total` | yes |
| `match:play` | POST | `/api/v0/match/{id}/visit/{visit_no}/close` | yes |
| `match:play` | POST | `/api/v0/match/{id}/visit/{visit_no}/amend` | yes |
| `match:play` | POST | `/api/v0/match/{id}/amend/{amend_id}/accept` | yes |
| `match:play` | POST | `/api/v0/match/{id}/amend/{amend_id}/decline` | yes |
| `match:play` | POST | `/api/v0/match/{id}/amend/{amend_id}/cancel` | yes |
| `match:play` | POST | `/api/v0/match/{id}/visit/{visit_no}/send-back` | yes |
| `match:play` | POST | `/api/v0/match/{id}/send-back/{send_back_id}/keep` | yes |
| `match:play` | POST | `/api/v0/match/{id}/send-back/{send_back_id}/cancel` | yes |
| `match:play` | POST | `/api/v0/match/{id}/resign` | yes |
| `match:play` | POST | `/api/v0/match/{id}/abort` | yes |
| `match:play` | POST | `/api/v0/match/{id}/claim` | yes |
| `match:play` | POST | `/api/v0/match/{id}/rematch` | yes |
| `match:play` | POST | `/api/v0/match/{id}/chat` | yes |
| `match:play` | POST | `/api/v0/match/{id}/chat/mute` | yes |
| `match:read` | GET | `/api/v0/stream/events` | yes |
| `match:read` | GET | `/api/v0/match/{id}` | yes |
| `match:read` | GET | `/api/v0/match/{id}/stream` | yes |
| `match:read` | GET | `/api/v0/match/{id}/log` | yes |
| `match:read` | POST | `/api/v0/match/{id}/video/token` | yes |
| `match:read` | POST | `/api/v0/match/{id}/video/signal` | yes |
| `match:read` | POST | `/api/v0/match/{id}/video/state` | yes |
| `challenge:write` | GET | `/api/v0/account/follows` | yes |
| `challenge:write` | POST | `/api/v0/challenge` | yes |
| `challenge:write` | GET | `/api/v0/challenge` | yes |
| `challenge:write` | GET | `/api/v0/challenge/{code}` | yes |
| `challenge:write` | POST | `/api/v0/challenge/{code}/accept` | yes |
| `challenge:write` | POST | `/api/v0/challenge/{code}/decline` | yes |
| `challenge:write` | POST | `/api/v0/challenge/{code}/cancel` | yes |
| `challenge:write` | POST | `/api/v0/open-match` | yes |
| `challenge:write` | POST | `/api/v0/open-match/{code}/ready` | yes |
| `challenge:write` | POST | `/api/v0/open-match/{code}/cancel` | yes |
| `seek:write` | POST | `/api/v0/seek` | yes |
| `seek:write` | GET | `/api/v0/lobby` | yes |
| `profile:read` | GET | `/api/v0/account` | yes |
| `account:read` | - | - | - |
| `stats:write` | POST | `/api/v0/local-games` | yes |
| `board:device` | PATCH | `/api/v0/device` | yes |
| any valid token | DELETE | `/api/v0/token` | yes |
| any valid token | GET | `/api/v0/user/{handle}` | yes |
| any valid token | GET | `/api/v0/user/{handle}/stats` | yes |
| any valid token | GET | `/api/v0/user/{handle}/matches` | yes |
| any valid token | GET | `/api/v0/user/{handle}/ratings` | yes |
| any valid token | GET | `/api/v0/leaderboard/{pool}` | yes |
| any valid token | GET | `/api/v0/open-matches` | yes |
| any valid token | GET | `/api/v0/open-match/{code}` | yes |
| no token | GET | `/healthz` | no |
| no token | GET | `/version` | no |
| no token | GET | `/source` | no |
| no token | GET | `/api/v0` | no |
| no token | GET | `/.well-known/oauth-authorization-server` | no |
| no token | POST | `/oauth/device` | no |
| no token | POST | `/oauth/token` | no |
| no token | POST | `/oauth/revoke` | no |

<!-- END GENERATED:scope-routes -->

## 5. Streams

**Wire format.** Every stream is NDJSON over HTTPS: a `GET` whose answer has
`Content-Type: application/x-ndjson`, no compression and no `Content-Length`. Each event is one JSON object on one
line ending `\n`. The first line is written at once. A blank line is a keep-alive: the hub writes one every
`limits.keepalive_seconds` (default 7) seconds. Every stream needs a credential; there are no anonymous streams.

**The envelope.**

```json
{ "type": "seat_ready", "at": "2026-11-20T20:00:49.640Z", "seq": 2, "data": { "seat": "p1" } }
```

- `type` names the event (section 13). `data` is an object, or `null` for `hidden`.
- `at` is the hub's commit time for a durable event and its send time for an ephemeral one.
- **Durable events** of a match carry `seq`, an integer that starts at 1 and is consecutive per match. A durable
  event is stored, together with the new match state, before the command that caused it is answered and before
  it is written to any stream. The events of one command carry consecutive `seq` numbers.
- **Ephemeral events** (`presence`, `board_status`, `going_away`, the first lines `match_full`, `resumed`
  and `hello`, and a `notice` meant for one viewer) are never stored and carry `seq: null`.
- An event a viewer may not see is sent as `{ "type": "hidden", "at": ..., "seq": n, "data": null }`, so `seq`
  stays consecutive for every viewer. v0.2 hides nothing yet, but a client MUST accept `hidden` and count its
  `seq`.
- Clients MUST ignore event types and members they do not know.

**The match stream.** `GET match/{id}/stream`, optionally with `?since=<seq>`.

1. The first line is `match_full`, the whole current state with `data.last_seq`, the last durable event that
   state includes; or, when `since` is accepted, `resumed` with `data.last_seq` equal to `since`.
2. Then, in both cases, the current `presence` and `board_status` line of every seat.
3. Then every durable event after the starting point, in `seq` order, and then live events.
4. `since` is accepted only when `0 <= since <= last_seq` of the match. A `since` beyond the match's last `seq`
   (possible after the hub restored a backup) gets `match_full` with `data.reset: true`: the client MUST discard
   everything it held for that match, including the higher `seq` it remembered.
5. The hub MAY answer any `since` with `match_full`. A client MUST accept `match_full` at the start of any
   connection and replace its state with it.
6. **Gap rule.** A client that receives a durable event whose `seq` is not exactly its last `seq` + 1 MUST close
   the stream and open it again without `since`.
7. After `match_finished` the stream stays open for `limits.rematch_seconds` (default 600) seconds for rematch
   events; then the hub sends `going_away` with `reason: "match_over"` and ends it.

A resume after `seq` 18 of match `7K2M9QXD` (`GET match/7K2M9QXD/stream?since=18`). The module `state` is
shortened to `{}` here; on the wire it holds the game module's state object:

```json
{ "type": "resumed", "at": "2026-11-20T20:03:24.800Z", "seq": null, "data": { "last_seq": 18 } }
{ "type": "presence", "at": "2026-11-20T20:03:24.800Z", "seq": null, "data": { "seat": "p1", "state": "online" } }
{ "type": "presence", "at": "2026-11-20T20:03:24.800Z", "seq": null, "data": { "seat": "p2", "state": "online" } }
{ "type": "board_status", "at": "2026-11-20T20:03:24.800Z", "seq": null, "data": { "seat": "p1", "darts_in_board": 1, "ready": true, "not_ready_reason": null, "dirty": false, "fresh": true } }
{ "type": "board_status", "at": "2026-11-20T20:03:24.800Z", "seq": null, "data": { "seat": "p2", "darts_in_board": null, "ready": null, "not_ready_reason": null, "dirty": false, "fresh": false } }
{ "type": "turn", "at": "2026-11-20T20:02:03.480Z", "seq": 19, "data": { "seat": "p1", "visit_no": 3, "leg_no": 1, "set_no": 1, "status": "open", "deadline": null } }
{ "type": "dart", "at": "2026-11-20T20:02:20.115Z", "seq": 20, "data": { "dart": { "dart": { "id": "3.1", "state": "in_board", "score": { "segment": 16, "ring": "outer_single", "multiplier": 1, "total": 16, "label": "S16" }, "position": { "x_mm": -106, "y_mm": -77 }, "confidence": 0.9, "source": "auto" }, "visit_no": 3, "order": 1, "counts": true, "synthetic": false, "source": "auto", "corrected_from": null, "input": "scorer" }, "visit": { "visit_no": 3, "rev": 1, "total": 0, "outcome": "bust", "counted": ["3.1"], "entered_total": null }, "score": { "game": "x01", "set_no": 1, "leg_no": 1, "up": "p1", "seats": { "p1": { "sets": 0, "legs": 0, "remaining": 16, "opened": true, "leg_darts": 4, "leg_points": 85 }, "p2": { "sets": 0, "legs": 0, "remaining": 20, "opened": true, "leg_darts": 3, "leg_points": 81 } } }, "state": {} } }
{ "type": "visit_closed", "at": "2026-11-20T20:03:20.115Z", "seq": 21, "data": { "visit": { "visit_no": 3, "rev": 1, "total": 0, "outcome": "bust", "counted": ["3.1"], "entered_total": null }, "seat": "p1", "leg_no": 1, "set_no": 1, "closed_by": "hub", "score": { "game": "x01", "set_no": 1, "leg_no": 1, "up": "p2", "seats": { "p1": { "sets": 0, "legs": 0, "remaining": 16, "opened": true, "leg_darts": 4, "leg_points": 85 }, "p2": { "sets": 0, "legs": 0, "remaining": 20, "opened": true, "leg_darts": 3, "leg_points": 81 } } }, "state": {}, "trust": { "p1": "auto", "p2": "manual" } } }
{ "type": "turn", "at": "2026-11-20T20:03:20.115Z", "seq": 22, "data": { "seat": "p2", "visit_no": 4, "leg_no": 1, "set_no": 1, "status": "open", "deadline": null } }
```

A seat that never sent a board report (here the manual seat `p2`) has a `board_status` line with null values and
`fresh: false`.

**The match log.** `GET match/{id}/log` (optionally `?since=<seq>`) answers every durable event the caller may
see as a finite NDJSON response. It is for match detail and export; it is not a live stream.

**The account stream.** `GET stream/events` carries the user's challenges and the start and end of the user's
matches. It has no log and no `seq`: every event carries `seq: null`, there is no `since`, and every connection
starts with `hello`, which holds the current open challenges and live matches; the client rebuilds from it.

**The open-match Ready stream.** `POST open-match/{code}/ready` holds one place in an open match while the response
stays open. A blank first line is written at once, followed by keep-alive lines every `limits.keepalive_seconds`
seconds, `open_match_state` whenever the place count changes, and either `open_match_filled` (the last line once all
places are held and the match is created) or `going_away`. Closing the response gives up the place at once; there is
no `seq` and no resume.

**Caps and closing.**

| Rule | Value |
|---|---|
| Account streams per token or session | `limits.account_streams` (default 5) |
| Match streams per token or session | `limits.match_streams` (default 10) |
| Opening one stream more than the cap | The oldest stream of that kind on that credential ends with `going_away`, `reason: "replaced"`, `reconnect: false` |
| All streams of the hub | A request over the hub's global cap is `503 overloaded` with `Retry-After` |
| A slow reader | A stream whose unsent data passes `limits.stream_buffer_bytes` (default 262144) bytes is ended; the client resumes |
| A revoked token, a sign-out, a suspended or deleted account | The credential's streams end within 10 seconds with `going_away`, `reason: "revoked"`, `reconnect: false` |
| A hub restart | Every stream ends with `going_away`, `reason: "restart"`, `reconnect: true` |

## 6. Errors

**One body.** Every error of a call under `/api/v0` has this body and no other:

```json
{ "error": { "code": "not_now", "reason": "visit_not_open", "message": "That visit is not open.", "req_id": "r_5c1e0b7a2f" } }
```

- `code` is a machine string from the catalogue below. `message` is English, for display as a fallback only.
- `reason` is present only with `code: "not_now"`, a machine string from the reason list.
- `details` is an optional object whose members are fixed per code (the last column of the catalogue):

```json
{ "error": { "code": "insufficient_scope", "message": "This token is not allowed to do that.", "details": { "scope": "match:play" }, "req_id": "r_8d2a41c09e" } }
```

- `req_id` is the request id the hub logged. Quote it when you report a problem.

**Statuses.** `400` the request cannot be read; `401` no credential, or an invalid, expired or revoked one;
`403` authenticated but not allowed; `404` an unknown route, id, code or handle; `409` `not_now`: the request is
valid but the rules do not allow it at this moment; `413` the body is too large; `422` the input fails its
schema or the rules; `426` the client is too old (section 8); `429` a limit was hit, always with `Retry-After`
in seconds; `500` an error inside the hub; `503` `overloaded`, with `Retry-After`. A `502` or `504`, or an answer
whose content type is neither JSON nor NDJSON (an edge challenge or error page), does not come from the hub
(section 7).

**Unknown values.** A new code or reason is an additive change. A client MUST treat an unknown `code` by its
HTTP status and an unknown `reason` as a plain `not_now`.

**`not_now` reasons (generated).** Status `409`, `code: "not_now"`.

<!-- BEGIN GENERATED:not-now-reasons by conformance/gen-match.mjs from conformance/lib/match-api; do not edit -->

| `reason` | Meaning | Returned by |
|---|---|---|
| `match_not_started` | The match is still starting. | visit calls, board, stray, amend, resign, claim |
| `match_finished` | The match is finished. | every state-changing match call except rematch |
| `needs_attention` | The room of the match stopped; its stream stays readable. | every state-changing match call |
| `not_input_device` | The credential of the caller is not the current input client of the seat. | ready, board, presence, stray, the visit calls, amend |
| `not_your_turn` | The call needs the seat of the caller to be the one that is up. | board with override: true |
| `waiting_clear` | The visit of the caller is waiting_clear and the call cannot be stored as strays. | visit/{visit_no}/total, /close |
| `visit_not_open` | visit_no is not the current visit of the seat of the caller (it is closed, void, another seat's, or does not exist yet). | visit/{visit_no}/darts, /dart, /dart/{dart_id}, /total, /close |
| `dart_already_used` | A dart id in the call is already stored as a stray, is in another visit, or was removed from this visit earlier. | visit/{visit_no}/darts, /dart, /amend, stray |
| `visit_not_closed` | The visit named by an amend or a send back is still open. | visit/{visit_no}/amend, /send-back |
| `later_dart_stored` | The visit is not the most recent closed visit of the caller (for a send back: of the other seat). | visit/{visit_no}/amend, /send-back |
| `amend_pending` | An amend request or a send back is already pending in this match; while one is, every amend call and send back is refused, except the thrower's amend of the visit sent back. | visit/{visit_no}/amend, /send-back |
| `send_back_too_late` | A visit of the caller's seat has closed after the visit named (Back belongs to the turn that follows it), or the visit is of a player who has left the match. | visit/{visit_no}/send-back |
| `already_sent_back` | The visit was sent back before; a visit is sent back once. | visit/{visit_no}/send-back |
| `leg_final` | The visit belongs to a leg that is final. | visit/{visit_no}/amend, /send-back |
| `seat_not_yours` | The call names an amend request or send back that the seat of the caller may not act on. | amend/{amend_id}/accept, /decline, /cancel; visit/{visit_no}/send-back; send-back/{send_back_id}/keep, /cancel |
| `abort_too_late` | A dart has already been recorded or a visit has closed, so the player resigns instead. | abort |
| `claim_too_early` | The claim conditions are not met. | claim |
| `simulated_input` | Rated play is refused because the scorer of a seat reports simulation, or its account is a bot or flagged sandbox. | challenge create and accept, seek, seat/claim in a rated match, open-match, open-match/{code}/ready |
| `challenge_closed` | The challenge was accepted, declined, cancelled or has expired. | challenge/{code}/accept, /decline, /cancel |
| `rematch_closed` | The match is not finished yet, the 10-minute rematch window is over, or the match ended by abort or expired. | rematch |
| `match_live` | The account has a live match, which the player finishes or resigns first. | open-match, open-match/{code}/ready |
| `video_unavailable` | No TURN relay is configured on this hub. | match video calls |
| `chat_closed` | The match chat window after match end has closed. | match/{id}/chat |
| `chat_off` | Typed chat is disabled on the hub, in a league match, or by a player setting or age. | match/{id}/chat |
| `chat_muted` | A moderator muted the caller in match chat. | match/{id}/chat |
| `timed_match` | The match is timed and cannot be aborted; the player resigns instead. | match/{id}/abort |
| `ready_window_over` | The ready window of the timed match has elapsed. | match/{id}/ready |
| `play_paused` | The caller has a running no-show pause; details.until is the RFC 3339 end of the pause. | seek (quick) |
| `ready_pending` | The caller has a timed match in starting whose seat is not ready; details.match is its match code. | seek (quick) |
| `not_bull_up` | A bull-up call arrived before both seats were ready, after the bull-up finished, or for another round. | match/{id}/bull-up |
| `rig_not_approved` | Check-in, seat claim, ready or approval action with a rig that is not approved for the league or does not match the checked-in rig; on a manual claim for an auto rig, details carries expected_input and rig_kind. | match/{id}/seat/claim, match/{id}/ready |
| `board_view_needed` | Pressing Ready or switching to manual without an active board view. | match/{id}/ready, match/{id}/seat/claim |
| `manual_not_allowed` | Switching to manual in a league that forbids manual seats. | match/{id}/seat/claim |
| `input_locked` | A manual seat claiming auto in a league match. | match/{id}/seat/claim |
| `abort_limit` | A second abort by one player in one fixture. | match/{id}/abort |
| `filled` | Every place in the open match is already held. | open-match/{code}/ready |
| `open_match_closed` | The open match has already started, been cancelled or expired. | open-match/{code}/ready, /cancel |
| `one_place` | The caller already has an open match listing or holds a place in one; details.open_match is its code. | open-match, open-match/{code}/ready |
| `player_in_match` | The last player accepts a rematch of 3 or more seats while a player of it is in another live match; nothing is stored, and the call may be sent again. | match/{id}/rematch |

<!-- END GENERATED:not-now-reasons -->

**`notice` codes (generated).** These are not errors: they are the `code` of a `notice` event (section 13).

<!-- BEGIN GENERATED:notice-codes by conformance/gen-match.mjs from conformance/lib/match-api; do not edit -->

| `code` | Stream | Durable | Meaning |
|---|---|---|---|
| `starting_timeout` | match | yes | The match was still starting at its start timeout (10 minutes; 15 in a timed match) and the hub aborted it. |
| `hub_away` | match | yes | After an outage of the hub a clock ran out against a player of whom nothing had come since, and the hub aborted the match. |
| `event_limit` | match | yes | The match passed 20,000 events and the hub aborted it. |
| `needs_attention` | match | yes | An exception or a replay mismatch stopped the match; the people who run the hub are told. |
| `challenge_received` | match | no | A direct challenge arrived for the viewer while their tab holds only the match stream. |
| `account_notice` | account | no | A message for the user from an admin action, such as a forced rename. |
| `friend_request_received` | match | no | A friend request arrived for the viewer while their tab holds only the match stream. |
| `ready_timeout` | match | yes | The ready clock fired; details.seats lists the seats that were not ready; match_finished follows (forfeit or abort, by hub). |
| `turn_timeout` | match | yes | The visit or idle clock of a timed match fired; details.seat is the up seat; match_finished (forfeit) or, with 3 or more active seats, seat_retired follows. |
| `tournament_call` | match | no | A bracket match was created for the viewer while their tab holds only another match stream; carries tournament, node, match and ready_due_at. |

<!-- END GENERATED:notice-codes -->

**The error catalogue (generated).** The rows with the status `(client side)` are produced by a client library,
never sent by the hub.

<!-- BEGIN GENERATED:errors by conformance/gen-match.mjs from conformance/lib/match-api; do not edit -->

| Status | `code` | Meaning | `details` |
|---|---|---|---|
| 400 | `bad_request` | The body is not JSON, the content type is wrong or the query is malformed. | - |
| 401 | `unauthorized` | The credential is missing, invalid, expired or revoked, or the account is suspended or deleted. | - |
| 403 | `session_required` | A Bearer token was used on a session-only route. | - |
| 403 | `sudo_required` | The action needs sudo and the session is not in sudo. | - |
| 403 | `origin_rejected` | A cookie request failed the CSRF origin check. | - |
| 403 | `insufficient_scope` | The token lacks the scope of the route. | `scope` |
| 403 | `forbidden` | The caller is authenticated but not a party: not a player of the match, not the sender or target of the challenge, or a token of another user at seat/claim. | - |
| 403 | `private_match` | The visibility of the match is players and the caller is not a player. | - |
| 403 | `not_available` | The target user cannot be challenged or added by the caller, an answer that also covers a block so that a block is never revealed. | - |
| 403 | `age_refused` | Onboarding was refused: under 16 by year, or the __Host-anydart_age cookie is present. | - |
| 403 | `account_suspended` | The credential was proven but the account is suspended, so no session is created. | - |
| 403 | `signup_closed` | The email was verified but has no account and the sign-up mode does not admit it at confirm time. | - |
| 403 | `adult_required` | A video call, or joining a league with manual seats, without `adult_confirmed_at`. | - |
| 403 | `recused` | A staff action on a fixture in which the caller is a player. | - |
| 404 | `not_found` | The route, id, code or handle is unknown. | - |
| 409 | `not_now` | The request is valid but the rules do not allow it at this moment; the reason says why. | - |
| 413 | `too_large` | The body is over the limit. | `limit_bytes` |
| 422 | `invalid` | The body, a path parameter or the query fails its schema, or a field is refused (handle taken, reserved or quarantined; display name rejected). | `errors`, `fields` |
| 422 | `rules_invalid` | The rules object is not offered: an unknown game, a start score outside the list, a module option name, per-seat handicap options, or rated play on a mixed-format or pool-less match. | `path` |
| 422 | `board_format_mismatch` | A seat claim names, or its scorer reports, a board format other than the format of the seat. | - |
| 422 | `per_dart_required` | A quick total was sent for a game other than X01. | - |
| 422 | `impossible_total` | No dart sequence exists for the entered quick total. | `darts_at_double_allowed` |
| 422 | `too_many_darts` | The dart list of a visit holds more than 9 darts. | `max` |
| 422 | `idempotency_mismatch` | An Idempotency-Key was reused with a different request. | - |
| 422 | `code_invalid` | The one generic sign-in error, for a wrong, expired, dead, used or unknown code or link token, a missing pre cookie, or a failed Google or passkey check, never saying which. | - |
| 426 | `client_too_old` | The hub can no longer serve this client build. | - |
| 429 | `rate_limited` | A throughput or persisted limit was hit. | `limit` |
| 429 | `edit_limit` | More than 40 dart edits were made in one visit; the visit can still be closed. | `max` |
| 429 | `amend_limit` | The seat has made its 5 amend requests in this match. | `max` |
| 500 | `internal` | A handler threw an exception. | - |
| 503 | `overloaded` | The global stream cap is reached. | - |
| (client side) | `edge_blocked` | An API response had a content type that is neither JSON nor NDJSON, such as an edge challenge or error page. | - |
| (client side) | `network_error` | A call or stream got no answer. | - |

<!-- END GENERATED:errors -->

## 7. `Idempotency-Key` and retries

**The key.** Every state-changing call (every call that is not a GET) takes an `Idempotency-Key` header: 1 to 64
characters of `[A-Za-z0-9_-]`, new for each logical command and identical on every retry of it. The OAuth calls
(`POST /oauth/device`, `POST /oauth/token`, `POST /oauth/revoke`), `DELETE token`, `POST seek` (the seek lives
only as its open response; a key sent there is ignored), and `POST match/{id}/presence` need no key. A call
without the key is processed normally, without replay protection.

- **Match commands** (every non-GET under `match/{id}/`): the key and the answer are stored with the first event
  the command produces. A repeat with the same key returns the stored answer and changes nothing. A command that
  changed nothing stored nothing; its repeat is evaluated again and gives the same answer.
- **Other state-changing calls** (challenges and the rest): the key, a hash of the request and the answer are
  kept for 24 hours per user.
- The same key with another method, path or body is `422 idempotency_mismatch`.

**A key does not order requests.** Within a visit the order is given by `visit_no` and `rev` (section 11): a
stale whole-list call is answered `200` with the stored visit and `stale: true`, and a call for a visit that is
no longer open is `409 not_now`, `visit_not_open`.

**Retry rule.** Proxies in front of the hub do not retry a request whose connection broke in flight. A client
MUST therefore retry a state-changing call on a network error and on `502`, `503` and `504`, **with the same
key**, with backoff and jitter, and SHOULD give up after 30 seconds. A `Retry-After` on a `503` is the shortest
wait before the next attempt. A client MUST NOT retry on any other status, with one narrow exception: on
`429` for `POST match/{id}/visit/{visit_no}/close`, a client MAY either show the `429` to the user with its
`Retry-After` or wait at least `max(1, Retry-After)` seconds and retry that same `visit_no` close only while
that visit remains the own seat's open visit (never in a tight loop, and never against a later visit; the retry
may send either the same or a fresh `Idempotency-Key`, because `429` changed nothing and `close` is idempotent
by `visit_no`). Any other `429` is shown to the user with its `Retry-After`. After giving up, a client keeps its
local dart list: the next change or the next reconnect sends the whole list again with a higher `rev`.

**Edge answers.** An answer whose content type is neither `application/json` nor `application/x-ndjson` is not
from the hub. A client MUST NOT parse it as an error body; the reference client reports it as `edge_blocked`.

## 8. Client identification, versions, `rules_build`

**`AnyDart-Client: <name>/<version>`** on every call and stream. `<name>` is 1 to 40 characters of
`[a-z0-9_-]` (your client's own name, for example `my-scorer`); `<version>` is your commit id or version, 1 to 40
characters of `[A-Za-z0-9._-]`. The hub logs it and stores nothing else from it. A request without it is served.

**`User-Agent`.** Clients MUST send a `User-Agent`. Edge protection in front of the hub may challenge requests
without one. The reference client sends `anydart-sdk-js/<version>`.

**`426 client_too_old`.** When the hub can no longer serve a client build, it answers every call and stream from
that `AnyDart-Client` value with `426` and the error body; its `message` tells the user to update. The client
stops and tells the user.

**Versioning.**

- A breaking change moves the path to `/api/v1`. `GET /api/v0` reports the version string `"0.2"`.
- Until the first hub is open to the public, `/api/v0` may still change incompatibly; from then on, changes
  within `/api/v0` are **additive only**: new calls, new optional request members, new response members, new
  event types, new members in event data, new error codes, new `not_now` reasons and new capability names.
  Nothing is removed or renamed and no meaning changes.
- Clients MUST ignore unknown events and unknown members, treat an unknown error `code` by its status and an
  unknown `reason` as a plain `not_now`. With these rules every additive change is safe.

**Rules compatibility is separate.** The game rules run in the hub as game modules; `rules_build` is the first 16
hex characters of a SHA-256 over the rules files of the running hub. `GET /api/v0` and `match_full` carry the
running hub's value. A client that has its own copy of the game modules MAY draw the game's own scoreboard only
when its own `rules_build` equals the one in the latest `match_full`, and draws from the neutral `score` object
otherwise. A client without rules files always draws from `score`. Module version strings are display values,
never a compatibility signal.

## 9. `GET /api/v0`: capabilities, rules catalogue, limits

`GET /api/v0` needs no credential. An answer, shortened where a value is long:

```json
{
  "version": "0.2",
  "home": "hub.example",
  "env": "prod",
  "commit": "9f3c2a71d0b4e6f8a1c3d5e7f9a0b2c4d6e8f0a1",
  "build": "9f3c2a71d0b4",
  "source_url": "https://hub.example/source",
  "licence": "Apache-2.0",
  "oauth_metadata": "https://hub.example/.well-known/oauth-authorization-server",
  "rules_build": "5b1e9c0a7d3f4e26",
  "capabilities": { "ndjson_streams": true, "websocket": false },
  "games": [
    { "id": "x01", "rules_id": "x01", "rules_version": "1.1.0", "rules_build": "5b1e9c0a7d3f4e26",
      "options": { "$schema": "https://json-schema.org/draft/2020-12/schema" },
      "defaults": { "game": "x01", "start": 501, "in": "single", "out": "double", "bull": "split",
                    "format": { "sets_to_win": 1, "legs_to_win": 1 }, "throw_order": "random", "visit_seconds": null } }
  ],
  "pools": [],
  "limits": { "match_body_bytes": 16384, "events_per_match": 20000 },
  "sign_in": { "email": true, "passkey": true, "google": false }
}
```

- `env`, `commit`, `source_url` and `licence` repeat `/version`, so the source offer is reachable from the API.
- **`games`** is the rules catalogue: for each offered game its `id`, `rules_id`, `rules_version` (for display),
  `rules_build`, optional `family` (the neutral score family) and `seats` (`{ min, max }`), `options` (the JSON Schema
  of that game's rules object, the same schema the hub checks challenges with) and one valid `defaults` object. A client
  builds its match form from it. The catalogue lists `x01`, `cricket`, `gotcha`, `all-fives`, `bulls-and-20s`, `cricket-tactics`, `wild-card-cricket`, `baseball`, `bermuda-triangle` and `golden-bull` (live match creation currently accepts `x01` and `cricket`).
- **`pools`** lists the rated pools (`x01_steel`, `x01_soft`, `cricket_steel`, `cricket_soft`); it is empty
  while the hub offers no rated play.
- **`sign_in`** names the sign-in methods of the hub's own pages; a client needs it only to explain them.
- **`avatars`**, **`chat_phrases`** and **`presets`** (optional) publish the preset avatar list (`AvatarPreset`), the allowed chat phrase codes (`ChatPhrase`) and the quick and tournament match presets (`PresetEntry`, each with its complete `steel` and `soft` rules) once those providers are enabled.
- **`capabilities`** maps each name of the table below to a boolean (including `friends`, `chat_presets`, `avatars`, `chat`, `quick_match`, `tournaments`, `open_matches` and `multi_seat`). A feature that is designed but not built is present with `false`, never left out. A client SHOULD read a capability before it offers the feature.

**`limits`** publishes the numbers a client needs, each a member name with its default (a hub MAY configure other
values; read them from `limits`, not from this text):

| Member | Default | Meaning |
|---|---|---|
| `commands_per_second`, `commands_burst` | 10, 20 | Match commands per seat; over it, `429 rate_limited` |
| `match_body_bytes` | 16384 | Body of a match call |
| `dart_bytes` | 2048 | One dart after trimming |
| `darts_per_visit_list` | 9 | Darts in one visit list (`422 too_many_darts`) |
| `dart_edits_per_visit` | 40 | Dart edits in one visit (`429 edit_limit`) |
| `strays_stored_per_visit` | 6 | Strays stored per seat during one visit; later ones are counted |
| `amend_requests_per_seat` | 5 | Amend requests and send backs per seat and match (`429 amend_limit`) |
| `events_per_match` | 20000 | Events in one match; past it the hub aborts the match |
| `account_streams`, `match_streams` | 5, 10 | Open streams per token or session |
| `keepalive_seconds`, `stream_dead_seconds` | 7, 20 | Keep-alive interval; silence after which a client treats a stream as dead |
| `stream_buffer_bytes` | 262144 | Unsent stream data before the hub ends a slow stream |
| `complete_close_seconds` | 60 | Idle time after which the hub closes a complete visit |
| `claim_seconds` | 300 | Silence of the seat that is up before the other may claim the win |
| `amend_request_seconds` | 120 | Life of an amend request or a send back |
| `starting_timeout_seconds` | 600 | A match not started within this time is aborted |
| `expire_hours` | 12 | A match without a durable event for this long expires |
| `challenge_seconds` | 900 | Life of an open challenge |
| `rematch_seconds` | 600 | Rematch window after the end of a match |
| `rematch_offer_seconds` | 60 | Life of an unanswered rematch offer (capped at the rematch window) |
| `ready_seconds` | 300 | Ready window of a timed match from creation |
| `timed_visit_seconds` | 300 | Turn clock of a timed match (`visit_seconds`, fixed for every new match) |
| `timed_start_timeout_seconds` | 900 | Start timeout of a timed match (covers the ready window and any bull-up) |
| `quick_seek_max_seconds` | 300 | Maximum wait of a quick seek before `going_away` with `reason: "no_match"` |
| `quick_tolerance_step_seconds` | 20 | Widening interval for quick-match pairing |
| `quick_anyone_after_seconds` | 120 | Wait after which a quick seek pairs with any ability |
| `quick_unranked_anyone_seconds` | 60 | Wait after which an unranked quick seek pairs with ranked seekers |
| `open_match_seats_max` | 8 | Maximum seats in an open match |
| `open_match_minutes` | 30 | Life of an open match listing before expiry |
| `open_matches_per_hour` | 10 | Open match listings an account may create per hour |

"When" in the table says whether a capability is part of this version (`now`), comes later (`later`) or is not
decided. The live value is always the one `GET /api/v0` reports:
until a hub serves a feature, it reports `false`, so a client reads `capabilities` before it offers one.

**Capabilities (generated).**

<!-- BEGIN GENERATED:capabilities by conformance/gen-match.mjs from conformance/lib/match-api; do not edit -->

| Capability | When | Meaning |
|---|---|---|
| `ndjson_streams` | now | NDJSON streams (section 5) |
| `resume` | now | `since=<seq>` on match streams |
| `challenges` | now | Challenges by code, link and handle |
| `quick_total` | now | X01 quick-total entry |
| `stats` | now | Per-leg and per-match stats |
| `local_stats_sync` | later | Upload of local games |
| `seeks` | later | Open seeks and the lobby |
| `ratings` | later | Glicko-2 ratings per pool, rated matches |
| `leaderboards` | later | Leaderboards per pool |
| `evidence` | later | Evidence stills |
| `min_trust` | later | Trust levels beyond `auto` and `manual`, `min_trust` enforcement |
| `video` | later | Board video |
| `leagues` | later | Leagues, fixtures and standings |
| `scorer_ingress` | later | `wss /anydart` dial-in for scorers |
| `websocket` | later | WebSocket binding of the Match API |
| `tournaments` | later | Hub tournaments |
| `referee` | later | Referee queue, disputes |
| `platform_link` | later | Partner platforms (client credentials) |
| `federation` | later | Federated ids and mirrored matches |
| `doubles` | later | Doubles and teams |
| `guests` | later | Guests online |
| `handicaps` | later | Per-seat handicap options |
| `pause` | later | Pause and resume of a match |
| `chat` | not decided | Typed chat in matches |
| `avatars` | later | Preset avatars |
| `spectators` | not decided | Anonymous or member spectators |
| `offline_shell` | later | Service worker / offline app shell |
| `friends` | later | Friends, friend requests, online status for friends, friend invites |
| `chat_presets` | later | Chat phrases in matches |
| `quick_match` | later | Quick seeks, timed matches and the forfeit result |
| `open_matches` | later | Open matches and the Ready stream |
| `multi_seat` | later | Matches of 3 to 8 seats, seat_retired and placings |

<!-- END GENERATED:capabilities -->

## 10. Objects

The JSON Schema file [`schema/anydart-match-v0.schema.json`](schema/anydart-match-v0.schema.json) holds every
object below under `$defs`, by the name in the first column, and is the authority on members and types. This
section says what each one is for.

| Object | What it is |
|---|---|
| `UserRef` | A player wherever one is shown: `{ id, handle, display_name }`, or `{ id, deleted: true }` for a deleted player and for one hidden from the viewer (show "Deleted player") |
| `Profile` | `GET user/{handle}`: `{ id, handle, display_name, board_format_default, games_played, ratings, edits }` |
| `Rules` | The complete rules object of a match: `game` (`x01`, `cricket`, `gotcha`, `all-fives`, `bulls-and-20s`, `cricket-tactics`, `wild-card-cricket`, `baseball`, `bermuda-triangle` or `golden-bull`) with that game's options (X01: `start`, `in`, `out`, `bull`; Cricket: `scoring`, `close`; Gotcha: `target`, `out_mode`, `penalty`, `bull`; All 5's: `target`, `bull`; Bulls and 20s: `unlock`, `target`, `exact`, `bust_penalty`; Cricket Tactics and Wild Card Cricket: `scoring`, `close`; Baseball: `outfield`, `homerun`; Bermuda Triangle: `double_bull`; Golden Bull: `bull_only`), `format` (`sets_to_win`, `legs_to_win` and, in some league matches, `max_legs`), `throw_order`, `visit_seconds`, in some league matches `round_limit` (section 11), and optional `prepared` on settled rules objects for games that prepare options at creation. A request may send a partial object; the hub fills the defaults of the catalogue. Clients never send game-module option names or `prepared` |
| `Dart` | The dart a client sends: the scorer protocol's dart object. The hub keeps `id`, `cycle_id`, `n`, `rev`, `ts`, `state`, `score`, `position`, `polar`, `confidence`, `agreement`, `miss_kind`, `placed`, `source` and `corrected_from`; required are `id`, `state`, `score` and `source`. It drops the vendor member `x`, `evidence`, `analytics`, `views` and every unknown member |
| `DartScore` | The scorer protocol's score object `{ segment, ring, multiplier, total, label }`; `total` MUST equal `segment` x `multiplier` |
| `DartRecord` | A stored dart as streams and answers carry it: `{ dart, visit_no, order, counts, synthetic, source, corrected_from, input }`. `source` is `auto`, `entered` or `corrected` and is the value to show; `input` is `scorer`, `per_dart` or `quick_total`; `counts` is false for a dart after the visit's ending dart, beyond the turn size, or with state `rejected` |
| `StrayRecord` | A stray dart: `{ dart, seat, visit_no }` |
| `VisitSummary` | `{ visit_no, rev, total, outcome, counted, entered_total, closes_at? }`. `total` is the visit's score in the game's unit (X01: points taken off, 0 for a bust; Cricket: marks); `outcome` is `null`, `bust`, `checkout` or `complete`; `counted` lists the ids of the counting darts; `closes_at` is present only while a complete open visit has the `complete_close_seconds` backstop running (the hub may still close the visit earlier if the input device's stream is gone) |
| `Visit` | A whole visit: the summary plus `leg_no`, `set_no`, `seat`, `status` (`waiting_clear`, `open`, `closed`, `void`), `darts`, `input`, `closed_by` (`takeout`, `manual`, `hub`) and `closed_at` (`closes_at` is present only on a complete open visit while the backstop is running) |
| `EnteredTotal` | A quick-total entry as stored: `{ points, darts_used, checkout, bust, darts_at_double? }` |
| `Turn` | `{ seat, visit_no, leg_no, set_no, status, deadline }`, plus `override: true` when "My board is clear" opened it |
| `BoardReport` | A seat's last board report: `{ seat, darts_in_board, ready, not_ready_reason, dirty, fresh }` |
| `ScorerDescription` | `{ kind, vendor, model, version, board_type?, mode? }`: `kind` is `camera_fixed`, `camera_phone` or `electronic_board`; `vendor` and `model` are product ids, never free text; `mode` is `live` or `sim` |
| `Seat` | `{ seat, user, board_format, board_format_source, input, scorer, trust, ready, edits }`; `trust` is the seat's match trust, `auto` or `manual` |
| `Score` | The neutral score: `{ game, family?, set_no, leg_no, up, seats, targets?, phase?, squares? }` with, per seat, sets and legs won and the family's fields (`x01-like`: remaining, opened, leg darts/points; `cricket-like`: points and marks per target; `linescore`: rounds, total, round, target; `points`: total, target, last_points; `lives`: number, lives, killer, out; `march`: step, next, points; `grid`: top-level `squares` with number, owner, marks). `family` is omitted for `x01` and `cricket`. Every client can draw a scoreboard from it |
| `State` | The game module's compact state, for clients whose `rules_build` matches (section 8). May be `null` during play of a game with a secret prepared draw seed until the match finishes |
| `Result` | `{ result, winner, by }`: `result` is `legs`, `resign`, `claim`, `forfeit`, `abort`, `expired` or `draw`; `by` is the seat whose call ended the match, `"hub"`, or `null`. `forfeit` is a hub ending with a winner (`by: "hub"`, `winner` set to the other seat); `draw` ends a single-leg tied match, or a league match over an even number of legs with equal legs, with `winner: null` and `by: "hub"` |
| `MatchSummary` | `{ id, code, status, rules, rated, pool, board_types, visibility, seats, score, result, created_at, started_at, finished_at, rematch_of, timeouts?, play_kind?, tournament? }`; `status` is `starting`, `live`, `finished` or `needs_attention`; `timeouts` is `"claim"` or `"forfeit"` (absent reads as `"claim"`); `play_kind` is `"quick"`, `"tournament"`, `"open"` or `null` |
| `MatchView` | The summary plus `{ rules_id, rules_version, home, first_seat, state, leg_no, set_no, turn, ready_deadline?, idle_deadline?, open_visit, visits, legs, boards, presence, pending_amend, sent_back, rematch, can_abort, viewer, board_view?, bull_up? }`. `visits` holds the visits of the current leg; `can_abort` says whether `POST match/{id}/abort` ("Leave match") is still allowed; `viewer` is `{ seat, is_input }`, the one member that depends on the caller |
| `PendingAmend` | An amend waiting for the opponent: `{ amend_id, visit_no, by, darts or total, lapses_at }` |
| `Challenge` | `{ id, code, url, from, to, rules, rated, pool, board_format, board_types, listed, status, match, created_at, expires_at }`; `status` is `open`, `accepted`, `declined`, `cancelled` or `expired` |
| `ErrorBody` | The error body of section 6 |

Every seat plays on a `steel` or `soft` board. A challenge says which board types may accept it (`board_types`:
`steel`, `soft` or `either`); a match between two formats is unrated and has `pool: null`.

## 11. Playing a match

This is a summary of the rules a client must follow. The hub enforces them and answers `409 not_now` with a
reason when a call comes at the wrong moment.

**From challenge to start.**

1. A player creates a challenge (`POST challenge`) with a rules object and a board format, by code and link or
   for a named player. It lives `limits.challenge_seconds` (default 900) seconds. The other player reads it
   (`GET challenge/{code}`), sees the rules and the bull rule, and accepts with their own board format
   (`POST challenge/{code}/accept`). The match exists in status `starting`.
2. Each player claims their seat: `POST match/{id}/seat/claim` with `{ "input": "auto", "board_format",
   "scorer" }` for a scorer, or `{ "input": "manual", "board_format" }` for entry by hand. The calling
   credential becomes the seat's **input client**.
3. Each input client calls `POST match/{id}/ready` (in a timed match, only on the player's own action; see **Timed
   matches** below). When every seat is ready the hub stores `match_started`, `leg_started` and the first `turn`
   together (or `bull_up_started` first when `rules.throw_order` is `"bull_up"`). A match that is still `starting`
   after `limits.starting_timeout_seconds` (default 600; `limits.timed_start_timeout_seconds`, default 900, in a
   timed match) seconds is aborted by the hub.

**The input client.** Each seat has at most one input client: the credential of its last claim. Visit calls,
board reports, strays, `ready`, `presence` and amend calls are accepted only from it (`not_input_device`
otherwise). Resign, abort, claim, rematch and the answers to an amend request or a send back are accepted from
any credential of the seat's player with `match:play`. Another claim moves the seat to another device in the
middle of a visit: the visit keeps its darts and `rev`, and the claim's answer carries the open visit.

**Turns and the clear board.** The hub owns the turn. When a visit closes, or a leg starts, the hub creates the
next visit and stores a `turn` event naming its `visit_no`. Its status is:

- `open` when the seat's input is `manual`, or when its last board report is fresh, reports
  `darts_in_board: 0`, and the board is not marked dirty;
- `waiting_clear` otherwise. The seat's player must pull their darts first. A board report with
  `darts_in_board: 0` turns it `open` (a second `turn` with the same `visit_no`).

Board reports go to `PUT match/{id}/board` with `{ darts_in_board, ready, not_ready_reason? }`. They are relayed
to the opponent as `board_status`; a report never closes a visit. An auto client MUST send its board report again
after every reconnect: after a hub restart every board is unknown until its client reports.

**Strays.** A dart belongs to the open visit only if it landed after the client processed the `turn` that opened
the visit and after it last saw its board clear. Every other dart is a stray: the client sends it with
`POST match/{id}/stray` (`{ darts: [...] }`, 1 to 9). Strays are stored and shown to the opponent as "threw
while waiting", never scored, and mark the board dirty until a report with `darts_in_board: 0`. A visit call that
names the caller's own visit while it is `waiting_clear` stores its darts as strays and answers
`202 { "stray": true }`.

**The visit calls.** Every visit call names `visit_no`, taken from the `turn` event.

| Call | Body | What it does |
|---|---|---|
| `PUT match/{id}/visit/{visit_no}/darts` | `{ rev, darts }` | The canonical call: replaces the whole dart list of the open visit. The hub compares by dart id and stores `dart`, `dart_updated` and `dart_removed` |
| `POST match/{id}/visit/{visit_no}/dart` | `{ dart }` | Appends one dart |
| `POST match/{id}/visit/{visit_no}/dart/{dart_id}` | `{ dart }` | Changes one stored dart (same id) |
| `POST match/{id}/visit/{visit_no}/total` | `{ points, darts_used, checkout, bust, darts_at_double? }` | X01 quick total; any other game is `422 per_dart_required` |
| `POST match/{id}/visit/{visit_no}/close` | `{ closed_by }` | Closes the open visit: `takeout` (the scorer saw the darts pulled) or `manual` (Next) |

- **`rev`** is an integer the client chooses, strictly increasing within the visit; raise it on every change of
  the list. A whole-list `PUT` whose `rev` is not higher than the stored one changes nothing and answers `200`
  with the stored visit and `stale: true`; take the stored list. An applied call answers
  `200 { "visit": <the open visit>, "stale": false }`.
- **Dart ids** name one physical dart for the life of the match and are never reused. An id already stored as a
  stray, in another visit, or removed from this visit earlier is `not_now`, `dart_already_used`.
- The client sets each dart's `source` (`auto`, `entered`, `corrected`) and `corrected_from`. The hub never
  turns `entered` or `corrected` back into `auto`, and a dart from a manual seat is never `auto`.
- A list holds at most `limits.darts_per_visit_list` (default 9) darts; darts after the ending dart are stored
  with `counts: false`. More than `limits.dart_edits_per_visit` (default 40) edits in one visit is
  `429 edit_limit`; the visit can still be closed.

**Complete is not closed.** A visit is complete when no more darts can count: a bust, a checkout, or the turn
size. It stays open for corrections until it is closed. Completeness is recomputed from the list on every change,
so a correction can make a complete visit incomplete again. A visit closes only by the close call, or by the hub
when a complete visit has not changed for `limits.complete_close_seconds` (default 60) seconds or when its input
client has had no open stream for 20 seconds. An incomplete visit is never closed by the hub. **The leg and the
match are won when the winning visit closes**, never on the dart; the `dart`, `visit` and `score` data of an open
visit are provisional. Closing passes the turn at once.

**Quick totals (X01).** The hub turns the entry into synthetic darts by a fixed decomposition
(`input: "quick_total"`, `synthetic: true`). An entry no dart sequence can give is `422 impossible_total`, with
`details.darts_at_double_allowed`. Clients show the entered total of such a visit (`entered_total`, and `total`
on `visit_closed`), never its synthetic darts.

**Corrections after close: amend and send back.** A closed visit is never reopened. A seat corrects its own most
recent closed visit with `POST match/{id}/visit/{visit_no}/amend`, carrying the full corrected content
(`{ darts }`, or `{ total }` in X01). Only visits of the current leg can be amended, and nothing after
`match_finished`. A leg-ending visit can still be amended until the first dart or total of the next leg is
stored or a visit of the next leg is closed (an empty visit closed as a pass included); from then on its leg is
final (`leg_final`).

- While no dart or total of any later visit, by any seat, is stored, the amend is applied at once
  (`200 { "applied": true, ... }`) in casual and rated matches alike, also when the thrower's own next visit
  already exists (the leg winner who starts the next leg). After that, in a casual match it is still applied at
  once until the thrower's own next visit opens (its `turn` is stored), as long as the replay keeps every later
  stored visit valid and does not change whether or by whom the leg was won; in a rated match it is not.
  Otherwise it becomes a request (`202 { amend_id, lapses_at }`) that the opponent accepts or declines
  (`POST match/{id}/amend/{amend_id}/accept`, `/decline`; the requester may `/cancel`). A request lapses after `limits.amend_request_seconds` (default 120) seconds, when its leg ends or
  when the match finishes. Play is never stopped by a request.
- **Send back** ("Back"): during the turn that follows a visit, the other seat's player may send that visit back
  to its thrower to be fixed with `POST match/{id}/visit/{visit_no}/send-back`
  (`202 { send_back_id, lapses_at }`); once per visit. The thrower then fixes it with an amend, which is applied
  at once, or answers that the darts were right with `POST match/{id}/send-back/{send_back_id}/keep`. The sender
  may `/cancel`. It lapses as a request does.
- One amend request or send back is pending per match at a time. Each seat has `limits.amend_requests_per_seat`
  (default 5) of them per match (`429 amend_limit`).
- An applied amend stores `visit_amended`, which carries every visit from the amended one on with its new
  outcome (`void` for a visit the replay made impossible), the new `score`, `state` and every seat's match trust.
  Clients replace those visits; no resync call exists.

**Manual ways on for an auto seat.** A stuck takeout or a failed scorer is always recoverable: Next (close with
`closed_by: "manual"`), "My board is clear" (`PUT match/{id}/board` with `override: true`, which opens a
`waiting_clear` turn), or claiming the seat as `manual`. The first two are stored, shown to the opponent and
counted as edits.

**Presence.** A seat is `online` while its input client has an open match stream (or closed it less than 20
seconds ago), `away` when that client reported `POST match/{id}/presence` `{ "state": "away" }` (its page is
hidden), `offline` after that, and `unknown` after a hub restart until its client reconnects. Presence is shown
to the opponent; it never decides a result.

**Claim, resign, abort, expiry.**

| Call or event | When | Result |
|---|---|---|
| `POST match/{id}/claim` | The other seat is up and its visit is not complete, and: in an untimed match (`timeouts: "claim"`), it stored nothing for `limits.claim_seconds` (default 300) seconds; in a timed match (`timeouts: "forfeit"`), its visit or idle clock has passed (see **Timed matches**) | `claim`, the claimant wins; otherwise `not_now`, `claim_too_early` |
| `POST match/{id}/resign` | While the match is `live` | `resign`, the other seat wins |
| `POST match/{id}/abort` | Before the first dart or quick total is recorded and before any visit closes (also while `starting`; locked even if dart 1 is deleted, exposed as `can_abort`) | `abort`, which counts for nothing; later `not_now`, `abort_too_late` |
| The hub | No durable event for `limits.expire_hours` (default 12) hours | `expired`, no winner |
| The hub | Not started in time, or more than `limits.events_per_match` (default 20000) events | `abort` with `by: "hub"`, after a `notice` |
| Tied leg | A leg ends without a winner (`leg_won` with `winner: null`) | In a single-leg match that does not require a winner, the match ends as `draw` (`winner: null`, `by: "hub"`); otherwise the leg is replayed with the next starter |

**Two options of league matches.** A hub accepts them only for the matches of a league; anywhere else the answer is
`422 rules_invalid`, with the path `/format/max_legs` or `/round_limit`. Without them everything is as before.

- **An even number of legs: `rules.format.max_legs`** (2 to 20, even, without sets; `legs_to_win` is then half of it
  plus 1). The match ends when a seat has `legs_to_win` legs, or when `max_legs` legs are played. Equal legs are then a
  draw: `match_finished` with `result: "draw"`, `winner: null` and `by: "hub"`.
- **A round limit: `rules.round_limit`** (10 to 50). When both seats have thrown that many visits in a leg and nobody has
  won it, the hub decides the leg. X01: the seat with fewer points left wins. Cricket: the seat with more points wins; with
  level points, or with `scoring: "no_score"`, the seat with more marks. If they are still level, the hub draws a coin.
  `leg_won` then has the member `by`: `round_limit` or `coin`. The leg in `match_full` has the same `by`, and
  `by_limit: true`. An ordinary leg has neither.

A client that does not know these members can ignore them: `winner`, `score` and `result` say all it needs.

**Timed matches.** Once `capabilities.quick_match` is `true`, every new hub match is timed (`timeouts: "forfeit"`;
matches created before that keep `timeouts: "claim"`). A timed match opens a ready window of `limits.ready_seconds`
(default 300) seconds from creation (`ready_deadline`), with an overall start timeout of
`limits.timed_start_timeout_seconds` (default 900) seconds covering the ready window and any bull-up. In a timed
match, a client MUST call `POST match/{id}/ready` only on the player's own action (never automatically on opening
the match), and `POST match/{id}/abort` is refused (`409 not_now`, `timed_match`). Every new timed match uses a
fixed turn clock of `limits.timed_visit_seconds` (default 300) seconds (`visit_seconds`, with no choice for the
creator), running from when the turn first becomes `open` (`turn.deadline`). While a turn waits for a clear board
(`status: "waiting_clear"`) in a visit that has never opened, an **idle clock** of `limits.claim_seconds` (default
300) seconds runs from that visit's first `turn` event (`idle_deadline` in `MatchView`; moved only by a send back
or restart grace, never by events of the up seat). A complete visit is never forfeited or claimed against; the hub
closes it after `limits.complete_close_seconds` (default 60) seconds. In a timed match, `POST match/{id}/claim`
succeeds only when the other seat is up, its visit is not complete, and its visit or idle clock has passed (taking
any send-back extension into account; `claim_too_early` before). If the ready window runs out, or the up seat's
visit or idle clock runs out while its visit is not complete, the hub stores a durable `ready_timeout` or
`turn_timeout` notice and ends the match with `result: "forfeit"`, `winner` set to the other seat and `by: "hub"`
(or `abort` with `winner: null` and `by: "hub"` if neither seat pressed Ready).

**Rematch.** Within `limits.rematch_seconds` (default 600) seconds after `match_finished`, either player calls
`POST match/{id}/rematch` to make an offer (`rematch_offered` carries `{ by, expires_at }`). An unanswered offer
expires after `limits.rematch_offer_seconds` (default 60) seconds, capped at the end of the rematch window, emitting
a durable `rematch_expired` (`{ by }`) event; either player may offer again while the rematch window stays open.
The same call from the other player while an offer is open accepts and creates the new match (`rematch_accepted`
names it). No rematch follows an abort or an expiry.

**Chat in a match.** Phrases are codes from `chat_phrases` in `GET /api/v0`, rendered into words by the client; typed
text is allowed only while the capability `chat` is `true` and the hub allows it for the match. Chat is for the
match's players only, never watchers, and stays open while the match is `starting` or `live` and for
`limits.chat_after_match_seconds` (default 600) seconds after it ends. A chat line is never a match command and
carries no `seq`.

**Matches of more than two seats.** When `capabilities.multi_seat` is `true`, an open match may have 3 to 8 seats
(bounded by the game's player limit and `limits.open_match_seats_max`). A match of more than two seats is never rated
(`pool: null`). While 3 or more seats are active, a resign, claim or turn forfeit retires that seat (`seat_retired`)
instead of ending the match, and the turn order and future leg starters skip retired seats; when only 2 active seats
remain, the next resign, claim or forfeit ends the match and the last active seat wins. `match_finished` and finished
summaries carry `placings` (`[{ seat, place }]`, ordered by finishing position with shared places for tied active
seats and retired seats placed last in reverse retirement order). An amend request that needs consent is answered by
the next active seat in turn order.

## 12. Calls

Every public call, generated from the API data in the order of its groups. "Auth" is the call's class: `none`
(anyone; no credential is read), `member` (any valid token), `scope` (a token with the scope of the "Scope"
column, `403 insufficient_scope` otherwise), `token` (a token acting on itself) or `input` (no credential; an
OAuth protocol input such as a code is in the body). "Device" says whether a device token can make the call. "When"
says whether the call is part of this version (`now`) or comes later (`later`); a call named in the prose
but not in the table is designed for v0.2 and not yet served. The
request and response schemas of each call are in the OpenAPI document under its `operationId`, the id the data
gives the call.

**Calls (generated).**

<!-- BEGIN GENERATED:routes by conformance/gen-match.mjs from conformance/lib/match-api; do not edit -->

| Method | Path | Auth | Scope | Device | When | What it does |
|---|---|---|---|---|---|---|
| **Meta** | | | | | | |
| GET | `/healthz` | none | - | no | now | Liveness: answers while the process runs. |
| GET | `/version` | none | - | no | now | Build and environment of the running hub. |
| GET | `/source` | none | - | no | now | The source code of the running hub, as a tarball. |
| GET | `/api/v0` | none | - | no | now | The capabilities document: version, build, capabilities, rules catalogue, pools, limits and sign-in methods. |
| **Auth** | | | | | | |
| GET | `/.well-known/oauth-authorization-server` | none | - | no | now | RFC 8414 metadata |
| POST | `/oauth/device` | none | - | no | now | Starts a device flow; 10 per IP per 10 minutes |
| POST | `/oauth/token` | input | - | no | now | Issues a token |
| POST | `/oauth/revoke` | input | - | no | now | RFC 7009; possession of the token is enough |
| DELETE | `/api/v0/token` | token | any valid token | yes | now | Revokes the token used for this request |
| PATCH | `/api/v0/device` | token | `board:device` | yes | now | `{ name? }`; keeps the calling installation's `devices` record current and answers it. The name a player sees for an approved link stays the one shown at approval |
| **Account** | | | | | | |
| GET | `/api/v0/account` | scope | `profile:read` | yes | now | Own account. With the session: everything, including first and last name, avatar and settings |
| GET | `/api/v0/account/follows` | scope | `challenge:write` | yes | now | The pick-list: `{ favourites: [user reference], recent_opponents: [user reference] }`. `recent_opponents` = the 20 most recent distinct opponents from the user's matches that were not aborted, newest first; deleted users, blocked users (either direction) and users already in `favourites` are left out |
| GET | `/api/v0/user/{handle}` | member | any valid token | yes | now | A member's profile: id, handle, display name, avatar, default board format, games played, ratings, edits, ability, band and tournament record; nothing else. An unknown or released handle, a deleted account and an account that blocked the caller are `404` |
| GET | `/api/v0/user/{handle}/stats` | member | any valid token | yes | now | Stats with scope `all` (own, or the member shows stats to members) or `shared` (only the matches against the caller); `403` when neither holds |
| GET | `/api/v0/user/{handle}/matches` | member | any valid token | yes | now | Finished matches newest first, as the caller may see them: `members` matches and the matches the caller played in; the caller's own list also holds their uploaded local games (`kind: "local"`) |
| **Challenge** | | | | | | |
| POST | `/api/v0/challenge` | scope | `challenge:write` | yes | now | A challenge by code and link, or with `to` (a handle) a direct challenge. `board_types` (default `board_format`) says which board types may accept. `rated: true` and `listed: true` only once the hub reports the capabilities `ratings` and `seeks` |
| GET | `/api/v0/challenge` | scope | `challenge:write` | yes | now | The caller's open challenges, sent and received, newest first |
| GET | `/api/v0/challenge/{code}` | scope | `challenge:write` | yes | now | The challenge object, to show the rules, the bull rule and the formats before accepting. An unknown or expired code is 404 and counts as a miss |
| POST | `/api/v0/challenge/{code}/accept` | scope | `challenge:write` | yes | now | Accepts with the caller's board format, which the challenge's `board_types` must allow; creates the match in status `starting` |
| POST | `/api/v0/challenge/{code}/decline` | scope | `challenge:write` | yes | now | The target of a direct challenge declines it |
| POST | `/api/v0/challenge/{code}/cancel` | scope | `challenge:write` | yes | now | The sender withdraws an open challenge |
| GET | `/api/v0/stream/events` | scope | `match:read` | yes | now | The account stream: `hello` on every connection, then the challenge and match events of the user, every line with `seq: null`; there is no `since` |
| POST | `/api/v0/seek` | scope | `seek:write` | yes | later | An open seek: lives while the response stays open (a blank first line, then keep-alive lines); a quick seek (`quick`) pairs by preset and mutual tolerance into a timed match (`bull_up`); a plain seek (`rules` and `rated`) pairs with the oldest equal seek (`throw_order` is `random`) |
| GET | `/api/v0/lobby` | scope | `seek:write` | yes | later | The open seeks as counts, without handles, the waiting quick seeks (`quick`) and the listed challenges the caller may join, newest first; filters `game`, `rated` and `board_format` (default: the profile's board format) |
| **Match** | | | | | | |
| GET | `/api/v0/match/{id}` | scope | `match:read` | yes | now | The match view plus `stats`: the per-leg rows and the per-match rollup, once a leg has ended. `?visits=all` adds the visits of every leg |
| GET | `/api/v0/match/{id}/stream` | scope | `match:read` | yes | now | The match stream: `match_full` or, with an accepted `?since=<seq>`, `resumed`; then presence, board status and the durable events |
| GET | `/api/v0/match/{id}/log` | scope | `match:read` | yes | now | Every durable event the caller may see, from `seq` 1 (or after `?since=`), as a finite NDJSON response |
| POST | `/api/v0/match/{id}/seat/claim` | scope | `match:play` | yes | now | Makes the calling credential the seat's input client and records the input kind, the scorer description and the board format (fixed by the first claim); the answer carries the open visit when it is this seat's |
| POST | `/api/v0/match/{id}/ready` | scope | `match:play` | yes | now | The seat's input client is ready; when every seat is ready the match starts (`match_started`, `leg_started` and the first `turn` in one commit) or opens the bull-up (`bull_up_started`). A ready is not withdrawn; only another rig in a league match takes it back (`seat_not_ready`) |
| POST | `/api/v0/match/{id}/bull-up` | scope | `match:play` | yes | later | Sends one bull-up dart for the open round (`{ round, dart }`), or confirms/contests a pending manual 25 or bull (`{ round, contest }`). First dart is hidden until both seats throw |
| PUT | `/api/v0/match/{id}/board` | scope | `match:play` | yes | now | The seat's board report: darts in the board and whether the scorer is ready. A clear and ready report opens a turn that waits for a clear board; `override: true` ("My board is clear") opens it whatever the report says and counts as an edit |
| POST | `/api/v0/match/{id}/presence` | scope | `match:play` | yes | now | The seat's input client is away or back; shown to the opponent while the input client holds a match stream. Nothing is stored |
| POST | `/api/v0/match/{id}/stray` | scope | `match:play` | yes | now | Darts thrown outside a visit (1 to 9), from the seat's input client at any time while the match is live. Each is stored as a `stray_dart` event, never scored, and makes the seat's board dirty. An id already stored as a stray is ignored; one that is in a visit is `dart_already_used`. Answers how many were stored and how many were only counted (beyond 6 during one visit of the match) |
| PUT | `/api/v0/match/{id}/visit/{visit_no}/darts` | scope | `match:play` | yes | now | The canonical whole-list call: the open visit's darts as the client sees them, with a `rev` higher than the stored one (a lower or equal `rev` answers the stored visit with `stale: true`). The hub diffs the list into `dart`, `dart_updated` and `dart_removed`; while the turn waits for a clear board the darts are stored as strays (`202`) |
| POST | `/api/v0/match/{id}/visit/{visit_no}/dart` | scope | `match:play` | yes | now | Appends one dart to the open visit with the next `rev`; an id already in the visit is `dart_already_used` |
| POST | `/api/v0/match/{id}/visit/{visit_no}/dart/{dart_id}` | scope | `match:play` | yes | now | Changes one stored dart of the open visit (the body's id is the path's) with the next `rev` |
| POST | `/api/v0/match/{id}/visit/{visit_no}/total` | scope | `match:play` | yes | now | The X01 quick total: `{ points, darts_used, checkout, bust, darts_at_double? }` for the caller's open visit. The hub turns it into synthetic darts that replace the visit's list with the next `rev`, and the visit keeps the entered total. Another game answers `per_dart_required`; a total no darts give answers `impossible_total` with `details.darts_at_double_allowed` |
| POST | `/api/v0/match/{id}/visit/{visit_no}/close` | scope | `match:play` | yes | now | Closes the caller's open visit: `takeout` when the scorer saw the darts pulled, `manual` when the player pressed Next. The darts count as they stand; the call is idempotent by `visit_no` (the caller's own visit that is already closed answers the stored visit) |
| POST | `/api/v0/match/{id}/visit/{visit_no}/amend` | scope | `match:play` | yes | now | Corrects the caller's most recent closed visit of the current leg with the full corrected list (`darts`) or, for X01, a quick total (`total`). The leg is replayed. Applied at once (`200`, `visit_amended`) while no dart of a later visit is stored (a casual match allows more); otherwise a request the opponent answers (`202`, `amend_requested`). A fix of a visit sent back is applied at once |
| POST | `/api/v0/match/{id}/amend/{amend_id}/accept` | scope | `match:play` | yes | now | The opponent accepts the pending amend request from any credential: the rules are checked again and the amend is applied (`amend_resolved` with `accepted`, then `visit_amended`), or the request resolves as `expired` when the visit can no longer be amended. A resolved request answers its outcome |
| POST | `/api/v0/match/{id}/amend/{amend_id}/decline` | scope | `match:play` | yes | now | The opponent declines the pending amend request: `amend_resolved` with `declined`; the visit stays as it is. A resolved request answers its outcome |
| POST | `/api/v0/match/{id}/amend/{amend_id}/cancel` | scope | `match:play` | yes | now | The requester withdraws the pending amend request: `amend_resolved` with `cancelled`. A resolved request answers its outcome |
| POST | `/api/v0/match/{id}/visit/{visit_no}/send-back` | scope | `match:play` | yes | now | Back: the other seat's player sends the thrower's most recent closed visit back to be fixed, during the turn that follows it, once per visit (`202`, `visit_sent_back`). The thrower fixes it with the amend call (applied at once) or keeps it; it lapses after 120 s. Counted with the amend requests |
| POST | `/api/v0/match/{id}/send-back/{send_back_id}/keep` | scope | `match:play` | yes | now | The thrower keeps the visit sent back ("The darts were right"): `send_back_resolved` with `kept`. A resolved send back answers its outcome |
| POST | `/api/v0/match/{id}/send-back/{send_back_id}/cancel` | scope | `match:play` | yes | now | The sender withdraws the send back: `send_back_resolved` with `cancelled`. A resolved send back answers its outcome |
| POST | `/api/v0/match/{id}/resign` | scope | `match:play` | yes | now | Resigns a live match from any credential of a player: the match ends with result `resign` and the other seat wins. Answers the summary of the finished match |
| POST | `/api/v0/match/{id}/abort` | scope | `match:play` | yes | now | Leaves (aborts) a match before the first dart or quick total is recorded (also while it is starting): result `abort`, no winner, and the match counts for nothing. Once any dart is recorded (even if deleted) or a visit closes, it answers `abort_too_late` (the player resigns instead) |
| POST | `/api/v0/match/{id}/claim` | scope | `match:play` | yes | now | Claims the win against the seat the match is waiting on: that seat is up, its visit is not complete, and no durable event of that seat has been stored for 300 seconds. The claimant wins with result `claim`; otherwise `claim_too_early` |
| POST | `/api/v0/match/{id}/rematch` | scope | `match:play` | yes | now | Offers a rematch within 10 minutes of `match_finished` (`rematch_offered`, expiring after 60 s with `rematch_expired`); the other player calling accepts (`rematch_accepted`) and creates the new match, status `starting`, first seat swapped. Refused after abort/expiry or a block |
| POST | `/api/v0/match/{id}/video/token` | scope | `match:read` | yes | later | Mints short-lived TURN ICE servers for an 18+ player of a starting or live match: `role: camera` only for the caller's seat, `viewer` only for another seat |
| POST | `/api/v0/match/{id}/video/signal` | scope | `match:read` | yes | later | Relays one ephemeral WebRTC `video_signal` event (payload at most 8 KB) to the addressed player's match streams. Nothing is stored |
| POST | `/api/v0/match/{id}/video/state` | scope | `match:read` | yes | later | Reports board-view camera (`on`/`off`) or viewer (`receiving`/`not_receiving`) state. Stores a durable `board_view` event on change within rate and per-seat limits; records `received: true` in the snapshot once any viewer reports `receiving` |
| POST | `/api/v0/match/{id}/chat` | scope | `match:play` | yes | later | Sends one preset phrase or typed chat line in a match while it is starting, live or within 10 minutes of finishing. Typed text requires a browser session and every player opted in |
| POST | `/api/v0/match/{id}/chat/mute` | scope | `match:play` | yes | later | Mutes or unmutes another seat's chat lines for the caller's streams in this match (in memory for the life of the room; the muted player is never told) |
| **Stats** | | | | | | |
| GET | `/api/v0/user/{handle}/ratings` | member | any valid token | yes | later | A member's pool ratings and rating history newest first; another member sees the whole history only when the member shows stats to members, otherwise the matches against the caller |
| GET | `/api/v0/leaderboard/{pool}` | member | any valid token | yes | later | The leaderboard of a pool, by rating descending then handle: rank, handle and rating of the members with a rated match there who have not opted out |
| POST | `/api/v0/local-games` | scope | `stats:write` | yes | later | Uploads one finished local game of a linked player as unrated personal history |
| **Open-match** | | | | | | |
| POST | `/api/v0/open-match` | scope | `challenge:write` | yes | later | Creates an open-match listing (public or unlisted) holding p1 for the creator. |
| GET | `/api/v0/open-matches` | member | any valid token | yes | later | Lists open public listings the caller may join, newest first, at most 50. |
| GET | `/api/v0/open-match/{code}` | member | any valid token | yes | later | Returns one open-match listing by its 6-character code. |
| POST | `/api/v0/open-match/{code}/ready` | scope | `challenge:write` | yes | later | Claims a place and holds an NDJSON Ready stream until the open match fills or closes. |
| POST | `/api/v0/open-match/{code}/cancel` | scope | `challenge:write` | yes | later | Cancels an open-match listing (creator only); a repeated cancel answers 200 with the cancelled object. |

<!-- END GENERATED:routes -->

Reads of a match are open to its players, and to other members only when the match's `visibility` is `members`
(`403 private_match` otherwise). Every state-changing match call needs a credential of a player of the match
with `match:play` (`403 forbidden` otherwise). There is no user search: a player is reached by handle, by
challenge code or link, or from the Favourites and recent opponents.

**Quick seeks.** When `capabilities.quick_match` is `true`, `POST /api/v0/seek` also accepts a quick-seek body
`{ "quick": "<preset>", "board_format": "steel" | "soft" }`, where `<preset>` is a quick preset id from `presets`
in `GET /api/v0` (`x01_501` or `cricket_200`). Including `rules`, `rated` or `board_types` alongside `quick` is
refused (`422 invalid`). If no compatible opponent arrives within `limits.quick_seek_max_seconds` (default 300)
seconds, the hub closes the seek stream with `going_away` (`reason: "no_match"`, `reconnect: false`).

**Tournaments.** When `capabilities.tournaments` is `true`, the tournament list and bracket are open to members,
and entry (`join` and `leave`) is by browser session. When a bracket match is created for a player, the call
arrives as `tournament_call` on the account stream and as a non-durable `tournament_call` notice on any open match
stream (carrying `tournament`, `node`, `match` and `ready_due_at`). A tournament match is timed
(`timeouts: "forfeit"`, `play_kind: "tournament"`, with `tournament` on the match summary) and has no rematch.

**Open matches.** When `capabilities.open_matches` is `true`, members can create an open match listing (public or
unlisted, 2 to 8 seats; `POST /api/v0/open-match`), list public open matches (`GET /api/v0/open-matches`), read a
listing by code (`GET /api/v0/open-match/{code}`), hold a place via the Ready stream
(`POST /api/v0/open-match/{code}/ready`), cancel their own listing (`POST /api/v0/open-match/{code}/cancel`) and
invite friends (`POST /api/v0/open-match/{code}/invite`). A public listing appears in `GET /api/v0/open-matches`
while its creator holds seat `p1`; an unlisted listing is reached only by its code, link or a friend invite.

## 13. Events

Envelope, `seq` and resume rules: section 5. Objects: section 10. "Durable" says whether the event is stored and
numbered; `notice` is durable for match-wide notices and ephemeral when it is meant for one viewer. In the
`data` column a member with `?` may be absent, and `null` means the data is `null`.

**Match stream events (generated).**

<!-- BEGIN GENERATED:events-match by conformance/gen-match.mjs from conformance/lib/match-api; do not edit -->

| Event | Durable | `data` | Sent when |
|---|---|---|---|
| `match_full` | no | `{ match, last_seq, reset?, rules_build, build, server_time }` | First line of a stream without an accepted `since` (section 5). `reset: true` tells the client to discard its state. `rules_build` is the **running hub's** value (the code that produced `state`), not the one stored on the match |
| `resumed` | no | `{ last_seq }` | First line of a stream with an accepted `since` |
| `seat_changed` | yes | `{ seat, input, scorer, board_format, board_format_source, trust }` | A `seat/claim` changed a seat's input client, input kind, scorer description or board format, including before the start |
| `seat_ready` | yes | `{ seat }` | A seat called `ready` |
| `match_started` | yes | `{ first_seat, match }` | Every seat is ready; the status becomes `live` |
| `leg_started` | yes | `{ leg_no, set_no, starter, score, state }` | A leg begins, the first one included |
| `turn` | yes | `{ seat, visit_no, leg_no, set_no, status, deadline, override? }` | A visit is created for the seat that is up, and again (same `visit_no`) whenever its status changes between `waiting_clear` and `open`. `override: true` marks the change made by "My board is clear" |
| `dart` | yes | `{ dart, visit, score, state }` | A new dart id entered the open visit. `visit`, `score` and `state` are provisional while the visit is open |
| `dart_updated` | yes | `{ dart, visit, score, state }` | A stored dart of the open visit changed (`corrected_from` holds the score before) |
| `dart_removed` | yes | `{ dart, visit, score, state }` | A stored dart id left the open visit's list; `dart` is the record as it was |
| `stray_dart` | yes | `{ dart, seat, visit_no } or { seat, visit_no, overflow }` | One event per stray dart (never scored; shown to the opponent as "threw while waiting"). The first 6 strays of a seat during one visit of the match are stored; further ones are only counted, and one summary event with `overflow: n` is stored when that visit closes |
| `visit_closed` | yes | `{ visit, seat, leg_no, set_no, closed_by, score, state, trust, total? }` | The visit closed. `closed_by` is `takeout`, `manual` or `hub`. `trust` maps every seat to its match trust after the close, for example `{ "p1": "auto", "p2": "manual" }`. For a quick-total visit `total` is the entered quick-total object, equal to `visit.entered_total`, and clients show it instead of the synthetic darts. `score` and `state` are the committed ones |
| `leg_won` | yes | `{ leg_no, set_no, winner, visit_no, by? }` | In the transaction that closes the leg's last visit (or applies an amend), never on the dart |
| `set_won` | yes | `{ set_no, winner }` | In the same transaction, after `leg_won`; emitted only when the rules have `sets_to_win` above 1 |
| `amend_requested` | yes | `{ amend_id, visit_no, by, darts?, total?, lapses_at }` | An amend needs the opponent's consent. `by` is the requesting seat. Play is not stopped |
| `amend_resolved` | yes | `{ amend_id, outcome }` | The request was answered or withdrawn, or it lapsed (after 120 s, when its leg ended, or when the match finished) |
| `visit_sent_back` | yes | `{ send_back_id, visit_no, seat, by, lapses_at }` | The other seat sent the thrower's (`seat`) visit back to be fixed. Play is not stopped; the hub does not reopen the visit |
| `send_back_resolved` | yes | `{ send_back_id, outcome }` | The thrower fixed the visit (then `visit_amended` follows) or kept it, the sender withdrew, or it lapsed (as an amend request) |
| `visit_amended` | yes | `{ visit_no, by, amend_id, send_back_id, darts, visits, score, state, trust }` | An amend was applied (at once, on accept with `amend_id`, or after a send back with `send_back_id`). `darts` is the amended visit's new list; `visits` holds it and every later visit (`void` if impossible), which clients replace. `trust` is every seat's match trust after the amend. Followed, if changed, by `leg_won`, `set_won`, `match_finished`, or `leg_started` and `turn` |
| `match_finished` | yes | `{ result, winner, by, score, match, placings? }` | In the transaction that ends the match: the close of the last visit, an amend that ends it, a draw after the last leg of an even-leg league match, a resign, a claim, a forfeit by the hub (a ready or turn clock of a timed match), an abort, or the 12-hour expiry job. The stats rows and, with ratings, the rating job are produced in that transaction |
| `rematch_offered` | yes | `{ by, expires_at? }` | A player offered a rematch; `expires_at` is when the offer expires (`rematch_offer_seconds`, capped at the match rematch window) |
| `rematch_expired` | yes | `{ by }` | The open rematch offer expired without being accepted; either player may offer again while the rematch window stays open |
| `rematch_accepted` | yes | `{ match }` | The other player accepted; the new match exists in status `starting` |
| `notice` | yes; no when sent to one viewer | `{ code, message, details?, challenge?, request?, tournament?, node?, match?, ready_due_at? }` | Codes in section 6 |
| `hidden` | yes | `null` | Stands in for a durable event the viewer may not see |
| `presence` | no | `{ seat, state }` | After the first line of every stream, and on change (section 11 defines the states). Presence is sent only inside a match the viewer is in |
| `board_status` | no | `{ seat, darts_in_board, ready, not_ready_reason, dirty, fresh }` | After the first line of every stream, and on every board report |
| `going_away` | no | `{ reason, reconnect }` | The hub is about to end this stream. `reconnect` is `true` only for `restart` |
| `board_view` | yes | `{ seat, camera, viewer }` | A seat's board camera or viewer reception state changed |
| `video_signal` | no | `{ seat, peer, to, kind, payload }` | Ephemeral WebRTC board-view signal relayed to the addressed player |
| `chat` | no | `{ id, seat, phrase } or { id, seat, text }` | A player sent a chat line; to the players' streams only, never to watchers, a viewer who muted the seat or a viewer with a block with its player; the backlog follows the first line |
| `bull_up_started` | yes | `{ mode, rounds }` | Both seats are ready in a match with `throw_order: "bull_up"`; the bull-up begins before `match_started` |
| `bull_up_thrown` | yes | `{ seat, round }` | A seat threw the first dart of the open bull-up round; the dart stays hidden until both seats have thrown |
| `bull_up_round` | yes | `{ round, darts, outcome, contest_by?, contest_until? }` | Both darts of the bull-up round are revealed with the round outcome (`p1`, `p2` or `tie`); when held for contest, `contest_by` and `contest_until` are set, and a held tie emits a final `bull_up_round` without them when the next round opens |
| `bull_up_contested` | yes | `{ seat, round }` | The opponent contested a manual 25 or bull; the round opens again |
| `bull_up_result` | yes | `{ first_seat, by }` | The bull-up decided `first_seat` (by `bull_up` or `coin`); `match_started`, `leg_started` and `turn` follow in the same transaction |
| `seat_retired` | yes | `{ seat, reason }` | A seat of a match with 3 or more active seats left play by a resign, a claim or a turn forfeit; play goes on |
| `seat_not_ready` | yes | `{ seat }` | The `ready` of a seat was taken back before the start, because its player checked in with another rig; the seat claims and calls `ready` again |

<!-- END GENERATED:events-match -->

**Order within one command.** At the start, `match_started`, `leg_started` and `turn` come together after the
last `seat_ready`. A visit that wins a leg gives `visit_closed`, `leg_won`, `set_won` when a set ends, then
`leg_started` and `turn`, or `match_finished`; any other close gives `visit_closed` and the next seat's `turn`.
A dart never produces `leg_won`, `set_won` or `match_finished`.

**`going_away` reasons.** `restart` (`reconnect: true`: reconnect and resume), `revoked` (the credential was
revoked: stop), `replaced` (the same credential opened one stream too many: stop), `match_over` (the rematch
window is over: stop), `no_match` (a quick seek found no opponent in time; sent only on the seek response: stop,
the player may seek again), `filled` (every place in the open match is taken or unavailable), `cancelled` (the open
match was cancelled by its creator), `expired` (the open match expired before filling), `left` (the holder's place
ended because another match became live). Clients MUST treat an unknown reason as a stop unless `reconnect` is `true`.

**Account stream events (generated).** Every account stream event carries `seq: null`. `match_started`,
`match_finished`, `notice` and `going_away` have the same name and data as on the match stream.

<!-- BEGIN GENERATED:events-account by conformance/gen-match.mjs from conformance/lib/match-api; do not edit -->

| Event | `data` | Sent when |
|---|---|---|
| `match_started` | `{ first_seat, match }` | Every seat is ready; the status becomes `live` |
| `match_finished` | `{ result, winner, by, score, match, placings? }` | In the transaction that ends the match: the close of the last visit, an amend that ends it, a draw after the last leg of an even-leg league match, a resign, a claim, a forfeit by the hub (a ready or turn clock of a timed match), an abort, or the 12-hour expiry job. The stats rows and, with ratings, the rating job are produced in that transaction |
| `notice` | `{ code, message, details?, challenge?, request?, tournament?, node?, match?, ready_due_at? }` | Codes in section 6 |
| `going_away` | `{ reason, reconnect }` | The hub is about to end this stream. `reconnect` is `true` only for `restart` |
| `hello` | `{ user, build, rules_build, server_time, challenges, matches, friends?, friend_requests?, notices_unread?, fixtures?, tournament? }` | First line of every connection. `challenges` = the user's open challenges, sent and received; `matches` = the user's matches in status `starting` or `live` |
| `challenge` | `{ challenge }` | A new open challenge involves the user: a direct challenge received, or one the user created on another device |
| `challenge_updated` | `{ challenge }` | Its status changed to `accepted` (then `challenge.match` is set and the client opens that match), `declined`, `cancelled` or `expired` |
| `seek_matched` | `{ match }` | The user's seek was paired. Also the last line of the `seek` response |
| `friend_request` | `{ request }` | A friend request was sent; to the target and the sender |
| `friend_request_updated` | `{ request }` | A request was accepted, declined or cancelled, or a block closed it; never at expiry or account deletion; each side sees only its own view |
| `friend_presence` | `{ user, state }` | A friend's online state changed; only to accepted friends, only while the friend shows it |
| `user_notice` | `{ notice }` | A persistent in-app notice was stored for the user |
| `fixture_updated` | `{ fixture }` | The user checked in for this league match, took another rig, or made the match by it, perhaps on another device; the client asks for the fixture again. Nothing is stored |
| `tournament_call` | `{ tournament, node, match, ready_due_at }` | A bracket match was created for the user; `ready_due_at` is the match's ready deadline. Never mailed |
| `match_invite` | `{ open_match, from }` | A friend invited the user to an open match; `from` is the inviter, the creator or a place holder |

<!-- END GENERATED:events-account -->

**Open-match Ready stream events (generated).** Every Ready stream event carries `seq: null`.

<!-- BEGIN GENERATED:events-open-match by conformance/gen-match.mjs from conformance/lib/match-api; do not edit -->

| Event | `data` | Sent when |
|---|---|---|
| `going_away` | `{ reason, reconnect }` | The hub is about to end this stream. `reconnect` is `true` only for `restart` |
| `open_match_state` | `{ places_taken, seats }` | After the first line of a Ready stream and whenever a place is taken or freed; counts only |
| `open_match_filled` | `{ match }` | The last place was taken and the match exists with every seat claimed and ready; the last line |

<!-- END GENERATED:events-open-match -->

## 14. Client rules

These rules bind every client. The reference client library implements them.

**Requests and retries.** Send `AnyDart-Client` and a `User-Agent` everywhere (section 8) and credentials only
in the `Authorization` header (section 4). Send a new `Idempotency-Key` with each state-changing command and
retry it on a network error, `502`, `503` or `504` only, with the same key, giving up after 30 seconds
(section 7, which also allows a visit-pinned `429` retry on visit close after `Retry-After`). An answer whose
content type is neither JSON nor NDJSON is an edge answer, never a hub error.

**Reading a stream.**

1. Read the body as bytes with a line buffer; a browser client SHOULD use `res.body.getReader()` and a
   `TextDecoder`, which every browser engine supports.
2. One JSON object per line; skip blank lines (keep-alives).
3. **Stall detection:** `limits.stream_dead_seconds` (default 20) seconds without any byte means the stream is
   dead; abort it and reconnect.
4. **Reconnect** with a backoff of 1 second doubling to 30 seconds, with +/- 20 % jitter; reset the backoff once a
   new stream has delivered its first line. A browser client reconnects at once when the network comes back and
   when the page becomes visible again.
5. Resume a match stream with `since=<last seq>`; accept `match_full` instead at any time; apply the gap rule
   (section 5). Rebuild the account stream state from `hello`.
6. On opening: `401` means signed out; `403` and `404` stop and report; `426` means update; `429` and `503` wait
   `Retry-After`, then back off.
7. Keep within the stream caps. A browser tab SHOULD hold one long-lived stream: the match stream on a match
   screen (it carries the notices that screen needs), the account stream elsewhere.

**After every reconnect** an auto seat's input client re-sends its board report, and a client with an open
visit sends its whole local list with the next `rev` right after the first line (an equal list changes nothing;
`stale: true` gives the stored list; `visit_not_open` means the visit closed meanwhile). A client that lost its
local list takes the open visit from `match_full`.

**The reducer.** A client keeps its match view by folding events into it: `match_full` replaces the view, each
durable event changes it, and `visit_amended` replaces the visits it carries. A client whose view lacks the
earlier visits of a leg whose end an amend withdraws opens the stream again without `since`. Unknown events and
members are ignored.

**What every seat's input client does.**

1. Classifies darts by when they landed and sends strays with the stray call (section 11).
2. Re-sends the board report after every reconnect (auto seats).
3. Keeps dart ids stable and never reuses one; sets `source` and `corrected_from`.
4. Names `visit_no` in every visit call and raises `rev` on every change of the list.
5. Closes the visit on takeout (`closed_by: "takeout"`) or on Next (`closed_by: "manual"`).
6. On every auto seat, offers the three manual ways on: Next, "My board is clear", and scoring by hand.
7. Strips the scorer's vendor member `x`, and every per-camera raw value, from darts before sending.
8. Reports a simulated scorer honestly with `scorer.mode: "sim"` in the claim; a rated match refuses it
   (`not_now`, `simulated_input`).

### Client conformance rules

The table below is generated from `conformance/lib/match-api/client-rules.mjs` and lists the rules that the test kit checks (`node anydart-conform.mjs match-client`, [`../conformance/`](../conformance/README.md)).

<!-- BEGIN GENERATED:client-rules by conformance/gen-match.mjs from conformance/lib/match-api; do not edit -->

| Rule | Level | Applies | Spec | Requirement | Exercised when |
|---|---|---|---|---|---|
| **M1** | MUST | `always` | §4 | Credentials travel only in Authorization: Bearer (never in URL userinfo, query, or non-OAuth JSON body; RFC OAuth body fields on /oauth/* exempt). | First authenticated request. |
| **M2** | MUST / SHOULD | `always` | §3, §8 | Non-empty User-Agent on every call; valid Content-Type on every body; AnyDart-Client SHOULD be sent and MUST match ^[a-z0-9_-]{1,40}/[A-Za-z0-9._-]{1,40}$ when present. | First request with a body. |
| **M3** | MUST | `always` | §3, §10, §12, §15 | Every request path, query, and JSON body matches the closed Match API and Scorer schemas (including Dart, QuickTotal, Rules, and body/dart byte limits); zero v0.1 removed paths. | Setup plus at least one scoring call validate. |
| **M4** | MUST | `always` | §7 | Valid Idempotency-Key on every non-GET call except idempotency: false routes; fresh key per logical command; never reused with different method, path, or body (429 visit-close retry may reuse or mint a fresh key). | At least 2 state-changing calls run. |
| **M5** | MUST | `always` | §7 | Retries 502, 503 (waiting >= Retry-After), 504, and mid-request drop with the identical Idempotency-Key; never retries 400/401/403/404/409/422; on 429 visit close stops or waits >= max(1, Retry-After) s while that visit stays open. | All four transient retries (503, 502, 504, mid-request drop), a 409 non-retry check, and a 429 visit-close check complete. |
| **M6** | MUST | `always` | §6, §7, §8 | Survives a non-JSON 502 edge page (text/html), a 503 with an unknown error code (handled by status and retried), and a 409 with an unknown not_now reason (handled cleanly without retrying). | All three unknown-response probes (502 HTML, 503 unknown code, 409 unknown reason) run. |
| **M7** | SHOULD | `always` | §9 | Calls GET /api/v0 before playing and does not call endpoints whose advertised capability is false. | GET /api/v0 observed before match play. |
| **M8** | MUST | `always` | §11 | Completes challenge accept or create, POST match/{id}/seat/claim (valid input, board_format, and ScorerDescription when auto, with honest mode: sim if simulated), and POST match/{id}/ready. | match_started received after valid claim and ready. |
| **M9** | MUST | `always` | §5, §8, §13, §14 | Opens GET match/{id}/stream, handles match_full, skips blank keep-alive lines, accepts hidden durable events, and ignores unknown event types and extra fields without disconnecting. | match_full, hidden, and unknown probe event delivered while stream stays connected. |
| **M10** | MUST | `always` | §5, §14 | After going_away restart reconnects after backoff (>= 200 ms) with ?since=<last_seq>; re-sends open visit on non-reset mid-visit resume (per-dart); resets state cleanly on match_full { reset: true }. | Reconnect with ?since= after going_away restart and match_full { reset: true } handling run (plus mid-visit open-visit re-send for per-dart clients). |
| **M11** | MUST | `always` | §5, §14 | Detects a durable seq gap on the match stream and reopens GET match/{id}/stream without since to take a fresh match_full. | No-since reopen completes after injected seq gap. |
| **M12** | MUST | `always` | §5, §8, §14 | Stops reconnecting with zero further credential calls on 426 client_too_old, 401 unauthorized, or going_away reconnect: false (revoked/unknown); stops reconnecting that ended stream on replaced or match_over. | Selected fatal-end probe completes with zero further calls on that credential. |
| **M13** | MUST | `always` | §11, §14 | Names the active visit_no on every visit call; for PUT /visit/{n}/darts rev strictly increases within the visit and adopts stored rev on 200 { stale: true, visit }. | Visit 1 scoring completes (plus stale: true adoption for per-dart PUT clients). |
| **M14** | MUST | `per-dart` | §10, §11, §14 | Dart IDs stay stable across in-visit edits and are never reused across visits, removals, or strays; valid source (never auto on a manual seat), corrected_from on corrected darts, and score.total === score.segment * score.multiplier. | Darts sent across at least 2 visits. |
| **M15** | MUST | `per-dart` | §10, §14 | Raw JSON Dart request bodies contain no forbidden vendor or camera fields (x, evidence, analytics, views, or per-camera raw keys), checked before hub-side trimming. | First dart write validated. |
| **M16** | MUST | `always` | §11 | Closes its own open visit with valid closed_by (takeout or manual), never closes another seat or a later visit (including after 429), and never treats the match as finished before visit_closed / match_finished. | At least 1 visit closes cleanly. |
| **M17** | MUST | `auto-current` | §11, §14 | Sends valid PUT /board reports to clear waiting_clear turns and re-sends PUT /board after every stream reconnect while seat input is auto. | Initial waiting_clear opens and post-reconnect PUT /board observed. |
| **M18** | MUST | `auto-current` | §11, §14 | Sends darts arriving outside an open visit via POST /stray (never PUT /visit/{n}/darts on a closed or opponent visit) and handles 202 { stray: true } races cleanly. | POST /stray succeeds during opponent turn. |
| **M19** | MUST | `auto-current` | §11, §14 | Manual ways on for an auto seat: manual Next visit close, PUT /board with override: true when a turn opens waiting_clear with a stray dart left in the board, and (when an interactive UI is present) switching the seat to manual during an open visit. | Manual Next close and waiting_clear override run (plus switching to manual for interactive clients); a first manual Next counts even if answered 409. |
| **M20** | MUST | `always` | §11, §13 | Stays in sync across valid casual amendment flows (send-back + resolve, immediate amend, and post-next-turn amend_requested + resolve); any client-initiated amend/send-back payloads validate. | All 3 amendment flows complete and client stays synced. |
| **M21** | MUST | `quick-total` | §11, §13 | Validates POST /visit/{n}/total against QuickTotal rules and quick-total decomposition checks (and shows entered_total rather than synthetic darts). | At least 1 POST /total succeeds. |
| **M22** | MUST | `always` | §8, §11, §13 | Zero state-changing match calls after match_finished (except optional POST /rematch; reads, open rematch stream, and in-flight calls allowed); completes match using neutral score when rules_build differs. | Match finishes cleanly under a non-matching rules_build. |
| **O1** | MUST | `oauth` | §4 | PKCE authorization code flow sends code_challenge_method=S256, non-empty state, allowed redirect URI, and valid 43-128 char code_verifier on /oauth/token. | PKCE flow completes when OAuth checks are enabled. |
| **O2** | MUST | `oauth` | §4 | Device Flow honours interval, increases wait on slow_down, and stops cleanly on access_denied or expired_token. | Device Flow polling checks complete when OAuth checks are enabled. |

<!-- END GENERATED:client-rules -->

## 15. Names that are not in v0.2

A hub neither accepts nor emits these in v0.2, and they will not be reused with another meaning.

**Reserved from the v0.1 draft:** the routes `match/{id}/visit/{n}/confirm`, `match/{id}/visit/{n}/dispute`,
`match/{id}/visit/{n}/resolve`, `match/{id}/pause`, `match/{id}/resume`,
`match/{id}/evidence`, `match/{id}/video/token`, `pairing` and `referee*`; the events
`visit_open`, `visit_submitted`, `visit_confirmed`, `visit_disputed`, `visit_resolved`, `player_presence`,
`video_signal` and `challenge_canceled`; the header `X-On-Behalf-Of`; the scopes
`tournament:join`, `tournament:run` and `referee`.

**Reserved and not emitted in v0.2:** the events `match_paused` and `match_resumed`; the match status `paused`.

**Not used:** `match/{id}/undo` and an event `visit_reopened` (a closed visit is never reopened; corrections are
amends); the paths `match/{id}/visit/darts`, `match/{id}/dart`, `match/{id}/dart/{dart_id}` and
`match/{id}/visit` without a visit number; the account stream names `match_start` and `match_finish`;
`match/{id}/confirm` and an event `match_finishing`; a `match_resync` event (`visit_amended` carries what a
client needs); a WebSocket binding at `/api/v0/ws` (the capability `websocket` is `false`). Later versions add
features behind the capabilities of section 9.

## 16. Changes from v0.1

v0.1 was a first draft that no hub implemented. v0.2 replaces it as a whole. The main changes:

| v0.1 | v0.2 |
|---|---|
| One event stream per token; a second one closed the first | A seat has one input client and any number of read streams, within the caps of section 5 |
| A turn flow with submit, confirm and dispute calls, a pause, `/undo`, chat, evidence and video calls | The visit lifecycle of section 11: clear-board start, strays, whole-list visit calls with `rev`, close, amend and send back. The old calls are reserved (section 15) |
| `POST match/{id}/dart` and `POST match/{id}/visit` without a visit number | Every visit call names `visit_no` |
| Streams also over WebSocket; an AsyncAPI document planned | NDJSON over HTTPS only; no WebSocket binding and no AsyncAPI document in v0.2 |
| Five trust levels and `min_trust` | Match trust `auto` or `manual` per seat; more levels later, behind `min_trust` |
| Anonymous spectators for public matches | Every stream and every read needs a credential |
| `capabilities` as a list of names | `capabilities` as a map of every name to `true` or `false` |
| Per-stream `seq` | `seq` per match, consecutive for every viewer, with `hidden` |
| Free-form errors and `409 not_now` with a reason | One error body, a fixed catalogue of codes and `not_now` reasons (section 6) |
| Objects sketched by example | Objects defined by the JSON Schema; calls by the OpenAPI document |

## 17. Added since the first public version

The version is still v0.2: everything here is an addition, and nothing was removed or renamed (section 8).

**29 December 2026**

- League matches over an even number of legs, which can end in a draw: `rules.format.max_legs` (section 11).
- A round limit for the legs of league matches: `rules.round_limit`, with `by` in `leg_won` and `by` and `by_limit` in a
  leg (section 11).
- More values in the lists of the schema, all for leagues: notices, results, awards and reports to the staff of a league.
- Corrected: section 15 said that the result `draw` is not used in v0.2. It is, as sections 10 and 11 say.
