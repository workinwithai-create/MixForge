'use strict';

// Vocal tuning: snap to key, pitch shift and harmony, on the separated vocal.
//
// MixForge has the vocal as its own stem, either split out of a finished mix or brought in as stems.
// This file tunes that stem with MixDoctor's pitch engine (js/app-pitch-engine.js) BEFORE the mix stage
// runs, so every later step (stem repairs, sequential mixing, vocal level rides) works on the tuned
// vocal. For the length of one rebuild the song the mix stage sees is the song as if it had been sung
// in tune: the tuned vocal stands in for the vocal stem, and the loaded mix has its vocal swapped for
// the tuned one (mix - vocal as it was + tuned vocal). Both are put back afterwards. Any harmony is
// added to what the mix stage returns. The band is never touched.
//
// The order after the split is: vocal cleanup, then tuning, then the mix stage. If the musician chose
// Reduce or Remove on the vocal card (app-vocal-cleanup.js), the vocal is cleaned first, at the strength
// that cleanup's own safety checks allow, and the cleaned vocal is what gets tuned: a pitch detector
// that hears doubles and backing vocals with the lead makes worse choices. The cleanup step further
// down the chain is then told it has already been done, so it is not applied twice. With cleanup on
// Preserve (its default) there is nothing to clean and the vocal is tuned as it was sung.
//
// Both swaps matter. The mix stage works out "everything except the vocal" as mix minus vocal stem, so
// a tuned stem against an untuned mix leaves a ghost vocal in "everything else" and its decisions go
// wrong (the vocal level rides stop firing). And tuning after the mix stage would be wrong too: a level
// ride of +3 dB would add 3 dB of the untuned vocal next to the tuned one.
//
// Everything is off until the musician switches something on. With nothing on, the rebuilt mix is
// exactly what it was before this file existed.
//
// Loads after app-vocal-cleanup.js so it wraps rebuildCorrectedMix() outside every other layer.

const MF_TUNE_DEFAULTS = Object.freeze({
  snap: false, key: 'C', scale: 'major', strength: 0.8,
  semitones: 0, harmony: '', harmonyMix: 0.3, preserve: 1,
});
const MF_TUNE_HARMONIES = [
  ['', 'None'],
  ['third', 'Third above, in key'],
  ['fifth', 'Fifth above, in key'],
  ['octave-up', 'Octave up'],
  ['octave-down', 'Octave down'],
];
// A harmony that follows the key needs a seven-note scale to count steps in.
const MF_TUNE_PARENT_SCALE = { major_pent: 'major', minor_pent: 'minor' };

function mfTuneActive(settings) {
  return Boolean(settings && (settings.snap || settings.semitones || settings.harmony));
}

// A short, stable description of the tuning, for the key a saved master is filed under. Empty when
// nothing is switched on. Pure.
function mfTuneRunKey(settings) {
  if (!mfTuneActive(settings)) return '';
  const s = { ...MF_TUNE_DEFAULTS, ...settings };
  const needsKey = s.snap || s.harmony === 'third' || s.harmony === 'fifth';
  return `|vocal:${[
    s.snap ? `snap@${Number(s.strength).toFixed(2)}` : '',
    needsKey ? `${s.key} ${s.scale}` : '',
    s.semitones ? `shift=${s.semitones}` : '',
    s.harmony ? `${s.harmony}@${Number(s.harmonyMix).toFixed(2)}` : '',
    `tone=${Number(s.preserve).toFixed(2)}`,
  ].filter(Boolean).join(',')}`;
}

function mfTuneMono(chs) {
  if (chs.length === 1) return chs[0];
  const n = chs[0].length, mono = new Float32Array(n);
  for (let i = 0; i < n; i++) mono[i] = (chs[0][i] + chs[1][i]) * 0.5;
  return mono;
}

