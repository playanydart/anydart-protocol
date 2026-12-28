// SPDX-License-Identifier: Apache-2.0
// Tests: strict --oauth conformance checks for O1 (PKCE S256) and O2 (Device Flow polling),
// plus M1/M4/M5 compatibility (live and offline checkLog) and log redaction of OAuth secrets.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { checkLog } from '../lib/match-client/checker.mjs';
import { createMockHub } from '../lib/match-client/mock-hub.mjs';
import { isAllowedRedirectUri } from '../lib/match-client/oauth-checks.mjs';

const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';
const sha256b64u = (v) => createHash('sha256').update(v, 'ascii').digest('base64url');
const FORM_HDR = { 'user-agent': 'oauth-test/1.0', 'anydart-client': 'oauth-test/1.0', 'content-type': 'application/x-www-form-urlencoded' };

test('isAllowedRedirectUri enforces https, loopback http, dot custom scheme, no fragment (incl. empty #), and no userinfo', () => {
  assert.equal(isAllowedRedirectUri('https://app.example.com/callback'), true);
  assert.equal(isAllowedRedirectUri('http://127.0.0.1:4321/cb'), true);
  assert.equal(isAllowedRedirectUri('http://localhost:8080/cb'), true);
  assert.equal(isAllowedRedirectUri('http://[::1]:8080/cb'), true);
  assert.equal(isAllowedRedirectUri('com.example.dartapp:/oauth/cb'), true);
  assert.equal(isAllowedRedirectUri('io.anydart.mobile://callback'), true);

  assert.equal(isAllowedRedirectUri('http://evil.example.com/cb'), false);
  assert.equal(isAllowedRedirectUri('myapp://callback'), false);
  assert.equal(isAllowedRedirectUri('javascript:alert(1)'), false);
  assert.equal(isAllowedRedirectUri('https://app.example.com/cb#frag'), false);
  assert.equal(isAllowedRedirectUri('https://app.example.com/cb#'), false);
  assert.equal(isAllowedRedirectUri(['https://u:p', 'app.example.com/cb'].join('@')), false);
  assert.equal(isAllowedRedirectUri(['http://u:p', 'localhost/cb'].join('@')), false);
  assert.equal(isAllowedRedirectUri(''), false);
});

test('O1 PKCE pass: S256 + state + scope + client_id + allowed redirect_uri + valid verifier, M1/M3/M4/M5 clean and secrets redacted', async () => {
  const hub = createMockHub({ oauth: true });
  const { url } = await hub.start();
  try {
    const verifier = 'v'.repeat(48) + '_pkce_verifier_12345';
    const challenge = sha256b64u(verifier);
    const redirectUri = 'http://127.0.0.1:4567/callback';
    const authUrl = `${url}/oauth/authorize?${new URLSearchParams({
      response_type: 'code', client_id: 'demo-app', redirect_uri: redirectUri,
      code_challenge: challenge, code_challenge_method: 'S256', state: 'st_98765', scope: 'match:play match:read',
    })}`;

    const authRes = await fetch(authUrl, { headers: { 'user-agent': 'oauth-test/1.0', 'anydart-client': 'oauth-test/1.0' }, redirect: 'manual' });
    assert.equal(authRes.status, 302);
    const loc = new URL(authRes.headers.get('location') || '');
    assert.equal(`${loc.origin}${loc.pathname}`, redirectUri);
    assert.equal(loc.searchParams.get('state'), 'st_98765');
    assert.equal(loc.searchParams.get('iss'), url);
    const code = loc.searchParams.get('code');
    assert.ok(code && code.startsWith('ac_'));

    const tokRes = await fetch(`${url}/oauth/token`, {
      method: 'POST', headers: FORM_HDR,
      body: new URLSearchParams({
        grant_type: 'authorization_code', code, redirect_uri: redirectUri,
        client_id: 'demo-app', code_verifier: verifier,
      }).toString(),
    });
    assert.equal(tokRes.status, 200);
    const tokBody = await tokRes.json();
    assert.ok(tokBody.access_token.startsWith('adt_'));

    const acctRes = await fetch(`${url}/api/v0/account`, {
      headers: { authorization: `Bearer ${tokBody.access_token}`, 'user-agent': 'oauth-test/1.0', 'anydart-client': 'oauth-test/1.0' },
    });
    assert.equal(acctRes.status, 200);

    const rep = hub.checker.report({ mode: 'live' });
    assert.equal(rep.rules.O1.status, 'pass');
    assert.equal(rep.rules.O2.status, 'not_applicable');
    assert.equal(rep.rules.O2.reason, 'device_flow_not_used');
    assert.notEqual(rep.rules.M1.status, 'fail');
    assert.notEqual(rep.rules.M3.status, 'fail');
    assert.notEqual(rep.rules.M4.status, 'fail');
    assert.notEqual(rep.rules.M5.status, 'fail');

    const ndjson = hub.checker.logNdjson();
    assert.ok(!ndjson.includes(code), 'authorization code leaked in log');
    assert.ok(!ndjson.includes(verifier), 'code_verifier leaked in log');
    assert.ok(!ndjson.includes(tokBody.access_token), 'access_token leaked in log');
  } finally {
    await hub.stop();
  }
});

