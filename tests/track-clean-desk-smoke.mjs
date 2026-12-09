import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { installFileGuard } from './support/file-guard.mjs';

// Stems from a DAW: each track is cleaned on its own before the groups are mixed.
// Runs the real desk module and the real cleaning rules against a fake page and fake Web Audio. The render
// step is a stand-in that halves a track, so a cleaned track is easy to tell from an untouched one.

// ---- Fake page.
const listeners = new WeakMap();
const all = [];
function fakeElement(tag) {
  const node = {
    tagName: tag.toUpperCase(), children: [], attrs: {}, textContent: '', className: '', value: '', checked: false, disabled: false,
    classList: {
      remove(name) { node.className = node.className.split(' ').filter((c) => c && c !== name).join(' '); },
      add(name) { if (!node.className.split(' ').includes(name)) node.className = `${node.className} ${name}`.trim(); },
    },
    setAttribute(k, v) { node.attrs[k] = String(v); if (k === 'value') node.value = String(v); },
    append(...kids) { node.children.push(...kids); },
    replaceChildren(...kids) { node.children = kids; },
    insertBefore(kid) { node.children.unshift(kid); },
    addEventListener(type, fn) { const map = listeners.get(node) || {}; (map[type] ||= []).push(fn); listeners.set(node, map); },
    scrollIntoView() {}, click() {}, remove() {}, parentNode: null,
  };
  all.push(node);
  return node;
}
const main = fakeElement('main');
const page = { loadPanel: fakeElement('section'), stemFilesBtn: fakeElement('button'), stemFilesInput: fakeElement('input'), dropzone: fakeElement('button') };
page.loadPanel.parentNode = main;
globalThis.document = { createElement: fakeElement, createTextNode: (text) => ({ textContent: text }), querySelector: () => main, body: main };
globalThis.$ = (id) => page[id] || null;
const fire = async (node, type, event = {}) => {
  for (const fn of (listeners.get(node) || {})[type] || []) await fn(event);
  for (let i = 0; i < 80; i++) await new Promise((r) => setTimeout(r, 0));
};
const byId = (id) => all.filter((n) => n.attrs.id === id).pop();
const byLabel = (label) => all.filter((n) => n.attrs['aria-label'] === label).pop();
const isHidden = (node) => /\bhidden\b/.test(node.className);
const text = (id) => byId(id).textContent;

