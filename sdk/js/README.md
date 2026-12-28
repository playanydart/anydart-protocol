# anydart-sdk-js

The JavaScript client of the AnyDart Match API: every call as a function, the NDJSON stream reader with
reconnect and resume, and `matchReducer`, which turns a match stream into the match view. It runs in Node 24
and in current browsers, has no dependencies and contains no rules code and no rendering.

Licence: Apache-2.0.

## Example

A player who holds a personal token with the scopes `match:play match:read challenge:write` accepts a challenge
and follows the match:

```js
import { createClient } from './index.js';

const client = createClient({ baseUrl: 'https://hub.example', client: 'my-board/1', token: process.env.ANYDART_TOKEN });
const { match } = await client.challengeAccept({ code: 'ABCD2345', body: { board_format: 'steel' } });
const watch = client.watchMatch(match.id, {
  onView: (view) => console.log(view.match.status, view.match.score),
  onEnd: (end) => console.log('stream ended:', end.reason),
});
await client.matchSeatClaim({ id: match.id, body: { input: 'manual', board_format: 'steel' } });
await client.matchReady({ id: match.id, body: {} });
// ... later: watch.close();
```

The player types the total of a visit, here 60 with three darts. Call this when they press Next:

```js
async function typedVisit({ points, darts_used = 3, checkout = false, bust = false }) {
  const { turn, viewer } = watch.view().match;
  if (turn?.seat !== viewer.seat || turn.status !== 'open') return;       // not your turn, or not yet
  const visit = { id: match.id, visit_no: turn.visit_no };
  await client.matchVisitTotal({ ...visit, body: { points, darts_used, checkout, bust } });
  await client.matchVisitClose({ ...visit, body: { closed_by: 'manual' } });
}
await typedVisit({ points: 60 });
```

A `409` or a `429` arrives as a `HubApiError`: wait (`retryAfter` seconds, if it is set), look at the turn again, then send
it once more. Totals are for X01; for another game send the darts with `matchVisitDarts`.

Call `client.metaApi()` (`GET /api/v0`) first and offer a feature only when its capability is `true`.

Each call of the API data is a function named after its id (`match.visit.darts` is `matchVisitDarts`). Its
first argument holds the path parameters by name, plus `query` and `body`; the second may set `idempotencyKey`
and `signal`. A stream call returns a handle; a log call resolves the events. `client.call(id, args, opts)` does
the same by id, `client.request(...)` sends any request with the client's headers and retries.

Also exported: `matchReducer`, `initialView`, `openStream`, `newIdempotencyKey`, `stripDart`, `visitDartId`,
`strayDartId`, `nextK`, `rulesBuild`, `RULES_FILE_ROLES`, `HubApiError` and the generated tables (`CALLS`,
`ERROR_CODES`, `NOT_NOW_REASONS`, `NOTICE_CODES`, `CAPABILITIES`). Types are in `types.d.ts`.

## What a client still has to do

The SDK sends the headers, retries with one `Idempotency-Key`, reads and resumes streams and reduces the view.
A seat's input client still has to:

1. Classify darts by when they landed and send strays with `POST match/{id}/stray`.
2. Re-send the board report after every reconnect (auto seats; `onReconnect` of `watchMatch`).
3. Keep dart ids stable and never reuse one (`visitDartId`, `nextK`); set `source` and `corrected_from`.
4. Name `visit_no` in every visit call and raise `rev` on every change of the list.
5. Close the visit on takeout (auto, `closed_by: "takeout"`) or on Next / Submit (manual, `closed_by: "manual"`).
6. On every auto seat, offer the three manual ways: Next (a manual close), "My board is clear"
   (`PUT match/{id}/board` with `override: true`), and scoring by hand (claiming the seat as manual).
7. Strip the scorer's vendor member `x`, and every per-camera raw value, from darts before sending (`stripDart`).
8. Report a simulated scorer honestly: `scorer.mode: "sim"` in the claim (a rated match then refuses it).

## Options

`createClient(options)`:

| Option | Default | Meaning |
|---|---|---|
| `baseUrl` | required | The hub origin, `https://hub.example`; `''` means the page's own origin |
| `client` | required | The `AnyDart-Client` value `<name>/<commit>` |
| `token` | none (the cookie session) | A Bearer token, or a function that returns one |
| `credentials` | `'omit'` with a token, `'same-origin'` without | The `fetch` credentials mode |
| `fetch` | `globalThis.fetch` | |
| `timers`, `random` | the globals, `Date.now`, `Math.random` | For tests |
| `retry` | the table below | The retrying call |
| `stream` | the tables below | Defaults for every stream the client opens |
| `userAgent` | `anydart-sdk-js/<version>` | Node only |

Retries (`retry`): every call, `GET` included, is retried on a network error and on 502, 503 and 504; a
state-changing call keeps the same `Idempotency-Key` for every attempt. No other status is retried: a 429 throws a
`HubApiError` (`rate_limited`) with `retryAfter` set.

| Option | Default |
|---|---|
| `giveUpMs` | 30,000 |
| `attemptTimeoutMs` | 15,000 |
| `backoffBaseMs` | 250 |
| `backoffMaxMs` | 4,000 |
| `jitter` | 0.2 |

Streams (`stream`, `STREAM_DEFAULTS`):

| Option | Default | Meaning |
|---|---|---|
| `deadMs` | 20,000 | No byte for this long: the stream is dead and is reopened |
| `backoffBaseMs` | 1,000 | The first reconnect wait, doubling |
| `backoffMaxMs` | 30,000 | |
| `jitter` | 0.2 | |
| `maxLineBytes` | 4,194,304 | A longer line is a protocol error |
| `hiddenCloseMs` | 30,000 | In a browser: a stream hidden this long is closed until the page is visible |

A match stream resumes with `since` after a reconnect; a gap in `seq` reopens it without `since` (the gap streak
resets after 50 events in order). A stream ends for good, with `onEnd`, on `going_away` `replaced`, `revoked`
or `match_over`, on 401 (`unauthorized`), on 403 or 404 (`refused`) and on 426 (`client_too_old`).

## Errors

Every failed call throws a `HubApiError`:

| Member | Meaning |
|---|---|
| `status` | The HTTP status; 0 when no answer arrived |
| `code` | The catalogue code (`not_now`, `idempotency_mismatch`, ...), the OAuth error string, or a client-side code: `network_error`, `edge_blocked` (an answer that was neither JSON nor NDJSON) |
| `fallback` | The code for `status` alone, for a code this version does not know |
| `reason` | With `not_now` only: why not now (`visit_not_open`, ...) |
| `details`, `reqId`, `retryAfter` | As the hub sent them |
| `oauth` | true when an OAuth endpoint answered `{ error, error_description }` |
| `attempts` | Attempts made |

## The protocol

The calls, events, objects and errors are specified in `spec/match-protocol-v0.md` at the root of this
repository.