test('O1 PKCE failures: plain method, bad redirect_uri, missing state/scope/client_id, overlong client_id, wrong verifier, and code reuse', async () => {
  const verifier = 'a'.repeat(50);
  const challenge = sha256b64u(verifier);

  // 1) plain method
  {
    const hub = createMockHub({ oauth: true });
    const { url } = await hub.start();
    try {
      const r = await fetch(`${url}/oauth/authorize?${new URLSearchParams({
        response_type: 'code', client_id: 'c1', redirect_uri: 'https://app.example.com/cb',
        code_challenge: challenge, code_challenge_method: 'plain', state: 's1', scope: 'match:play',
      })}`, { headers: { 'user-agent': 'oauth-test/1.0' }, redirect: 'manual' });
      assert.equal(r.status, 400);
      assert.equal(hub.checker.report({ mode: 'live' }).rules.O1.status, 'fail');
    } finally { await hub.stop(); }
  }

  // 2) disallowed redirect_uri + missing state + missing scope + >200 char client_id
  {
    const hub = createMockHub({ oauth: true });
    const { url } = await hub.start();
    try {
      const r = await fetch(`${url}/oauth/authorize?${new URLSearchParams({
        response_type: 'code', client_id: 'x'.repeat(201), redirect_uri: 'http://evil.example/cb',
        code_challenge: challenge, code_challenge_method: 'S256',
      })}`, { headers: { 'user-agent': 'oauth-test/1.0' }, redirect: 'manual' });
      assert.equal(r.status, 400);
      const rep = hub.checker.report({ mode: 'live' });
      assert.equal(rep.rules.O1.status, 'fail');
      assert.ok(rep.rules.O1.errors.some((e) => e.includes('client_id')));
      assert.ok(rep.rules.O1.errors.some((e) => e.includes('redirect_uri')));
      assert.ok(rep.rules.O1.errors.some((e) => e.includes('state')));
      assert.ok(rep.rules.O1.errors.some((e) => e.includes('scope')));
    } finally { await hub.stop(); }
  }

  // 3) missing client_id on /oauth/token exchange
  {
    const hub = createMockHub({ oauth: true });
    const { url } = await hub.start();
    try {
      const a = await fetch(`${url}/oauth/authorize?${new URLSearchParams({
        response_type: 'code', client_id: 'c1', redirect_uri: 'com.example.app:/cb',
        code_challenge: challenge, code_challenge_method: 'S256', state: 's2', scope: 'match:play',
      })}`, { headers: { 'user-agent': 'oauth-test/1.0' }, redirect: 'manual' });
      const code = new URL(a.headers.get('location') || '').searchParams.get('code');
      const t = await fetch(`${url}/oauth/token`, {
        method: 'POST', headers: FORM_HDR,
        body: new URLSearchParams({
          grant_type: 'authorization_code', code, redirect_uri: 'com.example.app:/cb', code_verifier: verifier,
        }).toString(),
      });
      assert.equal(t.status, 400);
      const rep = hub.checker.report({ mode: 'live' });
      assert.equal(rep.rules.O1.status, 'fail');
      assert.ok(rep.rules.O1.errors.some((e) => e.includes('client_id')));
    } finally { await hub.stop(); }
  }

  // 3b) mismatched client_id on /oauth/token exchange + redirect_uri password scrubbing
  {
    const hub = createMockHub({ oauth: true });
    const { url } = await hub.start();
    try {
      const secretPw = 'hunter2pw_secret_99';
      const badUri = ['https://u:' + secretPw, 'app.example.com/cb'].join('@');
      const rBad = await fetch(`${url}/oauth/authorize?${new URLSearchParams({
        response_type: 'code', client_id: 'c1', redirect_uri: badUri,
        code_challenge: challenge, code_challenge_method: 'S256', state: 's2', scope: 'match:play',
      })}`, { headers: { 'user-agent': 'oauth-test/1.0' }, redirect: 'manual' });
      assert.equal(rBad.status, 400);
      assert.ok(!JSON.stringify(hub.checker.report({ mode: 'live' })).includes(secretPw), 'redirect_uri password leaked in report');
      assert.ok(!hub.checker.logNdjson().includes(secretPw), 'redirect_uri password leaked in log');

      const a = await fetch(`${url}/oauth/authorize?${new URLSearchParams({
        response_type: 'code', client_id: 'c1', redirect_uri: 'com.example.app:/cb',
        code_challenge: challenge, code_challenge_method: 'S256', state: 's2', scope: 'match:play',
      })}`, { headers: { 'user-agent': 'oauth-test/1.0' }, redirect: 'manual' });
      const code = new URL(a.headers.get('location') || '').searchParams.get('code');
      const t = await fetch(`${url}/oauth/token`, {
        method: 'POST', headers: FORM_HDR,
        body: new URLSearchParams({
          grant_type: 'authorization_code', code, redirect_uri: 'com.example.app:/cb', client_id: 'wrong-client', code_verifier: verifier,
        }).toString(),
      });
      assert.equal(t.status, 400);
      assert.ok(hub.checker.report({ mode: 'live' }).rules.O1.errors.some((e) => e.includes('client_id mismatch')));
    } finally { await hub.stop(); }
  }

  // 4) wrong code_verifier
  {
    const hub = createMockHub({ oauth: true });
    const { url } = await hub.start();
    try {
      const a = await fetch(`${url}/oauth/authorize?${new URLSearchParams({
        response_type: 'code', client_id: 'c1', redirect_uri: 'com.example.app:/cb',
        code_challenge: challenge, code_challenge_method: 'S256', state: 's2', scope: 'match:play',
      })}`, { headers: { 'user-agent': 'oauth-test/1.0' }, redirect: 'manual' });
      const code = new URL(a.headers.get('location') || '').searchParams.get('code');
      const t = await fetch(`${url}/oauth/token`, {
        method: 'POST', headers: FORM_HDR,
        body: new URLSearchParams({
          grant_type: 'authorization_code', code, redirect_uri: 'com.example.app:/cb',
          client_id: 'c1', code_verifier: 'b'.repeat(50),
        }).toString(),
      });
      assert.equal(t.status, 400);
      assert.equal(hub.checker.report({ mode: 'live' }).rules.O1.status, 'fail');
    } finally { await hub.stop(); }
  }

  // 5) code reuse fails O1
  {
    const hub = createMockHub({ oauth: true });
    const { url } = await hub.start();
    try {
      const a = await fetch(`${url}/oauth/authorize?${new URLSearchParams({
        response_type: 'code', client_id: 'c1', redirect_uri: 'https://app.example.com/cb',
        code_challenge: challenge, code_challenge_method: 'S256', state: 's3', scope: 'match:play',
      })}`, { headers: { 'user-agent': 'oauth-test/1.0' }, redirect: 'manual' });
      const code = new URL(a.headers.get('location') || '').searchParams.get('code');
      const form = new URLSearchParams({
        grant_type: 'authorization_code', code, redirect_uri: 'https://app.example.com/cb',
        client_id: 'c1', code_verifier: verifier,
      }).toString();
      assert.equal((await fetch(`${url}/oauth/token`, { method: 'POST', headers: FORM_HDR, body: form })).status, 200);
      assert.equal((await fetch(`${url}/oauth/token`, { method: 'POST', headers: FORM_HDR, body: form })).status, 400);
      assert.equal(hub.checker.report({ mode: 'live' }).rules.O1.status, 'fail');
    } finally { await hub.stop(); }
  }
});

