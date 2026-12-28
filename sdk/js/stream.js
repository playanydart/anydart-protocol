// SPDX-License-Identifier: Apache-2.0
// @ts-check
// The one NDJSON stream reader of the SDK: reading, the dead timer, the
// reopening with backoff, protocol errors, the answers on opening, the going_away rules and the handle;
// the match stream rules (first line, `since`, the gap rule), the account stream's `hello`
// and the browser lifecycle (`online`, `visibilitychange`, the close of a hidden tab's stream; Match API section 5).

import { HubApiError, backoffDelay, newIdempotencyKey, readAnswer } from './http.js';

/** @import { Timers, Random } from './http.js' */

export const STREAM_DEFAULTS = { deadMs: 20000, backoffBaseMs: 1000, backoffMaxMs: 30000, jitter: 0.2,
  maxLineBytes: 4194304, hiddenCloseMs: 30000 };

/**
 * @typedef {{ type: string, at: string, seq: number | null, data: any }} StreamEvent
 * @typedef {'connecting' | 'open' | 'waiting' | 'paused' | 'closed'} StreamState
 * @typedef {{ reason: string, error?: HubApiError }} StreamEnd
 *   reason: 'unauthorized' | 'refused' | 'client_too_old' | 'eof', or the `reason` of a going_away line
 *   that does not ask for a reconnect ('replaced', 'revoked', 'match_over', or a later one).
 *   'eof' is used only with `autoReconnect: false`: without `error` the response ended cleanly; with
 *   `error` the stream failed (without reconnect)
 * @typedef {{ visibilityState: string, addEventListener: Function, removeEventListener: Function }} StreamDocument
 * @typedef {{ addEventListener: Function, removeEventListener: Function }} StreamWindow
 * @typedef {{
 *   url: string,                        // absolute, or a path of the page's own origin in a browser; without `since`
 *   kind?: 'plain' | 'match' | 'account',   // default 'plain'
 *   method?: 'GET' | 'POST',            // default 'GET'
 *   body?: unknown,                     // JSON body of a POST stream (a seek)
 *   headers?: () => Record<string, string> | Promise<Record<string, string>>,   // called before every attempt
 *   credentials?: 'omit' | 'same-origin' | 'include',
 *   fetch?: typeof fetch, timers?: Timers, random?: Random,
 *   onEvent: (event: StreamEvent) => void,
 *   onLine?: (blank: boolean) => void,  // every complete line, keep-alive lines included
 *   onState?: (state: StreamState, info: { attempt: number, waitMs?: number, error?: HubApiError }) => void,
 *   onEnd?: (end: StreamEnd) => void,   // called once, when the stream will not be reopened; not after close()
 *   autoReconnect?: boolean,            // default true; false: the end of the response is an onEnd with the reason 'eof'
 *   since?: number | null,              // match kind only
 *   lifecycle?: 'browser' | 'none',     // default 'browser' when `env.document` exists, else 'none'
 *   env?: { document?: StreamDocument, window?: StreamWindow },   // default: the globals
 *   hiddenCloseMs?: number,             // default STREAM_DEFAULTS.hiddenCloseMs (30000)
 *   deadMs?: number, backoffBaseMs?: number, backoffMaxMs?: number, jitter?: number, maxLineBytes?: number
 * }} StreamOptions
 *   kind 'match': the first line is `match_full` or `resumed`; `since` is the last seq the caller already
 *   holds (or null); the gap rule. kind 'account': the first line is `hello`. lifecycle 'browser':
 *   reconnect at once on `online` and when the page becomes visible; a stream hidden for `hiddenCloseMs`
 *   is closed (state `paused`) until the page is visible again.
 * @typedef {{
 *   close(): void,                      // ends the stream for good; no callback after it returns
 *   reconnectNow(): void,               // from 'waiting' or 'paused': open at once; otherwise nothing
 *   resync(): void,                     // match kind: close and reopen without `since`
 *   readonly state: StreamState,
 *   readonly lastSeq: number | null
 * }} StreamHandle
 */

/** The messages of the client-side codes (`errors.clientCodes` of the API data; the same text as http.js). */
const MESSAGES = {
  edge_blocked: 'The network answered instead of AnyDart. Try again.',
  network_error: 'AnyDart could not be reached.',
};

/** @type {Timers} */
const DEFAULT_TIMERS = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(/** @type {any} */ (handle)),
  now: () => Date.now(),
};

