import assert from 'node:assert/strict';
import { humRate, transcribe, melodyClip } from '../src/audio/hum.ts';

function phrase(pitches, rest = 0.08) {
  const wave = new Float32Array(humRate * 5);
  let at = humRate * 0.2;
  pitches.forEach((pitch, i) => {
    const frequency = 440 * 2 ** ((pitch - 69) / 12);
    let phase = 0;
    for (let j = 0; j < humRate * 0.42; j++) {
      const t = j / humRate;
      phase += (2 * Math.PI * frequency * (1 + 0.015 * Math.sin(t * 2 * Math.PI * 5))) / humRate;
      const env = Math.min(1, t / 0.02, (0.42 - t) / 0.02);
      wave[at++] =
        (0.08 + 0.025 * i) *
        env *
        (Math.sin(phase) + 0.6 * Math.sin(phase * 2) + 0.3 * Math.sin(phase * 3));
    }
    at += Math.round(rest * humRate);
  });
  return wave;
}
for (const pitches of [
  [40, 45, 45, 52, 55, 57],
  [60, 62, 64, 67, 69, 72, 76],
  [48, 49, 50, 51, 52],
]) {
  const take = transcribe(phrase(pitches));
  assert.deepEqual(
    take.map((n) => n.pitch),
    pitches,
  );
  const clip = melodyClip(take, 120, 0);
  assert.equal(clip.notes[0].beat, 0);
  assert(clip.notes.every((n, i) => Math.abs(n.beat - i) < 0.08));
  assert.deepEqual(
    melodyClip(take, 120, 0.5).notes.map((n) => n.beat),
    pitches.map((_, i) => i),
  );
  assert(clip.notes.at(-1).velocity > clip.notes[0].velocity);
}
assert.deepEqual(
  transcribe(phrase([50, 52, 55, 60], 0)).map((n) => n.pitch),
  [50, 52, 55, 60],
);
assert.throws(() => transcribe(new Float32Array(humRate)), /steady/);
assert.throws(() => transcribe(new Float32Array(humRate * 31)), /30 seconds/);
let seed = 42;
const noise = Float32Array.from({ length: humRate }, () => {
  seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
  return (seed / 2 ** 32 - 0.5) * 0.1;
});
assert.throws(() => transcribe(noise), /steady/);
console.log('hum-smoke: ok');