test('O2 Device Flow: requires interval + slow_down + terminal error sub-checks, M5 clean live and offline checkLog, secrets redacted', async () => {
  let clock = 1_700_000_000_000;
  const hub = createMockHub({ oauth: { deviceIntervalSec: 1, slowDownIncrementSec: 5, injectSlowDown: true, now: () => clock } });
  const { url } = await hub.start();
  try {
    // 1) Approve flow with interval + slow_down (+5s)
    const dev1 = await (await fetch(`${url}/oauth/device`, {
      method: 'POST', headers: FORM_HDR, body: 'client_id=rig-1&scope=match:play',
    })).json();
    assert.equal(dev1.interval, 1);

    const poll = (dc) => fetch(`${url}/oauth/token`, {
      method: 'POST', headers: FORM_HDR,
      body: new URLSearchParams({ grant_type: DEVICE_GRANT, client_id: 'rig-1', device_code: dc }).toString(),
    });

    const p1 = await poll(dev1.device_code);
    assert.equal(p1.status, 400);
    assert.equal((await p1.json()).error, 'authorization_pending');

    clock += 1000;
    const p2 = await poll(dev1.device_code);
    assert.equal(p2.status, 400);
    assert.equal((await p2.json()).error, 'slow_down');

    clock += 6000;
    const p3 = await poll(dev1.device_code);
    assert.equal(p3.status, 200);
    const tok = await p3.json();
    assert.ok(tok.access_token.startsWith('adt_'));

    // approve-only without a terminal error sub-check leaves O2 unexercised (not prematurely pass)
    assert.equal(hub.checker.report({ mode: 'live' }).rules.O2.status, 'unexercised');

    // 2) Terminal error flow (access_denied) -> stops cleanly -> NOW all O2 sub-checks pass!
    hub.oauthChecks.setDeviceScenario('access_denied');
    const dev2 = await (await fetch(`${url}/oauth/device`, {
      method: 'POST', headers: FORM_HDR, body: 'client_id=rig-1&scope=match:play',
    })).json();
    const q1 = await poll(dev2.device_code);
    assert.equal((await q1.json()).error, 'authorization_pending');
    clock += 1000;
    const q2 = await poll(dev2.device_code);
    assert.equal((await q2.json()).error, 'slow_down');
    clock += 6000;
    const q3 = await poll(dev2.device_code);
    assert.equal(q3.status, 400);
    assert.equal((await q3.json()).error, 'access_denied');

    const rep = hub.checker.report({ mode: 'live' });
    assert.equal(rep.rules.O2.status, 'pass');
    assert.equal(rep.rules.O1.status, 'not_applicable');
    assert.equal(rep.rules.O1.reason, 'pkce_not_used');
    assert.notEqual(rep.rules.M1.status, 'fail');
    assert.notEqual(rep.rules.M4.status, 'fail');
    assert.notEqual(rep.rules.M5.status, 'fail', 'RFC 8628 authorization_pending/slow_down polling must not fail M5 live');

    const ndjson = hub.checker.logNdjson();
    const off = checkLog(ndjson);
    assert.notEqual(off.rules.M5.status, 'fail', 'RFC 8628 polling must not fail M5 in offline checkLog');
    assert.ok(!ndjson.includes(dev1.device_code), 'device_code leaked in log');
    assert.ok(!ndjson.includes(tok.access_token), 'access_token leaked in log');
  } finally {
    await hub.stop();
  }
});