// ---- Fake Web Audio and the globals MixForge's other scripts provide.
const RATE = 2000;
const LEN = 4000;
class FakeBuffer {
  constructor(channels, length, sampleRate) {
    this.numberOfChannels = channels; this.length = length; this.sampleRate = sampleRate;
    this.data = Array.from({ length: channels }, () => new Float32Array(length));
  }
  get duration() { return this.length / this.sampleRate; }
  getChannelData(c) { return this.data[c]; }
  copyToChannel(src, c) { this.data[c].set(src); }
}
// A track: a tone for the instrument, plus (optionally) a low tone under it.
const track = (hz, level, { under = 0, underHz = 20, channels = 2 } = {}) => {
  const b = new FakeBuffer(channels, LEN, RATE);
  b.data.forEach((ch) => {
    for (let i = 0; i < LEN; i++) {
      const edge = Math.min(1, i / 100, (LEN - 1 - i) / 100);
      ch[i] = (level * Math.sin(2 * Math.PI * hz * i / RATE) + under * Math.sin(2 * Math.PI * underHz * i / RATE)) * edge;
    }
  });
  return b;
};
const audio = {
  'Dusk_Lead Vox.wav': track(300, 0.3, { under: 0.03 }),          // rumble 20 dB under the voice
  'Dusk_Kick.wav': track(45, 0.7, { channels: 1 }),               // lives in the low end
  'Dusk_Snare.wav': track(210, 0.15),                             // clean
  'Dusk_Bass DI.wav': track(50, 0.7, { channels: 1 }),            // with the kick, loud enough that the sum must be turned down
  'Dusk_Gtr L.wav': track(40, 0.15),                              // filed as a guitar, but it is all low end
  'Dusk_Keys.wav': track(400, 0.1, { under: 0.01 }),
};
const file = (name) => new File([new TextEncoder().encode(name)], name, { type: 'audio/wav' });
globalThis.decodeAudioDataSafe = async (_ctx, bytes) => audio[new TextDecoder().decode(bytes)];
globalThis.state = { audioCtx: { currentTime: 0, destination: {}, createBuffer: (c, l, r) => new FakeBuffer(c, l, r) }, file: null, stemBuffers: {} };
globalThis.ensureAudioContext = async () => globalThis.state.audioCtx;
installFileGuard(); // the page's real guard: a step stops if another file is loaded while it runs
globalThis.OfflineCtx = null;
globalThis.sleep = async () => {};
globalThis.dbToGain = (db) => Math.pow(10, db / 20);
globalThis.normalizeStemName = (s) => s;
const rmsDb = (buffer) => { const d = buffer.getChannelData(0); let sum = 0; for (let i = 0; i < d.length; i++) sum += d[i] * d[i]; return 10 * Math.log10(sum / d.length + 1e-12); };
globalThis.measureLUFS = rmsDb;
globalThis.measureBuffer = (b) => ({ lufs: rmsDb(b), peakDb: -1.2, lra: 5, crestDb: 10, correlation: 0.9, clipPercent: 0, dcOffset: 0 });
const encodes = [];
globalThis.encodeWav = async (buffer, bits) => { encodes.push({ buffer, bits }); return new Blob([new Uint8Array(44)]); };
globalThis.loadFile = async (f) => { state.file = f; state.original = encodes.at(-1).buffer; state.stemBuffers = {}; state.mixBase = null; };
globalThis.separateRequiredStems = async () => { throw new Error('nothing may be split here'); };
globalThis.MixForgeSongLibrary = { call: async () => { throw new Error('no library'); }, formatBytes: (n) => `${n} B` };
globalThis.fetch = async () => { throw new Error('no network'); };
globalThis.location = { search: '' };
const objectUrls = [];
URL.createObjectURL = (blob) => { objectUrls.push(blob); return `blob:fake/${objectUrls.length}`; };
URL.revokeObjectURL = () => {};
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms) => (ms > 60_000 ? 0 : realSetTimeout(fn, ms));

// MixForge's measured rules for a part of a group: here, a vocal always asks for a boxiness cut, a clarity
// boost, de-essing and a compressor, and a bass asks for a cut at its own fundamental. Only the de-essing may
// reach a single track: the tone and the dynamics belong to the group stage.
globalThis.fallbackStemPlan = (role) => ({
  operations: role === 'vocals'
    ? [
      { type: 'eq', filterType: 'peaking', frequency: 320, gain: -2, q: 1.1, label: 'Reduce vocal boxiness' },
      { type: 'eq', filterType: 'peaking', frequency: 3600, gain: 2, q: 0.9, label: 'Restore lyric clarity' },
      { type: 'deess', frequency: 6800, threshold: -30, label: 'Dynamic vocal de-essing' },
      { type: 'compressor', threshold: -22, ratio: 2.2, label: 'Gentle vocal leveling' },
    ]
    : role === 'bass'
      ? [{ type: 'eq', filterType: 'lowshelf', frequency: 55, gain: -4, q: 0.7, label: 'Control sub-bass headroom' }]
      : [{ type: 'gain', gainDb: 0, label: 'No corrective processing required' }],
});
const renders = [];
let duringRender = null;
globalThis.renderProcessedBuffer = async (buffer, operations) => {
  renders.push({ buffer, operations });
  duringRender?.();
  const out = new FakeBuffer(buffer.numberOfChannels, buffer.length, buffer.sampleRate);
  buffer.data.forEach((ch, c) => { for (let i = 0; i < ch.length; i++) out.data[c][i] = ch[i] * 0.5; });
  return out;
};

