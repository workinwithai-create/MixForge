import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Cleaning each track on its own before the faders (which instrument a file is, how much rumble sits under
// it, which cuts it gets), proved on real numbers.
const source = readFileSync(new URL('../js/app-track-clean-core.js', import.meta.url), 'utf8');
new Function(source)();
const clean = globalThis.MixForgeTrackClean;
const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} is not within ${tol} of ${b}`);

// ---- 1. Which instrument a file is. The mix group is the member's choice and always wins.
const kinds = [
  ['Kick In.wav', 'drums', 'kick'], ['01_BD.wav', 'drums', 'kick'], ['Bass Drum.wav', 'drums', 'kick'],
  ['Snare Top.wav', 'drums', 'snare'], ['SN btm.wav', 'drums', 'snare'],
  ['Hi-Hat.wav', 'drums', 'hats'], ['HH.wav', 'drums', 'hats'], ['Ride.wav', 'drums', 'hats'],
  ['Floor Tom.wav', 'drums', 'toms'], ['OH L.wav', 'drums', 'overheads'], ['Room.wav', 'drums', 'overheads'],
  ['Shaker.wav', 'drums', 'percussion'], ['Perc.wav', 'drums', 'percussion'],
  ['Drums.wav', 'drums', 'drums'], ['Drum Loop.wav', 'drums', 'drums'],
  ['Bass DI.wav', 'bass', 'bass'], ['808.wav', 'bass', 'bass'], ['Whatever.wav', 'bass', 'bass'],
  ['Lead Vox.wav', 'vocals', 'leadVocal'], ['Vocals.wav', 'vocals', 'leadVocal'], ['Rap verse 2.wav', 'vocals', 'leadVocal'],
  ['BGV Stack.wav', 'vocals', 'backingVocal'], ['Harmonies.aif', 'vocals', 'backingVocal'], ['Vox Double.wav', 'vocals', 'backingVocal'],
  ['Acoustic.wav', 'other', 'acousticGuitar'], ['AC Gtr.wav', 'other', 'acousticGuitar'],
  ['Gtr L.wav', 'other', 'electricGuitar'], ['Lead Guitar.wav', 'other', 'electricGuitar'],
  ['Keys.wav', 'other', 'keys'], ['Piano low.wav', 'other', 'keys'], ['Rhodes.wav', 'other', 'keys'],
  ['Synth Lead.wav', 'other', 'synth'], ['Pad.wav', 'other', 'synth'],
  ['Strings.wav', 'other', 'strings'], ['Brass.wav', 'other', 'strings'], ['Harp.wav', 'other', 'strings'],
  ['FX.wav', 'other', 'fx'], ['Riser.wav', 'other', 'fx'],
  ['Track 7.wav', 'other', 'instrument'],
  // A file the member moved to another group is treated as that group, whatever its name says.
  ['Kick.wav', 'other', 'instrument'], ['Gtr L.wav', 'drums', 'drums'], ['Snare.wav', 'vocals', 'leadVocal'],
  // "Lead" on its own says nothing about the instrument: a lead vocal moved out of the vocal group is not a synth.
  ['Lead Vox.wav', 'other', 'instrument'], ['Lead.wav', 'other', 'instrument'],
];
for (const [name, role, kind] of kinds) assert.equal(clean.guessInstrument(name, role).kind, kind, `"${name}" in ${role} is ${kind}`);
assert.equal(clean.guessInstrument('Lead Vox.wav', 'vocals').label, 'lead vocal');

// Instruments that live in the low end are never high-passed as an instrument.
for (const kind of ['kick', 'bass', 'drums', 'fx']) assert.equal(clean.cornerFor(kind), null, `${kind} keeps its low end`);
assert.equal(clean.cornerFor('leadVocal'), 80);
assert.equal(clean.cornerFor('hats'), 300);
assert.equal(clean.cornerFor('nothing-like-this'), null);

// ---- 2. How much of a track sits under a frequency.
const RATE = 48000;
// Tones fade in and out over 50 ms: an abrupt start is a click, and a click has real low end in it.
const tone = (hz, amp, seconds = 2) => Float32Array.from({ length: RATE * seconds }, (_, i) => {
  const edge = Math.min(1, i / (RATE * 0.05), (RATE * seconds - 1 - i) / (RATE * 0.05));
  return amp * Math.sin(2 * Math.PI * hz * i / RATE) * (0.5 - 0.5 * Math.cos(Math.PI * edge));
});
const mix = (...parts) => parts[0].map((_, i) => parts.reduce((sum, part) => sum + part[i], 0));
{
  // A voice-range tone with rumble 20 dB under it: the measure finds the rumble at about -20 dB.
  const track = mix(tone(1000, 0.5), tone(35, 0.05));
  near(clean.energyBelow([track], RATE, 80), -20, 1.5, 'rumble 20 dB under a tone');
  // Stereo reads the same as mono.
  near(clean.energyBelow([track, track], RATE, 80), -20, 1.5, 'the same in stereo');
  // A clean tone has nothing down there.
  assert.ok(clean.energyBelow([tone(1000, 0.5)], RATE, 80) < -60, 'a clean tone has no rumble');
  // A track that IS low end reads close to 0 dB: that is the instrument.
  assert.ok(clean.energyBelow([tone(60, 0.5)], RATE, 80) > -6, 'a low instrument is not rumble');
  // Silence and nonsense are safe.
  assert.equal(clean.energyBelow([new Float32Array(1000)], RATE, 80), -120);
  assert.equal(clean.energyBelow([], RATE, 80), -120);
  assert.equal(clean.energyBelow([track], RATE, 0), -120);
}

// ---- 2b. The two readings a plan needs. Rumble is looked for an octave under the instrument's corner, so the
//          instrument's own notes do not read as rumble; the reading at the corner says whether the low end IS
//          the instrument.
{
  // The thresholds are product decisions, written down. Changing one is a decision, not a refactor.
  assert.deepEqual(clean.LIMITS, { RUMBLE_FRACTION: 0.5, RUMBLE_FLOOR_DB: -45, BODY_DB: -10, MOSTLY_LOW_DB: -3, LOWEST_NOTES_GAP_DB: 20, MAX_MATCH_DB: 1.5 });
  const read = (track, kind) => clean.measureLowEnd([track], RATE, kind);
  const plan = (track, kind) => { const m = read(track, kind); return clean.planTrack({ kind, rumbleDb: m.rumbleDb, bodyDb: m.bodyDb }); };
  const filtered = (track, kind) => plan(track, kind).operations.some((op) => op.type === 'highpass');
  const kept = (track, kind) => plan(track, kind).held[0] || '';

  // The measure is flat right up to the frequency and steep after it: a tone just under reads in full, a tone
  // an octave over is gone.
  near(clean.energyBelow([tone(70, 0.3)], RATE, 80), 0, 0.6, 'a tone just under the frequency');
  assert.ok(clean.energyBelow([tone(160, 0.3)], RATE, 80) < -45, 'a tone an octave over the frequency');

  // A clean snare (the case a gentler measure got wrong: its own tone leaked through and read as rumble).
  const snare = read(tone(210, 0.3), 'snare');
  assert.equal(snare.corner, 90);
  assert.ok(snare.rumbleDb < -80 && snare.bodyDb < -50, `a clean snare has nothing under it (${snare.rumbleDb}, ${snare.bodyDb})`);
  assert.equal(filtered(tone(210, 0.3), 'snare'), false);

  // A voice with rumble 30 dB under it: found, and filtered.
  const rumbly = mix(tone(100, 0.3), tone(300, 0.2), tone(30, 0.012));
  near(read(rumbly, 'leadVocal').rumbleDb, -30, 1.5, 'rumble under a voice');
  assert.equal(filtered(rumbly, 'leadVocal'), true);
  // Heavy rumble under a quiet voice (a tenth of the whole track): the case that matters most. Filtered.
  assert.equal(filtered(mix(tone(220, 0.03), tone(440, 0.015), tone(28, 0.012)), 'leadVocal'), true, 'heavy rumble under a quiet voice');
  // The same voice without rumble, and a low voice singing right down at the corner: left alone.
  assert.equal(filtered(mix(tone(100, 0.3), tone(300, 0.2)), 'leadVocal'), false);
  assert.equal(filtered(mix(tone(85, 0.3), tone(255, 0.2), tone(1000, 0.1)), 'leadVocal'), false);
  // A low voice WITH rumble keeps its low end, rumble included, and says so: filtering at 80 Hz would thin it.
  assert.match(kept(mix(tone(85, 0.3), tone(255, 0.2), tone(1000, 0.1), tone(30, 0.02)), 'leadVocal'), /^Kept its low end: a good part of this track sits just under 80 Hz/);

  // Guitars: standard tuning, drop D, drop C and a seven-string all keep their lowest notes. Real rumble goes.
  for (const [low, what] of [[82, 'low E'], [73, 'drop D'], [65, 'drop C'], [62, 'seven-string B'], [55, 'drop A']]) {
    assert.equal(filtered(mix(tone(low, 0.3), tone(low * 2, 0.2), tone(330, 0.2)), 'electricGuitar'), false, what);
  }
  assert.equal(filtered(mix(tone(82, 0.3), tone(164, 0.2), tone(30, 0.02)), 'electricGuitar'), true, 'rumble under a guitar');

  // A bass part filed as a guitar keeps its low end and says so. So does a sub that is nearly all of the track.
  const bassAsGuitar = plan(tone(50, 0.3), 'electricGuitar');
  assert.deepEqual(bassAsGuitar.operations, []);
  assert.equal(bassAsGuitar.held[0], 'Kept its low end: a good part of this track sits just under 70 Hz, so it was not filtered as a guitar.');
  assert.equal(kept(tone(30, 0.3), 'electricGuitar'), 'Kept its low end: most of this track sits under 35 Hz, so it was not filtered as a guitar.');
  // A piano with notes at the very bottom of the keyboard keeps them.
  assert.equal(filtered(mix(tone(27.5, 0.2), tone(55, 0.2), tone(440, 0.3)), 'keys'), false);
  // Hum under the keys goes.
  assert.equal(filtered(mix(tone(1000, 0.5), tone(18, 0.05)), 'keys'), true);

  // Kick bleed in the hi-hat mic goes; an instrument that lives in the low end is not measured at all.
  assert.equal(filtered(mix(tone(8000, 0.2), tone(60, 0.035)), 'hats'), true);
  assert.equal(read(tone(50, 0.3), 'kick'), null);
  assert.equal(read(tone(50, 0.3), 'bass'), null);
}

// ---- 3. The plan for one track.
{
  // Rumble under a vocal: filtered at the vocal's corner, with the reason in words.
  const vocal = clean.planTrack({ kind: 'leadVocal', rumbleDb: -22.4, bodyDb: -21, baseOperations: [] });
  assert.deepEqual(vocal.operations, [{ type: 'highpass', frequency: 80, q: 0.707, label: 'Remove rumble under 80 Hz' }]);
  assert.deepEqual(vocal.moves, [{ what: 'High-pass at 80 Hz', why: 'rumble well under the lead vocal sat 22.4 dB below the track' }]);
  assert.deepEqual(vocal.held, []);

  // Nothing down there: no filter, and nothing to report, however much sits just under the corner.
  for (const bodyDb of [-40, -12, -2]) {
    const quiet = clean.planTrack({ kind: 'leadVocal', rumbleDb: -70, bodyDb });
    assert.deepEqual([quiet.operations, quiet.moves, quiet.held], [[], [], []]);
  }

  // The edges, one at a time.
  const { BODY_DB, RUMBLE_FLOOR_DB, MOSTLY_LOW_DB, LOWEST_NOTES_GAP_DB } = clean.LIMITS;
  const run = (rumbleDb, bodyDb) => clean.planTrack({ kind: 'snare', rumbleDb, bodyDb });
  const ops = (rumbleDb, bodyDb) => run(rumbleDb, bodyDb).operations.length;
  // How quiet the rumble may be before there is nothing worth filtering.
  assert.equal(ops(RUMBLE_FLOOR_DB, RUMBLE_FLOOR_DB + 2), 1);
  assert.equal(ops(RUMBLE_FLOOR_DB - 0.1, RUMBLE_FLOOR_DB + 2), 0);
  assert.equal(ops(-50, -44), 0, 'rumble 50 dB down is not worth a filter');
  assert.equal(ops(-44, -40), 1);
  // The octave just under the corner on its own: up to a tenth of the track it is filtered with the rumble,
  // over that it is the instrument's own low notes.
  const withOctave = (octaveDb, rumbleDb) => 10 * Math.log10(10 ** (octaveDb / 10) + 10 ** (rumbleDb / 10));
  assert.equal(ops(-20, withOctave(BODY_DB - 0.2, -20)), 1);
  assert.equal(ops(-20, withOctave(BODY_DB + 0.2, -20)), 0);
  assert.match(run(-20, withOctave(BODY_DB + 0.2, -20)).held[0], /^Kept its low end: a good part of this track sits just under 90 Hz, so it was not filtered as a snare\.$/);
  // Heavy rumble is still rumble: with next to nothing in that octave, it goes, however loud it is…
  assert.equal(ops(-9.5, -9.5), 1);
  assert.equal(ops(MOSTLY_LOW_DB, MOSTLY_LOW_DB), 1);
  // …until most of the track is down there. Then it is a low instrument, whatever the file is called.
  assert.equal(ops(MOSTLY_LOW_DB + 0.1, MOSTLY_LOW_DB + 0.1), 0);
  assert.equal(run(MOSTLY_LOW_DB + 0.1, -0.5).held[0], 'Kept its low end: most of this track sits under 45 Hz, so it was not filtered as a snare.');
  // Much more under the corner than an octave below it: the tail of low notes, not rumble. Left alone, no remark.
  assert.equal(ops(-40, -40 + LOWEST_NOTES_GAP_DB), 1);
  assert.equal(ops(-40, -40 + LOWEST_NOTES_GAP_DB + 0.5), 0);
  assert.deepEqual(run(-40, -15).held, []);
  // With only the rumble reading, it stands in for the other one.
  assert.equal(clean.planTrack({ kind: 'snare', rumbleDb: -20 }).operations.length, 1);
  assert.equal(ops(-20, -60), 1);
  assert.match(clean.planTrack({ kind: 'snare', rumbleDb: -1 }).held[0], /^Kept its low end: most of this track/);

  // A kick or a bass is never high-passed as an instrument, whatever is measured.
  assert.deepEqual(clean.planTrack({ kind: 'kick', rumbleDb: -20, bodyDb: -18 }).operations, []);
  assert.deepEqual(clean.planTrack({ kind: 'bass', rumbleDb: -20, bodyDb: -18 }).operations, []);

  // From MixForge's measured rules, only what is not the instrument comes along: the DC filter and de-essing.
  // The tone is not touched: no cut, no boost, no compressor, no level change.
  const base = [
    { type: 'highpass', frequency: 20, q: 0.7, label: 'Remove DC and inaudible rumble' },
    { type: 'eq', filterType: 'peaking', frequency: 320, gain: -2.1, q: 1.1, label: 'Reduce vocal boxiness' },
    { type: 'eq', filterType: 'lowshelf', frequency: 55, gain: -4, q: 0.7, label: 'Control sub-bass headroom' },
    { type: 'eq', filterType: 'peaking', frequency: 3600, gain: 2, q: 0.9, label: 'Restore lyric clarity' },
    { type: 'deess', frequency: 6800, threshold: -30, label: 'Dynamic vocal de-essing' },
    { type: 'compressor', threshold: -22, ratio: 2.2, label: 'Gentle vocal leveling' },
    { type: 'gain', gainDb: 0, label: 'No corrective processing required' },
  ];
  const full = clean.planTrack({ kind: 'leadVocal', rumbleDb: -18, bodyDb: -16, baseOperations: base });
  assert.deepEqual(full.operations.map((op) => `${op.type}:${op.frequency}`), ['highpass:80', 'deess:6800'], 'the track corner replaces the 20 Hz filter');
  assert.ok(full.operations.every((op) => op.type !== 'eq' && op.type !== 'compressor' && op.type !== 'gain'), 'the tone and the dynamics are not touched');
  assert.deepEqual(full.moves.map((move) => move.what), ['High-pass at 80 Hz', 'De-essed']);
  assert.equal(full.moves[1].why, 'the s sounds flare well above the rest of the voice');

  // With no corner filter, the DC filter from the measured rules is kept.
  const kick = clean.planTrack({ kind: 'kick', rumbleDb: null, baseOperations: base });
  assert.deepEqual(kick.operations.map((op) => `${op.type}:${op.frequency}`), ['highpass:20', 'deess:6800']);
  assert.deepEqual(kick.moves[0], { what: 'High-pass at 20 Hz', why: 'the track carries a DC offset' });
  // A bass whose rules ask for a 4 dB cut at its own fundamental gets nothing: that is its register, not a fault.
  assert.deepEqual(clean.planTrack({ kind: 'bass', baseOperations: base.filter((op) => op.type === 'eq') }).operations, []);

  // Nonsense in, nothing out.
  assert.deepEqual(clean.planTrack().operations, []);
  assert.equal(clean.planTrack({ kind: 'no-such-kind', baseOperations: [null, 5, 'x'] }).kind, 'instrument');
}

// ---- 4. A cleaned track goes back to the loudness it had, within a small limit.
assert.equal(clean.matchGainDb(-20, -20.6), 0.6);
assert.equal(clean.matchGainDb(-20, -19.7), -0.3);
assert.equal(clean.matchGainDb(-20, -26), 1.5, 'never more than 1.5 dB');
assert.equal(clean.matchGainDb(-20, -10), -1.5);
assert.equal(clean.matchGainDb(-70, -70), 0, 'a silent track is not moved');
assert.equal(clean.matchGainDb(NaN, -20), 0);
assert.equal(clean.matchGainDb(-20, -Infinity), 0);

// ---- 5. In words.
{
  const vocal = clean.planTrack({ kind: 'leadVocal', rumbleDb: -18, bodyDb: -16, baseOperations: [{ type: 'eq', frequency: 320, gain: -2.1, label: 'Reduce vocal boxiness' }, { type: 'deess' }] });
  assert.equal(clean.describe(vocal), 'Cleaned as lead vocal: High-pass at 80 Hz · De-essed');
  const kick = clean.planTrack({ kind: 'kick' });
  assert.equal(clean.describe(kick), 'Left as it is (kick): nothing to take out.');
  const low = clean.planTrack({ kind: 'electricGuitar', rumbleDb: -25, bodyDb: -2 });
  assert.match(clean.describe(low), /^Kept its low end/);
  const guitar = clean.planTrack({ kind: 'electricGuitar', rumbleDb: -30, bodyDb: -24 });
  assert.equal(clean.describe(guitar), 'Cleaned as guitar: High-pass at 70 Hz');
  assert.equal(clean.summarize([vocal, kick, low, guitar]), '2 of 4 tracks cleaned on their own first (rumble filtered on 2, 1 de-essed). Each kept its level.');
  assert.equal(clean.summarize([guitar]), '1 of 1 track cleaned on its own first (rumble filtered on 1). It kept its level.');
  assert.equal(clean.summarize([kick, guitar]), '1 of 2 tracks cleaned on its own first (rumble filtered on 1). It kept its level.');
  assert.equal(clean.summarize([kick]), 'The track was measured on its own. There was nothing to take out.');
  assert.equal(clean.summarize([kick, low]), 'Each of the 2 tracks was measured on its own. There was nothing to take out.');
  assert.equal(clean.summarize([]), 'No track was cleaned.');
  assert.equal(clean.describe(null), '');
}

console.log('track clean core smoke ok');