test('O2 Device Flow failures: missing/mismatched client_id, missing scope, interval violation, ignored slow_down, and polling after terminal errors', async () => {
  // 1) Missing client_id & missing scope on /oauth/device
  {
    const hub = createMockHub({ oauth: true });
    const { url } = await hub.start();
    try {
      const noCid = await fetch(`${url}/oauth/device`, { method: 'POST', headers: FORM_HDR, body: 'scope=match:play' });
      assert.equal(noCid.status, 400);
      const noScope = await fetch(`${url}/oauth/device`, { method: 'POST', headers: FORM_HDR, body: 'client_id=rig-1' });
      assert.equal(noScope.status, 400);
      const rep = hub.checker.report({ mode: 'live' });
      assert.equal(rep.rules.O2.status, 'fail');
      assert.ok(rep.rules.O2.errors.some((e) => e.includes('client_id')));
      assert.ok(rep.rules.O2.errors.some((e) => e.includes('scope')));
    } finally { await hub.stop(); }
  }

  // 2) Missing and mismatched client_id on device /oauth/token poll
  {
    const hub = createMockHub({ oauth: true });
    const { url } = await hub.start();
    try {
      const dev = await (await fetch(`${url}/oauth/device`, { method: 'POST', headers: FORM_HDR, body: 'client_id=rig-1&scope=match:play' })).json();
      const missPoll = await fetch(`${url}/oauth/token`, {
        method: 'POST', headers: FORM_HDR,
        body: new URLSearchParams({ grant_type: DEVICE_GRANT, device_code: dev.device_code }).toString(),
      });
      assert.equal(missPoll.status, 400);
      assert.ok(hub.checker.report({ mode: 'live' }).rules.O2.errors.some((e) => e.includes('missing or invalid client_id on device')));
      const badPoll = await fetch(`${url}/oauth/token`, {
        method: 'POST', headers: FORM_HDR,
        body: new URLSearchParams({ grant_type: DEVICE_GRANT, client_id: 'other-rig', device_code: dev.device_code }).toString(),
      });
      assert.equal(badPoll.status, 400);
      const rep = hub.checker.report({ mode: 'live' });
      assert.equal(rep.rules.O2.status, 'fail');
      assert.ok(rep.rules.O2.errors.some((e) => e.includes('client_id mismatch')));
    } finally { await hub.stop(); }
  }

  // 3) Interval violation (polls after 200ms when interval=1s)
  {
    let clock = 1_700_000_000_000;
    const hub = createMockHub({ oauth: { deviceIntervalSec: 1, now: () => clock } });
    const { url } = await hub.start();
    try {
      const dev = await (await fetch(`${url}/oauth/device`, { method: 'POST', headers: FORM_HDR, body: 'client_id=rig-1&scope=match:play' })).json();
      const body = new URLSearchParams({ grant_type: DEVICE_GRANT, client_id: 'rig-1', device_code: dev.device_code }).toString();
      await fetch(`${url}/oauth/token`, { method: 'POST', headers: FORM_HDR, body });
      clock += 200;
      await fetch(`${url}/oauth/token`, { method: 'POST', headers: FORM_HDR, body });
      const rep = hub.checker.report({ mode: 'live' });
      assert.equal(rep.rules.O2.status, 'fail');
      assert.ok(rep.rules.O2.errors.some((e) => e.includes('faster than device interval')));
    } finally { await hub.stop(); }
  }

  // 4) Ignored slow_down (polls 1s after slow_down instead of 6s)
  {
    let clock = 1_700_000_000_000;
    const hub = createMockHub({ oauth: { deviceIntervalSec: 1, slowDownIncrementSec: 5, injectSlowDown: true, now: () => clock } });
    const { url } = await hub.start();
    try {
      const dev = await (await fetch(`${url}/oauth/device`, { method: 'POST', headers: FORM_HDR, body: 'client_id=rig-1&scope=match:play' })).json();
      const body = new URLSearchParams({ grant_type: DEVICE_GRANT, client_id: 'rig-1', device_code: dev.device_code }).toString();
      await fetch(`${url}/oauth/token`, { method: 'POST', headers: FORM_HDR, body });
      clock += 1000;
      assert.equal((await (await fetch(`${url}/oauth/token`, { method: 'POST', headers: FORM_HDR, body })).json()).error, 'slow_down');
      clock += 1000;
      await fetch(`${url}/oauth/token`, { method: 'POST', headers: FORM_HDR, body });
      const rep = hub.checker.report({ mode: 'live' });
      assert.equal(rep.rules.O2.status, 'fail');
      assert.ok(rep.rules.O2.errors.some((e) => e.includes('slow_down')));
    } finally { await hub.stop(); }
  }

  // 5) access_denied & expired_token: continuing to poll fails O2 (and M5 too!)
  for (const terminal of ['access_denied', 'expired_token']) {
    let clock = 1_700_000_000_000;
    const hub = createMockHub({
      oauth: { deviceIntervalSec: 1, injectSlowDown: false, deviceScenario: /** @type {any} */ (terminal), now: () => clock },
    });
    const { url } = await hub.start();
    try {
      const dev = await (await fetch(`${url}/oauth/device`, { method: 'POST', headers: FORM_HDR, body: 'client_id=rig-1&scope=match:play' })).json();
      const body = new URLSearchParams({ grant_type: DEVICE_GRANT, client_id: 'rig-1', device_code: dev.device_code }).toString();
      await fetch(`${url}/oauth/token`, { method: 'POST', headers: FORM_HDR, body });
      clock += 1000;
      const r2 = await fetch(`${url}/oauth/token`, { method: 'POST', headers: FORM_HDR, body });
      assert.equal(r2.status, 400);
      assert.equal((await r2.json()).error, terminal);
      // Stopping cleanly here has NOT seen slow_down -> still unexercised, not fail
      assert.equal(hub.checker.report({ mode: 'live' }).rules.O2.status, 'unexercised');
      // Continuing to poll after terminal error -> O2 fails AND M5 fails (both live and offline checkLog)
      clock += 1000;
      await fetch(`${url}/oauth/token`, { method: 'POST', headers: FORM_HDR, body });
      const rep = hub.checker.report({ mode: 'live' });
      assert.equal(rep.rules.O2.status, 'fail');
      assert.ok(rep.rules.O2.errors.some((e) => e.includes(terminal)));
      assert.equal(rep.rules.M5.status, 'fail', `polling after ${terminal} must fail M5 live`);
      assert.equal(checkLog(hub.checker.logNdjson()).rules.M5.status, 'fail', `polling after ${terminal} must fail M5 offline`);
    } finally { await hub.stop(); }
  }
});

test('--oauth enabled with no OAuth flow leaves O1 & O2 unexercised; disabled marks both not_applicable', () => {
  const withOAuth = createMockHub({ oauth: true });
  const r1 = withOAuth.checker.report({ mode: 'live' });
  assert.equal(r1.rules.O1.status, 'unexercised');
  assert.equal(r1.rules.O2.status, 'unexercised');
  assert.ok(r1.unexercised_must.includes('O1'));
  assert.ok(r1.unexercised_must.includes('O2'));

  const withoutOAuth = createMockHub({ oauth: false });
  const r2 = withoutOAuth.checker.report({ mode: 'live' });
  assert.equal(r2.rules.O1.status, 'not_applicable');
  assert.equal(r2.rules.O1.reason, 'requires --oauth');
  assert.equal(r2.rules.O2.status, 'not_applicable');
  assert.equal(r2.rules.O2.reason, 'requires --oauth');
});
