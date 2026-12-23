'use strict';

// QA deployment adapter: both Vercel previews remain protected. The browser
// calls its own origin; only this server function can use the deployment-scoped
// Hub share credential. Never forward browser cookies or redirect to another host.
export const CONSOLE_ORIGIN = 'https://mix-forge-git-feature-mixforge-console-release-forge.vercel.app';
export const QA_HUB_ORIGIN = 'https://workinwithai-n2uzbu4tt-release-forge.vercel.app';
const ALLOWED = Object.freeze({
  entitlements: '/api/entitlements/me',
  'product-token': '/api/product-token?product=mix',
});

export async function readPreviewHub(resource, authorization, share, fetcher = fetch) {
  if (!Object.hasOwn(ALLOWED, resource) || !share) throw Error('QA Hub route unavailable');
  const expected = new URL(ALLOWED[resource], QA_HUB_ORIGIN);
  const first = new URL(expected);
  first.searchParams.set('_vercel_share', share);
  let target = first;
  const headers = new Headers({ Accept: 'application/json', Origin: CONSOLE_ORIGIN });
  if (authorization) headers.set('Authorization', authorization);
  const cookies = new Map();
  const signal = AbortSignal.timeout(8000);

  for (let attempt = 0; attempt < 3; attempt++) {
    if (cookies.size) headers.set('Cookie', Array.from(cookies, ([name, value]) => name + '=' + value).join('; '));
    const response = await fetcher(target.href, { method:'GET', headers, redirect:'manual', cache:'no-store', signal });
    if ([301,302,303,307,308].includes(response.status)) {
      const location = response.headers.get('location');
      if (!location) throw Error('QA Hub returned an invalid redirect');
      const next = new URL(location, target);
      // A Vercel share-link redirect can remove the parameter and set a cookie.
      // Follow only the exact immutable Hub deployment and selected API path.
      if (next.origin !== expected.origin || next.pathname !== expected.pathname ||
          next.searchParams.get('product') !== expected.searchParams.get('product') ||
          next.username || next.password) throw Error('QA Hub redirected outside its approved API');
      for (const setCookie of response.headers.getSetCookie?.() || []) {
        const pair = setCookie.split(';',1)[0];
        const p = pair.indexOf('=');
        if (p > 0) cookies.set(pair.slice(0,p), pair.slice(p+1));
      }
      target = next;
      continue;
    }
    if (!String(response.headers.get('content-type') || '').includes('application/json')) throw Error('QA Hub did not return JSON');
    const body = await response.json();
    return {status:response.status,body};
  }
  throw Error('QA Hub redirect limit');
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control','no-store');
  const host = String(req.headers.host || '').toLowerCase();
  if (process.env.VERCEL_ENV !== 'preview' ||
      process.env.VERCEL_GIT_COMMIT_REF !== 'feature/mixforge-console' ||
      host !== new URL(CONSOLE_ORIGIN).host) {
    return res.status(404).json({error:'Not found'});
  }
  if (req.method !== 'GET') return res.status(405).json({error:'Preview auth proxy is read-only'});
  const resource = String(req.query.resource || '');
  if (!Object.hasOwn(ALLOWED,resource)) return res.status(404).json({error:'Unknown preview auth resource'});
  const authorization = String(req.headers.authorization || '');
  if (authorization && !/^Bearer [A-Za-z0-9._~-]+$/.test(authorization)) return res.status(401).json({error:'Invalid authorization'});
  if (resource === 'product-token' && !authorization) return res.status(401).json({error:'Sign in first'});
  try {
    const result = await readPreviewHub(resource,authorization,process.env.MF_QA_HUB_SHARE);
    return res.status(result.status).json(result.body);
  } catch (_) {
    // Do not log URLs, credentials, response bodies, or upstream cookies.
    return res.status(502).json({error:'QA Hub unavailable; do not unlock paid features'});
  }
}
