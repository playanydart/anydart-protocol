// SPDX-License-Identifier: Apache-2.0
// @ts-check
// The request layer of the SDK: headers, the one way an answer is read, the error class, the retrying call.

import { stripDart } from './darts.js';

/** @import { ClientContext, RequestOptions, RequestResult } from './index.js' */

/**
 * @typedef {{
 *   setTimeout: (fn: () => void, ms: number) => unknown,
 *   clearTimeout: (handle: unknown) => void,
 *   now: () => number
 * }} Timers                                // default: the globals and Date.now
 * @typedef {() => number} Random           // default: Math.random
 */

export const SDK_VERSION = '0.2.1';
export const RETRY_DEFAULTS = { giveUpMs: 30000, attemptTimeoutMs: 15000, backoffBaseMs: 250, backoffMaxMs: 4000, jitter: 0.2 };

/** The messages of the client-side codes (`errors.clientCodes` of the API data). */
const CLIENT_MESSAGES = {
  edge_blocked: 'The network answered instead of AnyDart. Try again.',
  network_error: 'AnyDart could not be reached.',
};

/** @type {Record<number, string>} */
const STATUS_CODES = {
  400: 'bad_request',
  401: 'unauthorized',
  403: 'forbidden',
  404: 'not_found',
  409: 'not_now',
  413: 'too_large',
  422: 'invalid',
  426: 'client_too_old',
  429: 'rate_limited',
  503: 'overloaded',
};

/** @param {number} status @returns {string} */
export function codeForStatus(status) {
  if (STATUS_CODES[status]) return STATUS_CODES[status];
  return status >= 400 && status <= 499 ? 'bad_request' : 'internal';
}

export class HubApiError extends Error {
  /** @type {number} HTTP status; 0 when no answer was received */ status;
  /** @type {string} the catalogue code, the RFC error string of an OAuth endpoint, or a client-side code */ code;
  /** @type {string} the code for `status` alone */ fallback;
  /** @type {string | undefined} present only with code 'not_now' */ reason;
  /** @type {Record<string, unknown> | undefined} */ details;
  /** @type {string | undefined} */ reqId;
  /** @type {number | undefined} seconds, from Retry-After */ retryAfter;
  /** @type {boolean} the body was in the RFC 6749 form */ oauth;
  /** @type {number} attempts made */ attempts;

  /**
   * `fields` holds any of the members above and `cause`; defaults: `status` 0, `fallback` =
   * `codeForStatus(status)`, `oauth` false, `attempts` 1.
   * @param {string} message @param {{ code: string } & Record<string, unknown>} fields
   */
  constructor(message, fields) {
    super(message, 'cause' in fields ? { cause: fields.cause } : undefined);
    this.name = 'HubApiError';
    this.status = typeof fields.status === 'number' ? fields.status : 0;
    this.code = fields.code;
    this.fallback = typeof fields.fallback === 'string' ? fields.fallback : codeForStatus(this.status);
    this.reason = typeof fields.reason === 'string' ? fields.reason : undefined;
    this.details =
      fields.details && typeof fields.details === 'object' ? /** @type {Record<string, unknown>} */ (fields.details) : undefined;
    this.reqId = typeof fields.reqId === 'string' ? fields.reqId : undefined;
    this.retryAfter = typeof fields.retryAfter === 'number' ? fields.retryAfter : undefined;
    this.oauth = fields.oauth === true;
    this.attempts = typeof fields.attempts === 'number' ? fields.attempts : 1;
  }
}

/**
 * Delay before retry number `attempt` (0 for the first retry).
 * `min(maxMs, baseMs * 2 ** attempt) * (1 + jitter * (2 * random() - 1))`
 * @param {number} attempt @param {number} baseMs @param {number} maxMs @param {number} jitter @param {Random} random
 * @returns {number} milliseconds
 */
export function backoffDelay(attempt, baseMs, maxMs, jitter, random) {
  return Math.min(maxMs, baseMs * 2 ** attempt) * (1 + jitter * (2 * random() - 1));
}