/**
 * One connection: its own AbortController, its dead timer, and whether its first line was seen. Once
 * `gone`, nothing more of it is dispatched.
 * `sawFirst` (match and account kinds): its first event line was accepted. `sentSince`: the `since` it was opened with.
 * @typedef {{ controller: AbortController, dead: unknown, deadLive: boolean, gone: boolean, sawLine: boolean,
 *   sawFirst: boolean, sentSince: number | null }} Conn
 */

/** The gap streak resets after this many durable events in order. */
const GAP_STREAK_RESET = 50;

/** @param {unknown} cause @param {number} attempts @returns {HubApiError} */
function networkError(cause, attempts) {
  return new HubApiError(MESSAGES.network_error, { code: 'network_error', status: 0, attempts, cause });
}

/** Opens the stream at once. @param {StreamOptions} options @returns {StreamHandle} */
export function openStream(options) {
  const timers = options.timers ?? DEFAULT_TIMERS;
  const random = options.random ?? Math.random;
  /** @type {typeof fetch} */
  const doFetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const deadMs = options.deadMs ?? STREAM_DEFAULTS.deadMs;
  const backoffBaseMs = options.backoffBaseMs ?? STREAM_DEFAULTS.backoffBaseMs;
  const backoffMaxMs = options.backoffMaxMs ?? STREAM_DEFAULTS.backoffMaxMs;
  const jitter = options.jitter ?? STREAM_DEFAULTS.jitter;
  const maxLineBytes = options.maxLineBytes ?? STREAM_DEFAULTS.maxLineBytes;
  const method = options.method ?? 'GET';
  const hasBody = options.body !== undefined;
  const autoReconnect = options.autoReconnect ?? true;
  const kind = options.kind ?? 'plain';
  const hiddenCloseMs = options.hiddenCloseMs ?? STREAM_DEFAULTS.hiddenCloseMs;
  const env = options.env ?? { document: globalThis.document, window: globalThis.window };
  const browser = (options.lifecycle ?? (env.document ? 'browser' : 'none')) === 'browser';
  /** The page's document and window when the browser lifecycle is on. */
  const doc = browser ? env.document : undefined;
  const win = browser ? env.window : undefined;

  // The match kind: the last durable seq seen, whether the next opening sends `since`,
  // the gaps in a row and the events in order since the last gap.
  /** @type {number | null} */
  let lastSeq = kind === 'match' ? options.since ?? null : null;
  let useSince = true;
  let gapStreak = 0;
  let inOrder = 0;

  /** @type {StreamState} */
  let state = 'connecting';
  /** Consecutive failed attempts. */
  let attempt = 0;
  /** @type {Conn | null} */
  let current = null;
  /** @type {unknown} */
  let waitTimer = null;
  let waitLive = false;
  /** @type {unknown} */
  let hiddenTimer = null;
  let hiddenLive = false;

  /** @param {StreamState} next @param {{ attempt: number, waitMs?: number, error?: HubApiError }} info */
  function setState(next, info) {
    state = next;
    options.onState?.(next, info);
  }

  /** @param {Conn} conn */
  function startDeadTimer(conn) {
    stopDeadTimer(conn);
    conn.deadLive = true;
    conn.dead = timers.setTimeout(() => {
      conn.deadLive = false;
      fail(conn, networkError(new Error(`no byte for ${deadMs} ms`), attempt + 1));
    }, deadMs);
  }

  /** @param {Conn} conn */
  function stopDeadTimer(conn) {
    if (!conn.deadLive) return;
    conn.deadLive = false;
    timers.clearTimeout(conn.dead);
  }

  /** Aborts a connection; no further line of it is dispatched. @param {Conn} conn */
  function abort(conn) {
    if (conn.gone) return;
    conn.gone = true;
    stopDeadTimer(conn);
    conn.controller.abort();
  }

  function clearWait() {
    if (!waitLive) return;
    waitLive = false;
    timers.clearTimeout(waitTimer);
  }

  /** Enters `waiting` for `waitMs`, then reopens. @param {number} waitMs @param {HubApiError} [error] */
  function wait(waitMs, error) {
    waitLive = true;
    waitTimer = timers.setTimeout(() => {
      waitLive = false;
      connect();
    }, waitMs);
    setState('waiting', error ? { attempt, waitMs, error } : { attempt, waitMs });
  }

  /**
   * The rows whose next state is `waiting`: abort, `waitMs = max(minWaitMs, delay(attempt))`,
   * `attempt += 1`. Without reconnect the stream ends instead with the reason 'eof' and this error.
   * @param {Conn} conn @param {HubApiError} [error] @param {number} [minWaitMs]
   */
  function fail(conn, error, minWaitMs = 0) {
    if (conn.gone || conn !== current) return;
    if (!autoReconnect) {
      end(conn, error ? { reason: 'eof', error } : { reason: 'eof' });
      return;
    }
    abort(conn);
    const waitMs = Math.max(minWaitMs, backoffDelay(attempt, backoffBaseMs, backoffMaxMs, jitter, random));
    attempt += 1;
    wait(waitMs, error);
  }

  /**
   * The rows whose next state is `closed` (not `close()`): abort, `onState('closed')`, then `onEnd(end)`.
   * A connection already given up (`gone`, e.g. by the dead timer while its refusal body was read) ends
   * nothing.
   * @param {Conn} conn @param {StreamEnd} info
   */
  function end(conn, info) {
    if (conn.gone || conn !== current || state === 'closed') return;
    abort(conn);
    clearWait();
    stopLifecycle();
    current = null;
    setState('closed', info.error ? { attempt, error: info.error } : { attempt });
    options.onEnd?.(info);
  }

  /**
   * After a `going_away` line was delivered: `reconnect: true` reopens after `delay(0)` with `attempt = 1`;
   * `reconnect: false`, or any `going_away` without reconnect, ends with its reason.
   * @param {Conn} conn @param {any} data
   */
  function goingAway(conn, data) {
    const reason = typeof data?.reason === 'string' ? data.reason : 'going_away';
    if (!autoReconnect || data?.reconnect !== true) {
      end(conn, { reason });
      return;
    }
    abort(conn);
    const waitMs = backoffDelay(0, backoffBaseMs, backoffMaxMs, jitter, random);
    attempt = 1;
    wait(waitMs);
  }

  /**
   * An opening that is not `200` NDJSON: the row of its status.
   * @param {Conn} conn @param {Response} res @param {HubApiError} error
   */
  function refused(conn, res, error) {
    const { status } = res;
    if (status === 401) end(conn, { reason: 'unauthorized', error });
    else if (status === 426) end(conn, { reason: 'client_too_old', error });
    else if (status === 429 || status === 503) {
      const header = (res.headers.get('retry-after') ?? '').trim();
      const retryAfter = error.retryAfter ?? (/^\d+$/.test(header) ? Number(header) : 0);
      fail(conn, error, retryAfter * 1000);
    } else if (status >= 400 && status <= 499) end(conn, { reason: 'refused', error });
    else fail(conn, error);
  }

  /**
   * Opens a new connection: state `connecting`. A page still hidden (e.g. `reconnectNow()` or `resync()` in
   * `paused`) starts the hidden timer again, so this connection is closed after `hiddenCloseMs` too.
   */
  function connect() {
    clearWait();
    if (current) abort(current);
    /** @type {Conn} */
    const conn = {
      controller: new AbortController(),
      dead: null,
      deadLive: false,
      gone: false,
      sawLine: false,
      sawFirst: false,
      sentSince: kind === 'match' && useSince && lastSeq !== null ? lastSeq : null,
    };
    current = conn;
    setState('connecting', { attempt });
    void send(conn);
    if (doc?.visibilityState === 'hidden') startHidden();
  }

  /** @param {Conn} conn */
  async function send(conn) {
    // close() or a new connect() from inside onState('connecting'): headers() is not called.
    if (conn.gone) return;
    /** @type {Record<string, string>} */
    const headers = { Accept: 'application/x-ndjson' };
    if (hasBody) {
      headers['Content-Type'] = 'application/json';
      headers['Idempotency-Key'] = newIdempotencyKey();
    }
    try {
      Object.assign(headers, options.headers ? await options.headers() : {});
    } catch (err) {
      fail(conn, networkError(err, attempt + 1));
      return;
    }
    if (conn.gone) return;
    startDeadTimer(conn);
    /** @type {RequestInit} */
    const init = {
      method,
      headers,
      body: hasBody ? JSON.stringify(options.body) : undefined,
      // The hub never redirects a stream; a 3xx is an edge answer.
      redirect: 'manual',
      signal: conn.controller.signal,
    };
    if (options.credentials !== undefined) init.credentials = options.credentials;
    /** @type {Response} */
    let res;
    try {
      res = await doFetch(urlFor(conn), init);
    } catch (err) {
      fail(conn, networkError(err, attempt + 1));
      return;
    }
    if (conn.gone) {
      res.body?.cancel().catch(() => {});
      return;
    }
    const type = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    if (res.status !== 200 || type !== 'application/x-ndjson') {
      /** @type {HubApiError} */
      let error;
      if (res.status >= 400) {
        try {
          await readAnswer(res, 'json', attempt + 1);
          error = new HubApiError(MESSAGES.edge_blocked, { code: 'edge_blocked', status: res.status, attempts: attempt + 1 });
        } catch (err) {
          error = err instanceof HubApiError ? err : networkError(err, attempt + 1);
        }
      } else {
        res.body?.cancel().catch(() => {});
        error = new HubApiError(MESSAGES.edge_blocked, { code: 'edge_blocked', status: res.status, attempts: attempt + 1 });
      }
      refused(conn, res, error);
      return;
    }
    await read(conn, res);
  }

  /** Reading. @param {Conn} conn @param {Response} res */
  async function read(conn, res) {
    if (!res.body) {
      fail(conn);
      return;
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    for (;;) {
      /** @type {ReadableStreamReadResult<Uint8Array>} */
      let chunk;
      try {
        chunk = await reader.read();
      } catch (err) {
        fail(conn, networkError(err, attempt + 1));
        return;
      }
      if (conn.gone) {
        reader.cancel().catch(() => {});
        return;
      }
      if (chunk.done) {
        // The response ended with no going_away seen: reopen with the backoff.
        fail(conn);
        return;
      }
      startDeadTimer(conn);
      buf += decoder.decode(chunk.value, { stream: true });
      let at = buf.indexOf('\n');
      while (at !== -1) {
        let line = buf.slice(0, at);
        buf = buf.slice(at + 1);
        if (line.endsWith('\r')) line = line.slice(0, -1);
        dispatch(conn, line);
        if (conn.gone) return;
        at = buf.indexOf('\n');
      }
      if (buf.length > maxLineBytes) {
        protocolError(conn, `a line longer than ${maxLineBytes} bytes`);
        return;
      }
    }
  }

  /** The request URL of a connection: `since=<sentSince>` appended with `?` or `&`. @param {Conn} conn */
  function urlFor(conn) {
    if (conn.sentSince === null) return options.url;
    return options.url + (options.url.includes('?') ? '&' : '?') + 'since=' + conn.sentSince;
  }

  /** @param {Conn} conn @param {string} what */
  function protocolError(conn, what) {
    // A match stream that broke the protocol owes its caller the full state: no `since` until a match_full.
    if (kind === 'match') useSince = false;
    fail(conn, networkError(new Error(`protocol error: ${what}`), attempt + 1));
  }

  /**
   * The gap rule: abort; reopen without `since`, at once for the first gap in a row,
   * then after `delay(gapStreak - 2)`.
   * @param {Conn} conn
   */
  function gap(conn) {
    useSince = false;
    inOrder = 0;
    gapStreak += 1;
    const error = new HubApiError('gap in the match stream', { code: 'network_error', status: 0, attempts: attempt + 1 });
    if (!autoReconnect) {
      end(conn, { reason: 'eof', error });
      return;
    }
    abort(conn);
    wait(gapStreak === 1 ? 0 : backoffDelay(gapStreak - 2, backoffBaseMs, backoffMaxMs, jitter, random), error);
  }

  /** A `match_full` line: its `last_seq` replaces the client's, lower or not. */
  function takeFull(/** @type {Conn} */ conn, /** @type {StreamEvent} */ event) {
    const seq = event.data?.last_seq;
    if (!Number.isInteger(seq) || seq < 0) {
      protocolError(conn, 'a match_full line without last_seq');
      return false;
    }
    lastSeq = seq;
    useSince = true;
    return true;
  }

  /**
   * The kind's rules for an event line. Returns whether the event is delivered; a refused
   * event has already aborted its connection. The first accepted event line of a match or account
   * connection resets the backoff and reports `open`.
   * @param {Conn} conn @param {StreamEvent} event @returns {boolean}
   */
  function kindRules(conn, event) {
    if (kind === 'plain') return true;
    if (!conn.sawFirst) {
      // going_away is not a first line and not an error: the rule of the table follows its delivery.
      if (event.type === 'going_away') return true;
      if (kind === 'account') {
        if (event.type !== 'hello') {
          protocolError(conn, `a first line ${event.type}, not hello`);
          return false;
        }
      } else if (event.type === 'match_full') {
        if (!takeFull(conn, event)) return false;
      } else if (event.type === 'resumed') {
        if (conn.sentSince === null || event.data?.last_seq !== conn.sentSince) {
          protocolError(conn, `resumed at ${event.data?.last_seq}, not at the since sent (${conn.sentSince})`);
          return false;
        }
      } else {
        protocolError(conn, `a first line ${event.type}, not match_full or resumed`);
        return false;
      }
      conn.sawFirst = true;
      attempt = 0;
      setState('open', { attempt });
      return !conn.gone;
    }
    if (kind === 'account') return true;
    if (event.type === 'match_full') return takeFull(conn, event);
    // seq null: an ephemeral event, delivered; lastSeq does not change.
    if (!Number.isInteger(event.seq)) return true;
    // A durable event or `hidden`: in order, or a gap (also a duplicate or an older seq).
    if (lastSeq !== null && event.seq === lastSeq + 1) {
      lastSeq = event.seq;
      inOrder += 1;
      if (inOrder >= GAP_STREAK_RESET) gapStreak = 0;
      return true;
    }
    gap(conn);
    return false;
  }

  /**
   * Dispatch. The first line of a connection that passes the protocol check (a blank
   * keep-alive line or an event) resets `attempt` and reports `open`; a first line that fails it does not,
   * so an answer that is bad every time backs off.
   * @param {Conn} conn @param {string} line
   */
  function dispatch(conn, line) {
    /** @type {StreamEvent | null} */
    let event = null;
    if (line !== '') {
      /** @type {unknown} */
      let value;
      try {
        value = JSON.parse(line);
      } catch {
        protocolError(conn, 'a line that is not JSON');
        return;
      }
      if (!value || typeof value !== 'object' || Array.isArray(value) || typeof (/** @type {any} */ (value).type) !== 'string') {
        protocolError(conn, 'a line that is not an event');
        return;
      }
      event = /** @type {StreamEvent} */ (value);
    }
    // Plain: the first line that passes the check opens the connection. Match and account: the first event
    // line their rules accept (kindRules); blank lines before it are only keep-alives.
    if (!conn.sawLine && kind === 'plain') {
      conn.sawLine = true;
      attempt = 0;
      setState('open', { attempt });
      if (conn.gone) return;
    }
    if (event === null) {
      options.onLine?.(true);
      return;
    }
    options.onLine?.(false);
    if (conn.gone) return;
    if (!kindRules(conn, event)) return;
    options.onEvent(event);
    if (conn.gone) return;
    if (event.type === 'going_away') goingAway(conn, event.data);
  }

  // The browser lifecycle: listeners from openStream to close() or the end.

  function onOnline() {
    if (state === 'waiting') connect();
  }

  function onVisibilityChange() {
    if (!doc || state === 'closed') return;
    if (doc.visibilityState === 'visible') {
      clearHidden();
      // paused: reopen at once (a match stream with `since`); waiting: reconnectNow().
      if (state === 'paused' || state === 'waiting') connect();
    } else if (doc.visibilityState === 'hidden') startHidden();
  }

  /** One timer of `hiddenCloseMs`; a second `hidden` while it runs does not restart it. */
  function startHidden() {
    if (hiddenLive || state === 'closed') return;
    hiddenLive = true;
    hiddenTimer = timers.setTimeout(() => {
      hiddenLive = false;
      if (doc?.visibilityState !== 'hidden') return;
      if (state !== 'connecting' && state !== 'open' && state !== 'waiting') return;
      clearWait();
      if (current) abort(current);
      setState('paused', { attempt });
    }, hiddenCloseMs);
  }

  function clearHidden() {
    if (!hiddenLive) return;
    hiddenLive = false;
    timers.clearTimeout(hiddenTimer);
  }

  /** Removes the listeners and the hidden timer. */
  function stopLifecycle() {
    clearHidden();
    doc?.removeEventListener('visibilitychange', onVisibilityChange);
    win?.removeEventListener('online', onOnline);
  }

  doc?.addEventListener('visibilitychange', onVisibilityChange);
  win?.addEventListener('online', onOnline);
  connect();

  return {
    close() {
      if (state === 'closed') return;
      state = 'closed';
      clearWait();
      stopLifecycle();
      if (current) abort(current);
      current = null;
    },
    reconnectNow() {
      if (state === 'waiting' || state === 'paused') connect();
    },
    resync() {
      if (state === 'closed') return;
      useSince = false;
      connect();
    },
    get state() {
      return state;
    },
    get lastSeq() {
      return lastSeq;
    },
  };
}