for (const script of ['app-stem-rebuild-core.js', 'app-stem-reliability-core.js', 'app-auto-mix-core.js', 'app-track-clean-core.js', 'app-stem-rebuild.js']) {
  new Function(readFileSync(new URL(`../js/${script}`, import.meta.url), 'utf8'))();
}

const calls = [];
globalThis.MixForgeHub = { requireEntitlement: () => ({ ok: true }) };
globalThis.fallbackMixAudit = () => ({ findings: [], stemsToInspect: [] });
globalThis.mfSetPipeline = () => {};
globalThis.buildStemPlans = async () => { calls.push('plans'); };
globalThis.renderStemPlans = () => {};
globalThis.reveal = () => {};
globalThis.rebuildCorrectedMix = async () => { calls.push('mix'); return track(50, 0.3); };
globalThis.prepareMastering = () => { state.masterPlan = { targetLufs: -12, truePeakCeilingDb: -1 }; };
globalThis.renderReleaseMaster = async () => track(50, 0.5);
globalThis.markMasterRendered = () => {};
globalThis.renderMetrics = () => {};
globalThis.renderVerification = () => {};
globalThis.setStatus = () => {};
globalThis.evaluateExportGate = () => ({ allow: true, verified: true, message: '' });
globalThis.mixForgeCriticGate = { receipts: [] };

const names = ['Dusk_Lead Vox.wav', 'Dusk_Kick.wav', 'Dusk_Snare.wav', 'Dusk_Bass DI.wav', 'Dusk_Gtr L.wav', 'Dusk_Keys.wav'];
await fire(page.stemFilesInput, 'change', { target: { files: names.map(file) } });
assert.match(text('rebuildStatusLine'), /^6 stems ready/);

// 1. The option is offered for stems from a DAW, and it is on.
const cleanBox = byId('rebuildCleanTracks');
assert.equal(cleanBox.checked, true);
assert.ok(!isHidden(cleanBox.optionLabel), 'the option is on the desk');
byId('rebuildFixLevels').checked = false; // levels are another test; keep the faders where they are
const rowOf = (label) => byId('rebuildRows').children.find((row) => row.children[0].textContent === label);
const noteOf = (label) => rowOf(label).children.at(-1);
assert.ok(isHidden(noteOf('Dusk_Lead Vox')), 'no note on a track until a mix is made');

// 2. Mix and master: each track is measured on its own, and only what needs it is rendered.
await fire(byId('rebuildMasterBtn'), 'click');
assert.match(text('rebuildStatusLine'), /^Mixed and mastered/);
assert.deepEqual(calls, ['plans', 'mix']);
// The vocal: rumble filtered at its own corner, and de-essed. No cut, no boost and no compressor came along.
// The keys: rumble only. Nothing else was rendered at all: the bass keeps its fundamental.
assert.equal(renders.length, 2);
assert.equal(renders[0].buffer, audio['Dusk_Lead Vox.wav'], 'rendered from the stem as delivered');
assert.deepEqual(renders[0].operations.map((op) => `${op.type}:${op.frequency}`), ['highpass:80', 'deess:6800']);
assert.equal(renders[1].buffer, audio['Dusk_Keys.wav']);
assert.deepEqual(renders[1].operations.map((op) => `${op.type}:${op.frequency}`), ['highpass:40']);

