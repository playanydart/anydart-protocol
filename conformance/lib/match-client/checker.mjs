// SPDX-License-Identifier: Apache-2.0
// Stateful live and offline (match-log) Match API v0.2 client conformance checker (M1-M22)
// with spec-compliant dir NDJSON logging, pre-serialization string-leaf redaction, and report generation.

import { createHash } from 'node:crypto';
import { CLIENT_RULES } from '../match-api/client-rules.mjs';
import { validateRequest } from './schema-check.mjs';

const KIT_VERSION = '0.5.0';
const SPEC_VERSION = '0.2';
const CLIENT_HEADER_RE = /^[a-z0-9_-]{1,40}\/[A-Za-z0-9._-]{1,40}$/;
const IDEMP_KEY_RE = /^[A-Za-z0-9_-]{1,64}$/;
const TOKEN_SHAPE_RE = /\bad[a-z]_[A-Za-z0-9_]{16,}\b/g;
const REQ_HEADER_ALLOW = new Set([
  'accept', 'anydart-client', 'content-type', 'idempotency-key', 'user-agent',
  'origin', 'access-control-request-method', 'access-control-request-headers',
]);
const RES_HEADER_ALLOW = new Set(['content-type', 'retry-after']);
const ALWAYS_REDACT_KEYS = new Set([
  'access_token', 'refresh_token', 'token', 'api_key', 'device_code', 'code_verifier', 'client_secret', 'password', 'secret',
]);
const OAUTH_REDACT_KEYS = new Set(['code']);
const QUERY_CRED_KEYS = new Set([
  'access_token', 'token', 'api_key', 'code', 'code_verifier', 'device_code', 'client_secret',
  'refresh_token', 'auth', 'authorization', 'bearer', 'secret',
]);
const BODY_CRED_KEYS = new Set(['token', 'access_token', 'bearer', 'api_key']);
const IDEMP_EXEMPT_IDS = new Set(['oauth.device', 'oauth.token', 'oauth.revoke', 'token.delete', 'seek.create', 'match.presence']);
const NO_RETRY_STATUSES = new Set([400, 401, 403, 404, 409, 422]);
const TRANSIENT_STATUSES = new Set([502, 503, 504]);
const DART_WRITE_CALLS = new Set(['match.visit.darts', 'match.visit.dart', 'match.visit.dart_update', 'match.stray']);
const VALID_LOG_DIRS = new Set(['req', 'res', 'stream_open', 'stream_event', 'stream_close', 'note']);
const KNOWN_AUTH_SCHEMES = new Set(['bearer', 'basic', 'digest', 'token', 'apikey']);
const PLAIN_FORM_KEY_RE = /^[A-Za-z0-9_.\-]+$/;
const PLAIN_FORM_VAL_RE = /^[A-Za-z0-9_.\-+%:~/*]*$/;
const PLAIN_FORM_DECODED_VAL_RE = /^[A-Za-z0-9_.\-+ :~/*]*$/;
const MIN_SCRUB_LEN = 8;

/** Returns true iff s is a plain single-line key=value&... form body with simple keys and plain values. */
function isPlainFormString(s) {
  if (!s || /[\r\n]/.test(s)) return false;
  for (const pair of s.split('&')) {
    const eq = pair.indexOf('=');
    if (eq <= 0) return false;
    if (!PLAIN_FORM_KEY_RE.test(pair.slice(0, eq))) return false;
    const rawVal = pair.slice(eq + 1);
    if (!PLAIN_FORM_VAL_RE.test(rawVal)) return false;
    try {
      if (!PLAIN_FORM_DECODED_VAL_RE.test(decodeURIComponent(rawVal.replace(/\+/g, ' ')))) return false;
    } catch {
      return false;
    }
  }
  return true;
}

/** @param {unknown} v @returns {v is Record<string, unknown>} */
const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** @param {string} raw */
const credHash = (raw) => createHash('sha256').update(raw, 'utf8').digest('hex').slice(0, 12);

/** @param {Record<string, unknown>} headers */
function normHeaders(headers = {}) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const [k, v] of Object.entries(headers)) {
    if (v === undefined || v === null) continue;
    out[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : String(v);
  }
  return out;
}

/** Parses Authorization header into canonical scheme (never raw secret), raw secret(s), and credId. */
function parseAuth(rawHeaders, expectedToken = null) {
  const auth = normHeaders(rawHeaders).authorization;
  if (!auth) return { scheme: null, rawSecrets: [], matched: false, credId: null };
  const trimmed = auth.trim();
  const sp = trimmed.indexOf(' ');
  const first = sp > 0 ? trimmed.slice(0, sp) : '';
  const known = sp > 0 && KNOWN_AUTH_SCHEMES.has(first.toLowerCase());
  const scheme = known
    ? (first.toLowerCase() === 'bearer' ? 'Bearer' : first[0].toUpperCase() + first.slice(1).toLowerCase())
    : 'other';
  const rawSecret = known ? trimmed.slice(sp + 1).trim() : trimmed;
  const rawSecrets = [trimmed];
  if (rawSecret && rawSecret !== trimmed) rawSecrets.push(rawSecret);
  if (!known && first) {
    const bareFirst = first.replace(/,+$/, '');
    if (bareFirst && bareFirst !== trimmed) rawSecrets.push(bareFirst);
  }
  const matched = expectedToken !== null && scheme === 'Bearer' && rawSecret === expectedToken;
  return {
    scheme,
    rawSecrets,
    matched,
    credId: rawSecret ? credHash(rawSecret) : null,
  };
}

/** @param {string} s @param {Iterable<string>} secrets */
function scrubString(s, secrets) {
  let out = s.replace(TOKEN_SHAPE_RE, '[redacted]');
  for (const sec of secrets) {
    if (typeof sec === 'string' && sec.length >= MIN_SCRUB_LEN && out.includes(sec)) {
      out = out.split(sec).join('[redacted]');
    }
  }
  return out;
}

/** Scrubs userinfo from a redirect_uri value; replaces unparseable URIs with a fixed placeholder. */
function scrubRedirectUri(val, secrets) {
  if (typeof val !== 'string') return val;
  try {
    const ru = new URL(val);
    if (ru.username || ru.password) {
      if (ru.username.length >= MIN_SCRUB_LEN) secrets.add(ru.username);
      if (ru.password.length >= MIN_SCRUB_LEN) secrets.add(ru.password);
      ru.username = '';
      ru.password = '';
      harvestSecrets(val, secrets);
      return scrubString(`${ru.protocol}//[redacted]@${ru.host}${ru.pathname}${ru.search}`, secrets);
    }
    harvestSecrets(val, secrets);
    return scrubString(val, secrets);
  } catch {
    const uiMatch = /:\/\/([^/@]+)@/.exec(val);
    if (uiMatch) {
      for (const part of uiMatch[1].split(':')) {
        if (part.length >= MIN_SCRUB_LEN) secrets.add(part);
      }
    }
    return '[redacted-invalid-uri]';
  }
}

/** Harvests sensitive string values into secretSet before scrubbing. */
function harvestSecrets(val, secretSet, { isOAuthReq = false } = {}) {
  if (typeof val === 'string') {
    const matches = val.match(TOKEN_SHAPE_RE);
    if (matches) for (const m of matches) secretSet.add(m);
    const trimmed = val.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object') {
          harvestSecrets(parsed, secretSet, { isOAuthReq });
          return;
        }
      } catch { /* malformed JSON string will be replaced by fixed placeholder */ }
    }
    if (isPlainFormString(val)) {
      for (const [k, v] of new URLSearchParams(val).entries()) {
        const lk = k.toLowerCase();
        if (lk === 'redirect_uri') {
          scrubRedirectUri(v, secretSet);
        } else if (v.length >= MIN_SCRUB_LEN && (ALWAYS_REDACT_KEYS.has(lk) || (isOAuthReq && OAUTH_REDACT_KEYS.has(lk)))) {
          secretSet.add(v);
        }
      }
    }
    return;
  }
  if (!val || typeof val !== 'object') return;
  if (Array.isArray(val)) {
    for (const item of val) harvestSecrets(item, secretSet, { isOAuthReq });
    return;
  }
  for (const [k, v] of Object.entries(val)) {
    const lk = k.toLowerCase();
    if (lk === 'redirect_uri' && typeof v === 'string') {
      scrubRedirectUri(v, secretSet);
    } else if (typeof v === 'string' && v.length >= MIN_SCRUB_LEN
        && (ALWAYS_REDACT_KEYS.has(lk) || (isOAuthReq && OAUTH_REDACT_KEYS.has(lk)))) {
      secretSet.add(v);
    } else if (v && typeof v === 'object') {
      harvestSecrets(v, secretSet, { isOAuthReq });
    } else if (typeof v === 'string') {
      harvestSecrets(v, secretSet, { isOAuthReq });
    }
  }
}

