// The one button, with the real steps behind it.
//
// tests/one-click-smoke.mjs drives the button against stand-in steps. That proves the order and the wording,
// not that the steps themselves stop when another file is loaded while they are working. Here the steps
// are the real ones, loaded the way the page loads them:
//
//   app-init.js          the file guard, the file loader, the drop area's own listeners
//   app-audit.js         runMixScan, splitSongIntoStems, the "Start source investigation" button
//   app-stems.js         buildStemPlans, the "Apply selected repairs and rebuild mix" button
//   app-master.js        renderMasterAndVerify, markMasterRendered, the "Render release master" button
//   app-export.js        the export gate
//   app-musician-ux.js   the path rule, Quick Master
//   app-one-click.js     the button
//
// Only the audio engine, the network and the page itself are stand-ins. Every buffer carries the name of
// the file it came from, so "whose results are on the page" can be read straight off the state.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const slice = (source, from, to) => {
  const start = source.indexOf(from);
  const end = to ? source.indexOf(to, start + from.length) : source.length;
  assert.ok(start >= 0 && end > start, `could not cut "${from}" out of its file`);
  return source.slice(start, end);
};
const initSource = read('js/app-init.js');
const stemsSource = read('js/app-stems.js');
const masterSource = read('js/app-master.js');
const exportSource = read('js/app-export.js');
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const PARTS = ['vocals', 'bass', 'drums', 'other'];

