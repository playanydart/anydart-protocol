// SPDX-License-Identifier: Apache-2.0
// @ts-check
// The AnyDart Match API client: `createClient` and the re-exports.

import { CALLS } from './api-data.js';
import { HubApiError, RETRY_DEFAULTS, SDK_VERSION, buildHeaders, buildUrl, newIdempotencyKey, requestWithRetry } from './http.js';
import { STREAM_DEFAULTS, openStream } from './stream.js';
import { initialView, matchReducer } from './reducer.js';

/** @import { Timers, Random } from './http.js' */
/** @import { StreamOptions, StreamHandle, StreamEvent, StreamEnd, StreamState } from './stream.js' */
/** @import { ReducerView } from './reducer.js' */
/** @import { CallArgs, CallResults, Client, MatchSummary, OpenMatchState } from './types.d.ts' */

/**
 * @typedef {{
 *   baseUrl: string,          // the hub origin ('https://hub.example'); '' means same origin (a browser page of the hub)
 *   client: string,           // the AnyDart-Client value '<name>/<commit>'
 *   token?: string | (() => string | null | Promise<string | null>),   // Bearer token; absent: the cookie session
 *   credentials?: 'omit' | 'same-origin' | 'include',   // default 'omit' with a token, 'same-origin' without
 *   fetch?: typeof fetch,     // default globalThis.fetch
 *   timers?: Timers, random?: Random,                   // injectable clock and randomness (tests)
 *   retry?: Partial<typeof RETRY_DEFAULTS>,
 *   stream?: Partial<typeof STREAM_DEFAULTS>,         // defaults for every stream this client opens
 *   userAgent?: string        // Node only; default 'anydart-sdk-js/' + SDK_VERSION
 * }} ClientOptions
 * @typedef {ClientOptions & { isNode: boolean }} ClientContext   the options with defaults filled
 * @typedef {{
 *   method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
 *   path: string,             // 'match/m_.../board' (under /api/v0) or '/oauth/token' (root)
 *   query?: Record<string, string | number | boolean | null | undefined>,
 *   body?: unknown,           // sent as JSON
 *   idempotencyKey?: string | false,   // default: a new key for every non-GET request; false sends none
 *   signal?: AbortSignal,
 *   produces?: 'json' | 'binary',      // default 'json'; 'binary' returns the Response as `body` for a 2xx
 *   retry?: boolean           // default true
 * }} RequestOptions
 * @typedef {{ status: number, body: any, headers: Headers }} RequestResult
 * @typedef {{ idempotencyKey?: string | false, signal?: AbortSignal, retry?: boolean }} CallOptions   the options of one generated call
 * @typedef {Omit<StreamOptions, 'url' | 'headers' | 'credentials' | 'fetch' | 'timers' | 'random'>
 *   & { query?: object }} ClientStreamOptions
 * @typedef {{
 *   request(req: RequestOptions): Promise<RequestResult>,
 *   stream(path: string, options: ClientStreamOptions): StreamHandle,
 *   call<K extends keyof CallArgs>(id: K, args?: CallArgs[K], opts?: CallOptions): Promise<CallResults[K]>,
 *   watchMatch(match: string, handlers: WatchHandlers): MatchWatch,
 *   seek(body: SeekBody, handlers: SeekHandlers): Seek,
 *   openMatchReady(code: string, body: OpenMatchReadyBody, handlers: OpenMatchReadyHandlers): OpenMatchReady,
 *   context: ClientContext
 * }} ClientCore
 *   the hand-written members of the client.
 *   `call`: one call by id; `args` holds the path parameters by name, plus `query` and `body`; it resolves
 *   the parsed body (a 200 or a 202 body), a `Response` for a binary call, the events of a log call
 * @typedef {typeof CALLS[string]} CallEntry   one entry of the call table (api-data.js)
 * @typedef {{
 *   onView: (view: ReducerView, event: StreamEvent) => void,   // after every line that was applied; also a seat_retired of the seat that is up, with needs_full
 *   onReconnect?: (view: ReducerView) => void,   // after the first line of every connection but the first
 *   onEnd?: (end: StreamEnd) => void,
 *   onState?: (state: StreamState, info: object) => void,
 *   view?: ReducerView                            // a view kept from before: resume from its last_seq
 * }} WatchHandlers
 * @typedef {{ view(): ReducerView, close(): void, reconnectNow(): void, readonly stream: StreamHandle }} MatchWatch
 * @typedef {{ rules: object, rated: boolean, board_format: 'steel' | 'soft', board_types?: 'steel' | 'soft' | 'either' }} PlainSeekBody
 * @typedef {{ quick: 'x01_501' | 'cricket_200', board_format: 'steel' | 'soft' }} QuickSeekBody
 * @typedef {PlainSeekBody | QuickSeekBody} SeekBody
 * @typedef {{
 *   onMatched: (match: MatchSummary) => void,   // the seek was paired; the stream is already closed
 *   onEnd?: (end: StreamEnd) => void            // the seek ended unpaired: refused, going_away, eof
 * }} SeekHandlers
 * @typedef {{ cancel(): void }} Seek   cancel: closes the response, which ends the seek; no callback after it
 * @typedef {{ input: 'auto' | 'manual', board_format: 'steel' | 'soft', scorer?: object }} OpenMatchReadyBody
 * @typedef {{
 *   onState?: (state: OpenMatchState) => void,
 *   onFilled: (match: MatchSummary) => void,
 *   onEnd?: (end: StreamEnd) => void
 * }} OpenMatchReadyHandlers
 * @typedef {{ cancel(): void }} OpenMatchReady   cancel: closes the response, which gives the place up
 */