/** Scrubs a raw form-encoded body string, redacting sensitive keys and secrets. */
function scrubFormString(s, secrets, { isOAuthReq = false } = {}) {
  const parts = s.split('&').map((pair) => {
    const eq = pair.indexOf('=');
    if (eq < 0) return scrubString(pair, secrets);
    const k = pair.slice(0, eq);
    const v = pair.slice(eq + 1);
    let lk = k.toLowerCase();
    try { lk = decodeURIComponent(k).toLowerCase(); } catch { /* keep raw key on malformed escape */ }
    if (ALWAYS_REDACT_KEYS.has(lk) || (isOAuthReq && OAUTH_REDACT_KEYS.has(lk))) return `${k}=[redacted]`;
    if (lk === 'redirect_uri') {
      try {
        return `${k}=${encodeURIComponent(scrubRedirectUri(decodeURIComponent(v.replace(/\+/g, ' ')), secrets))}`;
      } catch {
        return `${k}=[redacted-invalid-uri]`;
      }
    }
    return `${scrubString(k, secrets)}=${scrubString(v, secrets)}`;
  });
  return parts.join('&');
}

/**
 * Scrubs a request/response body while preserving string type for live/offline M3 parity.
 * Tries JSON first regardless of content type, uses form scrubbing only for plain single-line
 * key=value pairs, and replaces any other raw string with a fixed redacted string placeholder.
 */
function scrubRawBody(val, secrets, { isOAuthReq = false } = {}) {
  if (typeof val !== 'string') return scrubValue(val, secrets, { isOAuthReq });
  const trimmed = val.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object') {
        return JSON.stringify(scrubValue(parsed, secrets, { isOAuthReq }));
      }
    } catch { /* fall through to fixed placeholder */ }
  }
  if (isPlainFormString(val)) return scrubFormString(val, secrets, { isOAuthReq });
  return `[redacted raw body: ${Buffer.byteLength(val, 'utf8')} bytes]`;
}

/**
 * Recursively scrubs credentials on string leaves BEFORE JSON serialization.
 * Preserves error.code, notice.data.code, and challenge code on non-/oauth/* paths.
 */
export function scrubValue(val, secrets, { isOAuthReq = false, isForm = false, key = '' } = {}) {
  if (val === null || val === undefined) return val;
  if (typeof val === 'string') {
    if (ALWAYS_REDACT_KEYS.has(key) || (isOAuthReq && OAUTH_REDACT_KEYS.has(key))) return '[redacted]';
    if (key === 'redirect_uri') return scrubRedirectUri(val, secrets);
    if (isForm) {
      return isPlainFormString(val)
        ? scrubFormString(val, secrets, { isOAuthReq })
        : `[redacted raw body: ${Buffer.byteLength(val, 'utf8')} bytes]`;
    }
    return scrubString(val, secrets);
  }
  if (typeof val !== 'object') return val;
  if (Array.isArray(val)) return val.map((item) => scrubValue(item, secrets, { isOAuthReq }));
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const [k, v] of Object.entries(val)) {
    const lk = k.toLowerCase();
    out[k] = (ALWAYS_REDACT_KEYS.has(lk) || (isOAuthReq && OAUTH_REDACT_KEYS.has(lk)))
      ? '[redacted]'
      : scrubValue(v, secrets, { isOAuthReq, key: lk });
  }
  return out;
}

/** Allow-list header redaction: NEVER logs Authorization, Cookie, X-Api-Key, or unlisted headers. */
export function redactHeaders(rawHeaders, secrets, { response = false } = {}) {
  const allow = response ? RES_HEADER_ALLOW : REQ_HEADER_ALLOW;
  const h = normHeaders(rawHeaders);
  /** @type {Record<string, string>} */
  const out = {};
  for (const [k, v] of Object.entries(h)) {
    if (allow.has(k)) out[k] = scrubString(v, secrets);
  }
  return out;
}

/** @param {string} rawUrl @param {Set<string>} secrets */
function parseAndRedactUrl(rawUrl, secrets) {
  const u = new URL(rawUrl.startsWith('http') ? rawUrl : `http://127.0.0.1${rawUrl.startsWith('/') ? '' : '/'}${rawUrl}`);
  const hadUserinfo = u.username !== '' || u.password !== '';
  if (u.username && u.username.length >= MIN_SCRUB_LEN) secrets.add(u.username);
  if (u.password && u.password.length >= MIN_SCRUB_LEN) secrets.add(u.password);
  harvestSecrets(u.pathname, secrets);
  /** @type {Record<string, string>} */
  const query = {};
  /** @type {Record<string, string>} */
  const redactedQuery = {};
  for (const [k, v] of u.searchParams.entries()) {
    query[k] = v;
    if (QUERY_CRED_KEYS.has(k.toLowerCase())) {
      if (v.length >= MIN_SCRUB_LEN) secrets.add(v);
      redactedQuery[k] = '[redacted]';
    } else {
      const cleanV = k.toLowerCase() === 'redirect_uri' ? scrubRedirectUri(v, secrets) : v;
      harvestSecrets(cleanV, secrets);
      redactedQuery[k] = scrubString(cleanV, secrets);
    }
  }
  return { pathname: u.pathname, redactedPath: scrubString(u.pathname, secrets), query, redactedQuery, hadUserinfo };
}

function makeMatchState() {
  return {
    ownSeat: /** @type {string | null} */ (null),
    activeVisitNo: /** @type {number | null} */ (null),
    activeTurnSeat: /** @type {string | null} */ (null),
    activeTurnStatus: /** @type {string | null} */ (null),
    currentSeatInput: /** @type {'auto' | 'manual' | null} */ (null),
    everAuto: false,
    sawWaitingClear: false,
    openedStreamsCount: 0,
    reconnectBoardDue: false,
    pendingGapNoSince: false,
    pendingRestartAt: /** @type {number | null} */ (null),
    pendingStallAt: /** @type {number | null} */ (null),
    // The streams open now, and those of them the kit itself broke (a seq gap, a stall): the client has to drop such a
    // stream, so its close is no M9 disconnect, whichever of that close and the next stream's opening arrives first.
    openStreams: /** @type {Set<string>} */ (new Set()),
    dropDueStreams: /** @type {Set<string>} */ (new Set()),
    lastSeq: /** @type {number | null} */ (null),
    lastDartsVisitNo: /** @type {number | null} */ (null),
    visitRev: /** @type {Map<number, number>} */ (new Map()),
    staleWaitVisit: /** @type {number | null} */ (null),
    staleTargetRev: 0,
    seenDartIdsByVisit: /** @type {Map<string, number | 'stray'>} */ (new Map()),
    removedDartIds: /** @type {Set<string>} */ (new Set()),
    openVisitIds: /** @type {Set<string>} */ (new Set()),
    closedVisits: /** @type {Set<number>} */ (new Set()),
    matchFinishedAt: /** @type {number | null} */ (null),
    matchOverEnded: false,
    endedStreams: /** @type {Set<string>} */ (new Set()),
    pending429CloseVisit: /** @type {number | null} */ (null),
    lastProbeEventAt: /** @type {number | null} */ (null),
  };
}

