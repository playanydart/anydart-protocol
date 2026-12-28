# Starter for scorer builders: JavaScript

You detect darts; [`scorer.mjs`](scorer.mjs) does the talking. It is the scorer side of the AnyDart Scorer Protocol:
greeting, status, corrections, takeout and reconnects. Your program makes three calls:

| When | Call |
|---|---|
| A dart landed | `scorer.dart({ position: [x, y] })` in mm from the bull (x right, y up), or `scorer.dart({ score })`. A bounce-out: `scorer.dart({ missKind: 'bounce_out' })` |
| The darts were pulled | `scorer.takeout()` |
| It cannot score, or can again | `scorer.setState('not_ready', 'camera_lost')`, `scorer.setState('ready')` |

[`example.mjs`](example.mjs) is a whole scorer that takes darts from the keyboard. Node 20 or later:

    npm ci
    node example.mjs            # then type T20, S5, OUT ...

Test it with the kit, in a second terminal:

    cd ../../conformance && npm ci
    node anydart-conform.mjs scorer ws://127.0.0.1:8777/anydart

It ends with "All checks without darts passed".

Before you share your scorer:

- Say in `capabilities` only what it really does. `positions` and `removal_detection` are on unless you turn them off.
- Change `vendor`: `exp` is for experiments. Register a name in [`vendors.md`](../../spec/vendors.md).
- Web pages are refused, so that no website can add darts. To let a web app in, name its address:
  `allowedOrigins: ['https://app.example']`.
- It listens on this computer only. With `host: '0.0.0.0'` every device in your network can connect, and add and change
  darts. The specification recommends a pairing code ([scorer spec](../../spec/scorer-protocol-v0.md), section 2), but how an
  app sends it is not defined yet, and the starter has none. So open it only in a network that you trust.
- A level needs a session with real darts too (`--throw`).

Apache-2.0. The rules: [scorer spec](../../spec/scorer-protocol-v0.md), section 18.
