import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// "Mix and master it for me": one file in, release master out.
// Part 1 checks the decisions on their own. Part 2 runs the real module, with the real path rule from
// app-musician-ux.js, against a stand-in page whose audio steps only record that they were called.

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const oneClick = read('../js/app-one-click.js');
const ux = read('../js/app-musician-ux.js');

// ---------------------------------------------------------------------------------------------------
// Part 1: the decisions, with no page.
{
  const ctx = vm.createContext({ console });
  vm.runInContext(oneClick, ctx);
  const { mfPlanAutoRun: plan, mfMixSummary: summary, mfAutoRunOutcome: outcome, mfPartList: list } = ctx;
  const quick = { path: 'quick' };
  const forensic = { path: 'forensic' };

  // No license: the free scan only.
  assert.equal(plan({ recommendation: forensic, canMaster: false, canSplit: false }).route, 'scan-only');
  // Nothing needs the parts: master as one mix, and nothing is left unfixed.
  assert.deepEqual({ ...plan({ recommendation: quick, canMaster: true, canSplit: true }) }.steps.join(), 'scan,master');
  assert.equal(plan({ recommendation: quick, canMaster: true, canSplit: true }).unfixed, null);
  // The song needs its parts and may have them: split, mix, master.
  assert.equal(plan({ recommendation: forensic, canMaster: true, canSplit: true, allowSplit: true }).route, 'split-mix-master');
  // The song needs its parts but the box is unticked: master only, and the plan remembers why.
  assert.equal(plan({ recommendation: forensic, canMaster: true, canSplit: true, allowSplit: false }).route, 'master');
  assert.equal(plan({ recommendation: forensic, canMaster: true, canSplit: true, allowSplit: false }).unfixed, 'split-off');
  assert.equal(plan({ recommendation: forensic, canMaster: true, canSplit: false, allowSplit: true }).unfixed, 'no-stem-license');
  // A split is never started when the scan does not ask for one, whatever the box says.
  assert.equal(plan({ recommendation: quick, canMaster: true, canSplit: true, allowSplit: true }).route, 'master');
  // Stems already on the desk are mixed without a split, even when the scan alone would not ask for parts
  // and even with the box unticked (nothing is split, so there is nothing to switch off).
  assert.equal(plan({ recommendation: quick, canMaster: true, canSplit: true, allowSplit: false, stemsOnHand: true }).route, 'mix-master');
  assert.ok(!plan({ recommendation: quick, canMaster: true, canSplit: true, stemsOnHand: true }).steps.includes('split'));
  // A song already split in this page is mixed again from those parts: no second split. The box still decides
  // whether the parts are used at all, and a mix the scan calls clean is still mastered as one mix.
  const again = plan({ recommendation: forensic, canMaster: true, canSplit: true, allowSplit: true, partsOnHand: true });
  assert.equal(again.route, 'remix-master');
  assert.ok(!again.steps.includes('split'));
  assert.equal(plan({ recommendation: forensic, canMaster: true, canSplit: true, allowSplit: false, partsOnHand: true }).unfixed, 'split-off');
  assert.equal(plan({ recommendation: quick, canMaster: true, canSplit: true, partsOnHand: true }).route, 'master');
  assert.equal(plan({ recommendation: forensic, canMaster: true, canSplit: false, partsOnHand: true }).unfixed, 'no-stem-license');
  // Defaults are the cautious ones.
  assert.equal(plan().route, 'scan-only');

  assert.equal(list(['vocals', 'bass', 'other']), 'vocals, bass and guitars / keys');
  assert.equal(list(['drums']), 'drums');
  assert.equal(list([]), '');

  assert.equal(summary([]), 'no part needed a correction');
  assert.equal(summary([{ applied: {} }, { applied: null }, { applied: {} }]), '2 of 3 planned corrections kept');
  assert.equal(summary([{ applied: null }]), 'none of the 1 planned correction improved the mix, so none was kept');
  assert.equal(
    summary([{ applied: {} }, { kind: 'ride', applied: { factor: 1 }, proposed: { rides: [{}, {}, {}] } }]),
    '1 of 1 planned correction kept, the vocal level ridden in 3 places',
  );
  // A ride that was planned and then undone is not reported as done.
  assert.equal(summary([{ applied: {} }, { kind: 'ride', applied: null, proposed: { rides: [{}] } }]), '1 of 1 planned correction kept');

  const split = plan({ recommendation: forensic, canMaster: true, canSplit: true });
  const done = outcome({ plan: split, suspects: ['vocals'], mixSummary: '3 of 4 planned corrections kept', mastered: true, gate: { allow: true }, lufs: -12.14, peakDb: -1.2 });
  assert.equal(done.kind, 'ok');
  assert.match(done.text, /^Split into its four parts, mixed and mastered\. In the mix: 3 of 4 planned corrections kept\. The master measures -12\.1 LUFS with a -1\.2 dB peak\. Press B/);
  assert.match(done.text, /never needs splitting again\.$/);

  const redone = outcome({ plan: again, suspects: ['vocals'], mixSummary: '3 of 4 planned corrections kept', mastered: true, gate: { allow: true }, lufs: -12.14, peakDb: -1.2 });
  assert.equal(redone.kind, 'ok');
  assert.match(redone.text, /^Mixed again from the four parts split earlier, and mastered\. Nothing was split again, so no stems were counted\. In the mix: 3 of 4 planned corrections kept\./);
  assert.match(redone.text, /never needs splitting again\.$/);

  // A split that fails is said first, with the reason, and the master is not passed off as a mix.
  const failed = outcome({ plan: split, suspects: ['vocals', 'bass'], splitError: 'The stem service is busy.', mastered: true, gate: { allow: true }, lufs: -12, peakDb: -1 });
  assert.equal(failed.kind, 'warn');
  assert.match(failed.text, /^Mastered, but not mixed\. The split did not finish: The stem service is busy\. This is a master of your mix as it was, so the problems the scan found in the vocals and bass are still in it\./);
  assert.doesNotMatch(failed.text, /never needs splitting again/);

  const off = outcome({ plan: plan({ recommendation: forensic, canMaster: true, canSplit: true, allowSplit: false }), suspects: ['other'], mastered: true, gate: { allow: true } });
  assert.equal(off.kind, 'warn');
  assert.match(off.text, /problems in the guitars \/ keys that can only be fixed with the song split into its parts, and splitting is switched off, so they are still in the master/);

  const clean = outcome({ plan: plan({ recommendation: quick, canMaster: true, canSplit: true }), mastered: true, gate: { allow: true } });
  assert.equal(clean.kind, 'ok');
  assert.match(clean.text, /^Mastered\. The scan found nothing that needs the song split into its parts/);

  // A master that fails its release checks is an error, whatever else went right.
  const clipped = outcome({ plan: split, mixSummary: 'x', mastered: true, gate: { allow: false, message: 'The master clips.' } });
  assert.equal(clipped.kind, 'error');
  assert.match(clipped.text, /It did not pass its release checks: The master clips\./);
  assert.doesNotMatch(clipped.text, /Press B/);

  assert.equal(outcome({ plan: split, mastered: false }).kind, 'error');

  // The reason a split failed reads as a sentence; a dropped connection is named for what it is.
  const why = ctx.mfSplitFailureReason;
  assert.equal(why(new Error('Hourly stem limit reached')), 'Hourly stem limit reached.');
  assert.equal(why(new Error('Sign in with WorkinWithAI before starting source separation.')), 'Sign in with WorkinWithAI before starting source separation.');
  assert.equal(why(new TypeError('Failed to fetch')), 'MixForge could not reach the splitting service.');
  assert.equal(why(new TypeError('Load failed')), 'MixForge could not reach the splitting service.');
  assert.equal(why(null), 'MixForge could not reach the splitting service.');
  assert.match(outcome({ plan: plan({ canMaster: false }) }).text, /^Scan done, and it is free\. Mixing and mastering need a MixForge or Forge Pass license/);
}

