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
  const { mfPlanAutoRun: plan, mfMixSummary: summary, mfAutoRunOutcome: outcome, mfPartList: list, mfScanSuspects: suspectsOf } = ctx;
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

  // The mix summary counts what the engine did, as its stage log has it (app-sequential-mixing.js):
  //   kept    a move that was applied           { applied: {...}, reverted: false }
  //   undone  a move tried and taken back       { applied: null,  reverted: true }
  //   left    looked at, nothing to do          { applied: null,  reverted: false }   "no change is a decision"
  const kept = { applied: { operations: [{}] }, reverted: false };
  const undone = { applied: null, reverted: true };
  const left = { applied: null, reverted: false };
  assert.equal(summary([]), 'no part needed a correction');
  // A part the engine chose to leave alone was never a correction, so it is not reported as one that failed.
  assert.equal(summary([left, left, left, left]), 'no part needed a correction');
  assert.equal(summary([kept, left, left, left]), '1 of 1 correction kept');
  assert.equal(summary([kept, undone, left, kept]), '2 of 3 corrections kept');
  assert.equal(summary([undone]), 'the one correction tried did not make the mix measure better, so it was undone');
  assert.equal(summary([undone, undone, left]), 'none of the 2 corrections tried made the mix measure better, so none was kept');
  assert.equal(
    summary([kept, { kind: 'ride', applied: { factor: 1 }, proposed: { rides: [{}, {}, {}] } }]),
    '1 of 1 correction kept, the vocal level ridden in 3 places',
  );
  // A ride that was planned and then undone is not reported as done.
  assert.equal(summary([kept, { kind: 'ride', applied: null, reverted: true, proposed: { rides: [{}] } }]), '1 of 1 correction kept');

  const split = plan({ recommendation: forensic, canMaster: true, canSplit: true });
  const done = outcome({ plan: split, suspects: ['vocals'], mixSummary: '3 of 4 corrections kept', mastered: true, gate: { allow: true }, lufs: -12.14, peakDb: -1.2, canSave: true });
  assert.equal(done.kind, 'ok');
  assert.match(done.text, /^Split into its four parts, mixed and mastered\. In the mix: 3 of 4 corrections kept\. The master measures -12\.1 LUFS with a -1\.2 dB peak\. Press B/);
  assert.match(done.text, /never needs splitting again\.$/);

  const redone = outcome({ plan: again, suspects: ['vocals'], mixSummary: '3 of 4 corrections kept', mastered: true, gate: { allow: true }, lufs: -12.14, peakDb: -1.2, canSave: true });
  assert.equal(redone.kind, 'ok');
  assert.match(redone.text, /^Mixed again from the four parts split earlier, and mastered\. Nothing was split again, so no stems were counted\. In the mix: 3 of 4 corrections kept\./);
  assert.match(redone.text, /never needs splitting again\.$/);
  // The save is only pointed at while it would work: not once the parts are saved, or too old to save.
  assert.doesNotMatch(outcome({ plan: split, mixSummary: 'x', mastered: true, gate: { allow: true }, canSave: false }).text, /song library/);
  assert.doesNotMatch(outcome({ plan: again, mixSummary: 'x', mastered: true, gate: { allow: true } }).text, /song library/);

  // A split that fails is said first, with the reason, and the master is not passed off as a mix.
  const failed = outcome({ plan: split, suspects: ['vocals', 'bass'], splitError: 'The stem service is busy.', mastered: true, gate: { allow: true }, lufs: -12, peakDb: -1, canSave: true });
  assert.equal(failed.kind, 'warn');
  assert.match(failed.text, /^Mastered, but not mixed\. The split did not finish: The stem service is busy\. This is a master of your mix as it was, so the problems the scan found in the vocals and bass are still in it\. Press the button again to try the split again\. The master measures/);
  assert.doesNotMatch(failed.text, /never needs splitting again/);
  // What pressing again will do is said as it is. A split is paid for once: when the song is already split,
  // or the split is still running, the line does not send the musician off to pay for a second one.
  const fetchAgain = outcome({ plan: split, suspects: ['vocals'], splitError: 'Could not download bass (503).', retry: 'fetch', mastered: true, gate: { allow: true } });
  assert.match(fetchAgain.text, /are still in it\. Press the button again: the song itself is already split, so it only fetches the parts again and no more stems are counted\./);
  assert.doesNotMatch(fetchAgain.text, /try the split again/);
  const pickUp = outcome({ plan: split, suspects: ['vocals'], splitError: 'The split is still running after 10 minutes of waiting.', retry: 'resume', mastered: true, gate: { allow: true } });
  assert.match(pickUp.text, /are still in it\. Press the button again in a minute: the split may still be running, and it picks that one up, so no more stems are counted\./);
  assert.doesNotMatch(pickUp.text, /try the split again/);

  const off = outcome({ plan: plan({ recommendation: forensic, canMaster: true, canSplit: true, allowSplit: false }), suspects: ['other'], mastered: true, gate: { allow: true } });
  assert.equal(off.kind, 'warn');
  assert.match(off.text, /problems in the guitars \/ keys that can only be fixed with the song split into its parts, and splitting is switched off, so they are still in the master/);

  // Mastered as one mix because the scan found nothing in the mix: said as that, in green.
  const quickPlan = plan({ recommendation: quick, canMaster: true, canSplit: true });
  const clean = outcome({ plan: quickPlan, mastered: true, gate: { allow: true } });
  assert.equal(clean.kind, 'ok');
  assert.match(clean.text, /^Mastered\. The scan found no problems in the mix, so it was mastered as one mix\. Press B/);
  // Mastered as one mix although the scan named parts (the path rule did not think them worth a split):
  // that is not "found nothing". The parts are named, the line is a warning, and it says how to go further.
  const noted = outcome({ plan: quickPlan, suspects: ['vocals', 'bass'], problems: 2, mastered: true, gate: { allow: true }, lufs: -12, peakDb: -1 });
  assert.equal(noted.kind, 'warn');
  assert.match(noted.text, /^Mastered as one mix\. The scan noted problems in the vocals and bass, but not serious enough to split the song for, so they are still in the master\. To work on them anyway, choose Forensic Fix under the scan\. The master measures/);
  assert.doesNotMatch(noted.text, /found no problems|found nothing/);
  const notedOne = outcome({ plan: quickPlan, suspects: ['vocals'], problems: 1, mastered: true, gate: { allow: true } });
  assert.equal(notedOne.kind, 'warn');
  assert.match(notedOne.text, /^Mastered as one mix\. The scan noted a problem in the vocals, but not serious enough to split the song for, so it is still in the master\. To work on it anyway, choose Forensic Fix under the scan\./);
  // Problems that name no part (a clipped source, say): still not green, and no part is blamed.
  const sourceOnly = outcome({ plan: quickPlan, suspects: [], problems: 1, mastered: true, gate: { allow: true } });
  assert.equal(sourceOnly.kind, 'warn');
  assert.match(sourceOnly.text, /^Mastered as one mix\. The scan listed a problem in the mix that splitting the song would not fix, so it is still in the master\. It is listed under the scan\./);
  assert.match(outcome({ plan: quickPlan, suspects: [], problems: 3, mastered: true, gate: { allow: true } }).text, /listed 3 problems in the mix that splitting the song would not fix, so they are still in the master\. They are listed under the scan\./);

  // Which parts the scan points at. The measured scan names no part on a finding; it lists the likely sources,
  // and asks for the likely ones to be split. Those are named, with or without a listening pass.
  const measured = { stemsToInspect: ['vocals', 'drums', 'other'], findings: [
    { stage: 'mix', stem: null, candidates: [{ stem: 'vocals', likelihood: 70 }, { stem: 'drums', likelihood: 64 }] },
    { stage: 'mix', stem: null, candidates: [{ stem: 'other', likelihood: 74 }, { stem: 'bass', likelihood: 30 }] },
    { stage: 'master', stem: null, candidates: [] },
  ] };
  assert.deepEqual([...suspectsOf(measured)], ['vocals', 'drums', 'other']);
  // A likely source the scan did not ask to have split is not named; nor is a part only a master note names.
  assert.deepEqual([...suspectsOf({ stemsToInspect: ['vocals'], findings: [
    { stage: 'mix', stem: null, candidates: [{ stem: 'vocals', likelihood: 70 }, { stem: 'bass', likelihood: 30 }] },
    { stage: 'master', stem: 'drums' },
  ] })], ['vocals']);
  assert.deepEqual([...suspectsOf({ stemsToInspect: ['drums'], findings: [{ stage: 'master', stem: 'drums' }] })], []);
  // A finding that names its part.
  assert.deepEqual([...suspectsOf({ stemsToInspect: ['vocals', 'bass'], findings: [{ stage: 'mix', stem: 'vocals' }, { stage: 'mix', stem: 'bass' }] })], ['vocals', 'bass']);
  // "other" with no finding behind it is the plain scan's something-to-split, not a finding.
  assert.deepEqual([...suspectsOf({ stemsToInspect: ['other'], findings: [{ stage: 'mix', stem: null }] })], []);
  assert.deepEqual([...suspectsOf({ stemsToInspect: ['other'], findings: [{ stage: 'mix', stem: null, candidates: [] }] })], []);
  // A listening pass chooses the parts itself.
  assert.deepEqual([...suspectsOf({ aiUsed: true, stemsToInspect: ['drums', 'drums', 'other'], findings: [{ stage: 'mix', stem: null }] })], ['drums', 'other']);
  assert.deepEqual([...suspectsOf({ stemsToInspect: [], findings: [] })], []);
  assert.deepEqual([...suspectsOf(null)], []);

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
    addEventListener(type, fn, capture) { (listeners[id] ||= {})[capture ? `${type}:capture` : type] = fn; },
    scrollIntoView() {},
    querySelectorAll: () => [],
    classList: { add() {}, remove() {} },
  });
  const ids = ['autoRunBtn', 'autoRunSplit', 'autoRunSplitNote', 'autoRunStatus', 'dropzone', 'auditBtn', 'separateBtn', 'rebuildBtn', 'renderMasterBtn',
    'quickMasterPathBtn', 'forensicPathBtn', 'stemFilesBtn', 'rebuildMasterBtn', 'rebuildUseBtn', 'separationStatus', 'rebuildStatus', 'masterStatus', 'previewBox', 'masterPanel', 'licenseBar', 'auditPanel'];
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
    // Reading a file takes a moment; a file that does not open leaves nothing loaded (app-init.js).
    loadFile: async (next) => {
      await page.whileLoading?.();
      if (next?.broken) { state.file = null; state.original = null; nodes.auditBtn.disabled = true; return; }
      state.file = next;
      state.original = { duration: 100 };
      state.stemBuffers = {};
      nodes.auditBtn.disabled = false;
    },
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
      await page.duringSplit?.();
      if (swapDuringSplit) { state.file = { name: 'another.wav' }; throw Object.assign(new Error('A different file was loaded while this one was being split.'), { staleFile: true }); }
      if (page.splitFails) throw new Error(page.splitFails);
      state.stemBuffers = { vocals: 1, drums: 1, bass: 1, other: 1 };
      return ['vocals', 'drums', 'bass', 'other'];
    },
    buildStemPlans: async () => { calls.push('plans'); },
    renderStemPlans: () => { calls.push('renderPlans'); },
    rebuildCorrectedMix: async () => { calls.push('mix'); return { corrected: true }; },
    prepareMastering: () => { calls.push('prepareMaster'); },
    // What trying the split again would do, as the real split step reports it (app-audit.js).
    mfSplitRetryKind: () => page.retryKind,
    mfSplitRetryNote: () => (page.retryKind === 'fetch' ? ' The song itself is already split.' : ''),
    async renderMasterAndVerify() {
      calls.push('master');
      snapshotLocks('master');
      if (masterFails) throw new Error('The renderer returned no audio buffer.');
      state.master = { ok: true };
      state.finalMetrics = { lufs: -12.1, peakDb: -1.3 };
    },
    evaluateExportGate: () => gate,
  });
  ctx.globalThis = ctx;
  ctx.mixForgeSequential = { stages: [{ applied: {} }, { applied: {} }, { applied: null, reverted: true }, { applied: null, reverted: false }, { kind: 'ride', applied: {}, proposed: { rides: [{}, {}] } }] };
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
  // A file dropped on the page: the listeners run in the order the browser runs them, capture first.
  const drop = () => {
    const event = { prevented: false, stopped: false, preventDefault() { this.prevented = true; }, stopImmediatePropagation() { this.stopped = true; } };
    listeners.dropzone?.['drop:capture']?.(event);
    return event;
  };
  const page = { calls, nodes, listeners, state, status, lockedDuring, press, drop, ctx, splitFails, retryKind: 'split', steps: () => calls.filter((c) => !c.startsWith('say:')) };
  return page;
}

