# Vendor namespace registry (draft)

Short names for vendor extensions (`x_<name>_<message>` messages, `"x": { "<name>": ... }` fields), so two vendors
never collide. See [`scorer-protocol-v0.md`](scorer-protocol-v0.md) section 15.3. Experiments use `x_exp_` and
need no entry.

To register: open an issue with the form "Register a name for your additions", or a pull request that adds a row, at https://github.com/playanydart/anydart-protocol. Names are lowercase letters and digits, 2-16 characters.

| Name | Vendor | Contact | Extensions documented at |
|---|---|---|---|
| `anydart` | The standard itself (used by the starter in `sdk/scorer-js/`) | hello@anydart.com | `status.x.anydart.scorer`: scorer fields learned after `hello` (e.g. `version` / firmware) |
| `exp` | Reserved: experiments, never registered (the test kit's own scorer uses it) | — | — |