// ---------------------------------------------------------------------------------------------------
// Part 2: a run, on a stand-in page.
function makePage({ licensed = true, audit, splitFails = null, swapDuringSplit = false, scanFails = false, gate = { allow: true }, stemsOnHand = false, masterFails = false } = {}) {
  const calls = [];
  const listeners = {};
  let scanned = false;
  const element = (id) => ({
    id, disabled: false, checked: true, textContent: '', className: '',
    addEventListener(type, fn) { (listeners[id] ||= {})[type] = fn; },
    scrollIntoView() {},
    querySelectorAll: () => [],
    classList: { add() {}, remove() {} },
  });
  const ids = ['autoRunBtn', 'autoRunSplit', 'autoRunSplitNote', 'autoRunStatus', 'dropzone', 'auditBtn', 'separateBtn', 'rebuildBtn', 'renderMasterBtn',
    'quickMasterPathBtn', 'forensicPathBtn', 'stemFilesBtn', 'separationStatus', 'rebuildStatus', 'masterStatus', 'previewBox', 'masterPanel', 'licenseBar', 'auditPanel'];
  const nodes = Object.fromEntries(ids.map((id) => [id, element(id)]));
  const file = { name: 'song.wav' };
  const state = { file, original: { duration: 200 }, stemBuffers: {}, masterConstraint: { truePeakDb: -1.2 } };
  if (stemsOnHand) state.libraryRebuild = { file, roles: ['vocals', 'drums'] };
  const lockedDuring = {};
  const snapshotLocks = (step) => { lockedDuring[step] = ids.filter((id) => nodes[id].disabled); };
  const status = {};
  const ctx = vm.createContext({
    console: { error() {}, warn() {}, log() {} },
    state,
    clamp: (v, lo, hi) => Math.min(hi, Math.max(lo, v)),
    // The path cards are put on the page by the scan, as on the real page.
    $: (id) => ((id === 'quickMasterPathBtn' || id === 'forensicPathBtn') && !scanned ? null : nodes[id] || null),
    setStatus(id, message, kind) { status[id] = { message, kind }; if (id === 'autoRunStatus') calls.push(`say:${kind}`); },
    reveal: (id) => calls.push(`reveal:${id}`),
    hide: () => {},
    measureBuffer: () => ({ lufs: -14 }),
    loadFile: async (next) => { state.file = next; },
    async runMixScan(options) {
      calls.push(`scan:${JSON.stringify(options)}`);
      snapshotLocks('scan');
      if (scanFails) return null;
      scanned = true;
      // Every scan gives a new audit, as on the real page.
      state.audit = JSON.parse(JSON.stringify(audit));
      return state.audit;
    },
    async splitSongIntoStems(onProgress) {
      calls.push('split');
      snapshotLocks('split');
      onProgress('Separating stems… (10%)');
      status.duringSplit = status.autoRunStatus?.message;
      // The real splitter empties the parts when a job starts, so a failed job leaves none behind.
      state.stemBuffers = {};
      if (swapDuringSplit) { state.file = { name: 'another.wav' }; throw new Error('A different file was loaded while this one was being split.'); }
      if (page.splitFails) throw new Error(page.splitFails);
      state.stemBuffers = { vocals: 1, drums: 1, bass: 1, other: 1 };
      return ['vocals', 'drums', 'bass', 'other'];
    },
    buildStemPlans: async () => { calls.push('plans'); },
    renderStemPlans: () => { calls.push('renderPlans'); },
    rebuildCorrectedMix: async () => { calls.push('mix'); return { corrected: true }; },
    prepareMastering: () => { calls.push('prepareMaster'); },
    async renderMasterAndVerify() {
      calls.push('master');
      if (masterFails) throw new Error('The renderer returned no audio buffer.');
      state.master = { ok: true };
      state.finalMetrics = { lufs: -12.1, peakDb: -1.3 };
    },
    evaluateExportGate: () => gate,
  });
  ctx.globalThis = ctx;
  ctx.mixForgeSequential = { stages: [{ applied: {} }, { applied: {} }, { applied: null }, { kind: 'ride', applied: {}, proposed: { rides: [{}, {}] } }] };
  // The real path rule and Forensic path setup, loaded with no page so its own install step is skipped.
  vm.runInContext(ux, ctx);
  ctx.MixForgeHub.requireEntitlement = (feature) => ({ ok: licensed, feature });
  ctx.mfSelectAbPreview = (which) => calls.push(`ab:${which}`);
  ctx.mfStartQuickMaster = async () => {
    calls.push('quickMaster');
    snapshotLocks('quickMaster');
    state.mixforgePath = 'quick';
    state.master = { ok: true };
    state.finalMetrics = { lufs: -12.0, peakDb: -1.1 };
  };
  ctx.document = { readyState: 'complete', querySelector: () => null };
  vm.runInContext(oneClick, ctx);
  // A press is the real click listener. The button is off for exactly as long as the run is going.
  const press = async (times = 1) => {
    for (let i = 0; i < times; i++) listeners.autoRunBtn.click();
    for (let i = 0; nodes.autoRunBtn.disabled && i < 2000; i++) await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(nodes.autoRunBtn.disabled, false, 'the run ends and the button comes back');
  };
  // splitFails can be changed between presses: the splitting service going down, or coming back.
  const page = { calls, nodes, state, status, lockedDuring, press, ctx, splitFails, steps: () => calls.filter((c) => !c.startsWith('say:')) };
  return page;
}