/** 22 characters of [A-Za-z0-9_-] from 16 random bytes (crypto.getRandomValues). @returns {string} */
export function newIdempotencyKey() {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

/**
 * `path`: no leading slash = under /api/v0, a leading slash = a root path. Throws TypeError for a query key named `access_token`.
 * @param {string} baseUrl @param {string} path @param {Record<string, unknown>} [query] @returns {string}
 */
export function buildUrl(baseUrl, path, query) {
  let url = path === '' ? baseUrl + '/api/v0' : path.startsWith('/') ? baseUrl + path : baseUrl + '/api/v0/' + path;
  /** @type {string[]} */
  const parts = [];
  for (const [name, value] of Object.entries(query ?? {})) {
    if (name === 'access_token') throw new TypeError('credentials never go in a URL');
    if (value === undefined || value === null) continue;
    parts.push(encodeURIComponent(name) + '=' + encodeURIComponent(String(value)));
  }
  if (parts.length > 0) url += '?' + parts.join('&');
  return url;
}

/**
 * @param {ClientContext} ctx
 * @param {{ method: string, hasBody: boolean, idempotencyKey?: string, accept: 'json' | 'ndjson' }} opts
 * @returns {Promise<Record<string, string>>}
 */
export async function buildHeaders(ctx, opts) {
  /** @type {Record<string, string>} */
  const headers = {
    'AnyDart-Client': ctx.client,
    Accept: opts.accept === 'ndjson' ? 'application/x-ndjson' : 'application/json',
  };
  const token = typeof ctx.token === 'function' ? await ctx.token() : ctx.token;
  if (typeof token === 'string' && token !== '') headers.Authorization = `Bearer ${token}`;
  if (opts.hasBody) headers['Content-Type'] = 'application/json';
  if (opts.method !== 'GET' && typeof opts.idempotencyKey === 'string') headers['Idempotency-Key'] = opts.idempotencyKey;
  if (ctx.isNode) headers['User-Agent'] = ctx.userAgent ?? `anydart-sdk-js/${SDK_VERSION}`;
  return headers;
}

/** @param {Response} res @param {number} attempts @returns {HubApiError} */
function edgeBlocked(res, attempts) {
  res.body?.cancel().catch(() => {});
  return new HubApiError(CLIENT_MESSAGES.edge_blocked, { code: 'edge_blocked', status: res.status, attempts });
}

/** @param {string} text @returns {{ ok: true, value: any } | { ok: false }} */
function parseJson(text) {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

/**
 * Reads one answer. Never parses a body that is not JSON.
 * @param {Response} res @param {'json' | 'binary'} produces @param {number} attempts
 * @returns {Promise<RequestResult>}  @throws {HubApiError}
 */
export async function readAnswer(res, produces, attempts) {
  const { status, headers } = res;
  const type = (headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  const isJson = type === 'application/json' || type.endsWith('+json');

  if (status >= 200 && status <= 299) {
    if (produces === 'binary') return { status, body: res, headers };
    const text = await res.text();
    if (text === '') return { status, body: null, headers };
    const parsed = isJson ? parseJson(text) : null;
    if (!parsed?.ok) throw new HubApiError(CLIENT_MESSAGES.edge_blocked, { code: 'edge_blocked', status, attempts });
    return { status, body: parsed.value, headers };
  }

  if (status < 400 || !isJson) throw edgeBlocked(res, attempts);

  const parsed = parseJson(await res.text());
  if (!parsed.ok) throw new HubApiError(CLIENT_MESSAGES.edge_blocked, { code: 'edge_blocked', status, attempts });
  const body = parsed.value;
  const retryHeader = (headers.get('retry-after') ?? '').trim();
  /** @type {Record<string, unknown>} */
  const common = {
    status,
    fallback: codeForStatus(status),
    retryAfter: /^\d+$/.test(retryHeader) ? Number(retryHeader) : undefined,
    attempts,
  };
  const error = body && typeof body === 'object' ? body.error : undefined;
  if (typeof error === 'string') {
    const message = typeof body.error_description === 'string' ? body.error_description : error;
    throw new HubApiError(message, { ...common, code: error, oauth: true });
  }
  if (error && typeof error === 'object') {
    const code = typeof error.code === 'string' ? error.code : codeForStatus(status);
    const message = typeof error.message === 'string' ? error.message : code;
    throw new HubApiError(message, { ...common, code, reason: error.reason, details: error.details, reqId: error.req_id });
  }
  const code = codeForStatus(status);
  throw new HubApiError(`HTTP ${status}`, { ...common, code });
}

/** Statuses after which an attempt is retried. */
const RETRY_STATUSES = [502, 503, 504];

/** @type {Timers} */
const DEFAULT_TIMERS = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(/** @type {any} */ (handle)),
  now: () => Date.now(),
};

/** @param {Headers} headers @returns {number | undefined} whole seconds of `Retry-After` */
function retryAfterOf(headers) {
  const value = (headers.get('retry-after') ?? '').trim();
  return /^\d+$/.test(value) ? Number(value) : undefined;
}

/**
 * Sleeps `ms` through `timers`; rejects with the signal's reason when `signal` aborts first.
 * @param {Timers} timers @param {number} ms @param {AbortSignal | undefined} signal @returns {Promise<void>}
 */
function sleep(timers, ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => {
      timers.clearTimeout(handle);
      reject(signal?.reason);
    };
    const handle = timers.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * @typedef {{ result: RequestResult } | { error: HubApiError, retryable: boolean, retryAfter?: number }} AttemptOutcome
 */

/**
 * Steps 2 to 4: one attempt under its own AbortController, aborted by the caller's signal and by a timer of
 * `timeoutMs` that covers the reading of the answer too (for `produces: 'binary'` it stops at the headers).
 * Rethrows the caller's abort reason; every other ending is returned as an outcome.
 * @param {ClientContext} ctx @param {RequestOptions} req
 * @param {{ url: string, idempotencyKey: string | undefined, timeoutMs: number, attempts: number, timers: Timers }} a
 * @returns {Promise<AttemptOutcome>}
 */
async function sendAttempt(ctx, req, a) {
  if (req.signal?.aborted) throw req.signal.reason;
  const produces = req.produces ?? 'json';
  const hasBody = req.body !== undefined;
  const doFetch = ctx.fetch ?? globalThis.fetch;
  const controller = new AbortController();
  const onAbort = () => controller.abort(req.signal?.reason);
  req.signal?.addEventListener('abort', onAbort, { once: true });
  let timerLive = true;
  const timer = a.timers.setTimeout(() => {
    timerLive = false;
    controller.abort(new Error(`attempt timed out after ${a.timeoutMs} ms`));
  }, a.timeoutMs);
  const stopTimer = () => {
    if (!timerLive) return;
    timerLive = false;
    a.timers.clearTimeout(timer);
  };
  /** @param {unknown} cause @returns {AttemptOutcome} */
  const networkError = (cause) => ({
    error: new HubApiError(CLIENT_MESSAGES.network_error, { code: 'network_error', status: 0, attempts: a.attempts, cause }),
    retryable: true,
  });
  // A binary answer's body is read by the caller, so the caller's signal stays linked to it.
  let keepLink = false;
  try {
    const headers = await buildHeaders(ctx, { method: req.method, hasBody, idempotencyKey: a.idempotencyKey, accept: 'json' });
    /** @type {Response} */
    let res;
    try {
      res = await doFetch(a.url, {
        method: req.method,
        headers,
        body: hasBody ? JSON.stringify(req.body) : undefined,
        credentials: ctx.credentials,
        // The hub never redirects an API call; a 3xx must reach readAnswer as edge_blocked.
        redirect: 'manual',
        signal: controller.signal,
      });
    } catch (err) {
      // Step 3: the caller's abort is rethrown as it is.
      if (req.signal?.aborted) throw req.signal.reason;
      return networkError(err);
    }
    if (produces === 'binary') stopTimer();
    try {
      const result = await readAnswer(res, produces, a.attempts);
      keepLink = result.body === res;
      return { result };
    } catch (err) {
      if (req.signal?.aborted) throw req.signal.reason;
      // The timer fired or the connection broke while the body was read.
      if (!(err instanceof HubApiError)) return networkError(err);
      return { error: err, retryable: RETRY_STATUSES.includes(err.status), retryAfter: retryAfterOf(res.headers) };
    }
  } finally {
    stopTimer();
    if (!keepLink) req.signal?.removeEventListener('abort', onAbort);
  }
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isPlainObject(value) {
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** @param {unknown} value @returns {value is object} */
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * In a shallow copy of a plain-object body, a member `dart` that is an object
 * and each object entry of a member `darts` that is an array are replaced by `stripDart`. Any other body is
 * returned as it is; the caller's object is never changed.
 * @param {unknown} body @returns {unknown}
 */
function stripDartsInBody(body) {
  if (!isPlainObject(body)) return body;
  const hasDart = isObject(body.dart);
  const hasDarts = Array.isArray(body.darts);
  if (!hasDart && !hasDarts) return body;
  const copy = { ...body };
  if (hasDart) copy.dart = stripDart(/** @type {object} */ (body.dart));
  if (hasDarts) copy.darts = /** @type {unknown[]} */ (body.darts).map((d) => (isObject(d) ? stripDart(d) : d));
  return copy;
}

/**
 * The retrying call (Match API section 7), with one `Idempotency-Key` for every attempt.
 * @param {ClientContext} ctx @param {RequestOptions} given @returns {Promise<RequestResult>} @throws {HubApiError}
 */
export async function requestWithRetry(ctx, given) {
  // The dart members the hub does not keep are dropped before the body is serialised.
  const req = given.body === undefined ? given : { ...given, body: stripDartsInBody(given.body) };
  const timers = ctx.timers ?? DEFAULT_TIMERS;
  const random = ctx.random ?? Math.random;
  const { giveUpMs, attemptTimeoutMs, backoffBaseMs, backoffMaxMs, jitter } = { ...RETRY_DEFAULTS, ...ctx.retry };

  // Step 1. One key for every attempt of this logical command.
  const start = timers.now();
  const key = req.idempotencyKey === undefined ? (req.method === 'GET' ? undefined : newIdempotencyKey()) : req.idempotencyKey;
  const idempotencyKey = typeof key === 'string' ? key : undefined;
  const url = buildUrl(ctx.baseUrl, req.path, req.query);

  for (let attempt = 0; ; attempt += 1) {
    // Steps 2 to 4.
    const timeoutMs = Math.min(attemptTimeoutMs, start + giveUpMs - timers.now());
    const outcome = await sendAttempt(ctx, req, { url, idempotencyKey, timeoutMs, attempts: attempt + 1, timers });
    if ('result' in outcome) return outcome.result;

    // Step 5.
    if (!outcome.retryable || req.retry === false) throw outcome.error;

    // Step 6. `outcome.error.attempts` is already attempt + 1.
    let wait = backoffDelay(attempt, backoffBaseMs, backoffMaxMs, jitter, random);
    if (outcome.error.status === 503 && outcome.retryAfter !== undefined) wait = Math.max(wait, outcome.retryAfter * 1000);
    if (timers.now() + wait >= start + giveUpMs) throw outcome.error;
    await sleep(timers, wait, req.signal);
  }
}