function makePage(hooks = {}) {
  const calls = [];
  const status = {};
  const nodes = {};
  const listeners = {};
  const absent = new Set(['whatChanged', 'mfMatchedPreview', 'pathChooser', 'stemConsent', 'quickMasterPathBtn', 'forensicPathBtn', 'skipStemsBtn', 'licenseBar']);
  const $ = (id) => {
    if (absent.has(id)) return null;
    return nodes[id] ||= {
      id, disabled: false, checked: true, value: id === 'targetLufs' ? '-12' : '', textContent: '', className: '', hidden: false,
      addEventListener(type, fn, capture) { ((listeners[id] ||= {})[type] ||= []).push({ fn, capture: capture === true || capture?.capture === true }); },
      click() {}, scrollIntoView() {}, querySelectorAll: () => [], replaceChildren() {},
      classList: { add() {}, remove() {} },
    };
  };
  // An event on one element, the way a browser hands it out there: capture listeners first, and a listener
  // that calls stopImmediatePropagation() ends it.
  const fire = (id, type, event = {}) => {
    const delivered = { prevented: false, stopped: false, ...event };
    delivered.preventDefault = () => { delivered.prevented = true; };
    delivered.stopImmediatePropagation = () => { delivered.stopped = true; };
    const list = listeners[id]?.[type] || [];
    for (const entry of [...list.filter((l) => l.capture), ...list.filter((l) => !l.capture)]) {
      if (delivered.stopped) break;
      entry.fn(delivered);
    }
    return delivered;
  };

  const audio = (name) => ({ tag: `${name} audio`, length: 4410000, numberOfChannels: 2, sampleRate: 44100, duration: 100 });
  const fileA = { name: 'A.wav', size: 1000 };
  const state = {
    audioCtx: null, file: fileA, storagePath: null, original: audio('A.wav'), corrected: null, master: null,
    mixMetrics: null, correctedMetrics: null, finalMetrics: null, audit: null, stemBuffers: {}, stemPlans: {},
    masterPlan: null, masterDirty: true, masterRevision: 0, exportOverride: false, loadToken: 0,
  };
  // Low-mid congestion and a stereo image that cancels in mono: enough for the scan to ask for the parts.
  const metricsOf = (buffer) => ({
    of: buffer?.tag, clipPercent: 0, peakDb: -3, dcOffset: 0, correlation: -0.1, crestDb: 12, lra: 8, lufs: -14, widthDb: -6,
    sibilance: { p95Db: 0, medianDb: 0, flares: 0, frames: 100 },
  });

  const ctx = vm.createContext({
    console: { error() {}, warn() {}, log() {} }, setTimeout,
    state, $, calls,
    clamp: (value, low, high) => Math.min(high, Math.max(low, value)),
    async sleep() { await hooks.duringSleep?.(); await tick(); },
    STEMS: PARTS, normalizeStemName: (stem) => (PARTS.includes(stem) ? stem : null),
    band: (metrics, name, side) => (side ? 0 : ({ 'Low-mids': 10 }[name] ?? 0)),
    setStatus(id, message = '', kind = '') { status[id] = { message, kind }; },
    reveal: (id) => { $(id).hidden = false; calls.push(`reveal:${id}`); },
    hide: (id) => { $(id).hidden = true; },
    formatDuration: (seconds) => `${seconds}s`,
    IS_IOS: false,
    stopPreview() {},
    measureBuffer: metricsOf,
    renderMetrics() {},
    renderVerification: () => calls.push('verification'),
    prepareMastering() { state.master = null; state.masterPlan = { ceilingDb: -1, targetLufs: -12 }; calls.push(`mastering prepared for ${state.file?.name}`); },
    aiFallbackStatusMessage: () => 'measurements only',
    async probeListeningStatus() { await hooks.duringProbe?.(); return { listeningConfigured: true }; },
    async buildListeningClip() { await hooks.duringClip?.(); return { data: 'clip' }; },
    async requestAI(payload, options) {
      calls.push(`ai:${payload.phase}`);
      await hooks.duringAI?.(payload.phase);
      options?.onRetry?.(); // the listening pass reports a retry, as it does after a timeout
      return payload.phase === 'mix' ? { findings: [], stemsToInspect: [] } : null;
    },
    ensureAudioContext: async () => ({}),
    // The file loader's two stand-ins: a file that cannot be read, and one that reads as itself.
    async readFileBytes(file) {
      await tick();
      if (file.broken) throw new Error('The file could not be read.');
      return { from: file.name };
    },
    async fetch(url) {
      calls.push(`download:${url}`);
      await hooks.duringDownload?.(url);
      return { ok: true, status: 200, arrayBuffer: async () => ({ from: `${state.file?.name} ${url}` }) };
    },
    async decodeAudioDataSafe(context, bytes) { await hooks.duringDecode?.(bytes.from); return audio(bytes.from); },
    renderStemPlans: () => calls.push(`plans shown for ${state.file?.name}`),
    async rebuildCorrectedMix() {
      calls.push('mix');
      const parts = Object.keys(state.stemBuffers).length;
      await hooks.duringMix?.();
      return { ...audio('A.wav'), tag: `mix of ${parts} A parts` };
    },
    async renderReleaseMaster() {
      calls.push('render');
      const source = state.corrected;
      await hooks.duringRender?.();
      if (hooks.renderFails) throw new Error('The render ran out of memory.');
      return { ...audio('A.wav'), tag: `master of ${source.tag}` };
    },
  });
  ctx.globalThis = ctx;

  vm.runInContext(slice(initSource, 'function mfFileGuard', 'function setStatus'), ctx);
  vm.runInContext(slice(initSource, 'async function loadFile', null), ctx); // the loader, resetResults, the drop area
  vm.runInContext(read('js/app-audit.js'), ctx);
  // Stands in for the upload and the paid job (tests/split-job-smoke.mjs runs the real one).
  ctx.separateRequiredStems = async (stems, onProgress) => {
    calls.push('SPLIT JOB');
    await hooks.duringSplit?.();
    onProgress?.('Separating stems… IN_PROGRESS (50%)'); // as the real one does after each answer from the service
    if (hooks.splitFails) throw new Error(hooks.splitFails);
    return Object.fromEntries(stems.map((stem) => [stem, `https://parts.example/${stem}.wav`]));
  };
  ctx.renderMetrics = () => {}; // the real ones build page elements
  ctx.renderAudit = (audit) => { state.audit = { ...audit }; calls.push(`scan shown for ${state.file?.name}`); };
  vm.runInContext(slice(stemsSource, 'function fallbackStemPlan', 'function describeOperation'), ctx);
  vm.runInContext(slice(stemsSource, "$('rebuildBtn').addEventListener('click'", null), ctx);
  vm.runInContext(slice(masterSource, 'function markMasterRendered', "if ($('targetLufs'))"), ctx);
  vm.runInContext(slice(masterSource, 'async function renderMasterAndVerify', 'function renderVerification'), ctx);
  vm.runInContext(slice(exportSource, 'function evaluateExportGate', 'function syncExportUi'), ctx);
  // Loaded before there is a document, so its page furniture (path cards, hero copy) is not built; its
  // functions are the real ones.
  vm.runInContext(read('js/app-musician-ux.js'), ctx);
  ctx.document = { readyState: 'complete', querySelector: () => null, querySelectorAll: () => [] };
  ctx.MixForgeHub.requireEntitlement = (feature) => ({ ok: true, feature });
  ctx.forensicState = { references: [] };
  vm.runInContext(read('js/app-one-click.js'), ctx);

  const press = () => fire('autoRunBtn', 'click');
  const settle = async () => {
    for (let i = 0; i < 4; i++) await tick();
    for (let i = 0; $('autoRunBtn').disabled && i < 3000; i++) await tick();
    for (let i = 0; i < 4; i++) await tick();
  };
  const run = async () => { press(); await settle(); };
  const count = (what) => calls.filter((call) => call === what).length;
  const line = () => status.autoRunStatus?.message || '';
  return { ctx, state, calls, status, nodes, $, fire, press, settle, run, count, line, fileA, audio, tick };
}

