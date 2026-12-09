'use strict';

// What a mixer does to each track before the faders: take out what does not belong to the instrument.
// Pure maths: no DOM, no Web Audio, no network.
//   guessInstrument  what a DAW stem file is (kick, lead vocal, acoustic guitar…), from its name and mix group
//   energyBelow      how much of a track sits under a frequency, relative to the whole track
//   measureLowEnd    for one track: how much sits well under its instrument (rumble), and how much of the
//                    track is under the corner at all (is the low end the instrument itself?)
//   planTrack        the cleanup for one track: a high-pass where there is rumble under the instrument, a DC
//                    filter where the track carries an offset, and de-essing where a voice's s sounds flare
//   matchGainDb      the gain that puts a cleaned track back at the loudness it had
//   describe         the plan as a short line for the track's row
//   summarize        all the plans in one sentence
// It only takes out what is not the instrument. The tone of a track is not touched here: MixForge's tonal
// rules compare frequency bands, and on a single instrument that only measures its register (a bass is mostly
// low end; that is not a fault). Tone is shaped at the group stage, where every move is checked against the
// whole mix. Nothing is compressed either: Web Audio's compressor delays a track by a few milliseconds, which
// would smear tracks that were recorded together (two mics on one kick, a DI and an amp). Dynamics stay with
// the group stage and the vocal rides.
// The corners and thresholds are product heuristics, written down here. They are not a taste engine.
(() => {
  // Where each kind of instrument can lose its low end without losing itself. null: it lives down there.
  const KINDS = {
    kick: { label: 'kick', highpass: null },
    snare: { label: 'snare', highpass: 90 },
    toms: { label: 'toms', highpass: 50 },
    hats: { label: 'hi-hat / cymbals', highpass: 300 },
    overheads: { label: 'overheads / room', highpass: 60 },
    percussion: { label: 'percussion', highpass: 100 },
    drums: { label: 'drums', highpass: null }, // a whole kit or a loop keeps its low end
    bass: { label: 'bass', highpass: null },
    leadVocal: { label: 'lead vocal', highpass: 80 },
    backingVocal: { label: 'backing vocals', highpass: 110 },
    electricGuitar: { label: 'guitar', highpass: 70 },
    acousticGuitar: { label: 'acoustic guitar', highpass: 70 },
    keys: { label: 'keys', highpass: 40 },
    synth: { label: 'synth', highpass: 40 },
    strings: { label: 'strings / horns', highpass: 60 },
    fx: { label: 'effects', highpass: null }, // drops and impacts are often all low end
    instrument: { label: 'instrument', highpass: 40 },
  };

  const RUMBLE_FRACTION = 0.5; // rumble is looked for an octave under the corner, clear of the instrument's own notes
  const RUMBLE_FLOOR_DB = -45; // quieter than this an octave under the corner: nothing there worth filtering
  const BODY_DB = -10;         // more than this in the octave just under the corner: the instrument's own low notes
  const MOSTLY_LOW_DB = -3;    // more than this an octave under the corner: a low instrument, whatever the file is called
  const LOWEST_NOTES_GAP_DB = 20; // far more under the corner than an octave below it: the tail of low notes, not rumble
  const MAX_MATCH_DB = 1.5;    // a cleaned track is never moved further than this to keep its loudness
  const SILENT_LUFS = -60;

  const squash = (name) => String(name || '')
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .toLowerCase()
    .trim();

  // The mix group is the member's own choice and always wins: the name only says which instrument inside it.
  function guessInstrument(fileName, role) {
    const text = squash(fileName);
    const words = new Set(text.split(' ').filter(Boolean));
    const word = (...list) => list.some((w) => words.has(w));
    let kind;
    if (role === 'bass') kind = 'bass';
    else if (role === 'drums') {
      if (/(kick|bass ?drum)/.test(text) || word('bd', 'kik', 'kck')) kind = 'kick';
      else if (/snare/.test(text) || word('sn', 'snr', 'rim')) kind = 'snare';
      else if (/(hi ?hat|hihat|cymbal)/.test(text) || word('hh', 'hat', 'hats', 'ride', 'crash')) kind = 'hats';
      else if (/tom/.test(text)) kind = 'toms';
      else if (/(overhead|room)/.test(text) || word('oh', 'ohs', 'amb')) kind = 'overheads';
      else if (/(percussion|shaker|tambourine|cowbell|conga|bongo|clap)/.test(text) || word('perc', 'tamb')) kind = 'percussion';
      else kind = 'drums';
    } else if (role === 'vocals') {
      kind = /(harmon|choir|backing|double|adlib|ad lib|stack|gang)/.test(text) || word('bv', 'bvs', 'bgv', 'bgvs', 'dbl', 'dbls', 'bg')
        ? 'backingVocal'
        : 'leadVocal';
    } else if (/(acoustic|nylon)/.test(text) || word('ac', 'agtr')) kind = 'acousticGuitar';
    else if (/(gtr|guitar)/.test(text) || word('git')) kind = 'electricGuitar';
    else if (/(keys|piano|rhodes|organ|wurli|clav)/.test(text) || word('ep', 'pno')) kind = 'keys';
    else if (/(string|violin|viola|cello|harp|horn|brass|sax|trumpet|trombone|flute|orchestra)/.test(text)) kind = 'strings';
    else if (/(synth|pluck)/.test(text) || word('pad', 'pads', 'arp')) kind = 'synth';
    else if (/(sfx|riser|impact|sweep|noise|atmos)/.test(text) || word('fx')) kind = 'fx';
    else kind = 'instrument';
    return { kind, label: KINDS[kind].label };
  }

  const cornerFor = (kind) => KINDS[kind]?.highpass ?? null;

  // Energy under `hz` as dB relative to the whole track. An eighth-order Butterworth low-pass (flat up to the
  // frequency, then 48 dB an octave) on the mono sum, in plain arithmetic. It has to be that steep: with a
  // gentle one, the instrument's own notes leak through and read as rumble.
  const SECTION_Q = [1, 3, 5, 7].map((k) => 1 / (2 * Math.cos(k * Math.PI / 16)));
  function energyBelow(channels, sampleRate, hz) {
    const list = (channels || []).filter((c) => c && c.length);
    if (!list.length || !(sampleRate > 0) || !(hz > 0)) return -120;
    const length = Math.min(...list.map((c) => c.length));
    const w = 2 * Math.PI * Math.min(hz, sampleRate * 0.45) / sampleRate;
    const cos = Math.cos(w);
    const sections = SECTION_Q.length;
    const co = new Float64Array(sections * 4); // per section: b0 (= b2), b1, a1, a2
    SECTION_Q.forEach((q, s) => {
      const alpha = Math.sin(w) / (2 * q);
      const a0 = 1 + alpha;
      co[s * 4] = ((1 - cos) / 2) / a0; co[s * 4 + 1] = (1 - cos) / a0; co[s * 4 + 2] = (-2 * cos) / a0; co[s * 4 + 3] = (1 - alpha) / a0;
    });
    const mem = new Float64Array(sections * 4); // per section: x1, x2, y1, y2
    let low = 0, total = 0;
    for (let i = 0; i < length; i++) {
      let x = 0;
      for (let c = 0; c < list.length; c++) x += list[c][i];
      total += x * x;
      let v = x;
      for (let s = 0; s < sections * 4; s += 4) {
        const y = co[s] * (v + mem[s + 1]) + co[s + 1] * mem[s] - co[s + 2] * mem[s + 2] - co[s + 3] * mem[s + 3];
        mem[s + 1] = mem[s]; mem[s] = v; mem[s + 3] = mem[s + 2]; mem[s + 2] = y;
        v = y;
      }
      low += v * v;
    }
    if (total < 1e-12) return -120;
    return Math.max(-120, 10 * Math.log10(low / total + 1e-12));
  }

  // The two low-end readings a track's plan needs, or null for an instrument that keeps its low end.
  //   rumbleDb  what sits well under the instrument (an octave under its corner)
  //   bodyDb    what sits under the corner at all
  function measureLowEnd(channels, sampleRate, kind) {
    const corner = cornerFor(kind);
    if (!corner) return null;
    return {
      corner,
      rumbleDb: energyBelow(channels, sampleRate, corner * RUMBLE_FRACTION),
      bodyDb: energyBelow(channels, sampleRate, corner),
    };
  }

  const one = (value) => Math.round(value * 10) / 10;

  // kind            from guessInstrument
  // rumbleDb, bodyDb  from measureLowEnd, or null when the kind has no corner
  // baseOperations  what MixForge's measured rules propose for a part of this group (fallbackStemPlan). Only
  //                 its DC filter and its de-essing are used here.
  // Returns the operations to render, what each one is for, and what was deliberately left alone.
  function planTrack({ kind, rumbleDb = null, bodyDb = null, baseOperations = [] } = {}) {
    const spec = KINDS[kind] || KINDS.instrument;
    const operations = [];
    const moves = [];
    const held = [];
    const corner = spec.highpass;
    if (corner && Number.isFinite(rumbleDb) && rumbleDb >= RUMBLE_FLOOR_DB) {
      // Something sits an octave under where this instrument plays. Rumble, or the instrument itself?
      // Without a separate reading at the corner, the rumble reading stands in for it.
      const body = Number.isFinite(bodyDb) ? bodyDb : rumbleDb;
      // What is in the octave just under the corner, on its own.
      const octave = 10 * Math.log10(Math.max(1e-12, 10 ** (body / 10) - 10 ** (rumbleDb / 10)));
      if (rumbleDb > MOSTLY_LOW_DB) {
        held.push(`Kept its low end: most of this track sits under ${Math.round(corner * RUMBLE_FRACTION)} Hz, so it was not filtered as a ${spec.label}.`);
      } else if (octave > BODY_DB) {
        held.push(`Kept its low end: a good part of this track sits just under ${corner} Hz, so it was not filtered as a ${spec.label}.`);
      } else if (body - rumbleDb <= LOWEST_NOTES_GAP_DB) {
        operations.push({ type: 'highpass', frequency: corner, q: 0.707, label: `Remove rumble under ${corner} Hz` });
        moves.push({ what: `High-pass at ${corner} Hz`, why: `rumble well under the ${spec.label} sat ${one(Math.abs(rumbleDb))} dB below the track` });
      }
    }
    const filtered = operations.length > 0;
    for (const op of Array.isArray(baseOperations) ? baseOperations : []) {
      if (!op || typeof op !== 'object') continue;
      if (op.type === 'highpass') {
        // The inaudible-rumble filter is only needed when the track did not get its own corner.
        if (filtered) continue;
        operations.push({ type: 'highpass', frequency: Number(op.frequency) || 20, q: Number(op.q) || 0.7, label: String(op.label || 'Remove DC and inaudible rumble') });
        moves.push({ what: `High-pass at ${Number(op.frequency) || 20} Hz`, why: 'the track carries a DC offset' });
      } else if (op.type === 'deess') {
        operations.push({ type: 'deess', frequency: Number(op.frequency) || 6800, threshold: Number(op.threshold) || -30, label: String(op.label || 'De-ess') });
        moves.push({ what: 'De-essed', why: 'the s sounds flare well above the rest of the voice' });
      }
      // EQ, compression and level changes are not a per-track cleanup: the group stage decides those.
    }
    return { kind: KINDS[kind] ? kind : 'instrument', label: spec.label, operations, moves, held };
  }

  // The gain that puts a cleaned track back where it was, so cleaning never changes the balance.
  function matchGainDb(rawLufs, cleanedLufs) {
    if (!Number.isFinite(rawLufs) || !Number.isFinite(cleanedLufs) || rawLufs < SILENT_LUFS || cleanedLufs < SILENT_LUFS) return 0;
    return one(Math.max(-MAX_MATCH_DB, Math.min(MAX_MATCH_DB, rawLufs - cleanedLufs)));
  }

  function describe(plan) {
    if (!plan) return '';
    const done = (plan.moves || []).map((move) => move.what);
    if (done.length) return `Cleaned as ${plan.label}: ${done.join(' · ')}`;
    if ((plan.held || []).length) return plan.held[0];
    return `Left as it is (${plan.label}): nothing to take out.`;
  }

  function summarize(plans) {
    const list = (plans || []).filter(Boolean);
    if (!list.length) return 'No track was cleaned.';
    const treated = list.filter((plan) => (plan.moves || []).length);
    const count = (test) => treated.filter((plan) => plan.operations.some(test)).length;
    const filtered = count((op) => op.type === 'highpass');
    const deessed = count((op) => op.type === 'deess');
    if (!treated.length) {
      return list.length === 1
        ? 'The track was measured on its own. There was nothing to take out.'
        : `Each of the ${list.length} tracks was measured on its own. There was nothing to take out.`;
    }
    const detail = [
      filtered ? `rumble filtered on ${filtered}` : '',
      deessed ? `${deessed} de-essed` : '',
    ].filter(Boolean).join(', ');
    const one = treated.length === 1;
    return `${treated.length} of ${list.length} ${list.length === 1 ? 'track' : 'tracks'} cleaned on ${one ? 'its' : 'their'} own first (${detail}). ${one ? 'It' : 'Each'} kept its level.`;
  }

  globalThis.MixForgeTrackClean = {
    guessInstrument, cornerFor, energyBelow, measureLowEnd, planTrack, matchGainDb, describe, summarize,
    KINDS, LIMITS: { RUMBLE_FRACTION, RUMBLE_FLOOR_DB, BODY_DB, MOSTLY_LOW_DB, LOWEST_NOTES_GAP_DB, MAX_MATCH_DB },
  };
})();
