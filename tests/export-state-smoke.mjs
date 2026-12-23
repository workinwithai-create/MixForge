import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const statuses = [];
const redirects = [];
const downloads = [];

const exportButton = {
  disabled: false,
  textContent: 'Download release WAV',
  addEventListener(type, handler) {
    if (type === 'click') this.handler = handler;
  },
};
const saveButton = { ...exportButton, hidden: true, dataset: {} };
const bitDepth = {
  value: '24',
  addEventListener(type, handler) {
    if (type === 'change') this.handler = handler;
  },
};
const override = {
  checked: false,
  addEventListener(type, handler) {
    if (type === 'change') this.handler = handler;
  },
};

function entitledHub() {
  return {
    requireEntitlement(feature) {
      return { ok: true, feature, reason: 'ok', product: 'mix' };
    },
  };
}

function unpaidHub() {
  return {
    requireEntitlement(feature) {
      return {
        ok: false,
        feature,
        reason: 'login',
        redirectUrl: 'https://workinwithai.com/login?next=https://mixforge.workinwithai.com/',
      };
    },
  };
}

const cleanMaster = {
  numberOfChannels: 1,
  length: 8,
  sampleRate: 48000,
  getChannelData: () => new Float32Array(8),
};

const context = vm.createContext({
  console,
  Math,
  Array,
  Blob,
  DataView,
  ArrayBuffer,
  Float32Array,
  clamp: (value, min, max) => Math.max(min, Math.min(max, value)),
  sleep: async () => {},
  setStatus: (_id, message, kind) => statuses.push({ message, kind }),
  state: {
    master: { numberOfChannels: 1, length: 1, sampleRate: 48000, getChannelData: () => new Float32Array([0]) },
    masterDirty: true,
    finalMetrics: { clipPercent: 0, peakDb: -1.2, correlation: 0.6 },
    masterPlan: { truePeakCeilingDb: -1, ceilingDb: -1.2 },
    exportOverride: false,
    file: { name: 'demo-mix.wav' },
  },
  $: (id) => {
    if (id === 'exportBtn') return exportButton;
    if (id === 'exportOverride') return override;
    if (id === 'exportSafety') return { classList: { add() {}, remove() {} } };
    if (id === 'exportSafetyMsg') return { textContent: '' };
    if (id === 'bitDepth') return bitDepth;
    if (id === 'exportSaveBtn') return saveButton;
    return { value: '24', textContent: '', className: '' };
  },
  URL: {
    createObjectURL: (blob) => {
      downloads.push(blob);
      return 'blob:test';
    },
    revokeObjectURL: () => {},
  },
  document: {
    createElement: () => ({ click() { downloads.push('clicked'); }, remove() {} }),
    body: { append() {} },
  },
  setTimeout: fn => fn(), // URL cleanup need not hold the smoke test open for a minute.
  resetResults() {},
  MixForgeHub: entitledHub(),
  location: {
    hostname: 'mixforge.workinwithai.com',
    origin: 'https://mixforge.workinwithai.com',
    href: 'https://mixforge.workinwithai.com/',
    set href(value) { redirects.push(value); },
    get href() { return redirects.at(-1) || 'https://mixforge.workinwithai.com/'; },
  },
});
context.globalThis = context;

vm.runInContext(fs.readFileSync(new URL('../js/app-export.js', import.meta.url), 'utf8'), context);

await exportButton.handler();
assert.equal(statuses.at(-1).kind, 'error');
assert.match(statuses.at(-1).message, /out of date/i);
assert.equal(downloads.length, 0);

context.state.masterDirty = false;
context.state.finalMetrics = { clipPercent: 0.2, peakDb: 0, correlation: 0.5 };
const clipGate = context.evaluateExportGate(context.state);
assert.equal(clipGate.allow, false);
assert.equal(clipGate.reason, 'safety');
assert.equal(clipGate.clipFail, true);

await exportButton.handler();
assert.equal(statuses.at(-1).kind, 'error');
assert.match(statuses.at(-1).message, /blocked|clip/i);
assert.equal(downloads.length, 0);

context.state.exportOverride = true;
const overridden = context.evaluateExportGate(context.state);
assert.equal(overridden.allow, true);
assert.equal(overridden.verified, false);

context.state.exportOverride = false;
context.state.finalMetrics = { clipPercent: 0, peakDb: -1.4, correlation: 0.6 };
context.state.masterConstraint = { truePeakDb: 0.2 };
const tpGate = context.evaluateExportGate(context.state);
assert.equal(tpGate.allow, false);
assert.equal(tpGate.tpFail, true);

const clean = context.evaluateExportGate({
  master: context.state.master,
  masterDirty: false,
  finalMetrics: { clipPercent: 0, peakDb: -1.4, correlation: 0.55 },
  masterPlan: { truePeakCeilingDb: -1 },
  masterConstraint: { truePeakDb: -1.05 },
  exportOverride: false,
});
assert.equal(clean.allow, true);
assert.equal(clean.verified, true);

