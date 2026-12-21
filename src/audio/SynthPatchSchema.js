import { z } from 'zod';

// Reject invalid patches before constructing any audio nodes. The same limits
// generate Gemini's structured output schema on the server.
const range = (min, max) => z.number().min(min).max(max);
export const SynthPatchSchema = z.strictObject({
  name: z.string().trim().min(1).max(80),
  category: z.enum(['strings', 'pad', 'lead', 'bass', 'keys', 'pluck', 'brass', 'fx']),
  oscillator: z.strictObject({
    waveform: z.enum(['sawtooth', 'triangle', 'sine', 'square', 'fatsawtooth', 'fattriangle']),
    unisonCount: z.int().min(1).max(6).default(3),
    detuneSpread: range(0, 50).default(18),
    octaveShift: z.int().min(-2).max(2).default(0),
  }),
  envelope: z.strictObject({
    attack: range(0.005, 3),
    decay: range(0.05, 3),
    sustain: range(0, 1),
    release: range(0.05, 5),
  }),
  filter: z.strictObject({
    type: z.enum(['lowpass', 'highpass', 'bandpass']),
    cutoffHz: range(80, 16000),
    resonance: range(0.1, 12),
    envAmount: range(-4000, 8000).default(0),
  }),
  modulation: z.strictObject({
    vibratoRateHz: range(0.1, 10).default(4.5),
    vibratoDepth: range(0, 0.5).default(0.1),
  }),
  fx: z.strictObject({
    chorusWet: range(0, 1).default(0.3),
    phaserWet: range(0, 1).default(0),
    reverbWet: range(0, 0.85).default(0.35),
    reverbDecay: range(0.3, 8).default(2.5),
    saturation: range(0, 0.6).default(0.1),
  }),
  outputGainDb: range(-24, -3).default(-6),
});

export const presets = [
  SynthPatchSchema.parse({
    name: 'Synth Strings',
    category: 'strings',
    oscillator: { waveform: 'fatsawtooth', unisonCount: 4, detuneSpread: 22 },
    envelope: { attack: 0.35, decay: 0.6, sustain: 0.74, release: 1.5 },
    filter: { type: 'lowpass', cutoffHz: 2800, resonance: 0.8, envAmount: 450 },
    modulation: { vibratoDepth: 0.045 },
    fx: { reverbWet: 0.34, reverbDecay: 3.2, saturation: 0.04 },
    outputGainDb: -8,
  }),
  SynthPatchSchema.parse({
    name: 'Warm Sub Bass',
    category: 'bass',
    oscillator: { waveform: 'triangle', unisonCount: 1, detuneSpread: 0, octaveShift: -1 },
    envelope: { attack: 0.014, decay: 0.24, sustain: 0.65, release: 0.28 },
    filter: { type: 'lowpass', cutoffHz: 480, resonance: 0.7, envAmount: 740 },
    modulation: { vibratoDepth: 0 },
    fx: { chorusWet: 0, reverbWet: 0.03, reverbDecay: 0.55, saturation: 0.12 },
    outputGainDb: -7,
  }),
];
