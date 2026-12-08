import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const context = vm.createContext({ console, setTimeout });
for (const file of ['app-marker-regression.js', 'app-timeline-analysis.js']) {
  vm.runInContext(fs.readFileSync(new URL(`../js/${file}`, import.meta.url), 'utf8'), context);
}
context.mfTimelineTypeLabel = (type) => type;
vm.runInContext(fs.readFileSync(new URL('../js/app-targeted-repair-guard.js', import.meta.url), 'utf8')
  .replace('mfTargetEvaluateCandidate =', 'globalThis.mfTargetEvaluateCandidate ='), context);
const analysis = (counts, markers = [], issueLoad = 10) => ({ counts, markers, issueLoad, windowSeconds: 1 });
const regressions = (before, after) => Array.from(context.mfProtectedMarkerRegressions(before, after));
assert.deepEqual(regressions(analysis({ harshness_band: 1 }), analysis({ harshness_band: 2 })), []);
assert.deepEqual(regressions(analysis({ harshness_band: 1 }), analysis({ harshness_band: 3 })), ['harshness_band']);
assert.deepEqual(regressions(analysis({ clipping: 20 }), analysis({ clipping: 25 })), []);
assert.deepEqual(regressions(analysis({ clipping: 20 }), analysis({ clipping: 26 })), ['clipping']);
for (const type of ['harshness_band', 'sibilance', 'clipping', 'peak_risk', 'mono_incompatibility']) {
  assert.deepEqual(regressions(analysis({}), analysis({ [type]: 2 })), [type]);
}
const marker = (start, end) => ({ type: 'harshness_band', start, end, severity: 'medium' });
const before = analysis({ harshness_band: 2, sub_bass_heavy: 20 }, [marker(0, 1), marker(3, 4)], 20);
const after = analysis({ harshness_band: 1 }, [marker(0, 8)], 2);
assert.deepEqual(regressions(before, after), ['harshness_band'], 'merged longer damage must not pass');
assert.equal(context.mfMarkerCoverage(analysis({}, [marker(0, 3), marker(1, 4)]), 'harshness_band'), 4);
assert.equal(context.mfTimelineSelfCheck(before, after).assessment, 'regression', 'lower total cannot conceal glare');
assert.ok(context.mfTimelineSelfCheck(before, after).worsened.includes('harshness_band'));
assert.ok(!context.mfTimelineSelfCheck(before, after).improved.includes('harshness_band'));
const metrics = { peakDb: -1.3, crestDb: 10, correlation: 0.7, lufs: -12 };
const result = context.mfTargetEvaluateCandidate(before, after, metrics, metrics, { ceilingDb: -1 });
assert.equal(result.accepted, false);
assert.match(result.reasons.join(' '), /harshness_band/);
const improvement = analysis({}, [], 0);
assert.equal(context.mfTargetEvaluateCandidate(before, improvement, metrics, metrics).accepted, true);

// Real detector integration: an upper-mid tone replaces a small portion of a
// clean 440 Hz tone. The resulting merged harshness interval must be detected.
function tone(damaged) {
  const sampleRate = 12000, length = sampleRate * 12;
  const data = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const frequency = damaged && i > 3 * sampleRate && i < 9 * sampleRate ? 3500 : 440;
    data[i] = 0.2 * Math.sin(2 * Math.PI * frequency * i / sampleRate);
  }
  return { length, sampleRate, duration: 12, numberOfChannels: 1, getChannelData: () => data };
}
const clean = await context.mfTimelineAnalyze(tone(false));
const damaged = await context.mfTimelineAnalyze(tone(true));
assert.ok(regressions(clean, damaged).includes('harshness_band'));
assert.equal(context.mfTimelineSelfCheck(clean, damaged).assessment, 'regression');
assert.deepEqual(regressions(clean, clean), []);
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
assert.ok(html.indexOf('/js/app-marker-regression.js') < html.indexOf('/js/app-timeline-analysis.js'));
console.log('Music Suite regression guard: count, coverage, repair gate and synthetic PCM checks passed');