context.state.master = cleanMaster;
context.state.masterDirty = false;
context.state.finalMetrics = { clipPercent: 0, peakDb: -1.4, correlation: 0.55 };
context.state.masterPlan = { truePeakCeilingDb: -1 };
context.state.masterConstraint = { truePeakDb: -1.05 };
context.state.exportOverride = false;

context.MixForgeHub = unpaidHub();
await exportButton.handler();
// Not an error: the master is ready, and this is where the license is offered.
assert.equal(statuses.at(-1).kind, 'warn');
assert.match(statuses.at(-1).message, /license/i);
assert.match(statuses.at(-1).message, /your song will be here when you come back/);
assert.notEqual(statuses.at(-1).reason, 'ungated-preview');
assert.match(redirects.at(-1) || '', /workinwithai\.com/);
assert.equal(downloads.length, 0);

// With the real Hub client the Download button goes to checkout through startCheckout (which puts the song
// aside first), and still downloads nothing.
const checkouts = [];
context.MixForgeHub = { ...unpaidHub(), startCheckout: (key) => { checkouts.push(key); return Promise.resolve({ ok: true }); } };
const redirectsBefore = redirects.length;
await exportButton.handler();
assert.deepEqual(checkouts, ['mix-monthly']);
assert.equal(redirects.length, redirectsBefore, 'checkout does the leaving; the button does not redirect on its own as well');
assert.equal(downloads.length, 0);

context.MixForgeHub = entitledHub();
await exportButton.handler();
assert.match(statuses.at(-1).message, /exported/i);
assert.ok(downloads.length >= 1);

context.MixForgeHub = undefined;
delete context.MixForgeHub;
await exportButton.handler();
assert.equal(statuses.at(-1).kind, 'error');
assert.match(statuses.at(-1).message, /license/i);

// iPhone encoding and the actual download run on two different taps.
context.MixForgeHub = entitledHub();
context.navigator = { userAgent: 'iPhone' };
context.window = {};
context.state.masterRevision = 1;
const stage = async () => {
  await exportButton.handler();
  assert.equal(saveButton.hidden, false);
  assert.ok(context.MixForgePendingExport?.blob);
};
const assertCleared = () => {
  assert.equal(saveButton.hidden, true);
  assert.equal(saveButton.dataset.filename, undefined);
  assert.equal(context.MixForgePendingExport, null);
};
await stage();
assert.equal(saveButton.dataset.filename, 'demo-mix-mixforge-release-24bit.wav');
const readyBlob = context.MixForgePendingExport.blob;
await saveButton.handler();
assert.equal(downloads.at(-2), readyBlob);
const count = downloads.length;

// Fader change, rerender (even with the same length), and a new song.
context.state.masterDirty = true;
context.syncExportUi();
assertCleared();
context.state.masterDirty = false;
await stage();
context.state.masterRevision++;
context.syncExportUi();
assertCleared();
await stage();
context.state.master = { ...cleanMaster };
await saveButton.handler(); // even without a UI refresh, a stale tap is refused
assertCleared();
await stage();
context.state.file = { name: 'next.wav' };
context.resetResults();
assertCleared();
await stage();
bitDepth.value = '16';
bitDepth.handler();
assertCleared();

// Licensing and the safety override are both rechecked on the second tap.
await stage();
context.MixForgeHub = unpaidHub();
await saveButton.handler();
assertCleared();
assert.match(statuses.at(-1).message, /license/i);
context.MixForgeHub = entitledHub();
context.state.masterConstraint.truePeakDb = 0;
override.handler({ target: { checked: true } });
await stage();
assert.equal(context.MixForgePendingExport.verified, false);
override.handler({ target: { checked: false } });
assertCleared();
context.state.masterConstraint.truePeakDb = -1.05;

// A late result must never replace a newer staged release or trigger a download.
const originalEncoder = context.encodeWav;
let finish;
context.encodeWav = () => new Promise(resolve => { finish = resolve; });
const late = exportButton.handler();
context.state.file = { name: 'final.wav' };
context.resetResults();
context.encodeWav = originalEncoder;
await stage();
assert.equal(saveButton.dataset.filename, 'final-mixforge-release-16bit.wav');
const pending = context.MixForgePendingExport;
finish(readyBlob);
await late;
assert.equal(context.MixForgePendingExport, pending);
assert.equal(downloads.length, count);

// Cancelling a share must not cause a download. A stale rejected share must
// not start a fallback download or overwrite the new file's status either.
context.File = File;
context.navigator.canShare = () => true;
context.navigator.share = async () => { throw Object.assign(new Error('Cancel'), { name: 'AbortError' }); };
await saveButton.handler();
assert.match(statuses.at(-1).message, /Save cancelled/);
assert.equal(context.MixForgePendingExport, pending);
let rejectShare;
context.navigator.share = () => new Promise((_, reject) => { rejectShare = reject; });
const sharing = saveButton.handler();
context.resetResults();
await stage();
const nextStatus = statuses.at(-1);
rejectShare(new Error('Share no longer available'));
await sharing;
assert.equal(statuses.at(-1), nextStatus);
assert.equal(downloads.length, count);

console.log('MixForge export-state smoke tests passed');
