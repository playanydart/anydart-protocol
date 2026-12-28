// SPDX-License-Identifier: Apache-2.0
// Strict --oauth conformance checks (O1 PKCE S256 & O2 Device Flow polling) for Match API v0.2.

import { createHash, randomBytes } from 'node:crypto';

const CLIENT_ID_RE = /^[\x20-\x7E]{1,200}$/;
const CODE_CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/;
const CODE_VERIFIER_RE = /^[A-Za-z0-9._~-]{43,128}$/;
const REVERSE_DNS_SCHEME_RE = /^[a-z][a-z0-9+.-]*\.[a-z0-9+.-]*:$/i;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';

/**
 * RFC 8252 / Match API §4 redirect URI policy:
 * allows https://, http:// loopback (127.0.0.1, localhost, [::1]), or a dot-containing custom scheme,
 * with no fragment (including empty `#`) and no userinfo (`user:pass@`).
 * @param {string} raw
 */
export function isAllowedRedirectUri(raw) {
  if (typeof raw !== 'string' || !raw.trim() || raw.includes('#')) return false;
  let u;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.username || u.password) return false;
  const proto = u.protocol.toLowerCase();
  if (proto === 'https:') return Boolean(u.hostname);
  if (proto === 'http:') return LOOPBACK_HOSTS.has(u.hostname.toLowerCase());
  return REVERSE_DNS_SCHEME_RE.test(proto);
}

/**
 * Creates a strict OAuth 2.0 hook for mock-hub.mjs (--oauth mode) covering O1 (PKCE) and O2 (Device Flow).
 * O2 counts as passed only once interval adherence, slow_down backoff, AND terminal-error handling
 * (access_denied or expired_token) have all been exercised without error.
 * @param {{
 *   checker: { recordOAuth: (ruleId: 'O1' | 'O2', ev: { seen?: boolean, pass?: boolean, error?: string }) => void, recordHttp: (ev: any) => void },
 *   deviceIntervalSec?: number,
 *   slowDownIncrementSec?: number,
 *   injectSlowDown?: boolean,
 *   deviceScenario?: 'approve' | 'access_denied' | 'expired_token',
 *   toleranceRatio?: number,
 *   now?: () => number,
 * }} opts
 */