// How far each stretch of the lead has to move to become the note `steps` scale steps above it,
// so the harmony stays in the key (a third is 3 semitones on some notes and 4 on others).
// Stretches with no clear note carry the last interval. Pure.
function mfTuneHarmonyCurve(engine, mono, sr, key, scale, steps) {
  const scaleName = MF_TUNE_PARENT_SCALE[scale] || scale;
  const degrees = engine.SCALES[scaleName] || engine.SCALES.major;
  const root = Math.max(0, engine.NAMES.indexOf(key));
  const hop = 1024, frames = Math.ceil(mono.length / hop);
  const raw = new Float32Array(frames), semis = new Float32Array(frames);
  // Every scale note from far below to far above, as MIDI numbers.
  const ladder = [];
  for (let octave = -1; octave <= 10; octave++) for (const degree of degrees) ladder.push(octave * 12 + root + degree);
  let last = degrees.length === 7 && steps === 2 ? 4 : 7, seen = false;
  for (let f = 0; f < frames; f++) {
    const f0 = engine.f0At(mono, f * hop + hop / 2, sr);
    if (f0) {
      const midi = 69 + 12 * Math.log2(f0 / 440);
      let nearest = 0, best = Infinity;
      for (let i = 0; i < ladder.length; i++) { const d = Math.abs(ladder[i] - midi); if (d < best) { best = d; nearest = i; } }
      const target = ladder[Math.min(ladder.length - 1, nearest + steps)];
      last = target - midi;
      seen = true;
    }
    raw[f] = last;
  }
  if (!seen) raw.fill(last);
  for (let f = 0; f < frames; f++) { // middle of three, as the tuning curve does: drops one-frame jumps
    const a = raw[Math.max(0, f - 1)], b = raw[f], c = raw[Math.min(frames - 1, f + 1)];
    semis[f] = Math.max(Math.min(a, b), Math.min(Math.max(a, b), c));
  }
  return { hop, semis };
}

// Tune a vocal. chs: one Float32Array per channel. Returns new arrays; the input is not changed.
//   lead:    the vocal after snap-to-key and pitch shift (the same arrays as the input if neither is on)
//   harmony: the extra voice, or null
//   stats:   how much of the vocal was moved, and by how much on average
async function mfTuneVocal(engine, chs, sr, settings, progress) {
  const s = { ...MF_TUNE_DEFAULTS, ...settings };
  const stage = (label, from, to) => (progress ? (f) => progress(label, from + (to - from) * f) : undefined);
  const stats = { movedShare: 0, averageCents: 0, snapped: false, shifted: 0, harmony: '' };
  let lead = chs;

  if (s.snap || s.semitones) {
    let ratioAt = () => Math.pow(2, s.semitones / 12);
    if (s.snap) {
      const curve = engine.tuneCurve(mfTuneMono(chs), sr, s.key, s.scale, s.strength);
      const last = curve.semis.length - 1;
      let moved = 0, cents = 0;
      for (let f = 0; f <= last; f++) if (curve.semis[f]) { moved++; cents += Math.abs(curve.semis[f]) * 100; }
      stats.movedShare = moved / (last + 1);
      stats.averageCents = moved ? cents / moved : 0;
      stats.snapped = true;
      ratioAt = (p) => Math.pow(2, (curve.semis[Math.min(last, Math.max(0, Math.floor(p / curve.hop)))] + s.semitones) / 12);
    }
    stats.shifted = s.semitones;
    lead = await engine.wsolaShift(chs, sr, ratioAt, s.preserve, stage('Tuning the vocal', 0, s.harmony ? 0.5 : 1));
  }

  let harmony = null;
  if (s.harmony) {
    let ratioAt;
    if (s.harmony === 'octave-up') ratioAt = () => 2;
    else if (s.harmony === 'octave-down') ratioAt = () => 0.5;
    else {
      const curve = mfTuneHarmonyCurve(engine, mfTuneMono(lead), sr, s.key, s.scale, s.harmony === 'fifth' ? 4 : 2);
      const last = curve.semis.length - 1;
      ratioAt = (p) => Math.pow(2, curve.semis[Math.min(last, Math.max(0, Math.floor(p / curve.hop)))] / 12);
    }
    harmony = await engine.wsolaShift(lead, sr, ratioAt, s.preserve, stage('Building the harmony', lead === chs ? 0 : 0.5, 1));
    stats.harmony = s.harmony;
  }
  return { lead, harmony, stats };
}

