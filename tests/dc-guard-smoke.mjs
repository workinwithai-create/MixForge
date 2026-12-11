// A DC offset in the mix is taken out before mastering; a mix without one is not touched.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const source = readFileSync(new URL('../js/app-dc-guard.js', import.meta.url), 'utf8');
const sandbox = { module: { exports: {} }, console, Math, Float32Array, Array };
vm.runInNewContext(source, sandbox);
const { MF_DC_FLOOR, mfDcMeasure, mfDcDecide, mfDcRemove, mfDcNote } = sandbox.module.exports;

const sr = 48000, n = sr * 4;
const tone = (offsetAt = () => 0) => { const d = new Float32Array(n); for (let i = 0; i < n; i++) d[i] = 0.3 * Math.sin(2 * Math.PI * 110 * i / sr) + 0.1 * Math.sin(2 * Math.PI * 3000 * i / sr) + offsetAt(i); return d; };
const mean = (d, from = 0, to = d.length) => { let s = 0; for (let i = from; i < to; i++) s += d[i]; return s / (to - from); };
const rms = (d, from = 0, to = d.length) => { let s = 0; for (let i = from; i < to; i++) s += d[i] * d[i]; return Math.sqrt(s / (to - from)); };

// 1. A clean mix is left alone: nothing comes back, so the master is rendered from the mix itself.
const clean = [tone(), tone()];
assert.equal(mfDcRemove(clean, sr), null, 'a mix with no offset is not touched');
assert.equal(mfDcDecide(mfDcMeasure([tone((i) => MF_DC_FLOOR * 0.5)])[0]), 'none', 'an offset under -70 dBFS is left alone');

// Deep bass in a short file: one stretch averages a hair off zero (here -67 dBFS), the whole does not.
// That is not an offset, and nothing is done about it.
assert.equal(mfDcDecide({ mean: 0.00018, quarters: [0.0002, 0.00044, 0.00004, 0.00004] }), 'none', 'bass wander in a short file is not an offset');
assert.equal(mfDcDecide({ mean: 0.00004, quarters: [0.00012, -0.00022, 0.00019, 0.00005] }), 'none');
// The offsets measured in the real masters that started this: steady, so subtracted.
assert.equal(mfDcDecide({ mean: -0.00289, quarters: [-0.00262, -0.00284, -0.00323, -0.00286] }), 'subtract');
assert.equal(mfDcDecide({ mean: -0.00248, quarters: [-0.00273, -0.00219, -0.00214, -0.00286] }), 'subtract');

// 2. A steady offset, like the one in the masters that started this (-51 dBFS): subtracted exactly.
const offset = -0.0028;
const shifted = [tone(() => offset), tone(() => offset)];
const fixed = mfDcRemove(shifted, sr);
assert.ok(fixed, 'a steady offset is found');
assert.equal(Array.from(fixed.plan).join(), 'subtract,subtract');
assert.equal(fixed.steady, true);
assert.ok(Math.abs(fixed.offsetDb - 20 * Math.log10(Math.abs(offset))) < 0.5, `it reports how big the offset was (${fixed.offsetDb.toFixed(1)} dBFS)`);
assert.ok(Math.abs(mean(fixed.channels[0])) < 1e-6, 'the offset is gone');
let worst = 0;
for (let i = 0; i < n; i++) worst = Math.max(worst, Math.abs(fixed.channels[0][i] - (shifted[0][i] - offset)));
assert.ok(worst < 2e-5, `nothing else about the audio changed (worst difference ${worst.toExponential(1)})`);
assert.ok(Math.abs(mean(shifted[0]) - offset) < 1e-4, 'the mix handed in is not changed');

// 3. One channel off, the other clean: only the one is touched.
const lopsided = mfDcRemove([tone(() => 0.004), tone()], sr);
assert.equal(Array.from(lopsided.plan).join(), 'subtract,none');
for (let i = 0; i < n; i += 997) assert.equal(lopsided.channels[1][i], clean[1][i]);

// 4. An offset that only shows up half way through: subtracting an average would push the first half
//    off the line instead, so a 5 Hz high-pass takes it out.
const late = [tone((i) => (i >= n / 2 ? 0.006 : 0))];
assert.equal(mfDcDecide(mfDcMeasure(late)[0]), 'highpass');
const filtered = mfDcRemove(late, sr);
assert.equal(filtered.steady, false);
// (measured from 0.3 s in: a test tone that starts abruptly rings for a few cycles through any high-pass)
assert.ok(Math.abs(mean(filtered.channels[0], Math.round(sr * 0.3), n / 2 - sr / 10)) < 2e-4, 'the first half stays on the line');
assert.ok(Math.abs(mean(filtered.channels[0], n / 2 + sr, n)) < 2e-4, 'and the second half is brought back to it');
// The music survives the filter: the 110 Hz and 3 kHz content is within a hair of what it was.
const before = rms(tone(), sr, 2 * sr - 1), after = rms(filtered.channels[0], sr, 2 * sr - 1);
assert.ok(Math.abs(20 * Math.log10(after / before)) < 0.05, `the music keeps its level (${(20 * Math.log10(after / before)).toFixed(3)} dB)`);

// 5. What it tells the musician.
assert.equal(mfDcNote(null), '');
assert.match(mfDcNote(fixed), /sat -51 dBFS off the zero line \(a steady offset\)/);
assert.match(mfDcNote(filtered), /an offset that came and went/);

// 6. The page loads it after every other file that wraps the master render, and puts the mix back.
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
for (const earlier of ['app-master.js', 'app-mastering-grade.js', 'app-signal-integrity.js', 'app-vocal-cleanup.js', 'app-multiband.js']) {
  assert.ok(html.indexOf('app-dc-guard.js') > html.indexOf(earlier), `loads after ${earlier}`);
}
assert.match(source, /finally \{\s*if \(state\.corrected === clean\) state\.corrected = mix;/);

console.log('dc-guard-smoke: ok');