export function createOAuthChecks(opts) {
  const {
    checker,
    deviceIntervalSec = 1,
    slowDownIncrementSec = 5,
    injectSlowDown = true,
    deviceScenario = 'approve',
    toleranceRatio = 0.85,
    now = () => Date.now(),
  } = opts;

  /** @type {Map<string, { code: string, client_id: string, redirect_uri: string, code_challenge: string, state: string, scope: string, used: boolean }>} */
  const authCodes = new Map();
  /** @type {Map<string, { device_code: string, user_code: string, client_id: string, scope: string, token: string, currentIntervalMs: number, lastPollAt: number | null, pollCount: number, slowDownSent: boolean, approved: boolean, terminal: 'access_denied' | 'expired_token' | null, scenario: 'approve' | 'access_denied' | 'expired_token' }>} */
  const deviceCodes = new Map();

  let nextScenario = deviceScenario;
  const o2Sub = { intervalOk: false, slowDownOk: false, terminalOk: false };
  const maybePassO2 = () => {
    if (o2Sub.intervalOk && o2Sub.slowDownOk && o2Sub.terminalOk) {
      checker.recordOAuth('O2', { pass: true });
    }
  };

  /** Changes the device-flow outcome for subsequent POST /oauth/device calls. */
  function setDeviceScenario(scenario) {
    nextScenario = scenario;
  }

  /** @param {any} ctx @returns {Promise<boolean>} */
  async function oauthHook(ctx) {
    const { method, pathname, urlObj, body, req, res, reqId, rawUrl, sendJson, validTokens } = ctx;
    const baseUrl = `${urlObj.protocol}//${urlObj.host}`;
    const ts = now();

    // O1 part 1: GET /oauth/authorize (PKCE S256, state, redirect_uri, client_id, scope)
    if (method === 'GET' && pathname === '/oauth/authorize') {
      checker.recordOAuth('O1', { seen: true });
      const qp = urlObj.searchParams;
      const responseType = qp.get('response_type') || '';
      const clientId = qp.get('client_id') ?? '';
      const redirectUri = (qp.get('redirect_uri') || '').trim();
      const challengeMethod = qp.get('code_challenge_method') || '';
      const challenge = qp.get('code_challenge') || '';
      const state = (qp.get('state') || '').trim();
      const scope = (qp.get('scope') || '').trim();

      const problems = [];
      if (responseType !== 'code') problems.push(`response_type must be "code" (got "${responseType}")`);
      if (!CLIENT_ID_RE.test(clientId)) problems.push('missing or invalid client_id (must be 1-200 printable ASCII chars)');
      if (!isAllowedRedirectUri(redirectUri)) problems.push('disallowed redirect_uri (must be https, loopback http, or dot custom scheme with no fragment or userinfo)');
      if (challengeMethod !== 'S256') problems.push(`code_challenge_method must be "S256" (got "${challengeMethod || 'none'}")`);
      if (!CODE_CHALLENGE_RE.test(challenge)) problems.push('invalid or missing PKCE code_challenge');
      if (!state) problems.push('missing non-empty state parameter');
      if (!scope) problems.push('missing non-empty scope parameter');

      if (problems.length > 0) {
        for (const p of problems) checker.recordOAuth('O1', { error: p });
        const errCode = problems.length === 1 && !scope ? 'invalid_scope' : 'invalid_request';
        sendJson(400, { error: errCode, error_description: problems.join('; ') });
        return true;
      }

      const code = `ac_${randomBytes(16).toString('hex')}`;
      authCodes.set(code, { code, client_id: clientId, redirect_uri: redirectUri, code_challenge: challenge, state, scope, used: false });
      const target = new URL(redirectUri);
      target.searchParams.set('code', code);
      target.searchParams.set('state', state);
      target.searchParams.set('iss', baseUrl);
      res.writeHead(302, { Location: target.toString() });
      res.end();
      checker.recordHttp({ ts, reqId, method, url: rawUrl, headers: req.headers, status: 302 });
      return true;
    }

    // O2 part 1: POST /oauth/device (requires client_id and scope per spec §4)
    if (method === 'POST' && pathname === '/oauth/device') {
      checker.recordOAuth('O2', { seen: true });
      const b = body && typeof body === 'object' ? body : {};
      const clientId = typeof b.client_id === 'string' ? b.client_id : '';
      const scope = typeof b.scope === 'string' ? b.scope.trim() : '';
      if (!CLIENT_ID_RE.test(clientId)) {
        checker.recordOAuth('O2', { error: 'missing or invalid client_id on /oauth/device (must be 1-200 printable ASCII chars)' });
        sendJson(400, { error: 'invalid_request', error_description: 'client_id is missing or malformed.' });
        return true;
      }
      if (!scope) {
        checker.recordOAuth('O2', { error: 'missing non-empty scope on /oauth/device' });
        sendJson(400, { error: 'invalid_scope', error_description: 'scope is required.' });
        return true;
      }
      const dc = `dc_${randomBytes(12).toString('hex')}`;
      const uc = 'BCDF-GHJK';
      const devTok = `adt_${randomBytes(18).toString('hex')}`;
      const intervalSec = Math.max(1, Math.round(deviceIntervalSec));
      deviceCodes.set(dc, {
        device_code: dc, user_code: uc, client_id: clientId, scope, token: devTok,
        currentIntervalMs: intervalSec * 1000, lastPollAt: null, pollCount: 0,
        slowDownSent: false, approved: false, terminal: null, scenario: nextScenario,
      });
      sendJson(200, {
        device_code: dc, user_code: uc,
        verification_uri: `${baseUrl}/device`, verification_uri_complete: `${baseUrl}/device?code=${uc}`,
        expires_in: 600, interval: intervalSec,
      });
      return true;
    }

    // O1 part 2 & O2 part 2: POST /oauth/token
    if (method === 'POST' && pathname === '/oauth/token') {
      const b = body && typeof body === 'object' ? body : {};
      const grantType = String(b.grant_type || '');

      if (grantType === 'authorization_code') {
        checker.recordOAuth('O1', { seen: true });
        const code = String(b.code || '');
        const redirectUri = String(b.redirect_uri || '');
        const verifier = String(b.code_verifier || '');
        const clientId = typeof b.client_id === 'string' ? b.client_id : '';
        if (!CLIENT_ID_RE.test(clientId)) {
          checker.recordOAuth('O1', { error: 'missing or invalid client_id on /oauth/token' });
          sendJson(400, { error: 'invalid_request', error_description: 'client_id is missing or malformed.' });
          return true;
        }
        const entry = authCodes.get(code);
        if (!entry) {
          checker.recordOAuth('O1', { error: 'unknown authorization code on /oauth/token' });
          sendJson(400, { error: 'invalid_grant', error_description: 'Unknown authorization code.' });
          return true;
        }
        if (entry.used) {
          checker.recordOAuth('O1', { error: 'reused single-use authorization code on /oauth/token' });
          sendJson(400, { error: 'invalid_grant', error_description: 'Authorization code already used.' });
          return true;
        }
        entry.used = true;
        if (clientId !== entry.client_id) {
          checker.recordOAuth('O1', { error: 'client_id mismatch on /oauth/token' });
          sendJson(400, { error: 'invalid_grant', error_description: 'client_id mismatch.' });
          return true;
        }
        if (redirectUri !== entry.redirect_uri) {
          checker.recordOAuth('O1', { error: 'redirect_uri mismatch on /oauth/token' });
          sendJson(400, { error: 'invalid_grant', error_description: 'redirect_uri mismatch.' });
          return true;
        }
        if (!CODE_VERIFIER_RE.test(verifier)) {
          checker.recordOAuth('O1', { error: 'invalid code_verifier format or length (must be 43-128 unreserved chars)' });
          sendJson(400, { error: 'invalid_request', error_description: 'Invalid code_verifier.' });
          return true;
        }
        const computed = createHash('sha256').update(verifier, 'ascii').digest('base64url');
        if (computed !== entry.code_challenge) {
          checker.recordOAuth('O1', { error: 'PKCE code_verifier does not match S256 code_challenge' });
          sendJson(400, { error: 'invalid_grant', error_description: 'PKCE verification failed.' });
          return true;
        }
        const accessToken = `adt_${randomBytes(18).toString('hex')}`;
        validTokens.add(accessToken);
        checker.recordOAuth('O1', { pass: true });
        sendJson(200, { access_token: accessToken, token_type: 'Bearer', expires_in: 86400, scope: entry.scope });
        return true;
      }

      if (grantType === DEVICE_GRANT) {
        checker.recordOAuth('O2', { seen: true });
        const clientId = typeof b.client_id === 'string' ? b.client_id : '';
        if (!CLIENT_ID_RE.test(clientId)) {
          checker.recordOAuth('O2', { error: 'missing or invalid client_id on device /oauth/token poll' });
          sendJson(400, { error: 'invalid_request', error_description: 'client_id is missing or malformed.' });
          return true;
        }
        const dc = deviceCodes.get(String(b.device_code || ''));
        if (!dc) {
          checker.recordOAuth('O2', { error: 'unknown device_code on /oauth/token' });
          sendJson(400, { error: 'invalid_grant', error_description: 'Unknown device_code.' });
          return true;
        }
        if (clientId !== dc.client_id) {
          checker.recordOAuth('O2', { error: 'client_id mismatch on device /oauth/token poll' });
          sendJson(400, { error: 'invalid_grant', error_description: 'client_id mismatch.' });
          return true;
        }
        if (dc.terminal !== null) {
          checker.recordOAuth('O2', { error: `continued polling /oauth/token after terminal "${dc.terminal}"` });
          sendJson(400, { error: dc.terminal, error_description: `Device flow ended with ${dc.terminal}.` });
          return true;
        }
        let timingOk = true;
        if (dc.lastPollAt !== null) {
          const dt = ts - dc.lastPollAt;
          const minMs = Math.floor(dc.currentIntervalMs * toleranceRatio);
          if (dt < minMs) {
            timingOk = false;
            const msg = dc.slowDownSent
              ? `did not increase wait after slow_down (${dt}ms < ${dc.currentIntervalMs}ms)`
              : `polled faster than device interval (${dt}ms < ${dc.currentIntervalMs}ms)`;
            checker.recordOAuth('O2', { error: msg });
          } else if (dc.slowDownSent) {
            o2Sub.slowDownOk = true;
          } else {
            o2Sub.intervalOk = true;
          }
        }
        dc.lastPollAt = ts;
        dc.pollCount += 1;

        if (dc.pollCount === 1) {
          sendJson(400, { error: 'authorization_pending' });
          return true;
        }
        if (injectSlowDown && !dc.slowDownSent) {
          dc.slowDownSent = true;
          dc.currentIntervalMs += slowDownIncrementSec * 1000;
          sendJson(400, { error: 'slow_down' });
          return true;
        }
        if (dc.scenario === 'access_denied' || dc.scenario === 'expired_token') {
          dc.terminal = dc.scenario;
          if (timingOk) o2Sub.terminalOk = true;
          maybePassO2();
          sendJson(400, { error: dc.scenario });
          return true;
        }
        dc.approved = true;
        validTokens.add(dc.token);
        maybePassO2();
        sendJson(200, { access_token: dc.token, token_type: 'Bearer', expires_in: 86400, scope: dc.scope });
        return true;
      }

      sendJson(400, { error: 'unsupported_grant_type', error_description: `Unsupported grant_type "${grantType}".` });
      return true;
    }

    return false;
  }

  return { oauthHook, setDeviceScenario, authCodes, deviceCodes, o2Sub };
}