assert.ok(state.libraryRebuild.trimDb < -1, `these stems add up too loud, so the mix is turned down (${state.libraryRebuild.trimDb} dB)`);
const trim = dbToGain(state.libraryRebuild.trimDb);
const at = 1337;
const raw = (name, c = 0) => audio[name].data[Math.min(c, audio[name].numberOfChannels - 1)][at];
// A cleaned track goes into its group at the loudness it had: the stand-in render halved it (6 dB), and the
// match gives back at most 1.5 dB.
const lift = dbToGain(1.5);
const near = (a, b, what) => assert.ok(Math.abs(a - b) < 1e-6, `${what}: ${a} vs ${b}`);
near(state.stemBuffers.vocals.getChannelData(0)[at], raw('Dusk_Lead Vox.wav') * 0.5 * lift * trim, 'the vocal group is the cleaned vocal');
near(state.stemBuffers.other.getChannelData(1)[at], (raw('Dusk_Gtr L.wav', 1) + raw('Dusk_Keys.wav', 1) * 0.5 * lift) * trim, 'guitar untouched, keys cleaned');
// Tracks that needed nothing go in exactly as delivered.
near(state.stemBuffers.drums.getChannelData(0)[at], (raw('Dusk_Kick.wav') + raw('Dusk_Snare.wav')) * trim, 'the drums are untouched');
near(state.stemBuffers.bass.getChannelData(1)[at], raw('Dusk_Bass DI.wav') * trim, 'a mono bass plays in both channels, untouched');

// The loaded mix (Original in the A/B) is still the plain sum of the stems as delivered.
near(state.original.getChannelData(0)[at], names.reduce((sum, name) => sum + raw(name), 0) * trim, 'the loaded mix is the stems as delivered');
// The mix stage starts from the cleaned sum, which is exactly the groups added up, and belongs to this file.
assert.equal(state.mixBase.file, state.file);
const groupSum = ['vocals', 'drums', 'bass', 'other'].reduce((sum, role) => sum + state.stemBuffers[role].getChannelData(0)[at], 0);
near(state.mixBase.buffer.getChannelData(0)[at], groupSum, 'the starting mix is the cleaned groups added up');
assert.ok(Math.abs(state.mixBase.buffer.getChannelData(0)[at] - state.original.getChannelData(0)[at]) > 1e-4, 'and it is not the loaded mix');
assert.equal(state.mixBase.buffer.length, state.original.length);

// 3. Every track says what was done to it, in words, on its row.
assert.equal(noteOf('Dusk_Lead Vox').textContent, 'Cleaned as lead vocal: High-pass at 80 Hz · De-essed');
assert.equal(noteOf('Dusk_Bass DI').textContent, 'Left as it is (bass): nothing to take out.');
assert.ok(!isHidden(noteOf('Dusk_Lead Vox')));
assert.equal(noteOf('Dusk_Keys').textContent, 'Cleaned as keys: High-pass at 40 Hz');
assert.equal(noteOf('Dusk_Kick').textContent, 'Left as it is (kick): nothing to take out.');
assert.equal(noteOf('Dusk_Snare').textContent, 'Left as it is (snare): nothing to take out.');
// A "guitar" that is all low end keeps it, and says why.
assert.equal(noteOf('Dusk_Gtr L').textContent, 'Kept its low end: a good part of this track sits just under 70 Hz, so it was not filtered as a guitar.');
assert.equal(text('rebuildSaveStatus'), '2 of 6 tracks cleaned on their own first (rumble filtered on 2, 1 de-essed). Each kept its level. What was done to each one is on its row above.');

// 4. The receipt lists every track: what it was treated as, each move with its reason, what was left alone.
await fire(byId('rebuildReceiptBtn'), 'click');
const receipt = JSON.parse(await objectUrls.at(-1).text());
assert.match(receipt.trackCleanup.summary, /^2 of 6 tracks cleaned/);
assert.deepEqual(receipt.trackCleanup.tracks.map((t) => `${t.name}>${t.group}>${t.treatedAs}>${t.moves.length}>${t.levelMatchDb}`), [
  'Dusk_Lead Vox>vocals>lead vocal>2>1.5', 'Dusk_Kick>drums>kick>0>0', 'Dusk_Snare>drums>snare>0>0',
  'Dusk_Bass DI>bass>bass>0>0', 'Dusk_Gtr L>other>guitar>0>0', 'Dusk_Keys>other>keys>1>1.5',
]);
assert.match(receipt.trackCleanup.tracks[0].moves[0].why, /^rumble well under the lead vocal sat \d+(\.\d)? dB below the track$/);
assert.equal(receipt.trackCleanup.tracks[0].moves[1].why, 'the s sounds flare well above the rest of the voice');
assert.match(receipt.trackCleanup.tracks[4].leftAlone[0], /^Kept its low end/);

