import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { test } from 'node:test';

const read = path => fs.readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const authSource = read('js/app-console-preview-auth.js');
const hubSource = read('js/app-hub-entitlement.js');
const preview = 'https://mix-forge-git-feature-mixforge-console-release-forge.vercel.app';
const live = 'https://mixforge.workinwithai.com';
const stateKey = 'mixforge-console-preview-state-v1';
const sessionKey = 'mixforge-console-preview-session-v1';
const fakeAccess = 'mock-access-token';
const now = Date.now();
const expires = Math.floor(now / 1000) + 600;

function boot(href, storage = new Map(), response = { signedIn: false }, { fail = false, local = 'stale-paid-license' } = {}) {
  const location = new URL(href);
  const calls = [];
  location.assign = next => { location.href = next; };
  location.replace = location.assign;
  const context = vm.createContext({
    URL, URLSearchParams, Uint8Array, crypto: webcrypto, location,
    history: { replaceState(_state, _title, url) { location.href = url; } },
    sessionStorage: { getItem: k => storage.get(k) || null, setItem: (k,v) => storage.set(k,v), removeItem: k => storage.delete(k) },
    localStorage: { getItem: () => local, setItem() {}, removeItem() {} },
    // Requests are synchronous fixtures. Never perform network or purchases.
    fetch: async (url, init) => {
      calls.push({ url, init });
      if (fail) throw Error('network unavailable');
      const status = response.status || 200;
      return { ok: status >= 200 && status < 300, status, json: async () => response.payload || response };
    },
    setTimeout: () => 0, clearTimeout() {}, AbortController, console,
  });
  vm.runInContext(authSource, context);
  vm.runInContext(hubSource, context);
  return { context, location, hub: context.MixForgeHub, calls, storage };
}

function begin(path = '/') {
  const a = boot(preview + path);
  const login = new URL(a.hub.status.loginUrl);
  assert.equal(login.origin, 'https://workinwithai-n2uzbu4tt-release-forge.vercel.app');
  assert.equal(login.pathname, '/login');
  assert.equal(login.searchParams.get('next'), preview + path);
  const state = login.searchParams.get('mf_preview_state');
  assert.match(state, /^[a-f0-9]{64}$/);
  assert.equal(login.searchParams.has('checkout'), false);
  return { ...a, state };
}
function callback(state, options = {}) {
  return preview + '/#' + new URLSearchParams({
    mf_preview_state: state, mf_preview_access: fakeAccess,
    mf_preview_expires: String(expires), ...options,
  });
}

test('exact alias returns to itself; production and same-domain QA are unchanged; lookalikes fail closed', () => {
  const a = begin('/?song=demo');
  assert.equal(vm.runInContext('mfFirstPartyReturn()', a.context), preview + '/');
  for (const origin of [live, 'https://mix.workinwithai.com', 'https://mix-forge.vercel.app']) {
    const b = boot(origin + '/');
    assert.equal(vm.runInContext('mfFirstPartyReturn()', b.context), origin + '/');
    assert.equal(b.context.MixForgeConsolePreviewAuth, undefined);
  }
  for (const origin of ['https://evil.vercel.app', preview + '.evil.example', preview + ':8443', preview.replace('https:', 'http:'), 'https://evilworkinwithai.com', 'https://mix-forge-git-another-release-forge.vercel.app']) {
    const b = boot(origin + '/');
    assert.equal(vm.runInContext('mfFirstPartyReturn()', b.context), live + '/');
    assert.equal(b.context.MixForgeConsolePreviewAuth, undefined);
  }
});

test('callback removes credentials immediately, consumes nonce, and preserves only access token in the tab', () => {
  const a = begin();
  const b = boot(callback(a.state), a.storage);
  assert.equal(b.location.hash, '');
  assert.notEqual(JSON.parse(b.storage.get(stateKey) || '{}').state, a.state);
  const session = JSON.parse(b.storage.get(sessionKey));
  assert.deepEqual(session, { access: fakeAccess, expires: expires * 1000 });
  assert.equal(boot(callback(a.state), b.storage).context.MixForgeConsolePreviewAuth.session(), null, 'replay denied');
});

test('wrong, missing, expired or duplicate state and expired token cannot create a session', () => {
  for (const kind of ['wrong', 'missing', 'expired-state', 'expired-token', 'duplicate']) {
    const a = begin();
    if (kind === 'expired-state') a.storage.set(stateKey, JSON.stringify({ state:a.state, expires:now-1 }));
    let href = callback(kind === 'wrong' ? 'f'.repeat(64) : kind === 'missing' ? '' : a.state,
      kind === 'expired-token' ? { mf_preview_expires: '1' } : {});
    if (kind === 'duplicate') href += '&mf_preview_state=' + a.state;
    const b = boot(href, a.storage);
    assert.equal(b.location.hash, '');
    assert.equal(b.context.MixForgeConsolePreviewAuth.session(), null, kind);
    assert.equal(b.hub.requireEntitlement('export').ok, false, kind);
  }
});

