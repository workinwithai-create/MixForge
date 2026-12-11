// The order after the split: vocal cleanup, then vocal tuning, then the mix stage.
// This runs the real cleanup files, the real pitch engine and the real tuning file together, with a
// stand-in for the mix stage that records what it was handed.
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

class FakeBuffer {
  constructor(channels, length, sampleRate) {
    this.numberOfChannels = channels; this.length = length; this.sampleRate = sampleRate;
    this.duration = length / sampleRate;
    this.data = Array.from({ length: channels }, () => new Float32Array(length));
  }
  getChannelData(channel) { return this.data[channel]; }
  copyToChannel(source, channel) { this.data[channel].set(source); }
}
const clone = (buffer) => {
  const out = new FakeBuffer(buffer.numberOfChannels, buffer.length, buffer.sampleRate);
  for (let c = 0; c < buffer.numberOfChannels; c++) out.copyToChannel(buffer.getChannelData(c), c);
  return out;
};
function metrics(buffer) {
  let peak = 0, leftEnergy = 0, rightEnergy = 0, cross = 0, midEnergy = 0, sideEnergy = 0;
  const left = buffer.getChannelData(0), right = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : left;
  for (let i = 0; i < buffer.length; i++) {
    const l = left[i], r = right[i], mid = (l + r) * 0.5, side = (l - r) * 0.5;
    peak = Math.max(peak, Math.abs(l), Math.abs(r));
    leftEnergy += l * l; rightEnergy += r * r; cross += l * r; midEnergy += mid * mid; sideEnergy += side * side;
  }
  const rms = Math.sqrt((leftEnergy + rightEnergy) / Math.max(1, buffer.length * 2));
  return {
    lufs: 20 * Math.log10(Math.max(rms, 1e-12)), peakDb: 20 * Math.log10(Math.max(peak, 1e-12)),
    widthDb: 10 * Math.log10(Math.max(sideEnergy, 1e-20) / Math.max(midEnergy, 1e-20)),
    correlation: cross / Math.sqrt(Math.max(1e-20, leftEnergy * rightEnergy)), midBands: [], sideBands: [],
  };
}

// The mix a mix stage starts from, as app-stems.js has it: the loaded mix, or the cleaned sum of the tracks.
const mixStart = () => { const base = context.state.mixBase; return base && base.file === context.state.file && base.buffer ? base.buffer : context.state.original; };
// The stand-in mix stage: note what it was handed, give back the song it was shown.
let handed = null, failMixStage = false;
const context = vm.createContext({
  console, Math, Float32Array, Float64Array, Object, Array, Promise, setTimeout, clearTimeout, WeakMap, JSON, Number, Boolean,
  clamp: (value, min, max) => Math.max(min, Math.min(max, value)),
  dbToGain: (db) => 10 ** (db / 20), gainToDb: (gain) => 20 * Math.log10(Math.max(gain, 1e-12)),
  sleep: async () => {}, cloneBuffer: clone, measureBuffer: metrics, band: () => -20,
  buildStemPlans: async () => {}, renderStemPlans: () => {},
  rebuildCorrectedMix: async () => {
    const fail = failMixStage; failMixStage = false;
    handed = {
      vocal: context.state.stemBuffers.vocals, song: context.state.original, start: mixStart(),
      cleanupAlreadyDone: Boolean(context.state.vocalCleanup?.doneBeforeTuning),
    };
    if (fail) throw new Error('mix stage failed');
    handed.returned = clone(mixStart());
    return handed.returned;
  },
  renderReleaseMaster: async () => null, mfProGainBuffer: (buffer) => buffer,
  stopPreview: () => {}, ensureAudioContext: async () => ({}),
  mfEl: () => ({ append() {}, querySelector() { return null; }, remove() {}, className: '', innerHTML: '', textContent: '' }),
  document: { querySelectorAll: () => [] }, $: () => null,
  state: { stemBuffers: {}, stemPlans: {}, original: null, vocalCleanupSource: null, audioCtx: { createBuffer: (c, n, sr) => new FakeBuffer(c, n, sr) } },
  forensicState: { reconstruction: null },
});
const run = (file) => vm.runInContext(fs.readFileSync(new URL(file, import.meta.url), 'utf8'), context, { filename: file });
// The order the page loads them in.
run('../js/app-vocal-cleanup.js');
run('../js/app-vocal-cleanup-guard.js');
run('../js/app-pitch-engine.js');
run('../js/app-vocal-tune.js');
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
assert.ok(html.indexOf('app-vocal-tune.js') > html.indexOf('app-vocal-cleanup-guard.js'), 'the tuning step wraps the cleanup step, so it can run cleanup first');

