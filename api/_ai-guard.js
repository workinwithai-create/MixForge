// Who may run MixForge's AI steps, and how often.
//
// The free scan is open to anyone, so its AI listening pass (Gemini) can be called by anyone.
// The stem plan (Claude) only follows a paid split, so it is for paid users only.
//
// Counts are kept in this server's memory. They reset when Vercel starts a fresh copy of the
// function, so they are a ceiling on cost, not an exact meter. Every limit fails safe: when the AI
// step is refused, the app keeps going on its own measurements.
//
// Founders and paid users (MixForge or Forge Pass) are never limited here.

import { createHash } from 'node:crypto';
import { fetchHubEntitlementsMe, hubMeToIdentity, evaluateEntitlement } from './entitlement.js';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export const AI_LIMITS = Object.freeze({
  // A visitor who is not signed in: AI listening passes per connection.
  anonPerDay: 5,
  // Every visitor who is not signed in, added together, per copy of the server per hour.
  anonAllPerHour: 60,
  // Signed in with a free account: AI listening passes per account.
  signedInPerDay: 20,
});

const HUB_CHECK_TIMEOUT_MS = 4000;
const MAX_TRACKED_KEYS = 5000;

const ALLOWED_ORIGINS = [
  /^https:\/\/mix\.workinwithai\.com$/,
  /^https:\/\/mixforge\.workinwithai\.com$/,
  /^https:\/\/mix-forge(?:-[a-z0-9-]+)?\.vercel\.app$/,
  /^https:\/\/[a-z0-9-]+-release-forge\.vercel\.app$/,
  /^http:\/\/localhost(?::\d+)?$/,
  /^http:\/\/127\.0\.0\.1(?::\d+)?$/,
];

const counters = new Map();

export function resetAIGuard() {
  counters.clear();
}

export function originAllowed(origin) {
  if (!origin) return true; // Same-origin requests from older browsers may leave it out.
  return ALLOWED_ORIGINS.some((pattern) => pattern.test(String(origin)));
}

export function clientIp(req) {
  const headers = req?.headers || {};
  const forwarded = String(headers['x-vercel-forwarded-for'] || headers['x-forwarded-for'] || '').split(',')[0].trim();
  return forwarded || String(headers['x-real-ip'] || '').trim() || 'unknown';
}

function hashKey(value) {
  return createHash('sha256').update(String(value)).digest('hex').slice(0, 32);
}

function prune(now) {
  if (counters.size <= MAX_TRACKED_KEYS) return;
  for (const [key, entry] of counters) {
    if (entry.resetAt <= now) counters.delete(key);
  }
  // Still full: drop the oldest entries so memory stays bounded.
  while (counters.size > MAX_TRACKED_KEYS) counters.delete(counters.keys().next().value);
}

// Counts one use against `key`. Returns false, and counts nothing, when the limit is reached.
export function takeAllowance(key, limit, windowMs, now = Date.now()) {
  prune(now);
  let entry = counters.get(key);
  if (!entry || entry.resetAt <= now) {
    entry = { used: 0, resetAt: now + windowMs };
    counters.set(key, entry);
  }
  if (entry.used >= limit) return false;
  entry.used += 1;
  return true;
}

function giveBack(key) {
  const entry = counters.get(key);
  if (entry && entry.used > 0) entry.used -= 1;
}

async function withTimeout(promise, ms) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((resolve) => { timer = setTimeout(() => resolve(null), ms); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

// Who is asking, from the WorkinWithAI sign-in cookie or token the browser already sends.
// No cookie and no token means a visitor who is not signed in; the Hub is not asked.
export async function identifyCaller(req, options = {}) {
  const headers = req?.headers || {};
  const hasCredential = Boolean(headers.cookie || headers.Cookie || headers.authorization || headers.Authorization);
  if (!hasCredential) return { signedIn: false, paid: false, userId: null, checked: false };
  const lookup = options.lookup || fetchHubEntitlementsMe;
  let payload = null;
  try {
    payload = await withTimeout(lookup(req), options.timeoutMs ?? HUB_CHECK_TIMEOUT_MS);
  } catch (error) {
    console.warn('MixForge AI guard: Hub sign-in check failed', error?.message || error);
  }
  const { user, rows } = hubMeToIdentity(payload);
  const status = evaluateEntitlement({ user, rows });
  return {
    signedIn: Boolean(user),
    paid: Boolean(status.entitled),
    userId: status.userId || user?.id || null,
    checked: Boolean(payload),
  };
}

function refusal(status, code, message) {
  return { allowed: false, status, code, message };
}

// Decides whether this request may run the AI step for `phase` ('mix' or 'stems').
export async function checkAIAllowance(req, phase, options = {}) {
  const now = options.now ?? Date.now();
  const limits = { ...AI_LIMITS, ...(options.limits || {}) };
  const origin = req?.headers?.origin || req?.headers?.Origin || '';
  if (!originAllowed(origin)) {
    return refusal(403, 'origin-not-allowed', 'This listening pass only runs from MixForge.');
  }

  const caller = await identifyCaller(req, options);
  if (caller.paid) return { allowed: true, caller, tier: 'paid' };

  if (phase === 'stems') {
    return caller.signedIn
      ? refusal(402, 'license-required', 'The AI stem plan comes with a MixForge license.')
      : refusal(401, 'sign-in-required', 'Sign in to use the AI stem plan.');
  }

  if (caller.signedIn && caller.userId) {
    const key = `user:${hashKey(caller.userId)}`;
    if (!takeAllowance(key, limits.signedInPerDay, DAY_MS, now)) {
      return refusal(429, 'free-listen-limit', 'Free AI listening passes are used up for today.');
    }
    return { allowed: true, caller, tier: 'signed-in' };
  }

  const ipKey = `ip:${hashKey(clientIp(req))}`;
  if (!takeAllowance(ipKey, limits.anonPerDay, DAY_MS, now)) {
    return refusal(429, 'free-listen-limit', 'Free AI listening passes are used up for today. Sign in for more.');
  }
  if (!takeAllowance('anon:all', limits.anonAllPerHour, HOUR_MS, now)) {
    giveBack(ipKey);
    return refusal(429, 'free-listen-busy', 'Free AI listening is busy right now. Try again later or sign in.');
  }
  return { allowed: true, caller, tier: 'anonymous' };
}
