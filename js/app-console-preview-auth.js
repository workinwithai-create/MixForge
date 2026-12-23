'use strict';

// Load before third-party scripts so the access-only return fragment is
// removed immediately. Only this exact PR #55 alias can consume it.
(() => {
  const ORIGIN = 'https://mix-forge-git-feature-mixforge-console-release-forge.vercel.app';
  // Pin login to the reviewed Hub QA deployment, not the production Hub.
  const HUB_QA_ORIGIN = 'https://workinwithai-n2uzbu4tt-release-forge.vercel.app';
  if (globalThis.location?.origin !== ORIGIN) return;
  const STATE_KEY = 'mixforge-console-preview-state-v1';
  const SESSION_KEY = 'mixforge-console-preview-session-v1';
  const STATE = /^[a-f0-9]{64}$/;
  const STATE_TTL = 15 * 60 * 1000;
  const SESSION_TTL = 60 * 60 * 1000;
  const now = () => Date.now();

  function get(key) {
    try { return JSON.parse(sessionStorage.getItem(key) || 'null'); } catch (_) { return null; }
  }
  function put(key, value) {
    try { sessionStorage.setItem(key, JSON.stringify(value)); return true; } catch (_) { return false; }
  }
  function remove(key) {
    try { sessionStorage.removeItem(key); } catch (_) {}
  }

  const fragment = new URLSearchParams(location.hash.slice(1));
  if (['mf_preview_access', 'mf_preview_state', 'mf_preview_expires'].some(key => fragment.has(key))) {
    const pending = get(STATE_KEY);
    const state = fragment.get('mf_preview_state') || '';
    const access = fragment.get('mf_preview_access') || '';
    const expires = Number(fragment.get('mf_preview_expires')) * 1000;
    remove(STATE_KEY);
    remove(SESSION_KEY);
    const clean = new URL(location.href);
    clean.hash = '';
    // Never accept a callback if the sensitive fragment cannot be removed.
    let cleanOk = false;
    try { history.replaceState(history.state, '', clean.href); cleanOk = true; } catch (_) { location.replace(clean.href); }
    if (cleanOk && pending && STATE.test(state) && state === pending.state &&
        pending.expires > now() && access && Number.isSafeInteger(expires) && expires > now() &&
        ['mf_preview_access', 'mf_preview_state', 'mf_preview_expires'].every(key => fragment.getAll(key).length === 1)) {
      put(SESSION_KEY, { access, expires: Math.min(expires, now() + SESSION_TTL) });
    }
  }

  function session() {
    const entry = get(SESSION_KEY);
    if (entry && typeof entry.access === 'string' && entry.access && entry.expires > now()) return entry;
    remove(SESSION_KEY);
    return null;
  }

  function loginUrl(returnTo = location.href) {
    let next = new URL(ORIGIN + '/');
    try {
      const requested = new URL(returnTo);
      if (requested.origin === ORIGIN && !requested.username && !requested.password &&
          ['/', '/library.html'].includes(requested.pathname)) {
        next = requested;
        next.hash = '';
      }
    } catch (_) {}
    let pending = get(STATE_KEY);
    if (!pending || !STATE.test(pending.state) || pending.expires <= now()) {
      try {
        const state = Array.from(crypto.getRandomValues(new Uint8Array(32)), x => x.toString(16).padStart(2, '0')).join('');
        pending = { state, expires: now() + STATE_TTL };
        if (!put(STATE_KEY, pending)) pending = null;
      } catch (_) { pending = null; }
    }
    const login = new URL('/login', HUB_QA_ORIGIN);
    login.searchParams.set('next', next.href);
    if (pending) login.searchParams.set('mf_preview_state', pending.state);
    return login.href;
  }

  // This value is identity evidence, not entitlement. The Hub validates
  // every bearer and still applies its normal product/membership checks.
  function headers(base = {}) {
    const entry = session();
    return entry ? { ...base, Authorization: 'Bearer ' + entry.access } : { ...base };
  }

  // Anchors can sit in the UI longer than a pending login nonce. Generate
  // a current link on activation and keep the round trip in this tab.
  if (typeof document !== 'undefined') document.addEventListener('click', event => {
    const anchor = event.target?.closest?.('a[href]');
    if (!anchor) return;
    try {
      const url = new URL(anchor.href);
      const target = new URL(url.searchParams.get('next') || '');
      if (url.origin !== HUB_QA_ORIGIN || url.pathname !== '/login' || target.origin !== ORIGIN) return;
      event.preventDefault();
      location.assign(loginUrl(target.href));
    } catch (_) {}
  }, true);

  globalThis.MixForgeConsolePreviewAuth = Object.freeze({ loginUrl, headers, session, entitlementsUrl: '/api/preview-hub?resource=entitlements', productTokenUrl: '/api/preview-hub?resource=product-token', checkoutDisabled: true, clear: () => remove(SESSION_KEY) });
})();