const fileB = () => ({ name: 'B.wav', size: 2000 });
const STOPPED = 'A different file was loaded, so the run on the previous one was stopped.';

// What must be true of the page after file B was loaded in the middle of a run on file A: B is loaded and
// ready, and nothing worked out from A is on it.
function assertOnlyB(page, where) {
  const { state, status, $, ctx } = page;
  assert.equal(state.file?.name, 'B.wav', `${where}: B is the loaded file`);
  assert.equal(state.original?.tag, 'B.wav audio', `${where}: B's audio is the loaded mix`);
  assert.equal(state.audit, null, `${where}: no scan of A on B`);
  assert.ok(!String(state.mixMetrics?.of || '').startsWith('A'), `${where}: no measurements of A on B`);
  assert.deepEqual(Object.keys(state.stemBuffers), [], `${where}: no parts of A on B`);
  assert.deepEqual(Object.keys(state.stemPlans), [], `${where}: no mix plan of A on B`);
  assert.equal(state.corrected, null, `${where}: no mix of A on B`);
  assert.equal(state.master, null, `${where}: no master of A on B`);
  assert.equal(state.finalMetrics ?? null, null, `${where}: no master measurements of A on B`);
  assert.equal(state.masterDirty, true, `${where}: nothing is marked as rendered`);
  assert.equal(ctx.evaluateExportGate(state).allow, false, `${where}: nothing can be exported`);
  assert.equal(state.oneClickRun ?? null, null, `${where}: the run did not record itself as finished`);
  assert.deepEqual(status.auditStatus, { message: 'Ready to audit.', kind: 'ok' }, `${where}: B says it is ready, and nothing else`);
  // The lines under the steps: nothing left from A's run, neither a result, a failure, nor a step "still going".
  for (const id of ['separationStatus', 'rebuildStatus', 'masterStatus']) {
    assert.deepEqual(status[id], { message: '', kind: '' }, `${where}: the ${id} line is empty on B`);
  }
  assert.ok(!page.calls.some((call) => call === 'mastering prepared for B.wav'), `${where}: no mastering chain was prepared on B`);
  assert.equal(page.line(), STOPPED, `${where}: the button's line says the run was stopped`);
  assert.equal(status.autoRunStatus.kind, 'warn');
  assert.equal($('autoRunBtn').disabled, false, `${where}: the button is back on, for B`);
  for (const id of ['auditBtn', 'separateBtn', 'rebuildBtn', 'renderMasterBtn', 'dropzone', 'autoRunSplit']) {
    assert.equal($(id).disabled, false, `${where}: ${id} is unlocked`);
  }
  for (const id of ['stemPanel', 'verifyPanel']) assert.notEqual($(id).hidden, false, `${where}: ${id} is not showing`);
}