// base + (tuned lead - vocal as it was) + harmony. All arguments are arrays of Float32Array; returns new arrays.
// A mono vocal against a stereo mix goes to both sides, as the rest of MixForge does. Pure.
function mfTuneMix(base, source, lead, harmony, harmonyMix) {
  return base.map((channel, c) => {
    const out = Float32Array.from(channel);
    const src = source[Math.min(c, source.length - 1)], tuned = lead[Math.min(c, lead.length - 1)];
    const extra = harmony ? harmony[Math.min(c, harmony.length - 1)] : null;
    const n = Math.min(out.length, src.length, tuned.length);
    if (tuned !== src) for (let i = 0; i < n; i++) out[i] += tuned[i] - src[i];
    if (extra) { const m = Math.min(out.length, extra.length); for (let i = 0; i < m; i++) out[i] += extra[i] * harmonyMix; }
    return out;
  });
}

// The vocal after cleanup, at the strength the cleanup's safety checks allowed:
// vocal as it was + (cleaned - vocal as it was) x strength, over the first `length` samples.
// Arrays of Float32Array in, new arrays out. Pure.
function mfTuneCleanedVocal(raw, cleaned, strength, length = Infinity) {
  return raw.map((channel, c) => {
    const out = Float32Array.from(channel), tidy = cleaned[Math.min(c, cleaned.length - 1)];
    const n = Math.min(out.length, tidy.length, length);
    if (strength) for (let i = 0; i < n; i++) out[i] += (tidy[i] - out[i]) * strength;
    return out;
  });
}

// How strongly a cleanup was let through, from the figures its safety check reports. Pure.
function mfTuneCleanupStrength(metrics, mode) {
  if (metrics && Number.isFinite(metrics.appliedScale)) return metrics.appliedScale;
  return (mode === 'remove' ? 1 : 0.9) * (metrics?.limitedByRegressionGuard ? 0.5 : 1);
}