test('anonymous or failed verification stays gated even with an old local license', async () => {
  const a = begin();
  await a.hub.refresh();
  assert.equal(a.calls.length, 0);
  assert.equal(a.hub.requireEntitlement('quickMaster').ok, true);
  assert.equal(a.hub.requireEntitlement('export').ok, false);
  for (const response of [
    { signedIn:false, hasMix:true, hasBundle:true },
    { status:401, payload:{ signedIn:false } },
    { status:503, payload:{ signedIn:true, hasMix:true } },
    { signedIn:true, hasMix:false, hasBundle:false, reason:'subscribe' }
  ]) {
    const initial = begin();
    const b = boot(callback(initial.state), initial.storage, response);
    await b.hub.refresh();
    assert.equal(b.hub.requireEntitlement('export').ok, false);
    assert.equal(b.hub.requireEntitlement('forensicStems').ok, false);
    assert.equal(b.calls[0].url, '/api/preview-hub?resource=entitlements');
    assert.equal(b.calls[0].init.headers.Authorization, 'Bearer ' + fakeAccess);
    assert.equal(b.calls[0].init.credentials, 'same-origin');
    assert.equal(b.calls[0].init.headers['X-MixForge-License'], undefined);
  }
});

test('verified Mix/Forge Pass access unlocks normal features; expiry relocks them', async () => {
  for (const data of [{signedIn:true,hasMix:true},{signedIn:true,hasBundle:true}]) {
    const a = begin();
    const b = boot(callback(a.state), a.storage, data);
    assert.equal(b.hub.requireEntitlement('export').ok, false, 'callback alone is insufficient');
    await b.hub.refresh();
    assert.equal(b.hub.requireEntitlement('export').ok, true);
    assert.equal(b.hub.requireEntitlement('forensicStems').ok, true);
    b.storage.set(sessionKey, JSON.stringify({ access:fakeAccess, expires: now - 1 }));
    assert.equal(b.hub.requireEntitlement('export').ok, false);
  }
});

test('checkout requires sign-in first and remains disabled in sign-in QA', async () => {
  const a = begin();
  const result = await a.hub.startCheckout();
  assert.equal(result.reason, 'login');
  assert.equal(a.calls.length, 0);
  const login = new URL(a.location.href);
  assert.equal(login.searchParams.get('next'), preview + '/');
  assert.equal(login.searchParams.has('checkout'), false);
  const b = boot(callback(a.state), a.storage);
  assert.equal((await b.hub.startCheckout('forge-pass-monthly')).reason, 'preview-checkout-disabled');
  assert.equal(b.calls.length, 0, 'no live payment requests from QA');
  assert.equal(b.location.origin, preview);
});

test('the fragment consumer loads before external scripts on both pages', () => {
  for (const page of ['index.html', 'library.html']) {
    const html = read(page);
    assert.match(html, /<script src="\/js\/app-console-preview-auth\.js\?v=2-qa"><\/script>/);
    assert.ok(html.indexOf('app-console-preview-auth.js') < html.indexOf('app-paid-backend-token.js'));
  }
});

test('paid backend bearer is requested from Hub and only sent to the exact Supabase function', async () => {
  const a = begin();
  const b = boot(callback(a.state), a.storage);
  const context = b.context;
  const calls = [];
  let paid = false;
  const backend = 'https://xbzypzgnwgrmmvtrmdzl.supabase.co/functions/v1/separate-stem';
  context.Headers = Headers;
  context.Request = Request;
  context.window = context;
  context.parent = context;
  context.addEventListener = () => {};
  context.fetch = async (url, init) => {
    calls.push({ url, init });
    if (url === '/api/preview-hub?resource=product-token') {
      return new Response(JSON.stringify(paid ? {accessToken:fakeAccess,entitled:true} : {error:'subscription required'}), {status:paid ? 200 : 402});
    }
    return new Response('{}');
  };
  vm.runInContext(read('js/app-paid-backend-token.js'), context);
  await assert.rejects(context.fetch(backend), error => error.status === 402);
  assert.equal(calls.length,1);
  assert.equal(calls[0].init.headers.Authorization,'Bearer '+fakeAccess);
  paid = true;
  await context.fetch(backend);
  assert.equal(calls[2].url,backend);
  assert.equal(calls[2].init.headers.get('x-wwa-token'),fakeAccess);
  assert.equal(calls[2].init.redirect,'error');
  await context.fetch('https://evil.example/functions/v1/separate-stem');
  assert.equal(calls[3].init.headers,undefined);
});