/** The values of an entry member left out of an `options.calls` table: those of the `meta.api` entry. */
const CALL_DEFAULTS = Object.freeze({
  method: 'GET', path: '', params: [], query: [], queryOpen: false, body: false, idempotency: false, produces: 'json',
  stream: null,
});
/** The hand-written members, which no generated function may replace. */
const RESERVED_MEMBERS = ['request', 'call', 'stream', 'watchMatch', 'seek', 'context'];

/** `match.visit.darts` -> `matchVisitDarts` (the naming of the API data). @param {string} id @returns {string} */
function camel(id) {
  const pascal = id
    .split(/[._]/)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');
  return pascal.charAt(0).toLowerCase() + pascal.slice(1);
}

/**
 * Checks the arguments of one call and builds its path.
 * @param {string} id @param {CallEntry} entry @param {unknown} args
 * @returns {{ path: string, query: Record<string, any> | undefined, body: unknown }}  @throws {TypeError}
 */
function prepareCall(id, entry, args) {
  const given = args ?? {};
  if (typeof given !== 'object' || Array.isArray(given)) throw new TypeError(`${id}: args must be an object`);
  const a = /** @type {Record<string, unknown>} */ (given);
  for (const name of entry.params) {
    const value = a[name];
    if (!(typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value)))) {
      throw new TypeError('missing path parameter: ' + name);
    }
  }
  const path = entry.path.replace(/\{([^}]*)\}/g, (_, name) => encodeURIComponent(String(a[name])));
  const query = a.query;
  if (query !== undefined) {
    if (query === null || typeof query !== 'object' || Array.isArray(query)) throw new TypeError(`${id}: query must be an object`);
    for (const key of Object.keys(query)) {
      if (!entry.queryOpen && !entry.query.includes(key)) throw new TypeError(`${id}: unknown query key: ${key}`);
    }
  }
  if (a.body !== undefined && !entry.body) throw new TypeError(`${id}: this call takes no body`);
  for (const key of Object.keys(a)) {
    if (key !== 'query' && key !== 'body' && !entry.params.includes(key)) throw new TypeError(`${id}: unknown argument: ${key}`);
  }
  return { path, query: /** @type {Record<string, any> | undefined} */ (query), body: a.body };
}

const CLIENT_PATTERN = /^[a-z0-9_-]{1,40}\/[A-Za-z0-9._-]{1,40}$/;
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

