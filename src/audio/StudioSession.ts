import type { StudioPatch } from './piano';
import * as Tone from 'tone';
import { DynamicSynthEngine, limiter } from './DynamicSynthEngine';
import { duration, type Clip } from './midi';
import type { AudioStemTrack } from './StemPrinter';

export function audible(tracks: AudioStemTrack[]) {
  const solo = tracks.some((track) => track.solo);
  return tracks.filter((t) => !t.muted && (!solo || t.solo));
}

export class StudioSession {
  private transport = Tone.getTransport();
  private master = limiter().toDestination();
  private output = new Tone.Gain(1).connect(this.master);
  private midi = new Tone.Gain(1).connect(this.output);
  private synth = new DynamicSynthEngine(this.midi);
  private lanes = new Map<string, { player: Tone.Player; channel: Tone.PanVol; gate: Tone.Gain }>();
  private disposed = false;
  private end?: number;
  private capture?: MediaStreamAudioDestinationNode;

  // Optional real-time tap for hosts recording live fader automation.
  stream() {
    if (!this.capture) {
      this.capture = Tone.getContext().createMediaStreamDestination();
      this.master.connect(this.capture);
    }
    return this.capture.stream;
  }
  async start(
    clip: Clip,
    patch: StudioPatch,
    tracks: AudioStemTrack[],
    mute: boolean,
    loop: boolean,
    done: () => void,
  ) {
    await Tone.start();
    if (this.disposed) return;
    await this.synth.loadPatch(patch, clip.notes);
    if (this.disposed) return;
    this.synth.scheduleMidi(clip.notes, clip.bpm);
    tracks.forEach((t) => {
      const channel = new Tone.PanVol(t.pan, t.volumeDb);
      const gate = new Tone.Gain(0).connect(this.output);
      channel.connect(gate);
      const player = new Tone.Player(t.buffer).connect(channel);
      player.sync().start(0);
      this.lanes.set(t.id, { player, channel, gate });
    });
    this.mix(tracks, mute);
    this.transport.setLoopPoints(0, duration(clip, false));
    this.transport.loop = loop;
    if (!loop) {
      this.end = this.transport.scheduleOnce(
        (time) =>
          Tone.getDraw().schedule(() => {
            if (!this.disposed) done();
          }, time),
        duration(clip),
      );
    }
    this.transport.start('+0.04', 0);
  }
  get position() {
    return this.transport.seconds;
  }
  tweak(p: StudioPatch) {
    this.synth.tweak(p);
  }
  load(p: StudioPatch, clip: Clip) {
    return this.synth.loadPatch(p, clip.notes);
  }
  mix(tracks: AudioStemTrack[], mute: boolean) {
    const playing = audible(tracks);
    this.midi.gain.rampTo(mute ? 0 : 1, 0.02);
    this.lanes.forEach(({ channel, gate }, id) => {
      const track = tracks.find((t) => t.id === id);
      gate.gain.rampTo(track && playing.includes(track) ? 1 : 0, 0.015);
      if (track) {
        channel.pan.rampTo(track.pan, 0.02);
        channel.volume.rampTo(track.volumeDb, 0.02);
      }
    });
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    const now = Tone.immediate();
    this.output.gain.rampTo(0, 0.012, now);
    if (this.end !== undefined) this.transport.clear(this.end);
    this.transport.stop(now + 0.015);
    this.transport.loop = false;
    this.capture?.stream.getTracks().forEach((t) => t.stop());
    setTimeout(() => {
      this.lanes.forEach(({ player, gate, channel }) => {
        player.unsync().dispose();
        gate.dispose();
        channel.dispose();
      });
      this.lanes.clear();
      this.synth.dispose();
      this.midi.dispose();
      this.output.dispose();
      this.master.dispose();
    }, 40);
  }
}