// ---------------------------------------------------------------------------------------------------
// 1. With nothing in the way the real steps finish. Without this, the cases below would pass on a page
//    that never got anywhere.
// ---------------------------------------------------------------------------------------------------
{
  const page = makePage();
  await page.run();
  const { state, calls, $ } = page;
  assert.deepEqual(calls.filter((call) => /^(ai:|SPLIT|mix|render)/.test(call)), ['ai:mix', 'SPLIT JOB', 'ai:stems', 'mix', 'render']);
  assert.equal(page.count('SPLIT JOB'), 1);
  assert.deepEqual(Object.keys(state.stemBuffers).sort(), [...PARTS].sort(), 'all four parts');
  assert.deepEqual(Object.keys(state.stemPlans).sort(), [...PARTS].sort(), 'a plan for each part');
  assert.equal(state.master.tag, 'master of mix of 4 A parts');
  assert.equal(state.finalMetrics.of, 'master of mix of 4 A parts');
  assert.equal(state.masterDirty, false);
  assert.equal(page.ctx.evaluateExportGate(state).reason === 'no-master', false);
  assert.equal($('exportBtn').disabled, false);
  assert.equal($('stemPanel').hidden, false);
  assert.match(page.line(), /^Split into its four parts, mixed and mastered\./);
  assert.equal(state.oneClickRun.route, 'split-mix-master');

  // A second press does not split the same song again: the parts are still here.
  await page.run();
  assert.equal(page.count('SPLIT JOB'), 1, 'the song is split once');
  assert.equal(state.oneClickRun.route, 'remix-master');
}
// ...and as one mix when the box is unticked.
{
  const page = makePage();
  page.$('autoRunSplit').checked = false;
  await page.run();
  assert.equal(page.count('SPLIT JOB'), 0);
  assert.equal(page.state.master.tag, 'master of A.wav audio');
  assert.equal(page.state.masterDirty, false);
  assert.match(page.line(), /^Mastered as one mix\./);
}

// ---------------------------------------------------------------------------------------------------
// 2. Another file is loaded while a step is working. Each step is entered, B arrives through the real
//    loader, and nothing from A may land on B.
// ---------------------------------------------------------------------------------------------------
//    `load` loads B the first time it is called, and says whether it did.
const swapPoints = [
  ['the first moment of the scan', (load) => ({ duringSleep: load }), []],
  ['the check for the listening service', (load) => ({ duringProbe: load }), []],
  ['the cutting of the listening excerpt', (load) => ({ duringClip: load }), []],
  ['the listening pass of the scan', (load) => ({ duringAI: (phase) => (phase === 'mix' ? load() : null) }), ['ai:mix']],
  ['a listening pass that then fails', (load) => ({ duringAI: async (phase) => { if (phase === 'mix' && await load()) throw new Error('The listening pass timed out.'); } }), ['ai:mix']],
  ['the split job', (load) => ({ duringSplit: load }), ['ai:mix', 'SPLIT JOB']],
  ['the download of the parts', (load) => ({ duringDownload: load }), ['ai:mix', 'SPLIT JOB']],
  ['the decoding of the last part', (load) => ({ duringDecode: (from) => (/other\.wav$/.test(from) ? load() : null) }), ['ai:mix', 'SPLIT JOB']],
  ['the planning of the mix', (load) => ({ duringAI: (phase) => (phase === 'stems' ? load() : null) }), ['ai:mix', 'SPLIT JOB', 'ai:stems']],
  ['a mix plan that then fails', (load) => ({ duringAI: async (phase) => { if (phase === 'stems' && await load()) throw new Error('The planner timed out.'); } }), ['ai:mix', 'SPLIT JOB', 'ai:stems']],
  ['the mix', (load) => ({ duringMix: load }), ['ai:mix', 'SPLIT JOB', 'ai:stems', 'mix']],
  ['the master render', (load) => ({ duringRender: load }), ['ai:mix', 'SPLIT JOB', 'ai:stems', 'mix', 'render']],
];
for (const [where, hooksFor, reached] of swapPoints) {
  let page = null;
  let loaded = false;
  const load = async () => {
    if (loaded) return false;
    loaded = true;
    await page.ctx.loadFile(fileB());
    return true;
  };
  page = makePage(hooksFor(load));
  await page.run();
  assert.ok(loaded, `${where}: the step was reached`);
  assert.deepEqual(page.calls.filter((call) => /^(ai:|SPLIT|mix|render)/.test(call)), reached, `${where}: the run went no further`);
  assert.ok(!page.calls.some((call) => /shown for B/.test(call)), `${where}: nothing of A was drawn on B`);
  assertOnlyB(page, `B loaded during ${where}`);

  // B is a file like any other: the button now runs on it, from the start.
  page.calls.length = 0;
  await page.run();
  assert.equal(page.calls[0], 'ai:mix', `${where}: the next press scans B`);
  assert.equal(page.state.file.name, 'B.wav');
  assert.ok(page.state.master, `${where}: B is mastered by its own run`);
}
// The same on the one-mix route (the box unticked), where Quick Master does the render.
{
  let page = null;
  let loaded = false;
  page = makePage({ duringRender: async () => { if (!loaded) { loaded = true; await page.ctx.loadFile(fileB()); } } });
  page.$('autoRunSplit').checked = false;
  await page.run();
  assert.ok(loaded);
  assert.equal(page.count('SPLIT JOB'), 0);
  assertOnlyB(page, 'B loaded during the Quick Master render');
}