const clean = { readinessScore: 92, stemsToInspect: [], findings: [] };
const troubled = { readinessScore: 62, stemsToInspect: ['vocals', 'bass'], findings: [{ severity: 'high', stage: 'mix', stem: 'vocals' }, { severity: 'medium', stage: 'mix', stem: 'bass' }] };

// The button is off until a mix is loaded, and follows the loaded file.
{
  const page = makePage({ audit: clean });
  assert.equal(page.nodes.autoRunBtn.disabled, false, 'a loaded mix turns the button on');
  await page.ctx.loadFile({ name: 'not-audio.txt', broken: true });
  assert.equal(page.nodes.autoRunBtn.disabled, true, 'a file that did not open: off');
  await page.ctx.loadFile({ name: 'first.wav' });
  assert.equal(page.nodes.autoRunBtn.disabled, false, 'a file that opened: on');
  // While another file is being read the button is off, even though a mix is still loaded: a file that
  // lands in the middle of a run ends it.
  let finishReading;
  page.whileLoading = () => new Promise((resolve) => { finishReading = resolve; });
  const reading = page.ctx.loadFile({ name: 'next.wav' });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(page.state.file.name, 'first.wav', 'the first file is still the loaded one');
  assert.equal(page.nodes.autoRunBtn.disabled, true, 'off while a file is on its way in');
  page.listeners.autoRunBtn.click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(page.steps(), [], 'and a press then starts nothing');
  finishReading();
  await reading;
  page.whileLoading = null;
  assert.equal(page.nodes.autoRunBtn.disabled, false, 'on again once it is loaded');
  // The cost of a split is written next to the button from the same limits the consent step uses.
  assert.match(page.nodes.autoRunSplitNote.textContent, /counts as four stems \(limit: 12 an hour, 30 a day\)/);
}

