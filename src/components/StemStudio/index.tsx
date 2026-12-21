import { useEffect, useRef, useState } from 'react';
import {
  AudioLines,
  Mic,
  Download,
  ChevronLeft,
  FileUp,
  Headphones,
  Layers,
  Piano,
  Play,
  Printer,
  Repeat2,
  Square,
  VolumeX,
  ArrowUpRight,
} from 'lucide-react';
import { HumPanel } from './HumPanel';
import { demo, downloadMelody, duration, readMidi, type Clip } from '../../audio/midi';
import { presets } from '../../audio/SynthPatchSchema.js';
import { grand, type StudioPatch } from '../../audio/piano';
import { printStem, type AudioStemTrack, type SaveStem } from '../../audio/StemPrinter';
import { StudioSession, audible } from '../../audio/StudioSession';
import { PianoRoll, Slider, Track } from './Tracks';
import { Prompt } from './Prompt';
import { openDesk } from './handoff';

export function StemStudio({ saveStem }: { saveStem?: SaveStem }) {
  const [hum, setHum] = useState(false);
  const [previous, setPrevious] = useState<Clip | null>(null);
  const [clip, setClip] = useState(demo);
  const [tracks, setTracks] = useState<AudioStemTrack[]>([]);
  const [patch, setPatch] = useState<StudioPatch>(presets[0]);
  const [loop, setLoop] = useState(false);
  const [mute, setMute] = useState(false);
  const [state, setState] = useState<'ready' | 'starting' | 'playing' | 'printing' | 'loading'>('ready');
  const [swapping, setSwapping] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [message, report] = useState('Audition the preset or describe another instrument.');
  const [reset, setReset] = useState(0);
  const session = useRef<StudioSession | null>(null);
  const urls = useRef(new Set<string>());
  const player = useRef<HTMLDivElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const playing = state === 'playing',
    printing = state === 'printing';
  const busy = hum || swapping || generating || (!playing && state !== 'ready');
  const selected = audible(tracks);
  const canSend = selected.length >= 2 && selected.length <= 24;
  const seconds = duration(clip, false);
  const error = (e: unknown) => report(e instanceof Error ? e.message : 'Please try again.');
  useEffect(
    () => () => {
      session.current?.dispose();
      urls.current.forEach((url) => URL.revokeObjectURL(url));
    },
    [],
  );
  useEffect(() => {
    session.current?.mix(tracks, mute);
  }, [tracks, mute]);
  useEffect(() => {
    const root = player.current!;
    if (!playing) {
      root.style.setProperty('--pos', '0%');
      root.style.setProperty('--full', '0%');
      return;
    }
    let id = 0;
    const frame = () => {
      const t = session.current?.position ?? 0;
      root.style.setProperty('--pos', Math.min(100, (100 * t) / seconds) + '%');
      root.style.setProperty('--full', (100 * t) / duration(clip) + '%');
      id = requestAnimationFrame(frame);
    };
    frame();
    return () => cancelAnimationFrame(id);
  }, [playing, clip, seconds]);

  function stop() {
    report('Playback stopped.');
    session.current?.dispose();
    session.current = null;
    setState('ready');
  }
  async function play(stemsOnly: boolean) {
    if (busy) return;
    if (playing) {
      stop();
      return;
    }
    setState('starting');
    setMute(stemsOnly);
    try {
      const s = new StudioSession();
      session.current = s;
      await s.start(clip, patch, tracks, stemsOnly, loop, stop);
      setState('playing');
      report(
        stemsOnly
          ? 'Playing stems with MIDI muted.'
          : 'Auditioning ' + patch.name + ' with the audible stems.',
      );
    } catch (e) {
      stop();
      error(e);
    }
  }
  async function choose(next: StudioPatch) {
    setSwapping(true);
    try {
      await session.current?.load(next, clip);
      setPatch(next);
      setMute(false);
      report(next.name + ' is ready to audition.');
    } catch (e) {
      error(e);
    } finally {
      setSwapping(false);
    }
  }
  function tweak(partial: Partial<StudioPatch>) {
    const next = { ...patch, ...partial };
    setPatch(next);
    setMute(false);
    session.current?.tweak(next);
  }
  async function loadClip(f: File) {
    stop();
    setState('loading');
    try {
      const next = await readMidi(f);
      setPrevious(null);
      setClip(next);
      report('Loaded ' + next.notes.length + ' notes from ' + next.name + '.');
    } catch (e) {
      error(e);
    } finally {
      setState('ready');
    }
  }
  async function print() {
    stop();
    setState('printing');
    report('Rendering ' + patch.name + ' with a two-bar tail…');
    const start = performance.now();
    try {
      const track = await printStem(clip, patch);
      urls.current.add(track.audioUrl);
      setTracks((prev) => [...prev, track]);
      setMute(true);
      setReset((n) => n + 1);
      report(
        'Printed ' +
          track.name +
          ' in ' +
          ((performance.now() - start) / 1000).toFixed(1) +
          ' s. Choose your next sound.',
      );
    } catch (e) {
      error(e);
    } finally {
      setState('ready');
    }
  }
  function remove(track: AudioStemTrack) {
    stop();
    URL.revokeObjectURL(track.audioUrl);
    urls.current.delete(track.audioUrl);
    setTracks(tracks.filter((t) => t !== track));
    if (tracks.length === 1) setMute(false);
    report('Removed ' + track.name + '.');
  }
  async function save({ buffer, peaks, audioUrl, ...data }: AudioStemTrack) {
    try {
      await saveStem!(data, clip);
      report('Saved ' + data.name + '.');
    } catch (e) {
      error(e);
    }
  }
  return (
    <div ref={player} className="studio">
      <nav>
        <a href="/">
          <ChevronLeft />
          <AudioLines />
          MixForge
        </a>
        <span>PIPE DREAMS STUDIO</span>
      </nav>
      <main>
        <header className="row between">
          <h1>Stem Studio</h1>
          <span className="format">
            48 kHz <b>·</b> 16-bit <b>·</b> Stereo WAV
          </span>
        </header>
        <section className="source">
          <div className="row between sourcebar">
            <div className="row title">
              <Piano />
              <div>
                <div className="eyebrow">Master MIDI</div>
                <h2>{clip.name}</h2>
              </div>
            </div>
            <div className="row metadata">
              <b>{+clip.bpm.toFixed(2)} BPM</b>
              <span>{clip.beats / clip.bar} bars</span>
              <span>{clip.notes.length} notes</span>
            </div>
            <div className="row">
              <button disabled={busy || playing} onClick={() => setLoop(!loop)} aria-pressed={loop}>
                <Repeat2 />
                Loop
              </button>
              <button
                disabled={busy || (!playing && !tracks.length)}
                onClick={() => setMute(!mute)}
                aria-pressed={mute}
              >
                <VolumeX />
                Mute MIDI
              </button>
              <button disabled={busy || !!tracks.length} onClick={() => file.current?.click()}>
                <FileUp />
                Load MIDI
              </button>
              <input
                ref={file}
                type="file"
                hidden
                accept=".mid,.midi,audio/midi"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void loadClip(f);
                  e.target.value = '';
                }}
              />
            </div>
          </div>
          {!hum && <PianoRoll clip={clip} />}
          {hum ? (
            <HumPanel
              initialTempo={clip.bpm}
              close={() => {
                setHum(false);
                report('Master MIDI unchanged.');
              }}
              accept={(next) => {
                setPrevious(clip);
                setClip(next);
                setHum(false);
                setMute(false);
                report('Melody ready. Choose an instrument and tap Audition.');
              }}
            />
          ) : (
            <div className="row melodybar">
              <button
                disabled={busy || !!tracks.length}
                onClick={() => {
                  stop();
                  setHum(true);
                  setReset((n) => n + 1);
                  report('Review your melody above.');
                }}
              >
                <Mic />
                Hum to MIDI
              </button>
              {previous ? (
                <>
                  <button disabled={busy} onClick={() => downloadMelody(clip)}>
                    <Download />
                    Save MIDI
                  </button>
                  <button
                    disabled={busy || !!tracks.length}
                    onClick={() => {
                      stop();
                      setClip(previous);
                      setPrevious(null);
                      report('Restored ' + previous.name + '.');
                    }}
                  >
                    Restore clip
                  </button>
                </>
              ) : (
                <span>
                  {tracks.length
                    ? 'Master locked while stems are in the stack.'
                    : 'Record a melody or import a solo take.'}
                </span>
              )}
            </div>
          )}
        </section>
        <section className="console">
          <div className="designer">
            <div className="left">
              <Prompt
                key={reset}
                patch={patch}
                disabled={busy}
                busy={setGenerating}
                onPatch={choose}
                message={report}
              />
              <div className="row presets">
                <span>Presets</span>
                {[grand, ...presets].map((p) => (
                  <button
                    key={p.name}
                    disabled={busy}
                    aria-pressed={p.name === patch.name}
                    onClick={() => choose(p)}
                  >
                    {p.name}
                  </button>
                ))}
              </div>
            </div>
            <div className="right">
              <div className="row between">
                <h2>{patch.name}</h2>
                <small>{patch.instrument ? 'Sampled keys' : patch.category}</small>
              </div>
              <fieldset className="macros" disabled={busy}>
                <Slider
                  label="Brightness"
                  min={80}
                  max={16000}
                  step={1}
                  display={Math.round(patch.filter.cutoffHz) + ' Hz'}
                  value={patch.filter.cutoffHz}
                  onChange={(cutoffHz) => tweak({ filter: { ...patch.filter, cutoffHz } })}
                />
                <Slider
                  label="Attack"
                  min={0.005}
                  max={3}
                  step={0.001}
                  display={Math.round(patch.envelope.attack * 1000) + ' ms'}
                  value={patch.envelope.attack}
                  onChange={(attack) => tweak({ envelope: { ...patch.envelope, attack } })}
                />
                <Slider
                  label="Space"
                  min={0}
                  max={0.85}
                  step={0.01}
                  display={Math.round(100 * patch.fx.reverbWet) + '%'}
                  value={patch.fx.reverbWet}
                  onChange={(reverbWet) => tweak({ fx: { ...patch.fx, reverbWet } })}
                />
                <Slider
                  label="Ensemble width"
                  min={0}
                  max={1}
                  step={0.01}
                  display={Math.round(100 * patch.fx.chorusWet) + '%'}
                  value={patch.fx.chorusWet}
                  onChange={(chorusWet) => tweak({ fx: { ...patch.fx, chorusWet } })}
                />
              </fieldset>
            </div>
          </div>
          <div className="row between actionbar">
            <span role="status">{state === 'starting' ? 'Preparing audio…' : message}</span>
            <div className="row">
              <button
                disabled={busy && !playing}
                onClick={() => (playing ? stop() : play(mute && !!tracks.length))}
              >
                {playing ? (
                  <>
                    <Square />
                    Stop
                  </>
                ) : (
                  <>
                    <Headphones />
                    {mute && tracks.length ? 'Play mix' : 'Audition'}
                  </>
                )}
              </button>
              <button className="primary" disabled={busy} onClick={print}>
                <Printer />
                {printing ? 'Printing…' : 'Print to Stem'}
              </button>
            </div>
          </div>
        </section>
        <div className="row between stackheader">
          <div className="row">
            <Layers />
            <h2>Stem stack</h2>
            <b>{tracks.length}</b>
          </div>
          {!!tracks.length && (
            <div className="row">
              <button disabled={busy || (!playing && !selected.length)} onClick={() => play(true)}>
                {playing ? (
                  <>
                    <Square />
                    Stop
                  </>
                ) : (
                  <>
                    <Play />
                    Play stems
                  </>
                )}
              </button>
              <button
                title="Open 2–24 audible stems at original levels in MixForge"
                disabled={!canSend || busy}
                onClick={() => {
                  stop();
                  openDesk(selected, report);
                }}
              >
                Mix in MixForge
                <ArrowUpRight />
              </button>
            </div>
          )}
        </div>
        {tracks.length === 0 ? (
          <div className="empty">
            <AudioLines />
            Print your first sound to add a waveform here.
          </div>
        ) : (
          <section className="tracks">
            {tracks.map((track, index) => (
              <Track
                key={track.id}
                track={track}
                index={index}
                disabled={busy}
                update={(changes) =>
                  setTracks((prev) => prev.map((t) => (t.id === track.id ? { ...t, ...changes } : t)))
                }
                remove={() => remove(track)}
                recall={() => choose(track.patchJson)}
                save={saveStem ? () => save(track) : undefined}
              />
            ))}
          </section>
        )}
        <footer>
          {tracks.length
            ? 'Download before leaving. Remove all stems to change MIDI. MixForge accepts 2–24 audible prints at original levels.'
            : 'WAVs stay in this tab. Each print includes two extra bars for effects.'}{' '}
          Gemini receives the description and refinement patch. Dictation uses your browser’s speech
          service.
          <div className="credit">
            Piano samples from{' '}
            <a
              href="https://github.com/sfzinstruments/SalamanderGrandPiano"
              target="_blank"
              rel="noopener noreferrer"
            >
              Salamander Grand Piano v3
            </a>{' '}
            by Alexander Holm ·{' '}
            <a
              href="https://creativecommons.org/licenses/by/3.0/"
              target="_blank"
              rel="noopener noreferrer"
            >
              CC BY 3.0
            </a>{' '}
            · MP3 selections, pitch-shifted during playback.
          </div>
        </footer>
      </main>
    </div>
  );
}
