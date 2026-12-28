# Changelog

## First public version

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