const clean = { readinessScore: 92, stemsToInspect: [], findings: [] };
const troubled = { readinessScore: 62, stemsToInspect: ['vocals', 'bass'], findings: [{ severity: 'high', stage: 'mix', stem: 'vocals' }, { severity: 'medium', stage: 'mix', stem: 'bass' }] };

// The button is off until a mix is loaded, and follows the loaded file.
{
  const page = makePage({ audit: clean });
  assert.equal(page.nodes.autoRunBtn.disabled, false, 'a loaded mix turns the button on');
  page.state.original = null;
  await page.ctx.loadFile(page.state.file);
  assert.equal(page.nodes.autoRunBtn.disabled, true, 'no decoded mix: off');
  // The cost of a split is written next to the button from the same limits the consent step uses.
  assert.match(page.nodes.autoRunSplitNote.textContent, /counts as four stems \(limit: 12 an hour, 30 a day\)/);
}

// A clean mix: scan, then master as one mix. No split is started, the scan does not scroll the page away.
{
  const page = makePage({ audit: clean });
  await page.press();
  assert.deepEqual(page.steps(), ['scan:{"scroll":false}', 'quickMaster']);
  assert.equal(page.status.autoRunStatus.kind, 'ok');
  assert.match(page.status.autoRunStatus.message, /^Mastered\. The scan found nothing that needs the song split into its parts.*-12\.0 LUFS with a -1\.2 dB peak/);
  assert.deepEqual(page.state.oneClickRun.route, 'master');
  // Everything that could start a competing run was locked while it ran, and is free again afterwards.
  for (const id of ['dropzone', 'auditBtn', 'separateBtn', 'rebuildBtn', 'renderMasterBtn', 'stemFilesBtn', 'autoRunSplit', 'autoRunBtn']) {
    assert.ok(page.lockedDuring.scan.includes(id), `${id} is locked during the scan`);
    assert.equal(page.nodes[id].disabled, false, `${id} is free again after the run`);
  }
  assert.ok(page.lockedDuring.quickMaster.includes('quickMasterPathBtn') && page.lockedDuring.quickMaster.includes('forensicPathBtn'), 'the path cards the scan adds are locked too');
}

