// The loaded song is put aside before sign-in or checkout and brought back afterwards.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const source = readFileSync(new URL('../js/app-keep-song.js', import.meta.url), 'utf8');
const sandbox = { module: { exports: {} }, console, setTimeout, Promise, Date, Number, Boolean };
vm.runInNewContext(source, sandbox);
const { MF_KEEP_MAX_AGE_MS, MF_KEEP_MAX_BYTES, mfKeepWorthStashing, mfKeepUsable, mfKeepWelcome, mfKeepWithin } = sandbox.module.exports;

// What is worth putting aside.
assert.equal(mfKeepWorthStashing(null), false);
assert.equal(mfKeepWorthStashing({ size: 0 }), false, 'an empty file is not kept');
assert.equal(mfKeepWorthStashing({ size: 40 * 1024 * 1024 }), true);
assert.equal(mfKeepWorthStashing({ size: MF_KEEP_MAX_BYTES + 1 }), false, 'a very large file is left alone');

// What is still worth bringing back.
const now = 1_800_000_000_000;
const record = { blob: { size: 1000 }, name: 'song.wav', at: now - 5 * 60 * 1000 };
assert.equal(mfKeepUsable(record, now), true);
assert.equal(mfKeepUsable({ ...record, at: now - MF_KEEP_MAX_AGE_MS - 1 }, now), false, 'a song put aside too long ago is not brought back');
assert.equal(mfKeepUsable({ ...record, at: now + 60_000 }, now), false, 'a record from the future is not trusted');
assert.equal(mfKeepUsable({ ...record, blob: { size: 0 } }, now), false);
assert.equal(mfKeepUsable({ ...record, name: '' }, now), false);
assert.equal(mfKeepUsable(null, now), false);
assert.equal(mfKeepUsable({ ...record, at: 'yesterday' }, now), false);

// What it says.
assert.match(mfKeepWelcome('song.wav', false), /"song\.wav" is loaded again/);
assert.match(mfKeepWelcome('song.wav', true), /Thanks for getting MixForge/);
assert.match(mfKeepWelcome('', false), /^Welcome back\. Your song is loaded again/);

// Storage never holds up sign-in or checkout.
assert.equal(await mfKeepWithin(new Promise(() => {}), 20), false, 'a store that never answers is given up on');
assert.equal(await mfKeepWithin(Promise.reject(new Error('refused')), 20), false, 'a store that refuses does not throw');
assert.equal(await mfKeepWithin(Promise.resolve(true), 20), true);

// Every road to checkout is covered, and the page loads it after the Hub client.
assert.match(source, /client\.startCheckout = async function startCheckoutKeepingTheSong/);
assert.match(source, /await stashLoaded\(\);\s*return checkout\(lookupKey\);/);
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
assert.ok(html.indexOf('app-keep-song.js') > html.indexOf('app-hub-entitlement.js'), 'loads after the Hub client');
assert.ok(html.indexOf('app-keep-song.js') > html.indexOf('app-init.js'), 'loads after loadFile exists');
// The Download button, with no license, goes to checkout through that same call.
const exportSource = readFileSync(new URL('../js/app-export.js', import.meta.url), 'utf8');
assert.match(exportSource, /MixForgeHub\.startCheckout\('mix-monthly'\)/);

console.log('keep-song-smoke: ok');
