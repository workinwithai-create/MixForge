import * as Tone from 'tone';
import { SynthPatchSchema } from './SynthPatchSchema.js';
import type { Note } from './midi';
import type { SynthPatchJSON } from './DynamicSynthEngine';

// The recorded source is a local choice, never a model-controlled asset URL.
export type StudioPatch = SynthPatchJSON & { instrument?: 'salamander' };
export const grand: StudioPatch = {
  ...SynthPatchSchema.parse({
    name: 'Grand Piano',
    category: 'keys',
    oscillator: { waveform: 'sine', unisonCount: 1, detuneSpread: 0 },
    envelope: { attack: 0.005, decay: 0.3, sustain: 1, release: 0.38 },
    filter: { type: 'lowpass', cutoffHz: 14000, resonance: 0.7 },
    modulation: { vibratoDepth: 0 },
    fx: { chorusWet: 0, reverbWet: 0.14, reverbDecay: 1.9, saturation: 0 },
    outputGainDb: -4,
  }),
  instrument: 'salamander',
};

// The source set was recorded every minor third, from A0 to C8.
function key(note: Note, octave: number) {
  const pitch = note.pitch + octave * 12;
  const root = Math.min(108, Math.max(21, Math.round(pitch / 3) * 3));
  const sample = ['C', 'Ds', 'Fs', 'A'][(root % 12) / 3] + (Math.floor(root / 12) - 1);
  const layer = note.velocity < 0.68 ? 6 : 12;
  return { path: '/piano/' + sample + 'v' + layer + '.mp3', rate: 2 ** ((pitch - root) / 12) };
}

const cache = new Map<string, AudioBuffer>();
async function decode(path: string, context: Tone.BaseContext) {
  const cached = cache.get(path);
  if (cached) return cached;
  const res = await fetch(path, { signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw Error('Piano sample unavailable. Check your connection and retry.');
  const audio = await context.decodeAudioData(await res.arrayBuffer());
  if (cache.size >= 8) cache.delete(cache.keys().next().value!);
  cache.set(path, audio);
  return audio;
}

export async function loadPiano(notes: Note[], octave: number, context: Tone.BaseContext) {
  const paths = Array.from(new Set(notes.map((n) => key(n, octave).path)));
  const bank = new Map<string, AudioBuffer>();
  // Limit concurrent decoding on phones. Only load pitches/layers used by this clip.
  for (let i = 0; i < paths.length; i += 3) {
    await Promise.all(
      paths.slice(i, i + 3).map(async (path) => bank.set(path, await decode(path, context))),
    );
  }
  const active = new Set<Tone.ToneBufferSource>();
  return {
    play(note: Note, time: number, seconds: number, patch: SynthPatchJSON, output: Tone.Vibrato) {
      const { path, rate } = key(note, octave);
      const source = new Tone.ToneBufferSource({
        context,
        url: bank.get(path)!,
        playbackRate: rate,
        fadeIn: Math.min(seconds, patch.envelope.attack),
        fadeOut: patch.envelope.release,
        onended: () => {
          if (!context.isOffline) active.delete(source);
        },
      }).connect(output);
      active.add(source);
      source.start(time, 0, seconds, Math.sqrt(note.velocity));
    },
    dispose() {
      active.forEach((s) => s.dispose());
      active.clear();
      bank.clear();
    },
  };
}