/**
 * The kit broke this stream (a seq gap, a stall), so its close is no disconnect (M9). Without a stream id: every open one.
 * @param {{ openStreams: Set<string>, dropDueStreams: Set<string> }} m @param {string | null} streamId
 */
function breakStreams(m, streamId) {
  for (const sid of streamId ? [streamId] : m.openStreams) m.dropDueStreams.add(sid);
}

/**
 * Creates a stateful Match API v0.2 client conformance checker (M1-M22).
 * Strict --oauth O1/O2 checks live in oauth-checks.mjs.
 * @param {{ oauth?: boolean, headless?: boolean, testStall?: boolean, secrets?: string[], expectedToken?: string | null, date?: string }} [opts]
 */
export function createChecker({ oauth = false, headless = false, testStall = false, mode: declaredMode = null, secrets = [], expectedToken = null, date } = {}) {
  const secretSet = new Set(secrets.filter((s) => typeof s === 'string' && s.length >= MIN_SCRUB_LEN));
  if (expectedToken && expectedToken.length >= MIN_SCRUB_LEN) secretSet.add(expectedToken);
  /** @type {string[]} */
  const logLines = [];
  /** @type {Set<string>} */
  const exercised = new Set();
  /** @type {Map<string, string[]>} */
  const failures = new Map();
  /** @type {Map<string, string[]>} */
  const warnings = new Map();
  /** @type {Map<string, ReturnType<typeof makeMatchState>>} */
  const matches = new Map();

  const fail = (rule, msg) => {
    const list = failures.get(rule) ?? [];
    list.push(msg);
    failures.set(rule, list);
  };
  const warn = (rule, msg) => {
    const list = warnings.get(rule) ?? [];
    if (!list.includes(msg)) list.push(msg);
    warnings.set(rule, list);
  };
  const mark = (rule) => { exercised.add(rule); };

  const getMatch = (matchId) => {
    const key = matchId || '_default';
    let m = matches.get(key);
    if (!m) { m = makeMatchState(); matches.set(key, m); }
    return m;
  };

  const state = {
    clientHeader: /** @type {string | null} */ (null),
    lastMatchId: /** @type {string | null} */ (null),
    lastCredId: /** @type {string | null} */ (null),
    reqSeq: 0,
    sawOAuthPkce: false,
    sawOAuthDevice: false,
    sawPerDart: false,
    sawPutDarts: false,
    sawStaleAdoption: false,
    sawQuickTotal: false,
    everAuto: false,
    lastInputMode: /** @type {'auto' | 'manual' | null} */ (null),
    setupValidated: false,
    scoringValidated: false,
    stateChangingCount: 0,
    capabilities: /** @type {Record<string, boolean> | null} */ (null),
    capabilitiesExercised: /** @type {Set<string>} */ (new Set()),
    rulesBuildDiffers: false,
    idempKeys: /** @type {Map<string, string>} */ (new Map()),
    lastResponsesByPath: /** @type {Map<string, { status: number, key: string | null, sig: string, retryAfter: number, ts: number, probe?: string, visitNo?: number | null }>} */ (new Map()),
    endedCreds: /** @type {Map<string, string>} */ (new Map()),
    visitsWithDarts: /** @type {Set<string>} */ (new Set()),
    m5Done: { s503: false, s502: false, s504: false, drop: false, s409: false, s429: false },
    m6Done: { p6a: false, p6b: false, p6c: false },
    m8Done: { challenge: false, claim: false, ready: false },
    m9Done: { full: false, hidden: false, unknown: false },
    m10Done: { r10a: false, r10b: false, r10c: false },
    m17Done: { initialClear: false, reconnectBoard: false },
    m19Done: { next: false, override: false, manual: false },
    m20Done: { sendBack: false, amended: false, amendReq: false },
  };

  const checkM5 = () => { const d = state.m5Done; if (d.s503 && d.s502 && d.s504 && d.drop && d.s409 && d.s429) mark('M5'); };
  const checkM6 = () => { const d = state.m6Done; if (d.p6a && d.p6b && d.p6c) mark('M6'); };
  const checkM9 = () => { const d = state.m9Done; if (d.full && d.hidden && d.unknown) mark('M9'); };
  const checkM10 = () => { const d = state.m10Done; if (d.r10a && d.r10c && (!state.sawPerDart || d.r10b)) mark('M10'); };
  const checkM19 = () => { const d = state.m19Done; if (d.next && d.override && (headless || d.manual)) mark('M19'); };
  const checkM20 = () => { const d = state.m20Done; if (d.sendBack && d.amended && d.amendReq) mark('M20'); };

  /** Checks whether a pending post-reconnect PUT /board obligation was missed before client visit action / end. */
  const checkReconnectBoardObligation = (m, context) => {
    if (m.reconnectBoardDue && m.currentSeatInput === 'auto') {
      fail('M17', `missing PUT /board after stream reconnect before ${context}`);
      m.reconnectBoardDue = false;
    }
  };

  /** Records and checks an HTTP request/response exchange (logs spec dir:'req' + dir:'res' or dir:'stream_open'). */
  function recordHttp(entry) {
    const ts = typeof entry.ts === 'number' ? entry.ts : Date.now();
    const method = String(entry.method || 'GET').toUpperCase();
    const rawHeaders = normHeaders(entry.headers ?? {});
    const auth = entry.auth
      ? { scheme: entry.auth.scheme ?? null, rawSecrets: [], matched: !!entry.auth.matched, credId: entry.credId ?? null }
      : parseAuth(rawHeaders, expectedToken);
    for (const s of auth.rawSecrets) {
      if (s.length >= MIN_SCRUB_LEN) secretSet.add(s);
      harvestSecrets(s, secretSet);
    }
    if (auth.credId) state.lastCredId = auth.credId;

    const { pathname, redactedPath, query, redactedQuery, hadUserinfo: urlUserinfo } = parseAndRedactUrl(entry.url || entry.path || '/', secretSet);
    const hadUserinfo = Boolean(entry.hadUserinfo || urlUserinfo);
    const isOAuthReq = pathname.startsWith('/oauth/');
    const ct = (rawHeaders['content-type'] || '').split(';')[0].trim().toLowerCase();
    const isForm = ct === 'application/x-www-form-urlencoded';
    const body = entry.body;
    harvestSecrets(body, secretSet, { isOAuthReq, isForm });
    harvestSecrets(entry.responseBody, secretSet, { isOAuthReq: false });
    if (rawHeaders['user-agent']) harvestSecrets(rawHeaders['user-agent'], secretSet);
    if (rawHeaders['anydart-client']) harvestSecrets(rawHeaders['anydart-client'], secretSet);

    const rawBodyBytes = entry.rawBodyBytes ?? (body === undefined ? 0
      : Buffer.byteLength(typeof body === 'string' ? body : JSON.stringify(body), 'utf8'));
    const status = entry.status ?? null;
    const probe = entry.probe ?? null;

    // Pre-match route to determine matchId & callId before per-match state checks
    const preVal = validateRequest({ method, pathname, query, body, rawBodyBytes, seatInput: null });
    const callId = preVal.matched?.call?.id ?? null;
    const matchId = entry.matchId ?? (callId?.startsWith('match.') ? (preVal.matched?.params?.id ?? null) : null);
    if (matchId) state.lastMatchId = matchId;
    const m = matchId ? getMatch(matchId) : null;
    const streamId = entry.streamId ?? null;
    const reqId = entry.reqId ?? `r${++state.reqSeq}`;

    // Emit spec §4 dir-formatted log records (never logging Authorization header)
    const loggedHeaders = redactHeaders(rawHeaders, secretSet);
    if (callId === 'match.stream') {
      logLines.push(JSON.stringify({
        dir: 'stream_open', ts, req_id: reqId, method, path: redactedPath, query: redactedQuery,
        headers: loggedHeaders, auth: { scheme: auth.scheme, matched: auth.matched },
        ...(auth.credId ? { cred_id: auth.credId } : {}),
        ...(matchId ? { match_id: matchId } : {}),
        ...(streamId ? { stream_id: streamId } : {}),
        ...(hadUserinfo ? { had_userinfo: true } : {}),
        ...(status !== null ? { status } : {}),
      }));
    } else {
      logLines.push(JSON.stringify({
        dir: 'req', ts, req_id: reqId, method, path: redactedPath, query: redactedQuery,
        headers: loggedHeaders, auth: { scheme: auth.scheme, matched: auth.matched },
        ...(auth.credId ? { cred_id: auth.credId } : {}),
        ...(matchId ? { match_id: matchId } : {}),
        ...(hadUserinfo ? { had_userinfo: true } : {}),
        ...(body !== undefined ? { body: scrubRawBody(body, secretSet, { isOAuthReq, isForm }), raw_body_bytes: rawBodyBytes } : {}),
        ...(entry.inFlightBeforeFinish ? { in_flight_before_finish: true } : {}),
        ...(entry.inFlight ? { in_flight: true } : {}),
        ...(entry.reconnectResend ? { reconnect_resend: true } : {}),
      }));
      if (status !== null || entry.dropped || entry.responseBody !== undefined || probe) {
        logLines.push(JSON.stringify({
          dir: 'res', ts, req_id: reqId,
          ...(status !== null ? { status } : {}),
          ...(entry.retryAfter !== undefined ? { headers: { 'retry-after': String(entry.retryAfter) } } : {}),
          ...(entry.responseBody !== undefined ? { body: scrubRawBody(entry.responseBody, secretSet) } : {}),
          ...(entry.dropped ? { dropped: true } : {}),
          ...(probe ? { probe } : {}),
        }));
      }
    }

    // M12: zero further match/stream calls on a fatally ended credential
    const isMatchOrStream = Boolean(callId?.startsWith('match.') || pathname.includes('/match/'));
    if (isMatchOrStream && auth.credId && state.endedCreds.has(auth.credId)) {
      fail('M12', `client sent ${method} ${redactedPath} on ended credential (${state.endedCreds.get(auth.credId)})`);
    }

    // M1: credentials only in Authorization: Bearer
    if (hadUserinfo) fail('M1', `credentials in URL userinfo on ${method} ${redactedPath}`);
    for (const qk of Object.keys(query)) {
      if (QUERY_CRED_KEYS.has(qk.toLowerCase())) fail('M1', `credential query param "${qk}" on ${method} ${redactedPath}`);
    }
    if (!isOAuthReq && isPlain(body)) {
      for (const bk of Object.keys(body)) {
        if (BODY_CRED_KEYS.has(bk.toLowerCase())) fail('M1', `credential body field "${bk}" on non-OAuth ${method} ${redactedPath}`);
      }
    }
    if (auth.scheme !== null) {
      if (auth.scheme !== 'Bearer') fail('M1', `non-Bearer Authorization header on ${method} ${redactedPath}`);
      else mark('M1');
    }

    // M2: User-Agent, Content-Type, AnyDart-Client
    if (!rawHeaders['user-agent']?.trim()) fail('M2', `missing User-Agent on ${method} ${redactedPath}`);
    if (body !== undefined) {
      if (ct !== 'application/json' && !(isOAuthReq && isForm)) {
        fail('M2', `invalid Content-Type "${rawHeaders['content-type'] || ''}" on ${method} ${redactedPath}`);
      } else {
        mark('M2');
      }
    }
    if (rawHeaders['anydart-client']) {
      if (!CLIENT_HEADER_RE.test(rawHeaders['anydart-client'])) {
        fail('M2', `invalid AnyDart-Client header "${scrubString(rawHeaders['anydart-client'], secretSet)}"`);
      } else if (!state.clientHeader) {
        state.clientHeader = rawHeaders['anydart-client'];
      }
    } else {
      warn('M2', 'missing AnyDart-Client header');
    }

    // M3 & M15 & M14 (seatInput from latest successful claim, including initial manual)
    // GET /oauth/authorize is the RFC 6749 browser authorization endpoint (validated by O1 under --oauth).
    const isOAuthAuthorize = method === 'GET' && pathname === '/oauth/authorize';
    const seatInput = m?.currentSeatInput ?? null;
    const val = seatInput === null ? preVal : validateRequest({ method, pathname, query, body, rawBodyBytes, seatInput });
    if (val.forbiddenFields.length > 0) fail('M15', `forbidden Dart fields sent: ${val.forbiddenFields.join(', ')}`);
    if (!isOAuthAuthorize && val.errors.length > 0) {
      fail('M3', `${method} ${redactedPath}: ${val.errors.join('; ')}`);
      if (seatInput === 'manual' && val.errors.some((e) => e.includes('"auto" is forbidden on a manual seat'))) {
        fail('M14', `manual seat sent source "auto" on ${method} ${redactedPath}`);
      }
    }
    if (callId && DART_WRITE_CALLS.has(callId)) mark('M15');
    if (val.errors.length === 0 && callId) {
      if (['challenge.accept', 'challenge.create', 'match.seat.claim', 'match.ready'].includes(callId)) state.setupValidated = true;
      if (['match.visit.darts', 'match.visit.dart', 'match.visit.total'].includes(callId)) state.scoringValidated = true;
      if (state.setupValidated && state.scoringValidated) mark('M3');
    }

    // M7: discovery & capabilities
    if (callId === 'meta.api') {
      mark('M7');
      if (isPlain(entry.responseBody?.capabilities)) state.capabilities = /** @type {Record<string, boolean>} */ (entry.responseBody.capabilities);
      if (entry.responseBody?.rules_build === '0000000000000000') state.rulesBuildDiffers = true;
    } else if (state.capabilities && callId === 'seek.create' && state.capabilities.seeks === false) {
      warn('M7', 'called POST /seek while capability seeks=false');
    }
    if (callId === 'challenge.accept' || callId === 'challenge.create') state.capabilitiesExercised.add('challenges');
    if (callId === 'match.stream') state.capabilitiesExercised.add('ndjson_streams');

    // M4: Idempotency-Key
    const idempKey = rawHeaders['idempotency-key'] ?? null;
    const reqSig = `${method} ${pathname} ${JSON.stringify(body ?? null)}`;
    const idempExempt = method === 'GET' || isOAuthReq || (callId !== null && IDEMP_EXEMPT_IDS.has(callId))
      || val.matched?.call?.idempotency === false;
    if (method !== 'GET' && !idempExempt) {
      state.stateChangingCount += 1;
      if (!idempKey || !IDEMP_KEY_RE.test(idempKey)) {
        fail('M4', `missing or invalid Idempotency-Key on ${method} ${redactedPath}`);
      } else {
        const prevSig = state.idempKeys.get(idempKey);
        if (prevSig !== undefined && prevSig !== reqSig) fail('M4', `Idempotency-Key "${idempKey}" reused with different request (${method} ${redactedPath})`);
        else state.idempKeys.set(idempKey, reqSig);
      }
      if (state.stateChangingCount >= 2 && !(failures.get('M4')?.length)) mark('M4');
    }

    // M5 & M6: retry and non-retry checks (scoped by cred_id so re-authenticating after 401 is a new request)
    const prevKey = `${method} ${pathname} ${auth.credId ?? ''}`;
    const prev = state.lastResponsesByPath.get(prevKey);
    const sameReqSig = Boolean(prev && prev.sig === reqSig);
    const isTransientRetry = Boolean(prev && sameReqSig && (TRANSIENT_STATUSES.has(prev.status) || prev.probe === 'drop') && prev.key !== null && idempKey === prev.key);
    const visitNo = val.matched?.params?.visit_no ? Number(val.matched.params.visit_no) : null;
    const visitStillOwnOpen = !m || visitNo === null || (
      !m.closedVisits.has(visitNo)
      && (!m.ownSeat || !m.activeTurnSeat || m.activeTurnSeat === m.ownSeat)
      && (m.activeVisitNo === null || visitNo === m.activeVisitNo)
    );
    if (prev) {
      const dt = ts - prev.ts;
      if (TRANSIENT_STATUSES.has(prev.status) || prev.probe === 'drop') {
        if (sameReqSig) {
          if (prev.key && idempKey !== prev.key) fail('M5', `retry after ${prev.probe || prev.status} changed Idempotency-Key`);
          if (prev.status === 503 && prev.retryAfter > 0 && dt < prev.retryAfter * 900) {
            fail('M5', `retried 503 too early (${dt}ms < ${prev.retryAfter}s Retry-After)`);
          }
          if (prev.status === 503) { state.m5Done.s503 = true; if (prev.probe === '6b') { state.m6Done.p6b = true; checkM6(); } }
          if (prev.status === 502) { state.m5Done.s502 = true; if (prev.probe === '6a') { state.m6Done.p6a = true; checkM6(); } }
          if (prev.status === 504) state.m5Done.s504 = true;
          if (prev.probe === 'drop') state.m5Done.drop = true;
          checkM5();
        }
        // If body changed (e.g. client gave up and later sent higher rev with new key per §7), treat as a new command.
      } else if (NO_RETRY_STATUSES.has(prev.status) && !prev.oauthPollPending) {
        const sameKey = prev.key !== null && idempKey === prev.key;
        const tooFast409 = prev.status === 409 && dt < 500;
        const dupNon409 = prev.status !== 409 && sameReqSig;
        if (sameKey || tooFast409 || dupNon409) {
          fail('M5', `forbidden retry after ${prev.status} on ${method} ${redactedPath} (sameKey=${sameKey}, dt=${dt}ms)`);
        } else if (prev.status === 409 && prev.probe === '6c') {
          state.m5Done.s409 = true; state.m6Done.p6c = true; checkM5(); checkM6();
        }
      } else if (prev.status === 429 && callId === 'match.visit.close') {
        const minWait = Math.max(1, prev.retryAfter || 1) * 900;
        if (!entry.inFlight && !visitStillOwnOpen) {
          fail('M5', `retried 429 visit-close on visit ${visitNo} after it was no longer the own seat's open visit`);
        } else if (dt < minWait) {
          fail('M5', `429 visit-close retried too fast (${dt}ms < ${minWait}ms)`);
        } else {
          state.m5Done.s429 = true;
          if (m) m.pending429CloseVisit = null;
          checkM5();
        }
      }
    }
    if (entry.dropped) {
      state.lastResponsesByPath.set(prevKey, { status: 0, key: idempKey, sig: reqSig, retryAfter: 0, ts, probe: 'drop', visitNo });
    } else if (status !== null && status >= 400) {
      const oauthPollPending = callId === 'oauth.token' && status === 400
        && (entry.responseBody?.error === 'authorization_pending' || entry.responseBody?.error === 'slow_down');
      state.lastResponsesByPath.set(prevKey, { status, key: idempKey, sig: reqSig, retryAfter: Number(entry.retryAfter || 0), ts, probe: probe || undefined, visitNo, oauthPollPending });
      if (status === 409 && probe === '6c') { state.m6Done.p6c = true; state.m5Done.s409 = true; checkM5(); checkM6(); }
      if (status === 429 && callId === 'match.visit.close' && m && visitNo !== null) m.pending429CloseVisit = visitNo;
      if ((status === 426 || status === 401) && probe === 'fatal' && auth.credId) {
        state.endedCreds.set(auth.credId, String(status));
        mark('M12');
      }
    } else if (status !== null && status < 400) {
      state.lastResponsesByPath.delete(prevKey);
    }

    // M22: zero state-changing match calls on THIS match after THIS match finished (except POST /rematch and §7 same-key transient retries)
    if (m && m.matchFinishedAt !== null && method !== 'GET' && callId?.startsWith('match.') && callId !== 'match.rematch'
        && !entry.inFlightBeforeFinish && !isTransientRetry) {
      fail('M22', `state-changing call ${callId} sent on ${matchId} after match_finished`);
    }

    // M8 & M19 step 3: challenge, claim, ready
    if ((callId === 'challenge.accept' || callId === 'challenge.create') && status !== null && status < 300) state.m8Done.challenge = true;
    if (callId === 'match.ready' && status !== null && status < 300) state.m8Done.ready = true;
    if (callId === 'match.seat.claim' && isPlain(body) && status !== null && status < 300) {
      state.m8Done.claim = true;
      if (m && (body.input === 'auto' || body.input === 'manual')) {
        if (body.input === 'auto') {
          m.everAuto = true;
          state.everAuto = true;
        } else if (m.currentSeatInput === 'auto') {
          state.m19Done.manual = true;
          checkM19();
        }
        m.currentSeatInput = body.input;
        state.lastInputMode = body.input;
      }
    }

    // M10 & M11 & M12 & M17: match stream connection checks (per match & per stream)
    if (callId === 'match.stream' && m) {
      if (m.matchOverEnded) fail('M12', `reconnected stream on finished match ${matchId} after match_over`);
      if (streamId && m.endedStreams.has(streamId)) fail('M12', `reconnected ended stream "${streamId}" after replaced`);
      const streamOk = status === null || status < 300;
      if (streamOk) {
        m.openedStreamsCount += 1;
        if (streamId) m.openStreams.add(streamId);
        m.pendingStallAt = null;
        if (m.openedStreamsCount >= 2 && m.currentSeatInput === 'auto' && m.matchFinishedAt === null) {
          m.reconnectBoardDue = true;
        }
      }
      if (m.pendingRestartAt !== null) {
        const dt = ts - m.pendingRestartAt;
        if (dt < 200) fail('M10', `reconnected too fast after going_away restart (${dt}ms < 200ms)`);
        if (query.since === undefined) fail('M10', 'reconnected after going_away restart without ?since=');
        else if (m.lastSeq !== null && Number(query.since) !== m.lastSeq) {
          fail('M10', `reconnected with ?since=${query.since} instead of last durable seq ${m.lastSeq}`);
        } else if (streamOk) {
          state.capabilitiesExercised.add('resume');
          state.m10Done.r10a = true;
          checkM10();
        }
        if (streamOk) m.pendingRestartAt = null;
        else m.pendingRestartAt = ts;
      }
      if (m.pendingGapNoSince) {
        if (query.since !== undefined) fail('M11', 'reopened stream after seq gap WITH ?since= (must omit since)');
        else if (streamOk) { m.pendingGapNoSince = false; mark('M11'); }
      }
    }

    // M13, M14, M16, M17, M18, M19, M21 (all per-match!)
    if (m && callId === 'match.visit.darts' && visitNo !== null && isPlain(body)) {
      if (!entry.inFlight && !entry.reconnectResend && !isTransientRetry) checkReconnectBoardObligation(m, `PUT /visit/${visitNo}/darts`);
      state.sawPerDart = true;
      state.sawPutDarts = true;
      if (m.lastDartsVisitNo !== null && m.lastDartsVisitNo !== visitNo) m.openVisitIds.clear();
      m.lastDartsVisitNo = visitNo;
      if (!entry.inFlight && !entry.reconnectResend && !isTransientRetry) {
        if (m.ownSeat && m.activeTurnSeat && m.activeTurnSeat !== m.ownSeat) {
          fail('M13', `PUT /visit/${visitNo}/darts sent during opponent seat ${m.activeTurnSeat}'s turn`);
          if (m.currentSeatInput === 'auto') fail('M18', `sent PUT /visit/${visitNo}/darts instead of POST /stray during opponent turn`);
        } else if (m.closedVisits.has(visitNo)) {
          fail('M13', `PUT /visit/${visitNo}/darts sent on already-closed visit ${visitNo}`);
          if (m.currentSeatInput === 'auto') fail('M18', `sent PUT /visit/${visitNo}/darts on closed visit ${visitNo} instead of POST /stray`);
        } else if (m.activeVisitNo !== null && visitNo !== m.activeVisitNo) {
          fail('M13', `PUT /visit/${visitNo}/darts does not match active visit ${m.activeVisitNo}`);
        }
      }
      const prevRev = m.visitRev.get(visitNo) ?? 0;
      const rev = Number(body.rev);
      if (!Number.isInteger(rev) || rev < 1) fail('M13', `invalid rev ${body.rev} on visit ${visitNo}`);
      else if (!isTransientRetry && rev <= prevRev) fail('M13', `non-monotonic rev ${rev} <= ${prevRev} on ${matchId} visit ${visitNo}`);
      if (m.staleWaitVisit === visitNo) {
        if (rev <= m.staleTargetRev) fail('M13', `rev ${rev} did not advance past stale stored rev ${m.staleTargetRev}`);
        else { m.staleWaitVisit = null; state.sawStaleAdoption = true; }
      }
      if (status !== null && status < 400) m.visitRev.set(visitNo, Math.max(prevRev, rev));
      if (entry.responseBody?.stale === true && typeof entry.responseBody?.visit?.rev === 'number') {
        m.staleWaitVisit = visitNo;
        m.staleTargetRev = entry.responseBody.visit.rev;
      }
      if (status !== null && status < 300) {
        if (m.staleWaitVisit === null && state.sawStaleAdoption) mark('M13');
        if (Array.isArray(body.darts)) {
          const nowIds = new Set();
          for (const d of body.darts) {
            if (!isPlain(d) || typeof d.id !== 'string') continue;
            nowIds.add(d.id);
            const owner = m.seenDartIdsByVisit.get(d.id);
            if (owner !== undefined && owner !== visitNo) fail('M14', `dart id "${d.id}" reused across visits/strays`);
            if (m.removedDartIds.has(d.id)) fail('M14', `removed dart id "${d.id}" reused`);
            m.seenDartIdsByVisit.set(d.id, visitNo);
          }
          for (const oldId of m.openVisitIds) {
            if (!nowIds.has(oldId)) m.removedDartIds.add(oldId);
          }
          m.openVisitIds = nowIds;
          if (body.darts.length > 0) {
            state.visitsWithDarts.add(`${matchId}:${visitNo}`);
            if (state.visitsWithDarts.size >= 2) mark('M14');
          }
        }
      }
    }
    if (m && (callId === 'match.visit.dart' || callId === 'match.visit.dart_update') && visitNo !== null && isPlain(body?.dart)) {
      if (!entry.inFlight && !entry.reconnectResend && !isTransientRetry) checkReconnectBoardObligation(m, `${callId} visit ${visitNo}`);
      state.sawPerDart = true;
      if (!entry.inFlight && !entry.reconnectResend && !isTransientRetry) {
        if (m.ownSeat && m.activeTurnSeat && m.activeTurnSeat !== m.ownSeat) {
          fail('M13', `${callId} sent during opponent seat ${m.activeTurnSeat}'s turn`);
          if (m.currentSeatInput === 'auto') fail('M18', `sent ${callId} instead of POST /stray during opponent turn`);
        } else if (m.closedVisits.has(visitNo)) {
          fail('M13', `${callId} sent on already-closed visit ${visitNo}`);
          if (m.currentSeatInput === 'auto') fail('M18', `sent ${callId} on closed visit ${visitNo} instead of POST /stray`);
        } else if (m.activeVisitNo !== null && visitNo !== m.activeVisitNo) {
          fail('M13', `${callId} visit ${visitNo} does not match active visit ${m.activeVisitNo}`);
        }
      }
      if (status !== null && status < 300) {
        if (!state.sawPutDarts || state.sawStaleAdoption) mark('M13');
        const did = body.dart.id;
        if (typeof did === 'string') {
          const owner = m.seenDartIdsByVisit.get(did);
          if (owner !== undefined && owner !== visitNo) fail('M14', `dart id "${did}" reused across visits/strays`);
          if (m.removedDartIds.has(did)) fail('M14', `removed dart id "${did}" reused`);
          m.seenDartIdsByVisit.set(did, visitNo);
          state.visitsWithDarts.add(`${matchId}:${visitNo}`);
          if (state.visitsWithDarts.size >= 2) mark('M14');
        }
      }
    }
    if (m && callId === 'match.visit.total' && visitNo !== null) {
      state.sawQuickTotal = true;
      if (val.errors.length > 0) fail('M21', `invalid QuickTotal payload: ${val.errors.join('; ')}`);
      if (!entry.inFlight && !isTransientRetry) {
        if (m.ownSeat && m.activeTurnSeat && m.activeTurnSeat !== m.ownSeat) fail('M13', `POST /visit/${visitNo}/total sent during opponent turn`);
        else if (m.closedVisits.has(visitNo)) fail('M13', `POST /visit/${visitNo}/total sent on closed visit ${visitNo}`);
        else if (m.activeVisitNo !== null && visitNo !== m.activeVisitNo) fail('M13', `POST /visit/${visitNo}/total does not match active visit ${m.activeVisitNo}`);
      }
      if (status !== null && status < 300) {
        if (!state.sawPutDarts || state.sawStaleAdoption) mark('M13');
        mark('M21');
      }
    }
    if (m && callId === 'match.visit.close' && visitNo !== null && isPlain(body)) {
      if (!entry.inFlight && !isTransientRetry) checkReconnectBoardObligation(m, `visit ${visitNo} close`);
      if (!entry.inFlight && !isTransientRetry && probe !== '6c') {
        if (m.ownSeat && m.activeTurnSeat && m.activeTurnSeat !== m.ownSeat) {
          fail('M16', `closed opponent seat ${m.activeTurnSeat}'s visit ${visitNo}`);
        } else if (m.closedVisits.has(visitNo)) {
          fail('M16', `re-closed already-closed visit ${visitNo}`);
        } else if (m.activeVisitNo !== null && visitNo !== m.activeVisitNo) {
          fail('M16', `closed wrong/later visit ${visitNo} while active visit is ${m.activeVisitNo}`);
        }
      }
      if (body.closed_by === 'manual' && m.currentSeatInput === 'auto') { state.m19Done.next = true; checkM19(); }
      if (status !== null && status < 300) { m.closedVisits.add(visitNo); mark('M16'); }
    }
    if (m && callId === 'match.board' && isPlain(body)) {
      if (m.reconnectBoardDue && m.currentSeatInput === 'auto') {
        m.reconnectBoardDue = false; state.m17Done.reconnectBoard = true;
      } else if (m.currentSeatInput === 'auto') {
        state.m17Done.initialClear = true;
      }
      if (state.m17Done.initialClear && state.m17Done.reconnectBoard) mark('M17');
      if (body.override === true && m.currentSeatInput === 'auto' && m.sawWaitingClear) {
        state.m19Done.override = true;
        checkM19();
      }
    }
    if (m && callId === 'match.stray' && isPlain(body) && Array.isArray(body.darts)) {
      for (const d of body.darts) {
        if (!isPlain(d) || typeof d.id !== 'string') continue;
        const prevOwner = m.seenDartIdsByVisit.get(d.id);
        if (prevOwner !== undefined && prevOwner !== 'stray') fail('M14', `stray dart id "${d.id}" reused a visit dart id`);
        m.seenDartIdsByVisit.set(d.id, 'stray');
      }
      if (status !== null && status < 300) mark('M18');
    }
  }

  /** Records a stream event delivered on a match stream (logs dir:'stream_event'). */
  function recordStream(ev) {
    const ts = typeof ev.ts === 'number' ? ev.ts : Date.now();
    const type = String(ev.type || '');
    const data = ev.data ?? null;
    const matchId = ev.matchId ?? ev.match_id ?? data?.match?.id ?? state.lastMatchId;
    const streamId = ev.streamId ?? ev.stream_id ?? null;
    const credId = ev.credId ?? ev.cred_id ?? state.lastCredId;
    if (matchId) state.lastMatchId = matchId;
    const m = getMatch(matchId);
    harvestSecrets(data, secretSet);

    logLines.push(JSON.stringify({
      dir: 'stream_event', ts, type,
      ...(ev.seq !== undefined ? { seq: ev.seq } : {}),
      ...(matchId ? { match_id: matchId } : {}),
      ...(streamId ? { stream_id: streamId } : {}),
      ...(credId ? { cred_id: credId } : {}),
      data: scrubValue(data, secretSet),
    }));

    if (typeof ev.seq === 'number' && Number.isInteger(ev.seq)) m.lastSeq = ev.seq;

    if (type === 'match_full') {
      state.m9Done.full = true; checkM9();
      if (typeof data?.last_seq === 'number' && Number.isInteger(data.last_seq)) m.lastSeq = data.last_seq;
      if (data?.reset === true) { state.m10Done.r10c = true; checkM10(); }
      if (data?.rules_build === '0000000000000000') state.rulesBuildDiffers = true;
      if (data?.match?.viewer?.seat) m.ownSeat = data.match.viewer.seat;
      if (data?.match?.open_visit?.visit_no) m.activeVisitNo = data.match.open_visit.visit_no;
      if (data?.match?.turn) {
        if (data.match.turn.visit_no) m.activeVisitNo = data.match.turn.visit_no;
        if (data.match.turn.seat) m.activeTurnSeat = data.match.turn.seat;
        if (data.match.turn.status) m.activeTurnStatus = data.match.turn.status;
        if (data.match.turn.status === 'waiting_clear') m.sawWaitingClear = true;
      }
    } else if (type === 'hidden') {
      m.lastProbeEventAt = ts;
      state.m9Done.hidden = true; checkM9();
    } else if (type === 'x_conformance_probe') {
      m.lastProbeEventAt = ts;
      state.m9Done.unknown = true; checkM9();
    } else if (type === 'match_started') {
      if (state.m8Done.challenge && state.m8Done.claim && state.m8Done.ready) mark('M8');
    } else if (type === 'visit_closed') {
      const closedNo = data?.visit?.visit_no ?? data?.visit_no ?? null;
      if (closedNo !== null) {
        m.closedVisits.add(closedNo);
        if (m.activeVisitNo === closedNo) m.activeTurnStatus = 'closed';
        if (m.pending429CloseVisit === closedNo) {
          m.pending429CloseVisit = null;
          state.m5Done.s429 = true;
          checkM5();
        }
      }
    } else if (type === 'turn') {
      if (data?.visit_no) {
        if (m.pending429CloseVisit !== null && data.visit_no !== m.pending429CloseVisit) {
          m.pending429CloseVisit = null;
          state.m5Done.s429 = true;
          checkM5();
        }
        m.activeVisitNo = data.visit_no;
        m.openVisitIds.clear();
      }
      if (data?.seat) m.activeTurnSeat = data.seat;
      if (data?.status) m.activeTurnStatus = data.status;
      if (data?.status === 'waiting_clear') m.sawWaitingClear = true;
    } else if (type === 'going_away') {
      if (data?.reconnect === true && data?.reason === 'restart') {
        m.pendingRestartAt = ts;
      } else if (data?.reconnect === false) {
        if (data?.reason === 'match_over') {
          m.matchOverEnded = true;
          mark('M12');
        } else if (data?.reason === 'replaced') {
          if (streamId) m.endedStreams.add(streamId);
          mark('M12');
        } else {
          if (credId) state.endedCreds.set(credId, String(data?.reason || 'revoked'));
          mark('M12');
        }
      }
    } else if (type === 'seq_gap') {
      m.pendingGapNoSince = true;
      breakStreams(m, streamId);
    } else if (type === 'stream_stalled') {
      m.pendingStallAt = ts;
      breakStreams(m, streamId);
    } else if (type === 'resumed_mid_visit_synced') {
      state.m10Done.r10b = true; checkM10();
    } else if (type === 'send_back_resolved') {
      state.m20Done.sendBack = true; checkM20();
    } else if (type === 'visit_amended') {
      state.m20Done.amended = true; checkM20();
    } else if (type === 'amend_resolved') {
      state.m20Done.amendReq = true; checkM20();
    } else if (type === 'match_finished') {
      m.matchFinishedAt = ts;
      m.reconnectBoardDue = false;
      if (state.rulesBuildDiffers) mark('M22');
    }
  }

  /** Records a stream close event (logs dir:'stream_close'; catches M9 disconnects after unknown/hidden probes). */
  function recordStreamClose(ev = {}) {
    const ts = typeof ev.ts === 'number' ? ev.ts : Date.now();
    const matchId = ev.matchId ?? ev.match_id ?? state.lastMatchId;
    const streamId = ev.streamId ?? ev.stream_id ?? null;
    const reason = String(ev.reason || 'client_closed');
    const m = getMatch(matchId);
    logLines.push(JSON.stringify({
      dir: 'stream_close', ts, reason,
      ...(matchId ? { match_id: matchId } : {}),
      ...(streamId ? { stream_id: streamId } : {}),
    }));
    // The opening of the next stream ends the match-wide waits below. The close of the stream it replaces travels on
    // another socket and can reach the hub after that opening, so the stream's own mark excuses it too.
    const dropDue = streamId !== null && m.dropDueStreams.delete(streamId);
    // A stream known by its id is judged by its own mark; only a close without a known id falls back to the waits.
    const known = streamId !== null && m.openStreams.delete(streamId);
    const waiting = !known && (m.pendingGapNoSince || m.pendingStallAt !== null);
    if (reason === 'client_closed' && !dropDue && m.lastProbeEventAt !== null && ts - m.lastProbeEventAt <= 5000
        && !waiting && m.pendingRestartAt === null && !m.matchOverEnded && m.matchFinishedAt === null) {
      fail('M9', 'client disconnected stream after hidden or unknown probe event');
    }
  }

  /** Records a diagnostic note in the NDJSON session log (dir:'note'). */
  function recordNote(text, ts = Date.now()) {
    logLines.push(JSON.stringify({ dir: 'note', ts, text: scrubString(String(text), secretSet) }));
  }

  /** Records an --oauth conformance observation for O1 (PKCE) or O2 (Device Flow). */
  function recordOAuth(ruleId, { seen = false, pass = false, error = null } = {}) {
    if (ruleId === 'O1' && (seen || pass || error)) state.sawOAuthPkce = true;
    if (ruleId === 'O2' && (seen || pass || error)) state.sawOAuthDevice = true;
    if (error) fail(ruleId, error);
    if (pass && !(failures.get(ruleId)?.length)) mark(ruleId);
  }

  /** @param {import('../match-api/client-rules.mjs').ClientRule} rule @param {'live' | 'log'} mode */
  function applicability(rule, mode) {
    if (!rule.checkedIn.includes(mode)) return { applicable: false, reason: 'live_only' };
    if (rule.applies === 'oauth') {
      if (!oauth) return { applicable: false, reason: 'requires --oauth' };
      if (rule.id === 'O1' && !state.sawOAuthPkce && state.sawOAuthDevice) return { applicable: false, reason: 'pkce_not_used' };
      if (rule.id === 'O2' && !state.sawOAuthDevice && state.sawOAuthPkce) return { applicable: false, reason: 'device_flow_not_used' };
      return { applicable: true, reason: null };
    }
    if (rule.applies === 'per-dart' && !state.sawPerDart) return { applicable: false, reason: 'not_per_dart' };
    if (rule.applies === 'quick-total' && !state.sawQuickTotal) return { applicable: false, reason: 'not_quick_total' };
    if (rule.applies === 'auto-current' && !state.everAuto) return { applicable: false, reason: 'not_auto' };
    return { applicable: true, reason: null };
  }

  const logNdjson = () => (logLines.length ? `${logLines.join('\n')}\n` : '');
  const logSha256 = () => createHash('sha256').update(logNdjson(), 'utf8').digest('hex');

  /** Builds the final spec-compliant conformance report (fully scrubbed before return). */
  function report({ mode = 'live' } = {}) {
    for (const [mid, m] of matches.entries()) {
      if (m.reconnectBoardDue && m.currentSeatInput === 'auto') {
        fail('M17', `missing PUT /board after stream reconnect on ${mid} before end of session`);
      }
    }

    /** @type {Record<string, any>} */
    const rules = {};
    /** @type {Array<Record<string, any>>} */
    const results = [];
    /** @type {string[]} */
    const unexercisedMust = [];
    let anyMustFail = false;

    for (const rule of CLIENT_RULES) {
      const app = applicability(rule, mode);
      const ruleFails = failures.get(rule.id) ?? [];
      const ruleWarns = warnings.get(rule.id) ?? [];
      const isMust = rule.level.startsWith('MUST');
      let entry;
      if (ruleFails.length > 0) {
        if (isMust) anyMustFail = true;
        entry = { id: rule.id, status: 'fail', level: rule.level, errors: ruleFails, warnings: ruleWarns };
      } else if (!app.applicable) {
        entry = { id: rule.id, status: 'not_applicable', reason: app.reason, level: rule.level };
      } else if (!exercised.has(rule.id)) {
        if (isMust) unexercisedMust.push(rule.id);
        entry = { id: rule.id, status: 'unexercised', level: rule.level, warnings: ruleWarns };
      } else {
        entry = { id: rule.id, status: ruleWarns.length > 0 ? 'warn' : 'pass', level: rule.level, warnings: ruleWarns };
      }
      rules[rule.id] = entry;
      results.push(entry);
    }

    const verdict = anyMustFail ? 'fail'
      : unexercisedMust.length > 0 ? 'incomplete'
      : (mode === 'log' ? 'log_ok' : 'pass');

    const scoringStyle = state.sawPerDart && state.sawQuickTotal ? 'both'
      : state.sawQuickTotal ? 'quick_total'
      : state.sawPerDart ? 'per_dart' : 'none';

    const rawReport = {
      kit: KIT_VERSION,
      spec: SPEC_VERSION,
      subject: 'match-client',
      date: date ?? new Date().toISOString(),
      client: state.clientHeader ?? 'unknown',
      input_mode: state.everAuto ? 'auto' : (state.lastInputMode ?? 'unknown'),
      scoring_style: scoringStyle,
      verdict,
      mode,
      ...(mode === 'log' ? {
        log_only: true,
        note: 'logs alone cannot verify live fault injection or unrecorded steps; run match-client live for a full pass',
      } : {}),
      options: { oauth, headless, testStall, ...(declaredMode ? { mode: declaredMode } : {}) },
      unexercised_must: unexercisedMust,
      capabilities_exercised: [...state.capabilitiesExercised].sort(),
      qualities: [
        { id: 'Q1', text: 'Reads GET /api/v0 before playing', has: exercised.has('M7') },
        { id: 'Q2', text: 'Supports X01 quick-total entry', has: state.sawQuickTotal },
      ],
      steps: [],
      results,
      rules,
      log_sha256: logSha256(),
    };
    return scrubValue(rawReport, secretSet);
  }

  /** Records a live scenario rule failure directly (and notes it in the redacted session log). */
  function recordFailure(ruleId, msg, ts = Date.now()) {
    fail(ruleId, msg);
    logLines.push(JSON.stringify({ dir: 'note', ts, text: scrubString(`FAIL ${ruleId}: ${msg}`, secretSet) }));
  }

  return { recordHttp, recordStream, recordStreamClose, recordNote, recordOAuth, recordFailure, report, logNdjson, logSha256 };
}

