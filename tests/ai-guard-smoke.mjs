import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  AI_LIMITS,
  checkAIAllowance,
  clientIp,
  identifyCaller,
  originAllowed,
  resetAIGuard,
  takeAllowance,
} from '../api/_ai-guard.js';
import handler from '../api/analyze.js';

// Limits are small enough to bound cost.
assert.ok(AI_LIMITS.anonPerDay > 0 && AI_LIMITS.anonPerDay <= 10);
assert.ok(AI_LIMITS.anonAllPerHour > 0 && AI_LIMITS.anonAllPerHour <= 200);

// The analyze handler checks the allowance before calling any model.
const analyzeSource = fs.readFileSync(new URL('../api/analyze.js', import.meta.url), 'utf8');
const guardAt = analyzeSource.indexOf('checkAIAllowance(req, phase)');
const modelAt = analyzeSource.indexOf("phase === 'stems' ? await callAnthropicStems(body) : await callGeminiMix(body)");
assert.ok(guardAt > 0 && modelAt > guardAt, 'allowance check must come before the model call');

assert.equal(originAllowed(''), true);
assert.equal(originAllowed('https://mix.workinwithai.com'), true);
assert.equal(originAllowed('https://mixforge.workinwithai.com'), true);
assert.equal(originAllowed('https://mix-forge-abc123-release-forge.vercel.app'), true);
assert.equal(originAllowed('https://evil.example'), false);
assert.equal(originAllowed('https://mix.workinwithai.com.evil.example'), false);

assert.equal(clientIp({ headers: { 'x-forwarded-for': '1.2.3.4, 10.0.0.1' } }), '1.2.3.4');
assert.equal(clientIp({ headers: { 'x-real-ip': '5.6.7.8' } }), '5.6.7.8');
assert.equal(clientIp({ headers: {} }), 'unknown');

resetAIGuard();
assert.equal(takeAllowance('k', 2, 1000, 0), true);
assert.equal(takeAllowance('k', 2, 1000, 1), true);
assert.equal(takeAllowance('k', 2, 1000, 2), false);
assert.equal(takeAllowance('k', 2, 1000, 1001), true, 'window resets');

// No cookie and no token: the Hub is not asked.
let lookups = 0;
const noLookup = async () => { lookups += 1; return null; };
const anonCaller = await identifyCaller({ headers: {} }, { lookup: noLookup });
assert.equal(anonCaller.signedIn, false);
assert.equal(lookups, 0);

const hub = (payload) => async () => payload;
const founder = hub({ signedIn: true, email: 'workinwithai@gmail.com', userId: 'f1' });
const paid = hub({ signedIn: true, email: 'fan@example.com', userId: 'p1', hasMix: true });
const free = hub({ signedIn: true, email: 'free@example.com', userId: 'u1' });
const signedOut = hub({ signedIn: false });
const slowHub = () => new Promise(() => {});

const req = (ip, extra = {}) => ({ headers: { 'x-forwarded-for': ip, origin: 'https://mix.workinwithai.com', ...extra } });

// Anonymous visitor: a few listening passes per connection, then refused with a code the app understands.
resetAIGuard();
for (let i = 0; i < AI_LIMITS.anonPerDay; i++) {
  const ok = await checkAIAllowance(req('9.9.9.9'), 'mix');
  assert.equal(ok.allowed, true, `anonymous pass ${i + 1}`);
  assert.equal(ok.tier, 'anonymous');
}
const over = await checkAIAllowance(req('9.9.9.9'), 'mix');
assert.equal(over.allowed, false);
assert.equal(over.status, 429);
assert.equal(over.code, 'free-listen-limit');
// Another connection still has its own allowance.
assert.equal((await checkAIAllowance(req('9.9.9.10'), 'mix')).allowed, true);
// A day later the allowance is back.
assert.equal((await checkAIAllowance(req('9.9.9.9'), 'mix', { now: Date.now() + 25 * 60 * 60 * 1000 })).allowed, true);

// Every anonymous visitor together is capped too, so new connections cannot run up the bill.
resetAIGuard();
let allowedTotal = 0;
for (let i = 0; i < AI_LIMITS.anonAllPerHour + 5; i++) {
  const result = await checkAIAllowance(req(`10.1.${Math.floor(i / 250)}.${i % 250}`), 'mix');
  if (result.allowed) allowedTotal += 1;
  else assert.equal(result.code, 'free-listen-busy');
}
assert.equal(allowedTotal, AI_LIMITS.anonAllPerHour);