// ---------------------------------------------------------------------------------------------------
// Page wiring. Nothing below runs in the tests.
// ---------------------------------------------------------------------------------------------------
if (typeof document !== 'undefined' && typeof state !== 'undefined' && typeof MFPitch !== 'undefined' && typeof rebuildCorrectedMix === 'function') {
  const tune = { song: null, settings: { ...MF_TUNE_DEFAULTS }, heard: null, applied: null, previewUrl: null };
  state.vocalTune = tune;
  const channelsOf = (buffer) => Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c));
  const bufferFrom = (chs, sampleRate) => {
    const buffer = state.audioCtx.createBuffer(chs.length, chs[0].length, sampleRate);
    chs.forEach((data, c) => buffer.copyToChannel(data, c));
    return buffer;
  };
  const breathe = () => new Promise((resolve) => setTimeout(resolve, 0));

  function current() {
    // Settings belong to one song. A new song starts with everything off and its own key. Stems in the
    // stem mixer are re-summed into a new file on every Mix and master run, so there the song is the
    // library song or stem set (mfSongIdentity, from the master controls), not the summed file.
    const song = typeof mfSongIdentity === 'function' ? mfSongIdentity(state) : state.original;
    if (tune.song !== song) {
      tune.song = song;
      tune.settings = { ...MF_TUNE_DEFAULTS };
      tune.applied = null;
      tune.heard = null;
      if (state.original) {
        try {
          tune.heard = MFPitch.detectKeyJS(state.original);
          tune.settings.key = tune.heard.key;
          tune.settings.scale = tune.heard.scale;
        } catch (error) { console.warn('MixForge could not work out the key', error); }
      }
    }
    return tune;
  }

  // The vocal stem as MixForge holds it.
  function sourceVocal() {
    return state.stemBuffers?.vocals || null;
  }

  // Vocal cleanup comes before tuning. When the musician has chosen Reduce or Remove on the vocal card,
  // clean the vocal here exactly as the cleanup step would (same render, same safety checks against the
  // whole mix) and hand back the cleaned vocal to tune. Null when there is nothing to clean.
  // The mix the mix stage starts from. Normally that is the loaded mix. Stems brought to the desk with
  // "clean each track" on start from the cleaned sum instead (state.mixBase, see mfMixStart in app-stems.js),
  // and the vocal stem is then the cleaned vocal that sits inside that sum, not inside the loaded mix.
  function stageStart() {
    const base = state.mixBase;
    return base && base.file === state.file && base.buffer ? { base, buffer: base.buffer } : { base: null, buffer: state.original };
  }

  async function cleanedFirst(raw, show) {
    const cleanup = state.vocalCleanup;
    const song = stageStart().buffer;
    if (!cleanup?.analysis || !cleanup.mode || cleanup.mode === 'preserve' || !song) return null;
    if (typeof mfRenderVocalCleanup !== 'function' || typeof mfVocalMixCleanup !== 'function') return null;
    if (show) await show('Cleaning the vocal', 0);
    const mode = cleanup.mode;
    const rendered = await mfRenderVocalCleanup(raw, cleanup.analysis, mode);
    const checked = mfVocalMixCleanup(song, raw, rendered.buffer, mode);
    const strength = mfTuneCleanupStrength(checked.metrics, mode);
    const length = Math.min(song.length, raw.length, rendered.buffer.length);
    return {
      cleanup, mode, strength, rendered, metrics: checked.metrics,
      chs: mfTuneCleanedVocal(channelsOf(raw), channelsOf(rendered.buffer), strength, length),
    };
  }

  const previousRebuild = rebuildCorrectedMix;
  rebuildCorrectedMix = async function rebuildCorrectedMixWithVocalTune() {
    const t = current();
    const stems = state.stemBuffers;
    const raw = stems?.vocals || null;
    if (!raw || !mfTuneActive(t.settings)) {
      const untouched = await previousRebuild();
      t.applied = null;
      paint();
      return untouched;
    }
    const settings = { ...t.settings };
    const show = async (label, fraction) => {
      if (typeof setStatus === 'function') setStatus('rebuildStatus', `${label}… ${Math.round(fraction * 100)}%`, 'busy');
      await breathe();
    };
    const sung = channelsOf(raw);
    const pre = await cleanedFirst(raw, show); // cleanup first, then tuning
    const src = pre ? pre.chs : sung;
    const result = await mfTuneVocal(MFPitch, src, raw.sampleRate, settings, show);
    let base;
    if (result.lead === src && !pre) {
      base = await previousRebuild(); // harmony only, nothing to clean: the lead is as it was sung
    } else {
      // The mix stage runs on the song as if it had been sung clean and in tune. Everything is put back whatever happens.
      // What gets swapped is the mix the stage starts from: the loaded mix, or the cleaned sum of the tracks.
      const start = stageStart();
      const tunedStart = bufferFrom(mfTuneMix(channelsOf(start.buffer), sung, result.lead, null, 0), start.buffer.sampleRate);
      stems.vocals = bufferFrom(result.lead, raw.sampleRate);
      if (start.base) {
        start.base.buffer = tunedStart; // the loaded mix (Original in the A/B) is left alone
      } else {
        // Still the same song to anything that keeps settings per song while the swap is in place.
        (globalThis.mixForgeSongAliases = globalThis.mixForgeSongAliases || new WeakMap()).set(tunedStart, start.buffer);
        state.original = tunedStart;
      }
      if (pre) {
        // What the cleanup step would have recorded, and the mark that stops it running a second time.
        pre.cleanup.rendered = pre.rendered.buffer;
        pre.cleanup.renderStats = pre.rendered.stats;
        pre.cleanup.appliedMetrics = pre.metrics;
        pre.cleanup.doneBeforeTuning = true;
      }
      try {
        base = await previousRebuild();
      } finally {
        stems.vocals = raw;
        if (start.base) { if (start.base.buffer === tunedStart) start.base.buffer = start.buffer; }
        else if (state.original === tunedStart) state.original = start.buffer;
        if (pre) delete pre.cleanup.doneBeforeTuning;
      }
    }
    // The lead is already in place; add the harmony on top.
    const mixed = result.harmony
      ? bufferFrom(mfTuneMix(channelsOf(base), src, src, result.harmony, settings.harmonyMix), base.sampleRate)
      : base;
    t.applied = { settings, stats: result.stats, cleanedFirst: pre ? { mode: pre.mode, strength: pre.strength } : null };
    if (typeof forensicState !== 'undefined' && typeof measureBuffer === 'function') {
      // Keep the whole-mix change figures describing the mix that is actually handed on.
      const before = measureBuffer(state.original), after = measureBuffer(mixed);
      forensicState.reconstruction = {
        peakShift: after.peakDb - before.peakDb, lufsShift: after.lufs - before.lufs,
        widthShift: after.widthDb - before.widthDb, correlationShift: after.correlation - before.correlation,
      };
    }
    paint();
    return mixed;
  };

  // For the Mix and master run: what tuning is in the mix (for its receipt), and its part of the key a
  // saved master is filed under.
  globalThis.mixForgeVocalTuneApplied = () => (tune.applied ? {
    // The cleanup that ran on the vocal before it was tuned, if any (strength 0: its safety check held it back).
    cleanedFirst: tune.applied.cleanedFirst ? { mode: tune.applied.cleanedFirst.mode, strength: Number(tune.applied.cleanedFirst.strength.toFixed(3)) } : null,
    snapToKey: tune.applied.stats.snapped ? { key: tune.applied.settings.key, scale: tune.applied.settings.scale, strength: tune.applied.settings.strength,
      shareOfVocalMoved: Number(tune.applied.stats.movedShare.toFixed(3)), averageCents: Number(tune.applied.stats.averageCents.toFixed(1)) } : null,
    pitchShiftSemitones: tune.applied.stats.shifted || 0,
    harmony: tune.applied.stats.harmony ? { kind: tune.applied.stats.harmony, level: tune.applied.settings.harmonyMix } : null,
    keepNaturalTone: tune.applied.settings.preserve,
  } : null);

  function changed() {
    const t = current();
    if (tune.previewUrl) { try { URL.revokeObjectURL(tune.previewUrl); } catch { /* already gone */ } tune.previewUrl = null; }
    const player = $('vocalTunePlayer'); if (player) { player.pause(); player.hidden = true; player.removeAttribute('src'); }
    const inMix = t.applied && JSON.stringify(t.applied.settings) === JSON.stringify(t.settings);
    const mixBuilt = Boolean(state.corrected && state.corrected !== state.original);
    if (!inMix && (mixBuilt || t.applied)) {
      if (state.master && typeof invalidateRenderedMaster === 'function') invalidateRenderedMaster('The vocal tuning changed. Rebuild the mix, then render the master again.');
      say('Changed. Press "Rebuild mix with this vocal" to put it in the song.', 'warn');
    } else if (!mfTuneActive(t.settings)) say('Everything is off. The vocal is left as it was sung.');
    else say('Ready. Preview it on its own, or rebuild the mix to hear it in the song.');
    paint();
  }

  // One short sentence on the cleanup that ran before tuning; empty when none did.
  function cleanedNote(first) {
    if (!first) return '';
    const label = (typeof MF_VOCAL_CLEANUP_MODES !== 'undefined' && MF_VOCAL_CLEANUP_MODES[first.mode]?.label) || first.mode;
    return first.strength
      ? `Vocal cleanup (${label}) ran first. `
      : `Vocal cleanup (${label}) was held back by its own safety check, so the vocal was tuned as it was sung. `;
  }

  function say(message, kind = '') {
    const el = $('vocalTuneStatus'); if (!el) return;
    el.textContent = message; el.className = `status${kind ? ` ${kind}` : ''}`;
  }

  function row(root, { key, label, min, max, step, format }) {
    const wrap = document.createElement('label'); wrap.className = 'mf-ctl'; wrap.dataset.key = key;
    const text = document.createElement('span'); const name = document.createElement('b'); name.textContent = label; text.append(name);
    const input = document.createElement('input'); input.type = 'range'; input.min = min; input.max = max; input.step = step; input.id = `vocalTune_${key}`;
    const out = document.createElement('output');
    const sync = () => {
      const value = Number(input.value), span = max - min;
      out.textContent = format(value);
      input.style.setProperty('--p', `${span ? ((value - min) / span) * 100 : 0}%`);
    };
    input.addEventListener('input', sync);
    input.addEventListener('change', () => { current().settings[key] = Number(input.value); changed(); });
    wrap.append(text, input, out); wrap.sync = sync; root.append(wrap);
  }
  function pick(root, { key, label, options }) {
    const wrap = document.createElement('label'); wrap.className = 'mf-ctl mf-ctl-select'; wrap.dataset.key = key;
    const text = document.createElement('span'); const name = document.createElement('b'); name.textContent = label; text.append(name);
    const select = document.createElement('select'); select.id = `vocalTune_${key}`;
    for (const [value, title] of options) { const o = document.createElement('option'); o.value = value; o.textContent = title; select.append(o); }
    select.addEventListener('change', () => { current().settings[key] = select.value; changed(); });
    wrap.append(text, select); root.append(wrap);
  }

  function build() {
    const panel = $('vocalPanel');
    if (!panel || $('vocalTuneRows')) return;
    const rows = document.createElement('div'); rows.id = 'vocalTuneRows'; rows.className = 'mf-controls mf-controls-rows';
    const snap = document.createElement('label'); snap.className = 'mf-ctl mf-ctl-switch'; snap.dataset.key = 'snap';
    const snapText = document.createElement('span'); const snapName = document.createElement('b'); snapName.textContent = 'Snap to key';
    const heard = document.createElement('small'); heard.className = 'mf-ctl-pick'; heard.id = 'vocalTuneHeard'; snapText.append(snapName, heard);
    const box = document.createElement('input'); box.type = 'checkbox'; box.id = 'vocalTune_snap';
    box.addEventListener('change', () => { current().settings.snap = box.checked; changed(); });
    snap.append(snapText, box); rows.append(snap);
    pick(rows, { key: 'key', label: 'Key', options: MFPitch.NAMES.map((n) => [n, n]) });
    pick(rows, { key: 'scale', label: 'Scale', options: Object.keys(MFPitch.SCALES).map((n) => [n, n.replace('_pent', ' pentatonic')]) });
    row(rows, { key: 'strength', label: 'Snap strength', min: 0, max: 1, step: 0.05, format: (v) => `${Math.round(v * 100)}%` });
    row(rows, { key: 'semitones', label: 'Pitch shift', min: -12, max: 12, step: 1, format: (v) => `${v > 0 ? '+' : ''}${v} st` });
    pick(rows, { key: 'harmony', label: 'Harmony', options: MF_TUNE_HARMONIES });
    row(rows, { key: 'harmonyMix', label: 'Harmony level', min: 0, max: 0.8, step: 0.05, format: (v) => `${Math.round(v * 100)}%` });
    row(rows, { key: 'preserve', label: 'Keep natural tone', min: 0, max: 1, step: 0.05, format: (v) => `${Math.round(v * 100)}%` });

    const actions = document.createElement('div'); actions.className = 'actions';
    const preview = document.createElement('button'); preview.type = 'button'; preview.className = 'secondary'; preview.id = 'vocalTunePreviewBtn'; preview.textContent = 'Preview tuned vocal';
    const rebuild = document.createElement('button'); rebuild.type = 'button'; rebuild.className = 'primary'; rebuild.id = 'vocalTuneRebuildBtn'; rebuild.textContent = 'Rebuild mix with this vocal';
    actions.append(preview, rebuild);
    const player = document.createElement('audio'); player.id = 'vocalTunePlayer'; player.controls = true; player.hidden = true;
    const status = document.createElement('div'); status.className = 'status'; status.id = 'vocalTuneStatus'; status.setAttribute('aria-live', 'polite');
    const applied = document.createElement('p'); applied.className = 'mf-controls-note'; applied.id = 'vocalTuneApplied';
    panel.append(rows, actions, player, status, applied);

    preview.addEventListener('click', async () => {
      const source = sourceVocal(), t = current();
      if (!source) return;
      preview.disabled = true;
      try {
        const show = async (label, f) => { say(`${label}… ${Math.round(f * 100)}%`, 'busy'); await breathe(); };
        const pre = await cleanedFirst(source, show);
        const result = await mfTuneVocal(MFPitch, pre ? pre.chs : channelsOf(source), source.sampleRate, t.settings, show);
        const silent = channelsOf(source).map((d) => new Float32Array(d.length));
        // The vocal alone, as the mix will get it: cleaned if cleanup is on, then tuned, plus harmony.
        const solo = mfTuneMix(silent, silent, result.lead, result.harmony, t.settings.harmonyMix);
        const blob = await encodeWav(bufferFrom(solo, source.sampleRate), 16);
        if (tune.previewUrl) URL.revokeObjectURL(tune.previewUrl);
        tune.previewUrl = URL.createObjectURL(blob);
        player.src = tune.previewUrl; player.hidden = false;
        say(`${cleanedNote(pre)}${result.stats.snapped
          ? `Snap moved ${Math.round(result.stats.movedShare * 100)}% of the vocal, ${Math.round(result.stats.averageCents)} cents on average. Listen for warble before you rebuild.`
          : 'Preview ready. Listen for warble before you rebuild.'}`, 'ok');
      } catch (error) {
        console.error(error); say(`Could not tune the vocal: ${error.message}`, 'error');
      } finally { preview.disabled = false; }
    });
    // The rebuild itself stays where it always was; this is a second handle on the same button.
    rebuild.addEventListener('click', () => { $('rebuildBtn')?.click(); });
  }

  function paint() {
    build();
    if (!$('vocalTuneRows')) return;
    const t = current(), s = t.settings;
    $('vocalTune_snap').checked = s.snap;
    for (const key of ['key', 'scale', 'harmony']) $(`vocalTune_${key}`).value = s[key];
    for (const key of ['strength', 'semitones', 'harmonyMix', 'preserve']) {
      const input = $(`vocalTune_${key}`);
      if (document.activeElement !== input) input.value = String(s[key]);
      input.closest('.mf-ctl').sync();
    }
    $('vocalTuneHeard').textContent = t.heard
      ? `MixForge heard ${t.heard.key} ${t.heard.scale} in the whole mix. Change it below if that is wrong.`
      : 'Set the key below.';
    $('vocalTunePreviewBtn').disabled = !mfTuneActive(s);
    const a = t.applied;
    $('vocalTuneApplied').textContent = a
      ? `${cleanedNote(a.cleanedFirst)}In the rebuilt mix now: ${[
        a.stats.snapped ? `snap to ${a.settings.key} ${a.settings.scale} at ${Math.round(a.settings.strength * 100)}% (moved ${Math.round(a.stats.movedShare * 100)}% of the vocal, ${Math.round(a.stats.averageCents)} cents on average)` : '',
        a.stats.shifted ? `pitch shift ${a.stats.shifted > 0 ? '+' : ''}${a.stats.shifted} semitones` : '',
        a.stats.harmony ? `harmony at ${Math.round(a.settings.harmonyMix * 100)}%` : '',
      ].filter(Boolean).join('; ')}.`
      : 'Nothing from this step is in the mix yet.';
  }

  // Show the step once there is a vocal stem; put it away with the stems.
  const previousRenderStemPlans = renderStemPlans;
  renderStemPlans = function renderStemPlansWithVocalTune() {
    previousRenderStemPlans();
    const panel = $('vocalPanel'); if (!panel) return;
    if (state.stemBuffers?.vocals) { current(); paint(); panel.classList.remove('hidden'); if (!$('vocalTuneStatus').textContent) say('Everything is off. The vocal is left as it was sung.'); }
    else panel.classList.add('hidden');
  };
  const stemPanel = $('stemPanel');
  if (stemPanel && $('vocalPanel')) {
    new MutationObserver(() => { if (stemPanel.classList.contains('hidden')) $('vocalPanel').classList.add('hidden'); })
      .observe(stemPanel, { attributes: true, attributeFilter: ['class'] });
  }
}

if (typeof module !== 'undefined') module.exports = { MF_TUNE_DEFAULTS, mfTuneActive, mfTuneRunKey, mfTuneHarmonyCurve, mfTuneVocal, mfTuneMix, mfTuneCleanedVocal, mfTuneCleanupStrength };
