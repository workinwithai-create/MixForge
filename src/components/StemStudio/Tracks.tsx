import { memo, type CSSProperties } from 'react';
import { Download, Trash2, Save, RotateCcw } from 'lucide-react';
import type { AudioStemTrack } from '../../audio/StemPrinter';
import type { Clip } from '../../audio/midi';

export function Slider({
  label,
  value,
  min,
  max,
  step,
  display,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  display: string;
  onChange: (v: number) => void;
}) {
  return (
    <label className="slider">
      <span>
        {label}
        <output>{display}</output>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-label={label}
        aria-valuetext={display}
        style={{ '--fill': ((value - min) * 100) / (max - min) + '%' } as CSSProperties}
        onChange={(e) => onChange(e.currentTarget.valueAsNumber)}
      />
    </label>
  );
}

export const PianoRoll = memo(function PianoRoll({ clip }: { clip: Clip }) {
  const pitches = clip.notes.map((n) => n.pitch);
  const bottom = Math.min(...pitches),
    top = Math.max(...pitches);
  const bars = clip.beats / clip.bar;
  const stride = Math.max(1, Math.ceil(bars / 8));
  return (
    <div className="roll" style={{ '--grid': (100 * stride) / bars + '%' } as CSSProperties}>
      <div className="ruler">
        {Array.from({ length: Math.ceil(bars / stride) }, (_, i) => (
          <span key={i} style={{ left: (100 * i * stride) / bars + '%' }}>
            {String(i * stride + 1).padStart(2, '0')}
          </span>
        ))}
      </div>
      <svg
        viewBox="0 0 1000 80"
        preserveAspectRatio="none"
        aria-label={clip.notes.length + ' MIDI notes'}
      >
        {clip.notes.map((n, i) => (
          <rect
            key={i}
            x={(n.beat * 1000) / clip.beats}
            y={5 + (64 * (top - n.pitch)) / Math.max(1, top - bottom)}
            width={Math.max(1, (n.length * 1000) / clip.beats - 1)}
            height={5}
            rx={1.6}
            fill="currentColor"
            opacity={0.4 + 0.6 * n.velocity}
          />
        ))}
      </svg>
      <i className="needle" />
    </div>
  );
});

export function Track({
  track: t,
  index,
  update,
  remove,
  recall,
  save,
  disabled,
}: {
  track: AudioStemTrack;
  index: number;
  update: (changes: Partial<AudioStemTrack>) => void;
  remove: () => void;
  recall: () => void;
  save?: () => void;
  disabled: boolean;
}) {
  const peak = Math.max(...t.peaks, 0.001);
  const num = String(index + 1).padStart(2, '0');
  const file = num + '-' + t.name.replace(/[^a-zA-Z0-9_-]+/g, '-') + '.wav';
  return (
    <article className={'lane color' + (index % 4)} aria-label={t.name}>
      <div className="identity">
        <small>
          {num} / {t.patchJson.category}
        </small>
        <strong>{t.name}</strong>
        <span>{t.duration.toFixed(2)} s · Stereo</span>
      </div>
      <div className="wave">
        <svg viewBox="0 0 960 80" preserveAspectRatio="none" aria-label={t.name + ' waveform'}>
          {t.peaks.map((v, i) => (
            <rect
              key={i}
              x={3 * i}
              width={2.2}
              y={39 - (37 * v) / peak}
              height={2 + (74 * v) / peak}
              fill="currentColor"
            />
          ))}
        </svg>
        <i className="needle" />
      </div>
      <div className="lanecontrols row">
        <button
          className="icon"
          aria-label="Mute"
          aria-pressed={t.muted}
          onClick={() => update({ muted: !t.muted })}
        >
          M
        </button>
        <button
          className="icon"
          aria-label="Solo"
          aria-pressed={t.solo}
          onClick={() => update({ solo: !t.solo })}
        >
          S
        </button>
        <Slider
          label="Level"
          min={-60}
          max={6}
          step={0.5}
          display={t.volumeDb + ' dB'}
          value={t.volumeDb}
          onChange={(volumeDb) => update({ volumeDb })}
        />
        <Slider
          label="Pan"
          min={-1}
          max={1}
          step={0.01}
          display={!t.pan ? 'C' : (t.pan < 0 ? 'L' : 'R') + Math.round(Math.abs(t.pan) * 100)}
          value={t.pan}
          onChange={(pan) => update({ pan })}
        />
      </div>
      <div className="row tools">
        <button className="icon" title="Recall patch" disabled={disabled} onClick={recall}>
          <RotateCcw />
        </button>
        {save && (
          <button className="icon" title="Save to library" disabled={disabled} onClick={save}>
            <Save />
          </button>
        )}
        <a
          className="icon"
          title="Download WAV"
          aria-label="Download WAV"
          href={t.audioUrl}
          download={file}
        >
          <Download />
        </a>
        <button className="icon" title="Delete stem" disabled={disabled} onClick={remove}>
          <Trash2 />
        </button>
      </div>
    </article>
  );
}