// ---------------------------------------------------------------------------------------------------
// 3. The file chosen in the middle of a run does not open. Nothing is loaded any more; the run stops,
//    says which of the two things happened, and leaves no button on for a file that is not there.
// ---------------------------------------------------------------------------------------------------
for (const [where, hooksFor] of [
  ['the split job', (load) => ({ duringSplit: load })],
  ['the master render', (load) => ({ duringRender: load })],
]) {
  let page = null;
  let tried = false;
  const load = async () => {
    if (tried) return;
    tried = true;
    await page.ctx.loadFile({ name: 'notes.txt', size: 12, broken: true });
  };
  page = makePage(hooksFor(load));
  page.press();
  for (let i = 0; i < 400; i++) await tick();
  const { state, status, $ } = page;
  assert.ok(tried);
  assert.equal(state.file, null, `${where}: nothing is loaded`);
  assert.equal(state.original, null);
  assert.equal(state.master ?? null, null, `${where}: no master`);
  assert.equal(page.ctx.evaluateExportGate(state).allow, false);
  assert.equal(page.line(), 'The run was stopped: another file was chosen while it was going, and that file did not open.');
  assert.equal(status.autoRunStatus.kind, 'warn');
  assert.match(status.auditStatus.message, /^Could not open this audio file: The file could not be read\.$/);
  assert.equal($('auditBtn').disabled, true, `${where}: nothing to scan`);
  assert.equal($('autoRunBtn').disabled, true, `${where}: nothing to run on`);
  assert.equal($('separateBtn').disabled, false, 'the other buttons are unlocked');
  assert.ok(status.separationStatus?.kind !== 'error' && status.masterStatus?.kind !== 'error', `${where}: no failure reported for a song that is gone`);
}

// ---------------------------------------------------------------------------------------------------
// 4. A file dropped on the drop area during a run. The drop area's own listener (app-init.js) loads
//    whatever is dropped; during a run the button's listener gets there first and turns it away.
// ---------------------------------------------------------------------------------------------------
{
  let page = null;
  let dropped = null;
  page = makePage({ duringSplit: async () => { dropped = page.fire('dropzone', 'drop', { dataTransfer: { files: [fileB()] } }); await tick(); } });
  await page.run();
  assert.ok(dropped.prevented && dropped.stopped, 'the drop went no further than the button');
  assert.equal(page.state.file.name, 'A.wav', 'B was not loaded');
  assert.equal(page.state.master.tag, 'master of mix of 4 A parts', 'the run finished on A');
  assert.match(page.line(), /^Split into its four parts, mixed and mastered\..* What you dropped during this run was not loaded; drop it again once the run is done\.$/);
  assert.equal(page.state.oneClickRun.route, 'split-mix-master');

  // Once the run is over the same drop loads the file.
  const after = page.fire('dropzone', 'drop', { dataTransfer: { files: [fileB()] } });
  assert.equal(after.stopped, false);
  await page.settle();
  assert.equal(page.state.file.name, 'B.wav');
  assert.equal(page.line(), '', 'a new file clears the last run\'s line');
  assert.equal(page.state.master, null);
  assert.equal(page.state.oneClickRun, null, 'the record of A\'s run does not stay on B');
  // B starts as the first file did: none of A's measurements, none of A's step lines.
  for (const key of ['mixMetrics', 'correctedMetrics', 'finalMetrics', 'audit', 'corrected']) assert.equal(page.state[key], null, `no ${key} of A on B`);
  for (const id of ['separationStatus', 'rebuildStatus', 'masterStatus']) assert.deepEqual(page.status[id], { message: '', kind: '' }, `the ${id} line of A's run is gone`);
  assert.equal(page.ctx.evaluateExportGate(page.state).allow, false);
}