// A mix that needs its parts: scan, split all four, plan, mix, master, land on the level-matched A/B.
{
  const page = makePage({ audit: troubled });
  await page.press();
  assert.deepEqual(page.steps(), ['scan:{"scroll":false}', 'split', 'plans', 'renderPlans', 'reveal:stemPanel', 'mix', 'prepareMaster', 'master', 'ab:matched']);
  assert.equal(page.status.autoRunStatus.kind, 'ok');
  assert.match(page.status.autoRunStatus.message, /^Split into its four parts, mixed and mastered\. In the mix: 2 of 3 planned corrections kept, the vocal level ridden in 2 places\. The master measures -12\.1 LUFS with a -1\.2 dB peak\./);
  // The run is on the Forensic path with the scan's suspects kept and all four parts asked for.
  assert.equal(page.state.mixforgePath, 'forensic');
  assert.deepEqual([...page.state.audit.stemSuspects], ['vocals', 'bass']);
  assert.deepEqual([...page.state.audit.stemsToInspect], ['vocals', 'drums', 'bass', 'other']);
  assert.equal(page.state.mixOptions.rides, true, 'a plain file is mixed with the vocal ridden');
  assert.deepEqual({ ...page.state.corrected }, { corrected: true });
  // The wait is explained while it happens: what is being done, roughly how long, and the splitter's own progress.
  assert.match(page.status.duringSplit, /^Splitting the song into its four parts \(about \d+–\d+ min\): Separating stems… \(10%\)$/);
  assert.equal(page.status.separationStatus.kind, 'ok');
  assert.ok(page.lockedDuring.split.includes('separateBtn'), 'a second split cannot be started by hand during the run');
}

