import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const ctx = { performance, setTimeout };
vm.runInNewContext(readFileSync(new URL('../js/app-waveform.js', import.meta.url), 'utf8'), ctx);
const buffer = (...channels) => ({
  numberOfChannels: channels.length,
  length: channels[0].length,
  getChannelData: i => channels[i],
});

const silent = await ctx.mfWaveEnvelope(buffer(new Float32Array(16)));
assert.equal(silent.peak, 0);
assert.equal(silent.channels.length, 1, 'A mono track has one lane');
assert.ok(silent.channels[0].rms.every(x => x === 0));

const left = new Float32Array(4096 * 3 + 1);
const right = new Float32Array(left.length).fill(.25);
left[left.length - 1] = -1;
const stereo = await ctx.mfWaveEnvelope(buffer(left, right));
assert.equal(stereo.peak, 1);
assert.equal(stereo.channels.length, 2);
assert.equal(stereo.channels[0].peaks.length, 4096);
assert.equal(stereo.channels[0].peaks[0], 0);
assert.equal(stereo.channels[0].peaks.at(-1), 1, 'Keep a single negative transient at the very end');
assert.equal(stereo.channels[0].rms.at(-1), .5);
assert.ok(stereo.channels[1].peaks.every(x => x === .25));
assert.ok(stereo.channels[1].rms.every(x => x === .25));

console.log('waveform smoke ok');
