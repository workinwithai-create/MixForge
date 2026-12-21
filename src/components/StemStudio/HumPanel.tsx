import { useEffect, useRef, useState } from 'react';
import { Piano, Mic, Square, FileAudio, X, Minus, Plus, Trash2, Undo2, Download } from 'lucide-react';
import { humRate, limitSeconds, melodyClip, transcribe, type SungNote } from '../../audio/hum';
import { downloadMelody, type Clip } from '../../audio/midi';
import { grand } from '../../audio/piano';
import { StudioSession } from '../../audio/StudioSession';
import { PianoRoll } from './Tracks';

function noteName(pitch: number) {
  return (
    ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'][pitch % 12] +
    (Math.floor(pitch / 12) - 1)
  );
}
type Stage = 'ready' | 'permission' | 'recording' | 'reading';
export function HumPanel({
  initialTempo,
  close,
  accept,
}: {
  initialTempo: number;
  close: () => void;
  accept: (clip: Clip) => void;
}) {
  const preview = useRef<StudioSession | null>(null);
  const [previewing, setPreviewing] = useState<'idle' | 'loading' | 'playing'>('idle');
  const [stage, setStage] = useState<Stage>('ready');
  const [elapsed, setElapsed] = useState(0);
  const [tempo, setTempo] = useState(String(Math.min(240, Math.max(40, Math.round(initialTempo)))));
  const [grid, setGrid] = useState(0);
  const [history, setHistory] = useState<SungNote[][]>([]);
  const [index, setIndex] = useState(0);
  const [error, setError] = useState('');
  const [url, setUrl] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const record = useRef<MediaRecorder | null>(null);
  const mounted = useRef(true);
  const take = history.at(-1);
  const selected = take?.[index];
  const bpm = Number(tempo);
  const valid = bpm >= 40 && bpm <= 240;
  const clip = take && valid ? melodyClip(take, bpm, grid) : null;
  const ready = stage === 'ready';
  const supported = !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined';
  function stopPreview() {
    preview.current?.dispose();
    preview.current = null;
    setPreviewing('idle');
  }
  async function previewNotes() {
    if (preview.current) {
      stopPreview();
      return;
    }
    if (!clip) return;
    audio.current?.pause();
    setPreviewing('loading');
    setError('');
    try {
      const player = new StudioSession();
      preview.current = player;
      await player.start(clip, grand, [], false, false, stopPreview);
      if (player === preview.current) setPreviewing('playing');
    } catch {
      stopPreview();
      setError('Could not load the piano. Check your connection or save the MIDI.');
    }
  }
  useEffect(() => {
    stopPreview();
  }, [history, tempo, grid]);
  function stop() {
    const r = record.current;
    if (r && r.state !== 'inactive') r.stop();
    r?.stream.getTracks().forEach((t) => t.stop());
    record.current = null;
  }
  useEffect(() => {
    mounted.current = true;
    function suspend() {
      stopPreview();
      stop();
    }
    window.addEventListener('pagehide', suspend);
    return () => {
      mounted.current = false;
      window.removeEventListener('pagehide', suspend);
      preview.current?.dispose();
      preview.current = null;
      stop();
    };
  }, []);
  useEffect(
    () => () => {
      if (url) URL.revokeObjectURL(url);
    },
    [url],
  );
  useEffect(() => {
    if (stage !== 'recording') return;
    const start = performance.now();
    const timer = setInterval(() => setElapsed(Math.floor((performance.now() - start) / 1000)), 200);
    const end = setTimeout(stop, limitSeconds * 1000);
    return () => {
      clearInterval(timer);
      clearTimeout(end);
    };
  }, [stage]);
  async function read(blob: Blob) {
    if (!mounted.current) return;
    setError('');
    setStage('reading');
    try {
      if (!blob.size || blob.size > 12 * 1024 * 1024)
        throw Error('Choose a non-empty audio clip under 12 MB.');
      const context = new OfflineAudioContext(1, 1, humRate);
      const decoded = await context.decodeAudioData(await blob.arrayBuffer());
      if (!mounted.current) return;
      const mono = decoded.getChannelData(0);
      if (decoded.numberOfChannels > 1) {
        const right = decoded.getChannelData(1);
        for (let i = 0; i < mono.length; i++) mono[i] = (mono[i] + right[i]) * 0.5;
      }
      const notes = transcribe(mono);
      setHistory([notes]);
      setIndex(0);
      setUrl(URL.createObjectURL(blob));
    } catch (e) {
      setError(
        e instanceof Error && !(e instanceof DOMException)
          ? e.message
          : 'Could not decode this take. Try a short WAV or record again.',
      );
    } finally {
      setStage('ready');
    }
  }
  async function capture() {
    stopPreview();
    audio.current?.pause();
    setError('');
    setStage('permission');
    setElapsed(0);
    let stream: MediaStream | undefined;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
      if (!mounted.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      const recorder = new MediaRecorder(stream);
      record.current = recorder;
      const chunks: Blob[] = [];
      recorder.ondataavailable = (e) => {
        if (e.data.size) chunks.push(e.data);
      };
      recorder.onstop = () => {
        recorder.stream.getTracks().forEach((t) => t.stop());
        record.current = null;
        void read(new Blob(chunks, { type: recorder.mimeType || chunks[0]?.type }));
      };
      recorder.onerror = () => {
        recorder.onstop = null;
        stop();
        setError('Recording interrupted. Try again or import a take.');
        setStage('ready');
      };
      recorder.start();
      setStage('recording');
    } catch {
      stream?.getTracks().forEach((t) => t.stop());
      record.current = null;
      setError('Microphone unavailable. Allow microphone access or import a recording.');
      setStage('ready');
    }
  }
  function edit(change: number) {
    if (!take || !selected) return;
    const next =
      change === 0
        ? take.filter((_, i) => i !== index)
        : take.map((note, i) =>
            i === index ? { ...note, pitch: Math.min(108, Math.max(21, note.pitch + change)) } : note,
          );
    setHistory([...history.slice(-49), next]);
    setIndex(Math.min(index, next.length - 1));
  }

  return (
    <div className="hum">
      <div className="between row">
        <h2>Hum to MIDI</h2>
        <button className="icon" aria-label="Cancel melody" onClick={close}>
          <X />
        </button>
      </div>
      <p>Hum or sing one note at a time for up to 30 seconds. Your recording stays on this device.</p>
      <div className="row capture">
        {stage === 'recording' ? (
          <button className="recording" onClick={stop}>
            <Square />
            Stop recording · {elapsed}s
          </button>
        ) : (
          <button className="primary" disabled={!ready || !supported} onClick={capture}>
            <Mic />
            {stage === 'permission'
              ? 'Waiting for mic…'
              : stage === 'reading'
                ? 'Finding notes…'
                : take
                  ? 'Record again'
                  : 'Record melody'}
          </button>
        )}
        <button
          disabled={!ready}
          onClick={() => {
            stopPreview();
            audio.current?.pause();
            input.current?.click();
          }}
        >
          <FileAudio />
          Import audio
        </button>
        <input
          hidden
          ref={input}
          type="file"
          aria-label="Import melody recording"
          accept="audio/*,.wav,.m4a,.mp3,.webm"
          onChange={(e) => {
            const blob = e.target.files?.[0];
            if (blob) void read(blob);
            e.target.value = '';
          }}
        />
        {url && ready && (
          <audio controls onPlay={stopPreview} src={url} ref={audio} aria-label="Original take" />
        )}
      </div>
      {!supported && (
        <p>Recording requires microphone support and HTTPS. You can still import a take.</p>
      )}
      {error && (
        <p className="issue" role="alert">
          {error}
          {take ? ' Your last melody is still here.' : ''}
        </p>
      )}
      {take && selected && ready && (
        <>
          <div className="row setup">
            <label>
              Tempo{' '}
              <input
                aria-label="Melody BPM"
                type="number"
                min={40}
                max={240}
                value={tempo}
                onChange={(e) => setTempo(e.target.value)}
              />{' '}
              BPM
            </label>
            <label>
              Timing{' '}
              <select value={grid} onChange={(e) => setGrid(Number(e.target.value))}>
                <option value={0}>As sung</option>
                <option value={0.5}>Eighth notes</option>
                <option value={0.25}>Sixteenth notes</option>
              </select>
            </label>
          </div>
          {!valid && <p className="issue">Enter a tempo between 40 and 240 BPM.</p>}
          {clip && <PianoRoll clip={clip} />}
          <p>
            {take.length} detected {take.length === 1 ? 'note' : 'notes'}. Select a note to correct it.
            The first note starts on beat one.
          </p>
          <div className="row notes">
            {take.map((n, i) => (
              <button
                key={i}
                aria-label={'Note ' + (i + 1) + ' ' + noteName(n.pitch)}
                aria-pressed={index === i}
                onClick={() => setIndex(i)}
              >
                {noteName(n.pitch)}
              </button>
            ))}
          </div>
          <div className="row edit">
            <strong>{noteName(selected.pitch)}</strong>
            <button
              className="icon"
              aria-label="Down one semitone"
              disabled={selected.pitch <= 21}
              onClick={() => edit(-1)}
            >
              <Minus />
            </button>
            <button
              className="icon"
              aria-label="Up one semitone"
              disabled={selected.pitch >= 108}
              onClick={() => edit(1)}
            >
              <Plus />
            </button>
            <button
              className="icon"
              aria-label="Remove note"
              disabled={take.length === 1}
              onClick={() => edit(0)}
            >
              <Trash2 />
            </button>
            <button
              disabled={history.length === 1}
              onClick={() => {
                setIndex(Math.min(index, history.at(-2)!.length - 1));
                setHistory(history.slice(0, -1));
              }}
            >
              <Undo2 />
              Undo
            </button>
          </div>
          <div className="row commit">
            <button className="hear" disabled={!clip} onClick={previewNotes}>
              {previewing === 'idle' ? (
                <>
                  <Piano />
                  Hear on piano
                </>
              ) : (
                <>
                  <Square />
                  {previewing === 'loading' ? 'Cancel loading' : 'Stop piano'}
                </>
              )}
            </button>
            <button disabled={!clip} onClick={() => clip && downloadMelody(clip)}>
              <Download />
              Save MIDI
            </button>
            <button className="primary" disabled={!clip} onClick={() => clip && accept(clip)}>
              Use as master
            </button>
          </div>
        </>
      )}
    </div>
  );
}