// The box unticked: no split, and the last line says what is still wrong and why.
{
  const page = makePage({ audit: troubled });
  page.nodes.autoRunSplit.checked = false;
  await page.press();
  assert.deepEqual(page.steps(), ['scan:{"scroll":false}', 'quickMaster']);
  assert.equal(page.status.autoRunStatus.kind, 'warn');
  assert.match(page.status.autoRunStatus.message, /problems in the vocals and bass that can only be fixed with the song split into its parts, and splitting is switched off/);
}

// The split fails: the mix is mastered as it was, and the failure and its reason lead the last line.
{
  const page = makePage({ audit: troubled, splitFails: 'Hourly stem limit reached' });
  await page.press();
  assert.deepEqual(page.steps(), ['scan:{"scroll":false}', 'split', 'quickMaster']);
  assert.equal(page.status.autoRunStatus.kind, 'warn');
  assert.match(page.status.autoRunStatus.message, /^Mastered, but not mixed\. The split did not finish: Hourly stem limit reached\. This is a master of your mix as it was/);
  assert.equal(page.status.separationStatus.kind, 'error');
  assert.equal(page.state.oneClickRun.splitError, 'Hourly stem limit reached.');
}

// No license: the free scan, then a plain line on what is needed. Nothing is mixed or mastered.
{
  const page = makePage({ audit: troubled, licensed: false });
  await page.press();
  assert.deepEqual(page.steps(), ['scan:{"scroll":false}']);
  assert.equal(page.status.autoRunStatus.kind, 'warn');
  assert.match(page.status.autoRunStatus.message, /Mixing and mastering need a MixForge or Forge Pass license/);
  assert.equal(page.state.master, undefined);
}

// The scan fails: stop there.
{
  const page = makePage({ audit: troubled, scanFails: true });
  await page.press();
  assert.deepEqual(page.steps(), ['scan:{"scroll":false}']);
  assert.equal(page.status.autoRunStatus.kind, 'error');
  assert.equal(page.nodes.autoRunBtn.disabled, false);
}

// Stems already on the desk: they are mixed without a split even for a mix the scan calls clean, and the
// choice made at the desk about rides is left alone.
{
  const page = makePage({ audit: clean, stemsOnHand: true });
  page.state.mixOptions = { rides: false };
  await page.press();
  assert.deepEqual(page.steps(), ['scan:{"scroll":false}', 'split', 'plans', 'renderPlans', 'reveal:stemPanel', 'mix', 'prepareMaster', 'master', 'ab:matched']);
  assert.match(page.status.autoRunStatus.message, /^Mixed from the stems already here and mastered\. Nothing was split\./);
  assert.match(page.status.duringSplit, /^Getting the stems that are already here: /);
  assert.equal(page.state.mixOptions.rides, false);
}

// Another file is loaded while the first is being split: the run stops, and nothing from it is mixed or mastered.
{
  const page = makePage({ audit: troubled, swapDuringSplit: true });
  await page.press();
  assert.deepEqual(page.steps(), ['scan:{"scroll":false}', 'split']);
  assert.equal(page.status.autoRunStatus.kind, 'warn');
  assert.match(page.status.autoRunStatus.message, /^A different file was loaded, so the run on the previous one was stopped\.$/);
  assert.equal(page.state.master, undefined);
  assert.equal(page.nodes.auditBtn.disabled, false);
}

// The master does not pass its release checks: an error, with the reason.
{
  const page = makePage({ audit: troubled, gate: { allow: false, message: 'True peak is over the ceiling.' } });
  await page.press();
  assert.equal(page.status.autoRunStatus.kind, 'error');
  assert.match(page.status.autoRunStatus.message, /It did not pass its release checks: True peak is over the ceiling\./);
}

// A step that throws stops the run with its reason, and the page is unlocked.
{
  const page = makePage({ audit: troubled, masterFails: true });
  await page.press();
  assert.equal(page.status.autoRunStatus.kind, 'error');
  assert.match(page.status.autoRunStatus.message, /^Stopped: The renderer returned no audio buffer\./);
  assert.equal(page.nodes.autoRunBtn.disabled, false);
  assert.equal(page.nodes.separateBtn.disabled, false);
}

