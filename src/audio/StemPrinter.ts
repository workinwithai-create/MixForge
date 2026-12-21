import type { StudioPatch } from './piano';
import * as Tone from 'tone';
import { DynamicSynthEngine, ceiling } from './DynamicSynthEngine';
import { duration, type Clip } from './midi';

export interface AudioStemTrack {
  id: string;
  name: string;
  patchJson: StudioPatch;
  audioUrl: string;
  blob: Blob;
  duration: number;
  muted: boolean;
  solo: boolean;
  volumeDb: number;
  pan: number;
  buffer: AudioBuffer;
  peaks: number[];
}
export type SaveStem = (
  stem: Omit<AudioStemTrack, 'audioUrl' | 'buffer' | 'peaks'>,
  master: Clip,
) => Promise<void>;
const rate = 48000;

export function encodeStereo(buffer: AudioBuffer) {
  const frames = buffer.length;
  const bytes = new ArrayBuffer(44 + frames * 4);
  const data = new DataView(bytes);
  function label(at: number, text: string) {
    for (let i = 0; i < text.length; i++) data.setUint8(at + i, text.charCodeAt(i));
  }
  label(0, 'RIFF');
  data.setUint32(4, bytes.byteLength - 8, true);
  label(8, 'WAVEfmt ');
  data.setUint32(16, 16, true);
  data.setUint16(20, 1, true);
  data.setUint16(22, 2, true);
  data.setUint32(24, buffer.sampleRate, true);
  data.setUint32(28, buffer.sampleRate * 4, true);
  data.setUint16(32, 4, true);
  data.setUint16(34, 16, true);
  label(36, 'data');
  data.setUint32(40, frames * 4, true);
  const peaks = Array<number>(320).fill(0);
  for (let ch = 0; ch < 2; ch++) {
    const channel = buffer.getChannelData(ch);
    for (let i = 0; i < frames; i++) {
      const sample = channel[i];
      if (!Number.isFinite(sample)) throw Error('Invalid audio. Choose another patch.');
      const fade = Math.min(1, (frames - 1 - i) / (buffer.sampleRate * 0.015));
      const pcm = Math.trunc(Math.max(-ceiling, Math.min(ceiling, sample)) * fade * 32767);
      data.setInt16(44 + i * 4 + ch * 2, pcm, true);
      channel[i] = pcm / 32768; // audition the exact quantized print
      const index = Math.floor((i * peaks.length) / frames);
      peaks[index] = Math.max(peaks[index], Math.abs(channel[i]));
    }
  }
  if (!peaks.some((v) => v > 0)) throw Error('This patch produced silence. Try a different sound.');
  return { blob: new Blob([bytes], { type: 'audio/wav' }), peaks };
}

let rendering = false;
export async function printStem(clip: Clip, patch: StudioPatch): Promise<AudioStemTrack> {
  if (rendering) throw Error('A print is in progress.');
  const live = Tone.getContext();
  const frames = Math.round(duration(clip) * rate);
  const cleanup: Array<() => void> = [];
  rendering = true;
  try {
    const rendered = await Tone.Offline(
      async (context) => {
        cleanup.push(() => context.dispose());
        const bus = new Tone.Gain(1).toDestination();
        cleanup.push(() => bus.dispose());
        const engine = new DynamicSynthEngine(bus);
        cleanup.push(() => engine.dispose());
        await engine.loadPatch(patch, clip.notes);
        engine.scheduleMidi(clip.notes, clip.bpm);
        context.transport.start(0);
      },
      (frames + 0.01) / rate,
      2,
      rate,
    ); // Web Audio truncates fractional frame counts.
    const buffer = rendered.get();
    if (!buffer || buffer.length !== frames) throw Error('Incomplete render. Retry the print.');
    const { blob, peaks } = encodeStereo(buffer);
    return {
      id: crypto.randomUUID(),
      name: patch.name,
      patchJson: structuredClone(patch),
      audioUrl: URL.createObjectURL(blob),
      blob,
      peaks,
      buffer,
      duration: buffer.duration,
      muted: false,
      solo: false,
      volumeDb: 0,
      pan: 0,
    };
  } finally {
    // Tone.Offline temporarily changes the global context, even on setup failures.
    Tone.setContext(live);
    rendering = false;
    cleanup.reverse().forEach((fn) => fn());
  }
}