// Anonymous visitors cannot run the AI stem plan.
resetAIGuard();
const stemsAnon = await checkAIAllowance(req('1.1.1.1'), 'stems');
assert.equal(stemsAnon.allowed, false);
assert.equal(stemsAnon.status, 401);

// A signed-in free account gets its own daily allowance but not the stem plan.
const stemsFree = await checkAIAllowance(req('1.1.1.2', { cookie: 'sb=1' }), 'stems', { lookup: free });
assert.equal(stemsFree.status, 402);
assert.equal(stemsFree.code, 'license-required');
for (let i = 0; i < AI_LIMITS.signedInPerDay; i++) {
  assert.equal((await checkAIAllowance(req('1.1.1.2', { cookie: 'sb=1' }), 'mix', { lookup: free })).tier, 'signed-in');
}
assert.equal((await checkAIAllowance(req('1.1.1.2', { cookie: 'sb=1' }), 'mix', { lookup: free })).code, 'free-listen-limit');

// Founders and paid users are never limited, for either step.
for (let i = 0; i < 50; i++) {
  assert.equal((await checkAIAllowance(req('2.2.2.2', { cookie: 'sb=1' }), 'mix', { lookup: founder })).tier, 'paid');
  assert.equal((await checkAIAllowance(req('2.2.2.3', { cookie: 'sb=1' }), 'stems', { lookup: paid })).tier, 'paid');
}

// A cookie that the Hub does not recognise is treated as a visitor who is not signed in.
assert.equal((await checkAIAllowance(req('3.3.3.3', { cookie: 'junk=1' }), 'mix', { lookup: signedOut })).tier, 'anonymous');

// A Hub that does not answer does not hang the scan: the caller is treated as not signed in.
const started = Date.now();
const slow = await checkAIAllowance(req('3.3.3.4', { cookie: 'sb=1' }), 'mix', { lookup: slowHub, timeoutMs: 50 });
assert.equal(slow.tier, 'anonymous');
assert.ok(Date.now() - started < 1000);

// Requests from another site are refused.
const foreign = await checkAIAllowance({ headers: { origin: 'https://evil.example' } }, 'mix');
assert.equal(foreign.status, 403);

// Through the real handler: an anonymous visitor over the limit gets a 429 and no model is called.
resetAIGuard();
const previousKey = process.env.GEMINI_API_KEY;
process.env.GEMINI_API_KEY = 'test-key';
const originalFetch = globalThis.fetch;
let modelCalls = 0;
globalThis.fetch = async () => {
  modelCalls += 1;
  return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: '{"readinessScore":70,"summary":"ok","stemsToInspect":[],"findings":[]}' }] } }] }) };
};
function mockRes() {
  return {
    headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}
const clip = { mimeType: 'audio/wav', data: 'UklGRg==', windows: [] };
for (let i = 0; i < AI_LIMITS.anonPerDay; i++) {
  const res = mockRes();
  await handler({ method: 'POST', headers: req('4.4.4.4').headers, body: { phase: 'mix', metrics: { lufs: -14 }, listeningClip: clip } }, res);
  assert.equal(res.statusCode, 200);
}
const limited = mockRes();
await handler({ method: 'POST', headers: req('4.4.4.4').headers, body: { phase: 'mix', metrics: { lufs: -14 }, listeningClip: clip } }, limited);
assert.equal(limited.statusCode, 429);
assert.equal(limited.body.code, 'free-listen-limit');
assert.equal(modelCalls, AI_LIMITS.anonPerDay, 'no model call once the limit is reached');
globalThis.fetch = originalFetch;
if (previousKey == null) delete process.env.GEMINI_API_KEY;
else process.env.GEMINI_API_KEY = previousKey;

// The app does not retry a limit refusal and tells the visitor why it fell back to measurements.
const requestSource = fs.readFileSync(new URL('../js/app-audit-request.js', import.meta.url), 'utf8');
assert.match(requestSource, /free-listen-limit\|free-listen-busy/);
assert.match(requestSource, /if \(data\.code\) error\.code = String\(data\.code\);/);

console.log('ai-guard-smoke: ok');
