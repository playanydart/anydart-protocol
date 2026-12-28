# Contributing

Issues and pull requests are welcome at https://github.com/playanydart/anydart-protocol: questions about the spec, cases it doesn't
cover, bugs in the test kit or the SDK, and fixes. If you build a scorer or a host and something is unclear, an issue is the
right place to ask. Everything there is public, so write to hello@anydart.com about anything confidential. How we treat each
other: [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md).

## Licence of contributions (inbound = outbound)

What you contribute is licensed under the licence of the file you change: the specification text under
CC-BY-4.0, the schemas, the OpenAPI document, the test kit, the SDK and the starters under Apache-2.0 ([`REUSE.toml`](REUSE.toml)
says which is which). You keep your copyright.

## Sign-off (DCO)

Every commit carries a `Signed-off-by:` line, which certifies the [Developer Certificate of
Origin](https://developercertificate.org/): you wrote the change, or have the right to submit it under the
licence above. `git commit -s` adds the line.

## Changing the spec, the kit or the SDK

Some files are generated, so the spec, the schemas and the kit can't disagree:

| To change | Edit | Then run (in `conformance/`) |
|---|---|---|
| Scorer requirements (scorer spec section 18, the scorer schema) | `conformance/lib/rules.mjs` | `node gen.mjs` |
| The Match API (its schema, the OpenAPI document, the generated tables of the match spec, the SDK's `types.d.ts` and `api-data.js`) | `conformance/lib/match-api/` | `node gen-match.mjs` |
| Anything else in the specs | The Markdown itself, outside the `BEGIN GENERATED` / `END GENERATED` blocks | |

`npm test` in `conformance/` checks that every generated file is current and runs the kit against its own
reference scorer and host.

## Registering a vendor namespace

Open an issue with the form "Register a name for your additions", or a pull request that adds a row to
[`spec/vendors.md`](spec/vendors.md) (scorer spec section 15.3).

## What happens with a change

Issues and pull requests are discussed here, in public. The files of this repository are generated from the source in which the
standard is kept. Accepted changes are carried into the next published version, with your authorship and sign-off kept. How a change is decided: [`GOVERNANCE.md`](GOVERNANCE.md).