/** @param {string} baseUrl @returns {string} '' or the origin without a trailing slash */
function checkBaseUrl(baseUrl) {
  if (baseUrl === '') return '';
  const bad = () => new TypeError(`baseUrl must be '' or an origin without a path: ${baseUrl}`);
  if (typeof baseUrl !== 'string') throw bad();
  const trimmed = baseUrl.endsWith('/') ? baseUrl.slice(0, -1) : baseUrl;
  /** @type {URL} */
  let url;
  try {
    url = new URL(trimmed);
  } catch {
    throw bad();
  }
  const ok =
    (url.protocol === 'https:' || url.protocol === 'http:') &&
    url.pathname === '/' &&
    !trimmed.endsWith('/') &&
    url.search === '' &&
    url.hash === '' &&
    !trimmed.includes('?') &&
    !trimmed.includes('#') &&
    url.username === '' &&
    url.password === '';
  if (!ok) throw bad();
  return url.origin;
}

/**
 * @param {ClientOptions & { calls?: Record<string, Partial<CallEntry>> }} options
 *   `calls`: a call table in place of the generated `CALLS` (tests); a member left out of an entry takes the
 *   value of the `meta.api` entry
 * @returns {Client}
 */
export function createClient(options) {
  if (typeof options?.client !== 'string' || !CLIENT_PATTERN.test(options.client)) {
    throw new TypeError(`client must be '<name>/<commit>' (Match API section 8): ${options?.client}`);
  }
  const baseUrl = checkBaseUrl(options.baseUrl);
  const isNode = typeof process !== 'undefined' && Boolean(process.versions && process.versions.node);
  /** @type {ClientContext} */
  const context = {
    ...options,
    baseUrl,
    credentials: options.credentials ?? (options.token !== undefined ? 'omit' : 'same-origin'),
    fetch: options.fetch ?? ((input, init) => globalThis.fetch(input, init)),
    timers: options.timers ?? {
      setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
      clearTimeout: (handle) => globalThis.clearTimeout(/** @type {any} */ (handle)),
      now: () => Date.now(),
    },
    random: options.random ?? Math.random,
    retry: { ...RETRY_DEFAULTS, ...options.retry },
    userAgent: options.userAgent ?? `anydart-sdk-js/${SDK_VERSION}`,
    isNode,
  };
  /** @type {Map<string, CallEntry>} */
  const table = new Map();
  for (const [id, entry] of Object.entries(options.calls ?? CALLS)) {
    table.set(id, /** @type {CallEntry} */ ({ ...CALL_DEFAULTS, ...entry }));
  }

  /** @type {ClientCore} */
  const core = {
    context,
    request(req) {
      if (!req || !METHODS.includes(req.method)) throw new TypeError(`unknown method: ${req?.method}`);
      return requestWithRetry(context, req);
    },
    /**
     * `openStream` with this client's headers, credentials, fetch and timers.
     * @param {string} path  under /api/v0 without a leading slash, e.g. '_probe/stream'
     * @param {ClientStreamOptions} options
     * @returns {StreamHandle}
     */
    stream(path, options) {
      const { query, ...rest } = options;
      const method = rest.method ?? 'GET';
      const hasBody = rest.body !== undefined;
      /** @type {Record<string, unknown>} */
      const tuning = {};
      for (const name of /** @type {(keyof typeof STREAM_DEFAULTS)[]} */ (Object.keys(STREAM_DEFAULTS))) {
        const value = rest[/** @type {keyof typeof rest} */ (name)] ?? context.stream?.[name];
        if (value !== undefined) tuning[name] = value;
      }
      return openStream({
        ...rest,
        ...tuning,
        url: buildUrl(context.baseUrl, path, /** @type {Record<string, unknown> | undefined} */ (query)),
        headers: () =>
          buildHeaders(context, {
            method,
            hasBody,
            accept: 'ndjson',
            idempotencyKey: method === 'POST' ? newIdempotencyKey() : undefined,
          }),
        credentials: context.credentials,
        fetch: context.fetch,
        timers: context.timers,
        random: context.random,
      });
    },
    // Not async: a bad id or bad arguments throw at the call site and nothing is sent.
    call(id, args, opts = {}) {
      const entry = table.get(id);
      if (!entry) throw new TypeError('unknown call: ' + id);
      const { path, query, body } = prepareCall(id, entry, args);
      if (entry.produces === 'ndjson' && entry.stream === 'log') return readLog(path, query, opts.signal);
      if (entry.produces === 'ndjson') throw new TypeError('this call is a stream; use client.' + camel(id));
      return core
        .request({
          method: entry.method,
          path,
          query,
          body: body === undefined && entry.body ? {} : body,
          idempotencyKey: opts.idempotencyKey,
          signal: opts.signal,
          retry: opts.retry,
          produces: entry.produces === 'binary' ? 'binary' : 'json',
        })
        .then((result) => result.body);
    },
    /**
     * The match stream joined with `matchReducer`: every client keeps its view the same way.
     * @param {string} match  a match id or its 8-character code
     * @param {WatchHandlers} handlers
     * @returns {MatchWatch}
     */
    watchMatch(match, handlers) {
      let view = handlers.view ?? initialView();
      let connections = 0;
      let closed = false;
      /** The background reads of the viewer, aborted by close(). */
      const reads = new AbortController();
      /** Counts these reads and every match_full: an answer counts only when nothing newer has come since it was asked for. */
      let newestRead = 0;

      /** @param {StreamEvent} e */
      const onEvent = (e) => {
        if (closed) return;
        const before = view;
        view = matchReducer(view, e);
        if (view.needs_full) {
          // Once per fault: the stream opens without `since` until the match_full that clears the member.
          // Retiring the up seat needs a fresh match_full for score/state, but the page still needs the
          // `seat_retired` event first so it can show why the player left.
          if (!before.needs_full) {
            const seat = e.type === 'seat_retired' && typeof e.data?.seat === 'string' ? e.data.seat : null;
            if (
              seat !== null
              && view.match !== null
              && view.match.seats.some((s) => s.seat === seat && s.retired !== true)
              && (view.match.turn?.seat === seat || view.match.open_visit?.seat === seat)
            ) {
              handlers.onView(view, e);
            }
            if (!closed) stream.resync();
          }
          return;
        }
        handlers.onView(view, e);
        if (e.type === 'match_full' || e.type === 'resumed') {
          connections += 1;
          if (connections > 1) handlers.onReconnect?.(view);
        }
        const m = view.match;
        // A whole match says who holds the seat itself; an answer still on its way was asked for before it.
        if (e.type === 'match_full') newestRead += 1;
        if (e.type === 'seat_changed' && m !== null && e.data?.seat === m.viewer?.seat) readViewer(m.id);
      };

      /** `GET match/<id>` in the background; its `viewer` is applied as the local action `@viewer`. @param {string} id */
      const readViewer = (id) => {
        newestRead += 1;
        const read = newestRead;
        core
          .request({ method: 'GET', path: 'match/' + encodeURIComponent(id), signal: reads.signal })
          .then(({ body }) => {
            if (closed || read !== newestRead || body === null || typeof body !== 'object' || body.viewer === undefined) return;
            /** @type {StreamEvent} */
            const action = { type: '@viewer', at: new Date(context.timers?.now() ?? Date.now()).toISOString(), seq: null, data: body.viewer };
            const next = matchReducer(view, action);
            if (next === view || next.needs_full) return;
            view = next;
            handlers.onView(view, action);
          })
          .catch(() => {
            // Ignored: the next match_full corrects the member.
          });
      };

      const stream = core.stream('match/' + encodeURIComponent(match) + '/stream', {
        kind: 'match',
        // A kept view with `needs_full` (view() during a fault) opens without `since`: its match_full clears the member.
        since: view.match && !view.needs_full ? view.last_seq : null,
        onEvent,
        onEnd: handlers.onEnd,
        onState: handlers.onState,
      });

      return {
        view: () => view,
        close() {
          closed = true;
          reads.abort();
          stream.close();
        },
        reconnectNow: () => stream.reconnectNow(),
        get stream() {
          return stream;
        },
      };
    },
    /**
     * Holds one seek open. The seek lives while the response stays open:
     * the lines are a blank keep-alive line, then `seek_matched` or `going_away`. Never reopened by the SDK:
     * a reopened seek is a new seek, and the caller decides.
     * @param {SeekBody} body
     * @param {SeekHandlers} handlers
     * @returns {Seek}
     */
    seek(body, handlers) {
      let done = false;
      const stream = core.stream('seek', {
        method: 'POST',
        body,
        kind: 'plain',
        autoReconnect: false,
        lifecycle: 'none',
        onEvent: (e) => {
          if (done || e.type !== 'seek_matched') return;
          done = true;
          stream.close();
          handlers.onMatched(e.data?.match);
        },
        onEnd: (end) => {
          if (done) return;
          done = true;
          handlers.onEnd?.(end);
        },
      });
      return {
        cancel() {
          done = true;
          stream.close();
        },
      };
    },
    /**
     * Holds one place of an open match. The place lives while the response stays open.
     * Never reopened by the SDK: a new Ready takes a new place at the end of the line.
     * @param {string} code
     * @param {OpenMatchReadyBody} body
     * @param {OpenMatchReadyHandlers} handlers
     * @returns {OpenMatchReady}
     */
    openMatchReady(code, body, handlers) {
      let done = false;
      const stream = core.stream('open-match/' + encodeURIComponent(code) + '/ready', {
        method: 'POST',
        body,
        kind: 'plain',
        autoReconnect: false,
        lifecycle: 'none',
        onEvent: (e) => {
          if (done) return;
          if (e.type === 'open_match_state') {
            handlers.onState?.(e.data);
          } else if (e.type === 'open_match_filled') {
            done = true;
            stream.close();
            handlers.onFilled(e.data?.match);
          }
        },
        onEnd: (end) => {
          if (done) return;
          done = true;
          handlers.onEnd?.(end);
        },
      });
      return {
        cancel() {
          done = true;
          stream.close();
        },
      };
    },
  };

  /**
   * A log call: every event of a finite NDJSON answer, resolved at its clean end.
   * @param {string} path @param {Record<string, any> | undefined} query @param {AbortSignal | undefined} signal
   * @returns {Promise<any>}
   */
  function readLog(path, query, signal) {
    if (signal?.aborted) return Promise.reject(signal.reason);
    return new Promise((resolve, reject) => {
      /** @type {StreamEvent[]} */
      const events = [];
      const onAbort = () => {
        handle.close();
        reject(signal?.reason);
      };
      const handle = core.stream(path, {
        kind: 'plain',
        lifecycle: 'none',
        autoReconnect: false,
        query,
        onEvent: (event) => events.push(event),
        onEnd: (end) => {
          signal?.removeEventListener('abort', onAbort);
          if (end.reason === 'eof' && !end.error) resolve(events);
          else {
            reject(end.error ?? new HubApiError(`the stream ended: ${end.reason}`, { code: 'network_error', status: 0 }));
          }
        },
      });
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  /** @type {ClientCore & Record<string, any>} */
  const client = { ...core };
  for (const [id, entry] of table) {
    if (entry.stream === 'open_match') continue;
    const name = camel(id);
    if (RESERVED_MEMBERS.includes(name)) throw new TypeError(`call ${id}: client.${name} is a member of the client`);
    if (entry.produces === 'ndjson' && entry.stream !== 'log') {
      const tuning = entry.stream === 'seek'
        ? { kind: /** @type {const} */ ('plain'), autoReconnect: false, lifecycle: /** @type {const} */ ('none') }
        : { kind: entry.stream === 'account' ? /** @type {const} */ ('account') : /** @type {const} */ ('match') };
      client[name] = (/** @type {unknown} */ args, /** @type {ClientStreamOptions} */ streamOptions) => {
        const { path, query, body } = prepareCall(id, entry, args);
        return core.stream(path, {
          ...tuning,
          method: entry.method === 'POST' ? 'POST' : 'GET',
          body,
          query,
          ...streamOptions,
        });
      };
    } else {
      client[name] = (/** @type {any} */ args, /** @type {CallOptions} */ opts) => core.call(/** @type {any} */ (id), args, opts);
    }
  }
  return /** @type {Client} */ (client);
}

export { API_VERSION, CALLS, ERROR_CODES, NOT_NOW_REASONS, NOTICE_CODES, CAPABILITIES } from './api-data.js';
export { HubApiError, SDK_VERSION, newIdempotencyKey } from './http.js';
export { openStream, STREAM_DEFAULTS } from './stream.js';
export { matchReducer, initialView, applyEvents, openVisitOf } from './reducer.js';
export { rulesBuild, RULES_FILE_ROLES } from './rules-build.js';
export { stripDart, isDartId, visitDartId, strayDartId, nextK, mapScorerId, KEPT_DART_MEMBERS } from './darts.js';
