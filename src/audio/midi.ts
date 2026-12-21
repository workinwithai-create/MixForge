import { Midi } from '@tonejs/midi';

export interface Note {
  pitch: number;
  beat: number;
  length: number;
  velocity: number;
}
export interface Clip {
  name: string;
  bpm: number;
  beats: number;
  bar: number;
  notes: Note[];
}
export const duration = (c: Clip, tails = true) => ((c.beats + (tails ? 2 * c.bar : 0)) * 60) / c.bpm;

export const demo: Clip = {
  name: 'Monterey Dusk',
  bpm: 96,
  beats: 16,
  bar: 4,
  notes: [
    [50, 57, 62, 65],
    [46, 53, 57, 62],
    [41, 53, 60, 64],
    [48, 55, 60, 64],
  ].flatMap((chord, i) =>
    chord
      .map((pitch, j) => ({
        pitch,
        beat: i * 4 + j * 0.25,
        length: 3.8 - j * 0.25,
        velocity: 0.83 - j * 0.08,
      }))
      .concat(
        [0, 1].map((k) => ({
          pitch: [
            [69, 67],
            [65, 64],
            [67, 69],
            [67, 64],
          ][i][k],
          beat: i * 4 + 2 + k,
          length: 0.91,
          velocity: 0.72,
        })),
      ),
  ),
};

export async function readMidi(file: File): Promise<Clip> {
  if (file.size > 2_000_000) throw Error('Choose a MIDI clip smaller than 2 MB.');
  const bytes = await file.arrayBuffer();
  const header = new DataView(bytes);
  if (
    bytes.byteLength < 14 ||
    header.getUint32(0) !== 0x4d546864 ||
    header.getUint16(8) > 1 ||
    header.getUint16(12) & 0x8000
  )
    throw Error('Choose a standard beat-based MIDI file (type 0 or 1).');
  const midi = new Midi(bytes);
  const { ppq, tempos, timeSignatures } = midi.header;
  const bpm = tempos[0]?.bpm ?? 120;
  const [n, d] = timeSignatures[0]?.timeSignature ?? [4, 4];
  const bar = (n * 4) / d;
  if (
    !ppq ||
    !bar ||
    !Number.isFinite(bar) ||
    !Number.isFinite(bpm) ||
    bpm < 20 ||
    bpm > 400 ||
    ((tempos[0]?.ticks ?? 0) > 0 && bpm !== 120) ||
    ((timeSignatures[0]?.ticks ?? 0) > 0 && bar !== 4) ||
    tempos.some((t) => t.bpm !== bpm) ||
    timeSignatures.some((t) => t.timeSignature.join('/') !== [n, d].join('/'))
  )
    throw Error('Use a clip with a single tempo (20–400 BPM) and time signature.');
  const notes = midi.tracks
    .flatMap((t) =>
      t.notes.map((note) => ({
        pitch: note.midi,
        beat: note.ticks / ppq,
        length: note.durationTicks / ppq,
        velocity: note.velocity,
      })),
    )
    .filter((note) => note.length > 0)
    .sort((a, b) => a.beat - b.beat);
  if (
    !notes.length ||
    notes.length > 12000 ||
    notes.some(
      (note) =>
        !Number.isFinite(note.beat + note.length) ||
        note.beat < 0 ||
        note.pitch > 127 ||
        note.velocity > 1,
    )
  )
    throw Error('Choose a MIDI clip with 1–12,000 playable notes.');
  const end = Math.max(midi.durationTicks, ...midi.tracks.map((t) => t.endOfTrackTicks || 0)) / ppq;
  const clip = { name: file.name, bpm, bar, notes, beats: Math.ceil(end / bar) * bar };
  if (!(duration(clip) <= 600)) throw Error('Choose a shorter clip (10 minutes including tails).');
  return clip;
}

// Hum takes are single-tempo 4/4. Write the reviewed notes at the MIDI file's native PPQ.
export function downloadMelody(clip: Clip) {
  const midi = new Midi();
  midi.header.setTempo(clip.bpm);
  midi.header.timeSignatures = [{ ticks: 0, timeSignature: [4, 4] }];
  midi.header.update();
  const track = midi.addTrack();
  track.name = clip.name;
  const ticks = (beat: number) => Math.round(beat * midi.header.ppq);
  for (const n of clip.notes)
    track.addNote({
      midi: n.pitch,
      ticks: ticks(n.beat),
      durationTicks: Math.max(1, ticks(n.beat + n.length) - ticks(n.beat)),
      velocity: n.velocity,
    });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([new Uint8Array(midi.toArray())], { type: 'audio/midi' }));
  a.download = 'My-melody.mid';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
