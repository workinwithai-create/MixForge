import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { canonicalStem } from '../api/analyze.js';

// 1. Frontend Mega 53 stem normalization (vs Demucs compatibility)
const ctx = vm.createContext({
  console, Math, Number, Object, Array, Set, Promise, globalThis: {},
  clamp: (v, min, max) => Math.max(min, Math.min(max, v)),
});
ctx.globalThis = ctx;
vm.runInContext(fs.readFileSync(new URL('../js/app-musician-ux.js', import.meta.url), 'utf8'), ctx);

const mega = ctx.mfNormalizeStemsForEngine(['lead-vocal', 'back-vocal', 'guitar', 'keys', 'bass', 'drums', 'other'], 'mega53');
assert.deepEqual([...mega.stems], ['lead-vocal', 'back-vocal', 'guitar', 'keys', 'bass', 'drums', 'other']);
assert.equal(mega.stems.length, 7);

const overlap = ctx.mfNormalizeStemsForEngine(['lead-vocal', 'vocals', 'guitar'], 'mega53');
assert.deepEqual([...overlap.stems], ['lead-vocal', 'guitar']);

const withResidual = ctx.mfNormalizeStemsForEngine(['vocals', 'guitar', 'other'], 'mega53');
assert.ok(withResidual.stems.includes('bass') && withResidual.stems.includes('drums'));

// 2. Analyze API canonical mapping respects engine mode
assert.equal(canonicalStem('guitars'), 'other');
assert.equal(canonicalStem('guitar', 'mega53'), 'guitar');
assert.equal(canonicalStem('keys', 'mega53'), 'keys');
assert.equal(canonicalStem('lead-vocal', 'mega53'), 'lead-vocal');

// 3. Rebuild core sorts all 8 Mega 53 stems cleanly
new Function(fs.readFileSync(new URL('../js/app-stem-rebuild-core.js', import.meta.url), 'utf8'))();
const core = globalThis.MixForgeStemRebuildCore;
const ordered = core.pickStems([
  { id: '1', kind: 'stem', stem: 'other', playable: true },
  { id: '2', kind: 'stem', stem: 'keys', playable: true },
  { id: '3', kind: 'stem', stem: 'guitar', playable: true },
  { id: '4', kind: 'stem', stem: 'drums', playable: true },
  { id: '5', kind: 'stem', stem: 'lead-vocal', playable: true },
  { id: '6', kind: 'stem', stem: 'back-vocal', playable: true },
]);
assert.deepEqual(ordered.map((x) => x.name), ['lead-vocal', 'back-vocal', 'drums', 'guitar', 'keys', 'other']);

// 4. Song library, Edge copy, and Edge separate-stem allow independent Mega 53 stem paths
const libClient = fs.readFileSync(new URL('../js/app-song-library.js', import.meta.url), 'utf8');
assert.match(libClient, /lead-vocal\|back-vocal\|bass\|drums\|guitar\|keys\|other/);
const stemLibEdge = fs.readFileSync(new URL('../supabase/functions/stem-library/index.ts', import.meta.url), 'utf8');
assert.match(stemLibEdge, /lead-vocal\|back-vocal\|bass\|drums\|guitar\|keys\|other/);
const sepEdge = fs.readFileSync(new URL('../supabase/functions/separate-stem/index.ts', import.meta.url), 'utf8');
assert.match(sepEdge, /stems\.slice\(0, 7\)/);

console.log('mega53-end-to-end-contract: ok');