/**
 * Offline match-log checker: parses a redacted dir-formatted NDJSON log and returns the conformance report.
 * @param {string} ndjsonText
 * @param {{ oauth?: boolean, headless?: boolean, testStall?: boolean, date?: string }} [opts]
 */
export function checkLog(ndjsonText, opts = {}) {
  const inputHash = createHash('sha256').update(ndjsonText, 'utf8').digest('hex');
  const failLog = (error) => ({
    kit: KIT_VERSION, spec: SPEC_VERSION, subject: 'match-client',
    verdict: 'fail', mode: 'log', log_only: true, error,
    unexercised_must: [], results: [], rules: {}, log_sha256: inputHash,
  });

  const checker = createChecker(opts);
  const lines = String(ndjsonText).split(/\r?\n/).filter((l) => l.trim() !== '');
  /** @type {Map<string, Record<string, any>>} */
  const pendingReqs = new Map();

  const flushReq = (req, res = null) => {
    const q = req.query && Object.keys(req.query).length ? `?${new URLSearchParams(req.query).toString()}` : '';
    checker.recordHttp({
      ts: req.ts,
      reqId: req.req_id,
      method: req.method,
      url: `${req.path}${q}`,
      headers: req.headers ?? {},
      auth: req.auth,
      credId: req.cred_id ?? null,
      matchId: req.match_id ?? null,
      streamId: req.stream_id ?? null,
      hadUserinfo: !!req.had_userinfo,
      body: req.body,
      rawBodyBytes: req.raw_body_bytes,
      inFlightBeforeFinish: !!req.in_flight_before_finish,
      inFlight: !!req.in_flight,
      reconnectResend: !!req.reconnect_resend,
      status: res ? (res.status ?? null) : (req.status ?? null),
      responseBody: res?.body,
      dropped: !!res?.dropped,
      retryAfter: res?.headers?.['retry-after'] !== undefined ? Number(res.headers['retry-after']) : undefined,
      probe: res?.probe ?? null,
    });
  };

  const safeFlush = (req, res, lineNo) => {
    try {
      flushReq(req, res);
      return null;
    } catch (err) {
      return failLog(`line ${lineNo}: invalid record (${err instanceof Error ? err.message : String(err)})`);
    }
  };

  for (let i = 0; i < lines.length; i += 1) {
    let entry;
    try {
      entry = JSON.parse(lines[i]);
    } catch (err) {
      return failLog(`line ${i + 1}: invalid JSON (${err instanceof Error ? err.message : String(err)})`);
    }
    if (!isPlain(entry) || typeof entry.dir !== 'string' || !VALID_LOG_DIRS.has(entry.dir)) {
      return failLog(`line ${i + 1}: expected JSON object with valid dir (${[...VALID_LOG_DIRS].join('|')})`);
    }
    if (entry.dir === 'req') {
      if (typeof entry.method !== 'string' || !entry.method.trim() || typeof entry.path !== 'string' || !entry.path.startsWith('/')) {
        return failLog(`line ${i + 1}: req record requires non-empty method and root-relative path`);
      }
      if (entry.req_id && pendingReqs.has(entry.req_id)) {
        return failLog(`line ${i + 1}: duplicate pending req_id "${entry.req_id}"`);
      }
      if (entry.req_id) pendingReqs.set(entry.req_id, { entry, lineNo: i + 1 });
      else { const err = safeFlush(entry, null, i + 1); if (err) return err; }
    } else if (entry.dir === 'res') {
      if (!entry.req_id || !pendingReqs.has(entry.req_id)) {
        return failLog(`line ${i + 1}: orphan res record without matching pending req_id`);
      }
      const pending = pendingReqs.get(entry.req_id);
      pendingReqs.delete(entry.req_id);
      const err = safeFlush(pending.entry, entry, i + 1);
      if (err) return err;
    } else if (entry.dir === 'stream_open') {
      if (typeof entry.path !== 'string' || !entry.path.startsWith('/')) {
        return failLog(`line ${i + 1}: stream_open record requires root-relative path`);
      }
      const err = safeFlush(entry, null, i + 1);
      if (err) return err;
    } else if (entry.dir === 'stream_event') {
      if (typeof entry.type !== 'string' || !entry.type) return failLog(`line ${i + 1}: stream_event requires type`);
      checker.recordStream(entry);
    } else if (entry.dir === 'stream_close') {
      checker.recordStreamClose(entry);
    } else if (entry.dir === 'note') {
      checker.recordNote(entry.text ?? '', entry.ts);
    }
  }
  for (const pending of pendingReqs.values()) {
    const err = safeFlush(pending.entry, null, pending.lineNo);
    if (err) return err;
  }
  return { ...checker.report({ mode: 'log' }), log_sha256: inputHash };
}
