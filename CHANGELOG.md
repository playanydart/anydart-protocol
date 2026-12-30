# Changelog

## 31 December 2026

- **Hub API v0.2, a draft for comment** (`spec/hub-api-v0.md`): three ways to connect an app, two of them without a server; how a
  service opens accounts to players of other makers' apps; and a service that signs for another maker's players. Passes and
  messages are as in v0.1. Section 16 lists every change. Still nobody runs it, and there is no test for it.
- The Scorer Protocol, the Match API, the test kit and the SDK are unchanged.

## 30 December 2026

- **Hub API v0.1, a draft for comment** (`spec/hub-api-v0.md`): a player with an account at one service plays on a hub run by
  somebody else, without a second account, and the result goes back. Nobody runs it yet, there is no test for it, and
  anything in it may change. Section 13 holds the questions where an answer helps most.
- The Scorer Protocol, the Match API, the test kit and the SDK are unchanged. Section 11 of the Hub API lists what the next
  version of the Match API has to change for it.

## 29 December 2026

Only additions; the Scorer Protocol is unchanged, and so is what the test kit asks of a scorer.

- **Match API v0.2**: league matches over an even number of legs (`max_legs`), which can end in a draw, and a round limit
  for a leg (`round_limit`, with `by` and `by_limit`). Section 17 of the specification lists them. Corrected: section 15
  said that the result `draw` is not used.
- **Test kit 0.4.1**: the new members in its data of the Match API. The checks are the same.
- **SDK 0.2.1**: the new members in the types and in `matchReducer`, and `retry` as an option of one call.

## 28 December 2026, first public version

- **Scorer protocol, draft v0.5** (wire version 2, path `/anydart`, DNS-SD `_anydart._tcp`). v0.5 adds, all optional
  and backwards compatible: formalized `inputs` (`button`), `outputs` (`highlight` with per-target `#RRGGBB` colours,
  `play_effect`, `set_light`), and `control` (`restart`) profiles in flat `hello.profiles` format. v0.4 adds, all
  optional and backwards compatible: `miss_kind` (a bounce-out has no position), `agreement`, `not_ready_reason` `stopped`
  and `reset_required`, takeout `trigger: reset`, per-camera calibration health and the `camera_moved` warning,
  corrections made in the scorer's own app sent as `dart_updated`, fair-play guidance, the `placed` flag, the
  `views` profile, and the requirement tables of section 18. Earlier drafts: v0.3 (tiers, profiles,
  vendor extensions, the session log format), v0.2 (no game concepts in the scorer).
- **Match API v0.2**: the client API of a hub (OAuth sign-in for third-party clients, NDJSON streams with resume,
  challenges, the visit lifecycle with amend and send back, the error catalogue), with its JSON Schema and
  OpenAPI document.
- **Test kit 0.4.0** (`conformance/`): scorer, host and session-log conformance modes, Match API client rules and
  checker library (`conformance/lib/match-client/`), a demo scorer to try it against, and a passing session log
  (`conformance/examples/`); the compatibility levels and listed qualities of scorer spec section 18.6.
- **SDK 0.2.0** (`sdk/js/`): the JavaScript client of the Match API.
- **Starters for scorer builders**: the scorer side of the protocol in JavaScript (`sdk/scorer-js/`) and a very small
  scorer in Python (`sdk/scorer-python/`).
- **Governance** (`GOVERNANCE.md`): who runs AnyDart, four promises that are in force, and draft rules for changes.