// Pressing again after a finished run, on the same song: the parts split the first time are mixed again.
// The song is not split a second time, whatever was changed in between.
{
  const page = makePage({ audit: troubled });
  await page.press();
  page.calls.length = 0;
  await page.press();
  assert.deepEqual(page.steps(), ['scan:{"scroll":false}', 'plans', 'renderPlans', 'reveal:stemPanel', 'mix', 'prepareMaster', 'master', 'ab:matched']);
  assert.equal(page.status.autoRunStatus.kind, 'ok');
  assert.match(page.status.autoRunStatus.message, /^Mixed again from the four parts split earlier, and mastered\. Nothing was split again, so no stems were counted\./);
  assert.equal(page.status.separationStatus.kind, 'ok');
  assert.match(page.status.separationStatus.message, /Nothing was split again/);
  assert.equal(page.state.oneClickRun.route, 'remix-master');
  assert.deepEqual([...page.state.audit.stemSuspects], ['vocals', 'bass'], 'the second scan keeps its own suspects');
  // With the box unticked the parts are left alone and the mix is mastered as it is.
  page.nodes.autoRunSplit.checked = false;
  page.calls.length = 0;
  await page.press();
  assert.deepEqual(page.steps(), ['scan:{"scroll":false}', 'quickMaster']);
  // Another file has none of these parts: it is split.
  page.nodes.autoRunSplit.checked = true;
  await page.ctx.loadFile({ name: 'next.wav' });
  page.state.stemBuffers = {}; // what loading a file does on the real page
  page.calls.length = 0;
  await page.press();
  assert.equal(page.steps().filter((step) => step === 'split').length, 1);
}

// A split that failed leaves no parts behind, so pressing again does split.
{
  const page = makePage({ audit: troubled, splitFails: 'The stem service is busy' });
  await page.press();
  assert.deepEqual({ ...page.state.stemBuffers }, {});
  page.splitFails = null; // the service is back
  page.calls.length = 0;
  await page.press();
  assert.ok(page.steps().includes('split'), 'the retry really splits');
  assert.match(page.status.autoRunStatus.message, /^Split into its four parts, mixed and mastered\./);
}

// Only three of the four parts here (a split by hand that stopped early): that is not a finished split.
{
  const page = makePage({ audit: troubled });
  page.state.stemBuffers = { vocals: 1, drums: 1, bass: 1 };
  await page.press();
  assert.ok(page.steps().includes('split'));
}

// Pressing again while a run is going does not start a second one.
{
  const page = makePage({ audit: troubled });
  await page.press(2);
  assert.equal(page.steps().filter((step) => step === 'split').length, 1);
}

// ---------------------------------------------------------------------------------------------------
// Part 3: the page wires it up, and the step-by-step buttons use the same steps.
const html = read('../index.html');
assert.match(html, /<button class="primary" id="autoRunBtn" type="button" disabled>Mix and master it for me<\/button>/);
assert.match(html, /id="auditBtn" disabled>Scan only · choose each step myself<\/button>/, 'the step-by-step way in is still there');
assert.match(html, /<input type="checkbox" id="autoRunSplit" checked>/);
assert.match(html, /id="autoRunSplitNote">[^<]*counts as four stems \(limit: 12 an hour, 30 a day\)/);
assert.match(html, /id="autoRunStatus" aria-live="polite"/);
const order = ['/js/app-musician-ux.js', '/js/app-hub-entitlement.js', '/js/app-one-click.js'].map((src) => html.indexOf(src));
assert.ok(order.every((at) => at > 0) && order[0] < order[1] && order[1] < order[2], 'the one-click script loads after the path rule and the license check');
const audit = read('../js/app-audit.js');
assert.match(audit, /\$\('auditBtn'\)\.addEventListener\('click', \(\) => \{ void runMixScan\(\); \}\);/);
assert.match(audit, /await splitSongIntoStems\(\(message\) => setStatus\('separationStatus', message, 'busy'\)\);/);
const master = read('../js/app-master.js');
assert.match(master, /async function renderMasterAndVerify\(\)/);
assert.match(master, /try \{\n\s+await renderMasterAndVerify\(\);/);
assert.match(ux, /function mfStartForensicPath\(\) \{[\s\S]{0,260}const normalized = mfArmForensicPath\(\);/);
assert.match(read('../package.json'), /node tests\/one-click-smoke\.mjs/);
console.log('one-click smoke ok');