// A lead sung 62 cents sharp of A in the middle, with a wide double out at the sides from 1 s on, over a band.
const sr = 48000, length = sr * 4;
function fixture(doubleLevel, airLevel) {
  const vocal = new FakeBuffer(2, length, sr), song = new FakeBuffer(2, length, sr);
  let phase = 0;
  for (let i = 0; i < length; i++) {
    phase += 2 * Math.PI * 228 / sr;
    const lead = 0.2 * (Math.sin(phase) + 0.5 * Math.sin(2 * phase) + 0.3 * Math.sin(3 * phase));
    const wideDouble = i >= sr * 1.5 && i < sr * 2.5 ? Math.sin(2 * Math.PI * 440 * i / sr) * doubleLevel : 0;
    const air = Math.sin(2 * Math.PI * 330 * i / sr) * airLevel; // a little natural width, all the way through
    vocal.data[0][i] = lead + wideDouble + air; vocal.data[1][i] = lead - wideDouble - air;
    const band = Math.sin(2 * Math.PI * 110 * i / sr) * 0.08;
    song.data[0][i] = vocal.data[0][i] + band; song.data[1][i] = vocal.data[1][i] + band;
  }
  return { vocal, song };
}
const { vocal, song } = fixture(0.17, 0.05);
const state = context.state;
state.original = song; state.stemBuffers.vocals = vocal;
context.vocal = vocal; context.song = song;
const analysis = vm.runInContext('mfAnalyzeVocalLayers(vocal, song, 92)', context);
assert.ok(analysis.sections.length > 0, 'the wide double is found');
state.vocalCleanup = { analysis, mode: 'reduce', rendered: null, renderStats: null, appliedMetrics: null };

// Compared by identity, with a plain message: a failed deep comparison of two songs is no use to anyone.
const same = (a, b, message = 'should be the very same buffer') => assert.ok(a === b, message);
const differ = (a, b, message = 'should be a different buffer') => assert.ok(a !== b, message);
const rebuild = () => vm.runInContext('rebuildCorrectedMix()', context);
const applied = () => vm.runInContext('mixForgeVocalTuneApplied()', context);
const E = vm.runInContext('MFPitch', context);
const mid = (buffer) => { const l = buffer.getChannelData(0), r = buffer.getChannelData(1), m = new Float32Array(buffer.length); for (let i = 0; i < m.length; i++) m[i] = (l[i] + r[i]) * 0.5; return m; };
const hz = (buffer) => E.f0At(mid(buffer), sr * 2.5, sr);
const sideEnergy = (buffer, from = sr * 1.6, to = sr * 2.4) => { const l = buffer.getChannelData(0), r = buffer.getChannelData(1); let e = 0; for (let i = from; i < to; i++) { const s = (l[i] - r[i]) * 0.5; e += s * s; } return e; };
// The band, as left over when the vocal is taken out of the song.
const bandGap = (songBuffer, vocalBuffer) => { let worst = 0; for (let c = 0; c < 2; c++) { const s = songBuffer.getChannelData(c), v = vocalBuffer.getChannelData(c), o = song.data[c], w = vocal.data[c]; for (let i = 0; i < length; i++) worst = Math.max(worst, Math.abs((s[i] - v[i]) - (o[i] - w[i]))); } return worst; };