// A clean mix: scan, then master as one mix. No split is started, the scan does not scroll the page away.
{
  const page = makePage({ audit: clean });
  await page.press();
  assert.deepEqual(page.steps(), ['scan:{"scroll":false}', 'quickMaster']);
  assert.equal(page.status.autoRunStatus.kind, 'ok');
  assert.match(page.status.autoRunStatus.message, /^Mastered\. The scan found no problems in the mix, so it was mastered as one mix\. The master measures -12\.0 LUFS with a -1\.2 dB peak/);
  assert.deepEqual(page.state.oneClickRun.route, 'master');
  // Everything that could start a competing run was locked while it ran, and is free again afterwards.
  // That includes the stem desk's own two buttons: either would load another file into the middle of the run.
  for (const id of ['dropzone', 'auditBtn', 'separateBtn', 'rebuildBtn', 'renderMasterBtn', 'stemFilesBtn', 'rebuildMasterBtn', 'rebuildUseBtn', 'autoRunSplit', 'autoRunBtn']) {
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
  assert.match(page.status.autoRunStatus.message, /^Split into its four parts, mixed and mastered\. In the mix: 2 of 3 corrections kept, the vocal level ridden in 2 places\. The master measures -12\.1 LUFS with a -1\.2 dB peak\./);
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

// A step started by hand is still going (its own button is off until it ends): the run does not start on top
// of it. Two splits of one song would be two paid jobs.
for (const busy of ['separateBtn', 'auditBtn', 'rebuildBtn', 'renderMasterBtn', 'rebuildMasterBtn', 'rebuildUseBtn']) {
  const page = makePage({ audit: troubled });
  page.nodes[busy].disabled = true;
  await page.press();
  assert.deepEqual(page.steps(), [], `nothing starts while ${busy} is busy`);
  assert.equal(page.status.autoRunStatus.kind, 'warn');
  assert.match(page.status.autoRunStatus.message, /^A step you started by hand is still running\. Press this again when it has finished\.$/);
  assert.equal(page.nodes[busy].disabled, true, 'the step that is running keeps its own button');
  assert.equal(page.nodes.autoRunBtn.disabled, false);
  // Once that step has ended, the same press runs.
  page.nodes[busy].disabled = false;
  await page.press();
  assert.ok(page.steps().includes('split'));
}
// The same when a split is going that no button shows (the split step says so itself).
{
  const page = makePage({ audit: troubled });
  page.state.splitInFlight = true;
  await page.press();
  assert.deepEqual(page.steps(), []);
  assert.match(page.status.autoRunStatus.message, /^A step you started by hand is still running/);
}

// A switched-off drop area still takes a drop. During a run the dropped file is turned away before any
// loader sees it, and the line says so for the rest of the run. Outside a run a drop goes through as usual.
{
  const page = makePage({ audit: troubled });
  const idle = page.drop();
  assert.ok(!idle.prevented && !idle.stopped, 'no run: the drop is left to the loaders');
  let duringRun = null;
  let lineAfterDrop = null;
  page.duringSplit = async () => {
    duringRun = page.drop();
    lineAfterDrop = page.status.autoRunStatus.message;
  };
  await page.press();
  assert.ok(duringRun.prevented && duringRun.stopped, 'during a run the drop goes no further');
  assert.match(lineAfterDrop, /^Splitting the song into its four parts.* What you dropped during this run was not loaded; drop it again once the run is done\.$/);
  assert.equal(page.state.file.name, 'song.wav', 'the run carried on with its own file');
  assert.match(page.status.autoRunStatus.message, /^Split into its four parts, mixed and mastered\..* What you dropped during this run was not loaded; drop it again once the run is done\.$/);
  // The next run starts with a clean line.
  await page.press();
  assert.doesNotMatch(page.status.autoRunStatus.message, /What you dropped/);
}

// A file that fails to open in the middle of a run leaves nothing loaded: the run stops, says which of the
// two things happened, and the scan button is not switched back on for a file that is not there.
{
  const page = makePage({ audit: troubled });
  page.duringSplit = () => page.ctx.loadFile({ name: 'not-audio.txt', broken: true });
  page.listeners.autoRunBtn.click();
  for (let i = 0; i < 50; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(page.steps(), ['scan:{"scroll":false}', 'split']);
  assert.equal(page.status.autoRunStatus.kind, 'warn');
  assert.match(page.status.autoRunStatus.message, /^The run was stopped: another file was chosen while it was going, and that file did not open\.$/);
  assert.equal(page.nodes.auditBtn.disabled, true, 'nothing is loaded, so there is nothing to scan');
  assert.equal(page.nodes.autoRunBtn.disabled, true);
  assert.equal(page.nodes.separateBtn.disabled, false, 'everything else is unlocked');
  assert.equal(page.status.separationStatus, undefined, 'the split of the file that is gone is not reported as a failure');
}

// A render that throws on the mix route: the Release master step says why, instead of staying on "Rendering…".
{
  const page = makePage({ audit: troubled, masterFails: true });
  await page.press();
  assert.equal(page.status.masterStatus.kind, 'error');
  assert.match(page.status.masterStatus.message, /^Master render failed: The renderer returned no audio buffer\.$/);
  assert.ok(page.lockedDuring.master.includes('renderMasterBtn'));
}

// A split that failed after the song was already split (a part did not download): the last line says that
// pressing again only fetches the parts, and the split step's own line says the same.
{
  const page = makePage({ audit: troubled, splitFails: 'Could not download bass (503).' });
  page.retryKind = 'fetch';
  await page.press();
  assert.equal(page.status.autoRunStatus.kind, 'warn');
  assert.match(page.status.autoRunStatus.message, /Press the button again: the song itself is already split, so it only fetches the parts again and no more stems are counted\./);
  assert.match(page.status.separationStatus.message, /^Stem separation failed: Could not download bass \(503\)\. The song itself is already split\.$/);
}
// ...and one the page stopped waiting for is picked up, not started again.
{
  const page = makePage({ audit: troubled, splitFails: 'The split is still running after 10 minutes of waiting.' });
  page.retryKind = 'resume';
  await page.press();
  assert.match(page.status.autoRunStatus.message, /Press the button again in a minute: the split may still be running, and it picks that one up/);
}

// The save to the song library is only pointed at while it would work: the parts of this file, split in the
// last hour, not saved yet.
{
  const page = makePage({ audit: troubled });
  await page.press();
  assert.doesNotMatch(page.status.autoRunStatus.message, /song library/, 'nothing to save without the library');
  page.state.lastSeparation = { file: page.state.file, at: Date.now(), savedSongId: null };
  await page.press();
  assert.match(page.status.autoRunStatus.message, /Save the mix and its parts to your song library in step 3 and this song never needs splitting again\.$/);
  page.state.lastSeparation.savedSongId = 'song-1';
  await page.press();
  assert.doesNotMatch(page.status.autoRunStatus.message, /song library/, 'already saved');
  page.state.lastSeparation = { file: page.state.file, at: Date.now() - 56 * 60 * 1000, savedSongId: null };
  await page.press();
  assert.doesNotMatch(page.status.autoRunStatus.message, /song library/, 'the links are too old to save from');
  page.state.lastSeparation = { file: { name: 'the-one-before.wav' }, at: Date.now(), savedSongId: null };
  await page.press();
  assert.doesNotMatch(page.status.autoRunStatus.message, /song library/, 'those are another file\'s parts');
}

// A mix the scan found parts to look at in, but not badly enough to split: mastered as one mix, and said
// as that. Not a green "found nothing".
{
  const mild = { readinessScore: 76, stemsToInspect: ['vocals', 'bass'], findings: [{ severity: 'medium', stage: 'mix', stem: 'vocals' }, { severity: 'medium', stage: 'mix', stem: 'bass' }, { severity: 'low', stage: 'master' }] };
  const page = makePage({ audit: mild });
  await page.press();
  assert.deepEqual(page.steps(), ['scan:{"scroll":false}', 'quickMaster']);
  assert.equal(page.status.autoRunStatus.kind, 'warn');
  assert.match(page.status.autoRunStatus.message, /^Mastered as one mix\. The scan noted problems in the vocals and bass, but not serious enough to split the song for, so they are still in the master\./);
}
// The measured scan, with no listening pass: the finding names no part, it lists its likely sources. The part
// the scan asked for is named on the line, and one problem is said as one.
{
  const measured = { readinessScore: 84, stemsToInspect: ['vocals'], findings: [{ severity: 'medium', stage: 'mix', stem: null, candidates: [{ stem: 'vocals', likelihood: 70 }, { stem: 'drums', likelihood: 40 }] }] };
  const page = makePage({ audit: measured });
  await page.press();
  assert.deepEqual(page.steps(), ['scan:{"scroll":false}', 'quickMaster']);
  assert.equal(page.status.autoRunStatus.kind, 'warn');
  assert.match(page.status.autoRunStatus.message, /^Mastered as one mix\. The scan noted a problem in the vocals, but not serious enough to split the song for, so it is still in the master\. To work on it anyway, choose Forensic Fix under the scan\./);
  assert.doesNotMatch(page.status.autoRunStatus.message, /drums/);
}
// A problem that names no part. With no listening pass the scan files it under "other" so there is something
// to split; the line does not turn that into a finding about the guitars and keys.
{
  const sourceOnly = { readinessScore: 78, stemsToInspect: ['other'], findings: [{ severity: 'high', stage: 'mix', stem: null }] };
  const page = makePage({ audit: sourceOnly });
  await page.press();
  assert.equal(page.status.autoRunStatus.kind, 'warn');
  assert.match(page.status.autoRunStatus.message, /^Mastered as one mix\. The scan listed a problem in the mix that splitting the song would not fix, so it is still in the master\./);
  assert.doesNotMatch(page.status.autoRunStatus.message, /guitars/);
}

// ---------------------------------------------------------------------------------------------------
// Part 3: the page wires it up, and the step-by-step buttons use the same steps.
const html = read('../index.html');
assert.match(html, /<button class="primary" id="autoRunBtn" type="button" disabled>Mix and master it for me<\/button>/);
assert.match(html, /id="auditBtn" disabled>Scan only · choose each step myself<\/button>/, 'the step-by-step way in is still there');
assert.match(html, /<input type="checkbox" id="autoRunSplit" checked>/);
assert.match(html, /id="autoRunSplitNote">[^<]*counts as four stems \(limit: 12 an hour, 30 a day\)\. Untick and a single file is mastered as it is\. Stems you bring yourself are mixed either way, and never split\.</);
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