// 5. A muted track is not in the mix, so it is not cleaned either. A file moved to another group is treated
//    as that group, and its old note goes.
const muteKeys = byLabel('Mute Dusk_Keys');
muteKeys.checked = true;
await fire(muteKeys, 'change');
const voxGroup = byLabel('Mix group for Dusk_Lead Vox');
voxGroup.value = 'other';
await fire(voxGroup, 'change');
assert.ok(isHidden(noteOf('Dusk_Lead Vox')), 'a regrouped track loses its old note');
renders.length = 0;
await fire(byId('rebuildMasterBtn'), 'click');
assert.equal(renders.length, 1);
assert.deepEqual(renders[0].operations.map((op) => `${op.type}:${op.frequency}`), ['highpass:40'], 'in "other", with no instrument in its name, it only loses what is under 40 Hz');
assert.equal(noteOf('Dusk_Lead Vox').textContent, 'Cleaned as instrument: High-pass at 40 Hz');
await fire(byId('rebuildReceiptBtn'), 'click');
assert.equal(JSON.parse(await objectUrls.at(-1).text()).trackCleanup.tracks.length, 5, 'the muted track is not listed');
muteKeys.checked = false;
await fire(muteKeys, 'change');
voxGroup.value = 'vocals';
await fire(voxGroup, 'change');

// 6. Switched off: nothing is rendered, the groups are the stems as delivered, and the mix stage starts from
//    the loaded mix.
cleanBox.checked = false;
renders.length = 0;
await fire(byId('rebuildMasterBtn'), 'click');
assert.equal(renders.length, 0);
near(state.stemBuffers.vocals.getChannelData(0)[at], raw('Dusk_Lead Vox.wav') * dbToGain(state.libraryRebuild.trimDb), 'the vocal group is the vocal as delivered');
assert.equal(state.mixBase, null);
assert.ok(isHidden(noteOf('Dusk_Lead Vox')), 'no cleaning, no note');
assert.equal(text('rebuildSaveStatus'), '', 'the line about cleaning from the last run is gone');
await fire(byId('rebuildReceiptBtn'), 'click');
assert.equal(JSON.parse(await objectUrls.at(-1).text()).trackCleanup, null);
cleanBox.checked = true;

// 7. "Load as one mix only" does not clean (nothing is being mixed yet). Forensic Fix on that mix does, before
//    it hands the groups over, and says so while it works.
renders.length = 0;
await fire(byId('rebuildUseBtn'), 'click');
assert.equal(renders.length, 0, 'loading the plain sum renders nothing');
assert.equal(state.mixBase, null);
const progress = [];
encodes.length = 0;
const asked = ['vocals'];
await separateRequiredStems(asked, (message) => progress.push(message));
assert.equal(renders.length, 2);
assert.ok(progress.some((line) => /^Cleaning each track on its own… 1 of 6: Dusk_Lead Vox$/.test(line)), 'progress names the track');
assert.equal(state.mixBase.file, state.file);
near(encodes[0].buffer.getChannelData(0)[at], raw('Dusk_Lead Vox.wav') * 0.5 * lift * dbToGain(state.libraryRebuild.trimDb), 'the group handed over is the cleaned one');
// Asking again does not clean twice.
await separateRequiredStems(['vocals'], () => {});
assert.equal(renders.length, 2);
// Switched off after that: the same mix goes back to starting from the stems as delivered.
cleanBox.checked = false;
encodes.length = 0;
await separateRequiredStems(['vocals'], () => {});
assert.equal(state.mixBase, null, 'switched off: the starting mix made from cleaned tracks is dropped');
near(encodes[0].buffer.getChannelData(0)[at], raw('Dusk_Lead Vox.wav') * dbToGain(state.libraryRebuild.trimDb), 'and the group handed over is the stem as delivered');
assert.ok(isHidden(noteOf('Dusk_Lead Vox')));
cleanBox.checked = true;