// 1. Tuning off, cleanup on: MixForge 2.9 as it was. The mix stage gets the vocal as sung, and cleanup is laid on afterwards.
let out = await rebuild();
same(handed.vocal, vocal, 'tuning off: the mix stage gets the vocal as it was sung');
same(handed.song, song);
assert.equal(handed.cleanupAlreadyDone, false);
differ(out, handed.returned, 'tuning off: the cleanup step still does its own work after the mix stage');
assert.ok(state.vocalCleanup.appliedMetrics.appliedScale > 0, 'the fixture is one the cleanup safety check lets through');
assert.equal(applied(), null);
const cleanupAlone = state.vocalCleanup.appliedMetrics.appliedScale;

// 2. Tuning on, cleanup on: cleanup runs first, the cleaned vocal is tuned, and cleanup is not run again.
Object.assign(state.vocalTune.settings, { snap: true, key: 'A', scale: 'minor', strength: 1 });
state.vocalCleanup.appliedMetrics = null;
out = await rebuild();
assert.equal(handed.cleanupAlreadyDone, true, 'the cleanup step is told it has been done');
same(out, handed.returned, 'cleanup is not laid over the tuned vocal a second time');
assert.ok(Math.abs(hz(handed.vocal) - 220) < 1, `the mix stage gets a vocal on A (got ${hz(handed.vocal).toFixed(2)} Hz)`);
const tunedOnly = await vm.runInContext('mfTuneVocal(MFPitch, [vocal.getChannelData(0), vocal.getChannelData(1)], vocal.sampleRate, state.vocalTune.settings)', context);
const tunedOnlyBuffer = new FakeBuffer(2, length, sr); tunedOnly.lead.forEach((d, c) => tunedOnlyBuffer.copyToChannel(d, c));
const ratio = sideEnergy(handed.vocal) / sideEnergy(tunedOnlyBuffer);
assert.ok(ratio < 0.97, `the tuned vocal was cleaned first: its wide double is lower than tuning alone leaves it (ratio ${ratio.toFixed(3)})`);
assert.ok(bandGap(handed.song, handed.vocal) < 1e-5, `the band is untouched (worst difference ${bandGap(handed.song, handed.vocal).toExponential(2)})`);
same(state.stemBuffers.vocals, vocal, 'the vocal stem is put back');
same(state.original, song, 'the loaded song is put back');
assert.equal('doneBeforeTuning' in state.vocalCleanup, false, 'the mark is taken off again');
assert.equal(applied().cleanedFirst.mode, 'reduce');
assert.ok(Math.abs(applied().cleanedFirst.strength - cleanupAlone) < 0.2 && applied().cleanedFirst.strength > 0, `the receipt says what cleanup ran first (strength ${applied().cleanedFirst.strength})`);
assert.ok(state.vocalCleanup.appliedMetrics && state.vocalCleanup.rendered, 'the cleanup card still gets its figures');
const cleanedThenTuned = handed.vocal;

// 3. Tuning on, cleanup on Preserve (its default): nothing to clean, the vocal is tuned as it was sung.
state.vocalCleanup.mode = 'preserve';
out = await rebuild();
assert.equal(handed.cleanupAlreadyDone, false);
assert.equal(applied().cleanedFirst, null);
let worst = 0;
for (let c = 0; c < 2; c++) for (let i = 0; i < length; i++) worst = Math.max(worst, Math.abs(handed.vocal.getChannelData(c)[i] - tunedOnly.lead[c][i]));
assert.equal(worst, 0, 'with Preserve the tuned vocal is exactly what tuning alone gives');
assert.ok(sideEnergy(cleanedThenTuned) < sideEnergy(handed.vocal), 'and it keeps more of the wide double than the cleaned one');
assert.ok(bandGap(handed.song, handed.vocal) < 1e-5);

