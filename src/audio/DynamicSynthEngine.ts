import { loadPiano, type StudioPatch } from './piano';
import * as Tone from 'tone';
import type { z } from 'zod';
import { SynthPatchSchema } from './SynthPatchSchema.js';
import type { Note } from './midi';

export type SynthPatchJSON = z.infer<typeof SynthPatchSchema>;
export const ceiling = 10 ** (-1 / 20);
// Memoryless soft knee with a hard -1 dBFS sample ceiling. No compressor
// lookahead to move the printed audio later than the source MIDI.
export function limiter() {
  const knee = 0.7;
  return new Tone.WaveShaper(
    (x) =>
      Math.abs(x) <= knee
        ? x
        : Math.sign(x) * (knee + (ceiling - knee) * Math.tanh((Math.abs(x) - knee) / (ceiling - knee))),
    8193,
  );
}

function graph(
  p: SynthPatchJSON,
  destination: Tone.Gain,
  piano?: Awaited<ReturnType<typeof loadPiano>>,
) {
  const { oscillator: o, fx, modulation: m, filter: f } = p;
  const spread = o.detuneSpread;
  const type = o.waveform.replace('fat', '') as 'triangle' | 'sine' | 'square' | 'sawtooth';
  const fat = o.waveform.startsWith('fat') && o.unisonCount > 1 && spread > 0;
  const layers = piano ? 0 : fat ? 1 : o.unisonCount;
  const voices = Array.from(
    { length: layers },
    (_, i) =>
      new Tone.PolySynth(Tone.Synth, {
        oscillator: fat
          ? { type: o.waveform as 'fatsawtooth' | 'fattriangle', count: o.unisonCount, spread }
          : { type },
        detune: layers > 1 ? spread * (i / (layers - 1) - 0.5) : 0,
        envelope: p.envelope,
        volume: -10 - 20 * Math.log10(layers),
      }),
  );
  const vibrato = new Tone.Vibrato({
    frequency: m.vibratoRateHz,
    depth: m.vibratoDepth,
    wet: m.vibratoDepth ? 1 : 0,
  });
  const filter = new Tone.Filter({ type: f.type, frequency: f.cutoffHz, Q: f.resonance });
  const drive = new Tone.Distortion({ distortion: fx.saturation, wet: fx.saturation });
  const chorus = new Tone.Chorus({ wet: fx.chorusWet, feedback: 0 }).start(0);
  const phaser = new Tone.Phaser({ wet: fx.phaserWet });
  const reverb = new Tone.Reverb({ wet: fx.reverbWet, decay: fx.reverbDecay });
  const gain = new Tone.Gain(Tone.dbToGain(p.outputGainDb));
  const guard = limiter();
  const bus = new Tone.Gain(1);
  voices.forEach((voice) => voice.connect(vibrato));
  vibrato.chain(filter, drive, chorus, phaser, reverb, gain, guard, bus, destination);
  return {
    bus,
    ready: reverb.ready,
    play(note: Note, time: number, seconds: number) {
      const hz = 440 * 2 ** ((note.pitch - 69) / 12 + o.octaveShift);
      if (f.envAmount) {
        const target = Math.min(16000, Math.max(80, f.cutoffHz + f.envAmount * note.velocity));
        filter.frequency.cancelAndHoldAtTime(time);
        filter.frequency.linearRampToValueAtTime(target, time + p.envelope.attack);
        filter.frequency.exponentialRampToValueAtTime(
          f.cutoffHz,
          time + p.envelope.attack + p.envelope.decay,
        );
      }
      piano?.play(note, time, seconds, p, vibrato);
      voices.forEach((v) => v.triggerAttackRelease(hz, seconds, time, note.velocity));
    },
    tweak(next: SynthPatchJSON) {
      filter.frequency.rampTo(next.filter.cutoffHz, 0.035);
      reverb.wet.rampTo(next.fx.reverbWet, 0.035);
      chorus.wet.rampTo(next.fx.chorusWet, 0.035);
      voices.forEach((voice) => voice.set({ envelope: next.envelope }));
      f.cutoffHz = next.filter.cutoffHz;
      p.envelope = next.envelope;
    },
    dispose() {
      piano?.dispose();
      [...voices, vibrato, filter, drive, chorus, phaser, reverb, gain, guard, bus].forEach((node) =>
        node.dispose(),
      );
    },
  };
}

export class DynamicSynthEngine {
  private transport = Tone.getTransport();
  private ids: number[] = [];
  private active?: ReturnType<typeof graph>;
  private revision = 0;
  constructor(private destination: Tone.Gain) {}

  async loadPatch(patch: StudioPatch, notes: Note[]) {
    const revision = ++this.revision;
    const { instrument, ...raw } = patch;
    const parsed = SynthPatchSchema.parse(raw);
    const piano =
      instrument === 'salamander'
        ? await loadPiano(notes, parsed.oscillator.octaveShift, this.destination.context)
        : undefined;
    if (revision !== this.revision) {
      piano?.dispose();
      return;
    }
    const next = graph(parsed, this.destination, piano);
    try {
      await next.ready;
    } catch (e) {
      next.dispose();
      throw e;
    }
    if (revision !== this.revision) {
      next.dispose();
      return;
    }
    const old = this.active;
    this.active = next;
    if (old) {
      old.bus.gain.rampTo(0, 0.04);
      next.bus.gain.value = 0;
      next.bus.gain.rampTo(1, 0.04);
      setTimeout(() => old.dispose(), 180);
    }
  }
  tweak({ instrument, ...patch }: StudioPatch) {
    this.active?.tweak(SynthPatchSchema.parse(patch));
  }
  scheduleMidi(notes: Note[], bpm: number) {
    this.ids.forEach((id) => this.transport.clear(id));
    this.transport.bpm.value = bpm;
    this.ids = notes.map((n) =>
      this.transport.schedule(
        (time) => {
          this.active?.play(n, time, (n.length * 60) / bpm);
        },
        (n.beat * 60) / bpm,
      ),
    );
  }
  dispose() {
    this.revision++;
    this.ids.forEach((id) => this.transport.clear(id));
    this.ids = [];
    this.active?.dispose();
    this.active = undefined;
  }
}
