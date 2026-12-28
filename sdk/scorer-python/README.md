# A very small scorer in Python

[`scorer.py`](scorer.py) is one file, written from the spec alone: the standard library and the
[`websockets`](https://pypi.org/project/websockets/) package. It takes darts from the keyboard, so you can read how a
scorer works before you connect your own detection. Python 3.10 or later:

    python3 -m venv .venv
    . .venv/bin/activate        # Windows: .venv\Scripts\activate
    pip install -r requirements.txt
    python3 scorer.py           # then type T20, S5, OUT ...

Test it with the kit, in a second terminal:

    cd ../../conformance && npm ci
    node anydart-conform.mjs scorer ws://127.0.0.1:8777/anydart

It ends with "All checks without darts passed". A level needs a session with real darts too (`--throw`).

## Connect your own detection

Your camera loop runs in its own thread and makes two calls. Both are safe from any thread:

```python
def detect(board):
    while True:
        seen = my_camera_loop()                       # yours: waits until something happens
        if seen.dart:
            board.dart_seen(position=(seen.x, seen.y))    # mm from the bull: x to the right, y up
        elif seen.empty:
            board.board_empty()                       # the darts were pulled
```

Then, in `main()` at the end of the file, put `await asyncio.to_thread(detect, board)` where `await keyboard(board)` is.

- The scorer works out the score from the place. If you know only the score, call `board.dart_seen(score(20, "triple"))`.
- A camera scorer: set `POSITIONS = True` at the top, so that every dart carries its place, and `kind` to `camera_fixed` or
  `camera_phone`. The Online level needs positions from cameras (and the `health` profile, scorer spec section 16.7, which
  this file does not have).
- Change `vendor` (`exp` is for experiments; register a name in [`vendors.md`](../../spec/vendors.md)).

## Who can connect

Web pages are refused, so that no website can add darts. To let a web app in, name its address in `ALLOWED_ORIGINS`.

The scorer listens on this computer only. If you open it to your network (`"127.0.0.1"` in `main()` becomes `"0.0.0.0"`), every
device there can add and change darts. The specification recommends a pairing code (section 2), but how an app sends it is
not defined yet, and this file has none. So open it only in a network that you trust.

Apache-2.0. The rules: [scorer spec](../../spec/scorer-protocol-v0.md), section 18.