// 7b. Another file arriving while the tracks are being cleaned ends the run: nothing is handed over, and the
//     other file is not given a starting mix made from these stems.
await fire(byId('rebuildUseBtn'), 'click');
const stemsMix = state.file;
const intruder = { name: 'another song.wav' };
duringRender = () => { state.file = intruder; state.mixBase = null; };
encodes.length = 0;
await assert.rejects(separateRequiredStems(['vocals'], () => {}), /Another file was loaded while the tracks were being cleaned/);
assert.equal(encodes.length, 0, 'no group is handed over');
assert.equal(state.mixBase, null, 'the other file keeps its own starting mix');
// The same through Mix and master: it stops and says why, and nothing is mixed.
state.file = stemsMix;
duringRender = () => { state.file = intruder; };
calls.length = 0;
const realError = console.error;
console.error = () => {}; // the desk logs the stop; this test reads the line the member sees
await fire(byId('rebuildMasterBtn'), 'click');
console.error = realError;
assert.match(text('rebuildStatusLine'), /^Mix and master stopped: Another file was loaded while the tracks were being cleaned\.$/);
assert.deepEqual(calls, [], 'no mix stage ran');
assert.equal(state.mixBase, null);
duringRender = null;

// 8. The starting mix only counts for the file it was made from.
const mixStart = new Function('state', `${readFileSync(new URL('../js/app-stems.js', import.meta.url), 'utf8').match(/function mfMixStart\(\) \{[\s\S]*?\n\}/)[0]}; return mfMixStart;`);
const base = { tag: 'cleaned' };
const loaded = { tag: 'loaded' };
const mine = { name: 'a.wav' };
assert.equal(mixStart({ original: loaded, file: mine, mixBase: { file: mine, buffer: base } })(), base);
assert.equal(mixStart({ original: loaded, file: { name: 'b.wav' }, mixBase: { file: mine, buffer: base } })(), loaded, 'another file: the loaded mix');
assert.equal(mixStart({ original: loaded, file: mine, mixBase: null })(), loaded);
assert.equal(mixStart({ original: loaded, file: mine })(), loaded);

// 9. Wiring: every mix stage starts from mfMixStart, a new file drops the old starting mix, and the cleaning
//    rules load before the desk.
const src = (name) => readFileSync(new URL(`../js/${name}`, import.meta.url), 'utf8');
assert.match(src('app-stems.js'), /const out = cloneBuffer\(mfMixStart\(\)\);/);
assert.match(src('app-forensics.js'), /const out=cloneBuffer\(mfMixStart\(\)\);/);
assert.equal((src('app-sequential-mixing.js').match(/cloneBuffer\(state\.original\)/g) || []).length, 0, 'the stage engine never starts from the loaded mix directly');
assert.match(src('app-sequential-mixing.js'), /const start = mixStart\(\);\n\s+let working = cloneBuffer\(start\);/);
assert.match(src('app-sequential-mixing.js'), /let working = cloneBuffer\(mixStart\(\)\);/);
assert.match(src('app-init.js'), /state\.mixBase = null;/);
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
assert.ok(html.indexOf('app-track-clean-core.js') > 0 && html.indexOf('app-track-clean-core.js') < html.indexOf('app-stem-rebuild.js?'), 'the cleaning rules load before the desk');
assert.ok(html.indexOf('app-stems.js') < html.indexOf('app-sequential-mixing.js'), 'mfMixStart exists before the stage engine');
assert.match(readFileSync(new URL('../package.json', import.meta.url), 'utf8'), /node tests\/track-clean-desk-smoke\.mjs/);

console.log('track clean desk smoke ok');