// 3b. Harmony only, cleanup on: the lead keeps its pitch but is still cleaned first, and the harmony is
//     built from the cleaned vocal, so the wide double is not copied up an octave at full strength.
state.vocalCleanup.mode = 'reduce';
Object.assign(state.vocalTune.settings, { snap: false, harmony: 'octave-up', harmonyMix: 0.3 });
out = await rebuild();
assert.equal(handed.cleanupAlreadyDone, true, 'harmony only: cleanup still runs first');
assert.ok(Math.abs(hz(handed.vocal) - 228) < 1, `harmony only: the lead keeps its pitch (got ${hz(handed.vocal).toFixed(2)} Hz)`);
const leadRatio = sideEnergy(handed.vocal) / sideEnergy(vocal);
assert.ok(leadRatio < 0.97, `harmony only: the lead the mix stage gets is the cleaned one (ratio ${leadRatio.toFixed(3)})`);
assert.ok(bandGap(handed.song, handed.vocal) < 1e-5);
differ(out, handed.returned, 'the harmony is added to what the mix stage gives back');
let added = 0;
for (let i = sr; i < sr * 3; i++) added += (out.getChannelData(0)[i] - handed.returned.getChannelData(0)[i]) ** 2;
assert.ok(added > 1, 'and it is really there');
assert.equal(applied().harmony.kind, 'octave-up');
assert.equal(applied().cleanedFirst.mode, 'reduce');
same(state.stemBuffers.vocals, vocal); same(state.original, song);
Object.assign(state.vocalTune.settings, { snap: true, harmony: '' });

// 4. If the mix stage fails part way, everything is still put back.
failMixStage = true;
await assert.rejects(rebuild(), /mix stage failed/);
assert.equal(handed.cleanupAlreadyDone, true);
same(state.stemBuffers.vocals, vocal, 'after a failure the vocal stem is put back');
same(state.original, song, 'after a failure the loaded song is put back');
assert.equal('doneBeforeTuning' in state.vocalCleanup, false, 'after a failure the mark is taken off');

// 5. And with the mark off, the cleanup step works as it always did (tuning off again).
Object.assign(state.vocalTune.settings, { snap: false });
out = await rebuild();
same(handed.vocal, vocal);
differ(out, handed.returned, 'cleanup runs in its usual place once tuning is off again');

// 6. A cleanup its own safety check turns down is not forced through: the vocal is tuned as it was sung,
//    and the cleanup is not laid on afterwards either.
const heavy = fixture(0.25, 0.06);
state.original = heavy.song; state.stemBuffers.vocals = heavy.vocal;
context.vocal = heavy.vocal; context.song = heavy.song;
state.vocalCleanup = { analysis: vm.runInContext('mfAnalyzeVocalLayers(vocal, song, 92)', context), mode: 'reduce', rendered: null, renderStats: null, appliedMetrics: null };
await rebuild(); // a new song: the tuning step starts it with everything off
assert.equal(state.vocalCleanup.appliedMetrics.appliedScale, 0, 'this fixture is one the cleanup safety check turns down');
Object.assign(state.vocalTune.settings, { snap: true, key: 'A', scale: 'minor', strength: 1 });
out = await rebuild();
assert.equal(applied().cleanedFirst.strength, 0, 'the receipt says the cleanup was held back');
same(out, handed.returned, 'and it is not laid on afterwards');
const heavyTuned = await vm.runInContext('mfTuneVocal(MFPitch, [vocal.getChannelData(0), vocal.getChannelData(1)], vocal.sampleRate, state.vocalTune.settings)', context);
worst = 0;
for (let c = 0; c < 2; c++) for (let i = 0; i < length; i++) worst = Math.max(worst, Math.abs(handed.vocal.getChannelData(c)[i] - heavyTuned.lead[c][i]));
assert.equal(worst, 0, 'a held-back cleanup leaves the vocal tuned exactly as it was sung');