// ---------------------------------------------------------------------------------------------------
// 5. A split started by hand is still going when the button is pressed. One song, one split job.
// ---------------------------------------------------------------------------------------------------
{
  let release = null;
  const held = new Promise((resolve) => { release = resolve; });
  let jobs = 0;
  const page = makePage({ duringSplit: async () => { jobs += 1; if (jobs === 1) await held; } });
  const { state, $ } = page;
  // By hand: scan, take the Forensic path, press "Start source investigation".
  await page.ctx.runMixScan();
  page.ctx.mfArmForensicPath();
  page.fire('separateBtn', 'click');
  for (let i = 0; i < 6; i++) await tick();
  assert.equal(page.count('SPLIT JOB'), 1);
  assert.equal(state.splitInFlight, true);
  assert.equal($('separateBtn').disabled, true);

  page.press();
  for (let i = 0; i < 60; i++) await tick();
  assert.equal(page.count('SPLIT JOB'), 1, 'the button did not start a second split');
  assert.equal(page.count('ai:mix'), 1, 'nor a second scan');
  assert.equal(page.line(), 'A step you started by hand is still running. Press this again when it has finished.');
  assert.equal(page.status.autoRunStatus.kind, 'warn');
  assert.equal($('separateBtn').disabled, true, 'the by-hand step still owns its button');

  // The by-hand split finishes as if nothing had been pressed.
  release();
  for (let i = 0; i < 60; i++) await tick();
  assert.equal(state.splitInFlight, false);
  assert.equal($('separateBtn').disabled, false);
  assert.deepEqual(Object.keys(state.stemBuffers).sort(), [...PARTS].sort());
  assert.match(page.status.separationStatus.message, /^Required stems are isolated and measured\./);

  // Now the button runs, and uses the parts that split made.
  await page.run();
  assert.equal(page.count('SPLIT JOB'), 1, 'still one split for this song');
  assert.equal(state.oneClickRun.route, 'remix-master');
  assert.equal(state.master.tag, 'master of mix of 4 A parts');
}
// The other way round: the split step itself refuses to run twice at once, whoever asks.
{
  let release = null;
  const held = new Promise((resolve) => { release = resolve; });
  const page = makePage({ duringSplit: () => held });
  await page.ctx.runMixScan();
  const first = page.ctx.splitSongIntoStems(() => {});
  await tick();
  await assert.rejects(page.ctx.splitSongIntoStems(() => {}), /^Error: A split is already running\. Wait for it to finish\.$/);
  assert.equal(page.count('SPLIT JOB'), 1);
  release();
  await first;
}

