import { useEffect, useRef, useState } from 'react';
import { Mic, Square, Sparkles } from 'lucide-react';
import { SynthPatchSchema } from '../../audio/SynthPatchSchema.js';
import type { StudioPatch } from '../../audio/piano';

interface Speech {
  start(): void;
  stop(): void;
  abort(): void;
  onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
  onerror: () => void;
  onend: () => void;
}
type SpeechWindow = Window & {
  SpeechRecognition?: new () => Speech;
  webkitSpeechRecognition?: new () => Speech;
};
const Recognition =
  (window as SpeechWindow).SpeechRecognition ?? (window as SpeechWindow).webkitSpeechRecognition;

export function Prompt({
  patch,
  disabled,
  busy,
  onPatch,
  message,
}: {
  patch: StudioPatch;
  disabled: boolean;
  busy: (active: boolean) => void;
  onPatch: (p: StudioPatch) => void;
  message: (s: string) => void;
}) {
  const [text, setText] = useState('');
  const [refine, setRefine] = useState(false);
  const [listening, setListening] = useState(false);
  const [pending, setPending] = useState(false);
  const speech = useRef<Speech | null>(null);
  useEffect(() => () => speech.current?.abort(), []);
  function mic() {
    if (!Recognition) return;
    if (speech.current) {
      speech.current.stop();
      return;
    }
    const r = new Recognition();
    r.onresult = (e) => {
      setText((t) => (t + ' ' + e.results[0][0].transcript).trim().slice(0, 800));
      message('Review the description, then generate your sound.');
    };
    r.onerror = () => message('Could not hear a description. Check microphone access or type it below.');
    r.onend = () => {
      setListening(false);
      speech.current = null;
    };
    try {
      r.start();
      speech.current = r;
      setListening(true);
      message('Listening for your instrument description…');
    } catch {
      message('Speech recognition unavailable. Type your description.');
    }
  }
  async function generate() {
    setPending(true);
    busy(true);
    message('Designing your sound…');
    try {
      const { instrument, ...settings } = patch;
      const response = await fetch('/api/generate-patch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: text,
          refinementMode: refine,
          currentPatch: refine ? settings : undefined,
        }),
      });
      const json = await response.json();
      if (!response.ok) {
        message(json.error || 'Could not generate that patch.');
        return;
      }
      const result = SynthPatchSchema.parse(json);
      onPatch(refine && instrument ? { ...result, instrument } : result);
      setText('');
      setRefine(true);
    } catch {
      message('Patch generation unavailable. Try a preset or retry.');
    } finally {
      setPending(false);
      busy(false);
    }
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!disabled && text.trim() && !listening) void generate();
      }}
    >
      <div className="row between">
        <label htmlFor="idea" className="eyebrow">
          Instrument prompt
        </label>
        <label className="check">
          <input
            disabled={disabled}
            type="checkbox"
            checked={refine}
            onChange={(e) => setRefine(e.target.checked)}
          />
          Refine current
        </label>
      </div>
      <div className="prompt">
        <input
          id="idea"
          disabled={disabled}
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={800}
          placeholder={refine ? 'Make it brighter and add a phaser…' : 'Warm analog strings…'}
        />
        <button
          type="button"
          className="icon"
          disabled={disabled || !Recognition}
          onClick={mic}
          aria-pressed={listening}
          title={
            !Recognition
              ? 'Speech unavailable in this browser'
              : listening
                ? 'Stop dictation'
                : 'Dictate prompt'
          }
        >
          {listening ? <Square /> : <Mic />}
        </button>
        <button className="generate" disabled={disabled || !text.trim() || listening}>
          <Sparkles />
          {pending ? 'Working…' : refine ? 'Refine' : 'Generate'}
        </button>
      </div>
    </form>
  );
}