// 7. Stems from a DAW with "clean each track" on: the mix stage starts from the cleaned sum of the tracks,
//    not from the loaded mix. That sum is what gets the tuned vocal; the loaded mix is left alone.
state.original = song; state.stemBuffers.vocals = vocal;
context.vocal = vocal; context.song = song;
state.vocalCleanup = { analysis, mode: 'preserve', rendered: null, renderStats: null, appliedMetrics: null };
await rebuild(); // back on the first song: everything off again
const cleanedSum = clone(song);
for (let i = 0; i < length; i++) { cleanedSum.data[0][i] *= 0.9; cleanedSum.data[1][i] *= 0.9; } // stands in for the cleaned sum
const cleanedVocal = clone(vocal);
for (let i = 0; i < length; i++) { cleanedVocal.data[0][i] *= 0.9; cleanedVocal.data[1][i] *= 0.9; }
state.file = { name: 'stems.wav' };
state.mixBase = { file: state.file, buffer: cleanedSum };
state.stemBuffers.vocals = cleanedVocal;
Object.assign(state.vocalTune.settings, { snap: true, key: 'A', scale: 'minor', strength: 1 });
out = await rebuild();
same(handed.song, song, 'with a cleaned sum in play the loaded mix is not swapped');
differ(handed.start, cleanedSum, 'the mix stage starts from the cleaned sum with the tuned vocal in it');
assert.ok(Math.abs(hz(handed.vocal) - 220) < 1, `the stem is tuned (got ${hz(handed.vocal).toFixed(2)} Hz)`);
let gap = 0;
for (let c = 0; c < 2; c++) { const s = handed.start.getChannelData(c), v = handed.vocal.getChannelData(c), o = cleanedSum.data[c], w = cleanedVocal.data[c]; for (let i = 0; i < length; i++) gap = Math.max(gap, Math.abs((s[i] - v[i]) - (o[i] - w[i]))); }
assert.ok(gap < 1e-5, `the band inside the cleaned sum is untouched (worst difference ${gap.toExponential(2)})`);
same(state.mixBase.buffer, cleanedSum, 'the cleaned sum is put back');
same(state.stemBuffers.vocals, cleanedVocal, 'the cleaned vocal stem is put back');
same(state.original, song);
// The same holds when that mix stage fails.
failMixStage = true;
await assert.rejects(rebuild(), /mix stage failed/);
same(state.mixBase.buffer, cleanedSum, 'after a failure the cleaned sum is put back');
same(state.stemBuffers.vocals, cleanedVocal);
state.mixBase = null; state.file = null;

// The two small sums the tuning file exports for this.
const { mfTuneCleanedVocal, mfTuneCleanupStrength } = (() => { const sandbox = { module: { exports: {} }, console }; vm.runInNewContext(fs.readFileSync(new URL('../js/app-vocal-tune.js', import.meta.url), 'utf8'), sandbox); return sandbox.module.exports; })();
const half = mfTuneCleanedVocal([Float32Array.of(1, 1, 1, 1)], [Float32Array.of(0, 0, 0, 0)], 0.5, 3);
assert.equal(Array.from(half[0]).join(), '0.5,0.5,0.5,1', 'half strength goes half way, and only as far as the cleanup reached');
assert.equal(Array.from(mfTuneCleanedVocal([Float32Array.of(1, 2)], [Float32Array.of(0, 0)], 0)[0]).join(), '1,2', 'strength 0 leaves the vocal as it was');
assert.equal(mfTuneCleanupStrength({ appliedScale: 0.26 }, 'reduce'), 0.26);
assert.equal(mfTuneCleanupStrength({ appliedScale: 0 }, 'remove'), 0);
assert.equal(mfTuneCleanupStrength({ limitedByRegressionGuard: true }, 'reduce'), 0.45, 'without the guard file it reads the older figures');

console.log('MixForge vocal order tests passed: cleanup, then tuning, then the mix stage');
