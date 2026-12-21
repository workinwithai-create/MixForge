import type { Clip } from './midi';

export const humRate = 12000;
export const limitSeconds = 30;
const hop = 120,
  windowSize = 480,
  minLag = 12,
  maxLag = 185;
export type SungNote = { pitch: number; start: number; end: number; velocity: number };

// YIN cumulative mean normalized difference, evaluated at a 10 ms hop.
// Select the first credible period so strong harmonics don't create octaves.
function fundamental(samples: Float32Array, at: number, curve: Float64Array) {
  let total = 0;
  for (let lag = 1; lag <= maxLag + 1; lag++) {
    let energy = 0;
    for (let j = at; j < at + windowSize; j++) {
      const delta = samples[j] - samples[j + lag];
      energy += delta * delta;
    }
    total += energy;
    curve[lag] = total ? (energy * lag) / total : 1;
    const k = lag - 1;
    if (k >= minLag && curve[k] < 0.16 && curve[k] < curve[k - 1] && curve[k] <= curve[lag]) {
      const offset = (0.5 * (curve[k - 1] - curve[lag])) / (curve[k - 1] + curve[lag] - 2 * curve[k]);
      const hz = humRate / (k + offset);
      if (hz < 65 || hz > 1000) return 0;
      return 69 + 12 * Math.log2(hz / 440);
    }
  }
  return 0;
}

function median(values: number[]) {
  return values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
}

export function transcribe(samples: Float32Array): SungNote[] {
  if (samples.length > humRate * (limitSeconds + 0.5))
    throw Error('Choose up to 30 seconds of solo melody.');
  const frames: number[] = [],
    levels: number[] = [];
  for (let i = 0; i + windowSize + maxLag < samples.length; i += hop) {
    let power = 0;
    for (let j = i; j < i + windowSize; j++) power += samples[j] ** 2;
    levels.push(Math.sqrt(power / windowSize));
  }
  const top = Math.max(0.0001, ...levels);
  const threshold = Math.max(0.002, top * 0.045);
  const curve = new Float64Array(maxLag + 2);
  for (let i = 0; i < levels.length; i++)
    frames.push(levels[i] < threshold ? 0 : fundamental(samples, i * hop, curve));
  const stable = frames.map((_, i) => median(frames.slice(Math.max(0, i - 2), i + 3)));
  const notes: SungNote[] = [];
  let start = 0,
    current = 0;
  function commit(end: number) {
    if (!current || end - start < 8) return;
    const t = start * 0.01 + 0.02;
    const velocity = 0.35 + 0.6 * Math.sqrt(median(levels.slice(start, end)) / top);
    const prev = notes.at(-1);
    if (prev?.pitch === current && t - prev.end < 0.06) prev.end = end * 0.01 + 0.02;
    else notes.push({ pitch: current, start: t, end: end * 0.01 + 0.02, velocity });
  }
  for (let i = 0; i < stable.length; i++) {
    const value = stable[i];
    if (current && Math.abs(value - current) < 0.72) continue;
    if (!current && !value) continue;
    // Require a sustained change, ignoring slides and short pitch excursions.
    const upcoming = stable.slice(i, i + 6);
    if (value && upcoming.filter((v) => v && (!current || Math.abs(v - current) > 0.58)).length < 5)
      continue;
    if (!value && upcoming.filter((v) => !v).length < 4) continue;
    commit(i);
    current = value ? Math.round(median(upcoming)) : 0;
    start = i;
  }
  commit(stable.length);
  if (!notes.length)
    throw Error('No steady notes found. Hum one clear note at a time, closer to the mic.');
  return notes;
}

export function melodyClip(notes: SungNote[], bpm: number, grid: number): Clip {
  if (!notes.length || !Number.isFinite(bpm) || bpm < 40 || bpm > 240)
    throw Error('Set a tempo from 40 to 240 BPM.');
  const origin = notes[0].start;
  const toBeat = (t: number) => ((t - origin) * bpm) / 60;
  const snap = (beat: number) => (grid ? Math.round(beat / grid) * grid : beat);
  const result = notes.map((n) => ({
    pitch: n.pitch,
    velocity: n.velocity,
    beat: toBeat(n.start),
    length: toBeat(n.end) - toBeat(n.start),
  }));
  // Keep close notes distinct even when they'd snap to the same division.
  for (let i = 0; i < result.length; i++) {
    const n = result[i];
    const candidate = snap(n.beat);
    if (
      (!i || candidate > result[i - 1].beat) &&
      (i + 1 === result.length || candidate < result[i + 1].beat)
    )
      n.beat = candidate;
  }
  let end = 0;
  result.forEach((n, i) => {
    const release = snap(toBeat(notes[i].end));
    n.length = Math.min(
      Math.max(0.02, release > n.beat ? release - n.beat : n.length),
      (result[i + 1]?.beat ?? Infinity) - n.beat,
    );
    end = n.beat + n.length;
  });
  return { name: 'My melody', bar: 4, beats: Math.ceil(end / 4) * 4, bpm, notes: result };
}