// ---------------------------------------------------------------------------------------------------
// 6. A by-hand step with another file loaded under it: the step's own button, without the one button.
// ---------------------------------------------------------------------------------------------------
{
  let page = null;
  let loaded = false;
  page = makePage({ duringSplit: async () => { if (!loaded) { loaded = true; await page.ctx.loadFile(fileB()); } } });
  await page.ctx.runMixScan();
  page.ctx.mfArmForensicPath();
  page.fire('separateBtn', 'click');
  for (let i = 0; i < 80; i++) await tick();
  const { state, status, $ } = page;
  assert.equal(state.file.name, 'B.wav');
  assert.deepEqual(Object.keys(state.stemBuffers), [], 'no parts of A on B');
  assert.deepEqual(Object.keys(state.stemPlans), []);
  assert.equal(page.count('ai:stems'), 0, 'the parts of A were not planned on B');
  assert.deepEqual(status.separationStatus, { message: '', kind: '' }, 'nothing about A\'s split on B: no failure, and no "Separating stems…" either');
  assert.equal($('separateBtn').disabled, false);
  assert.equal(state.splitInFlight, false);
  assert.notEqual($('stemPanel').hidden, false);
}
{
  // The scan button on its own.
  let page = null;
  let loaded = false;
  page = makePage({ duringAI: async () => { if (!loaded) { loaded = true; await page.ctx.loadFile(fileB()); } } });
  const audit = await page.ctx.runMixScan();
  assert.equal(audit, null, 'the scan of A returns nothing');
  assert.equal(page.state.audit, null);
  assert.ok(!String(page.state.mixMetrics?.of || '').startsWith('A'));
  assert.deepEqual(page.status.auditStatus, { message: 'Ready to audit.', kind: 'ok' });
  assert.equal(page.$('auditBtn').disabled, false);
}
{
  // ...and when the file chosen during the scan does not open: the scan button stays off, nothing to scan.
  let page = null;
  let tried = false;
  page = makePage({ duringAI: async () => { if (!tried) { tried = true; await page.ctx.loadFile({ name: 'notes.txt', size: 12, broken: true }); } } });
  assert.equal(await page.ctx.runMixScan(), null);
  assert.equal(page.state.original, null);
  assert.equal(page.$('auditBtn').disabled, true);
  assert.match(page.status.auditStatus.message, /^Could not open this audio file/);
}
{
  // "Apply selected repairs and rebuild mix", pressed by hand, with B loaded while the mix is being built.
  let page = null;
  let loaded = false;
  page = makePage({ duringMix: async () => { if (!loaded && page.byHand) { loaded = true; await page.ctx.loadFile(fileB()); } } });
  await page.ctx.runMixScan();
  await page.ctx.splitSongIntoStems(() => {});
  await page.ctx.buildStemPlans();
  page.byHand = true;
  page.calls.length = 0;
  page.fire('rebuildBtn', 'click');
  for (let i = 0; i < 40; i++) await tick();
  const { state, status, $ } = page;
  assert.ok(loaded);
  assert.equal(state.file.name, 'B.wav');
  assert.equal(state.corrected, null, 'the mix of A is not put on B');
  assert.equal(state.correctedMetrics, null);
  assert.ok(!page.calls.includes('mastering prepared for B.wav'), 'and no mastering chain is prepared from it');
  assert.deepEqual(status.rebuildStatus, { message: '', kind: '' }, 'nothing is said about it on B');
  assert.equal($('rebuildBtn').disabled, false);
}
{
  // "Render release master", pressed by hand, with B loaded while it renders.
  let page = null;
  let loaded = false;
  page = makePage({ duringRender: async () => { if (!loaded) { loaded = true; await page.ctx.loadFile(fileB()); } } });
  page.state.corrected = page.state.original;
  page.ctx.prepareMastering();
  page.fire('renderMasterBtn', 'click');
  for (let i = 0; i < 40; i++) await tick();
  const { state, status, $ } = page;
  assert.ok(loaded);
  assert.equal(state.file.name, 'B.wav');
  assert.equal(state.master, null, 'the master of A is not put on B');
  assert.equal(state.finalMetrics, null);
  assert.equal(state.masterDirty, true);
  assert.equal(page.ctx.evaluateExportGate(state).allow, false);
  assert.deepEqual(status.masterStatus, { message: '', kind: '' }, 'nothing is said about it on B');
  assert.equal($('renderMasterBtn').disabled, false);
  assert.notEqual($('verifyPanel').hidden, false);

  // The same button on B then renders B's own master.
  page.state.corrected = page.state.original;
  page.ctx.prepareMastering();
  page.fire('renderMasterBtn', 'click');
  for (let i = 0; i < 40; i++) await tick();
  assert.equal(page.state.master.tag, 'master of B.wav audio');
  assert.deepEqual(page.status.masterStatus, { message: 'Release master rendered and measured again after limiting.', kind: 'ok' });
}

// ---------------------------------------------------------------------------------------------------
// 7. A render that fails on the mix route says so on the Release master step, and the run says where it
//    stopped. Nothing is marked as rendered.
// ---------------------------------------------------------------------------------------------------
{
  const page = makePage({ renderFails: true });
  await page.run();
  assert.deepEqual(page.status.masterStatus, { message: 'Master render failed: The render ran out of memory.', kind: 'error' });
  assert.match(page.line(), /^Stopped: The render ran out of memory\. Nothing was changed in your file\./);
  assert.equal(page.status.autoRunStatus.kind, 'error');
  assert.equal(page.state.master, null);
  assert.equal(page.ctx.evaluateExportGate(page.state).allow, false);
  assert.equal(page.$('renderMasterBtn').disabled, false);
}

console.log('one-click real steps smoke ok');
