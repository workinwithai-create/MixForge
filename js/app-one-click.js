'use strict';

// One file in, release master out.
//
// "Mix and master it for me" runs the steps a musician would otherwise press one at a time:
//
//   scan  →  split into the four parts, only if the scan says the song needs it  →  mix  →  master  →  verify
//
// It adds no processing of its own. Each step is the same function the step-by-step buttons call
// (runMixScan, splitSongIntoStems, buildStemPlans, rebuildCorrectedMix, renderMasterAndVerify), so a
// run gives exactly what the same choices give by hand, and every panel is filled in as usual.
//
// What it decides for the musician, and says so in its last line:
//   * whether to split: the same rule as the "recommended" path card (mfRecommendPath);
//   * what to do when a split is needed but cannot happen (switched off, or the job fails): master the
//     mix as it is, and say plainly that the problems that needed the parts are still in it;
//   * not to split the same song twice: parts split earlier in this page are used again, and a split that
//     failed part of the way is picked up where it stopped (mfSplitRetryKind) instead of being started,
//     and counted, again.
//
// A run belongs to the file it started on. While it is going, the step-by-step buttons, the stem desk's
// two buttons and the drop area are held, and a file dropped anyway is turned away with a line. If another
// file is loaded all the same (the file picker, a song opened from the library), every step stops before it
// writes anything (mfFileGuard) and the run ends with one line saying so. A run does not start on top of a
// step that was started by hand and is still going.
//
// LOAD POSITION: after app-musician-ux.js (path rule, Quick Master) and app-hub-entitlement.js.
// The decisions below are pure functions so they can be tested without a page.

const MF_PART_WORDS = { vocals: 'vocals', bass: 'bass', drums: 'drums', other: 'guitars / keys' };
const MF_FOUR_PARTS = ['vocals', 'drums', 'bass', 'other'];

function mfPartList(stems) {
  const names = [...new Set((Array.isArray(stems) ? stems : []).map((stem) => MF_PART_WORDS[stem] || String(stem || '')).filter(Boolean))];
  if (!names.length) return '';
  if (names.length === 1) return names[0];
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

// The parts the scan points at: the ones it asks to have split, where a finding names the part, lists it among
// its likely sources, or a listening pass chose it. The plain scan files a problem that names no part under
// "other" only so that there is something to split; that is not a finding about the guitars and keys.
function mfScanSuspects(audit) {
  const inTheMix = (audit?.findings || []).filter((finding) => finding && finding.stage !== 'master');
  const pointsAt = (stem) => inTheMix.some((finding) => finding.stem === stem
    || (finding.candidates || []).some((candidate) => candidate?.stem === stem));
  const asked = [...new Set(audit?.stemsToInspect || [])];
  return asked.filter((stem) => Boolean(audit?.aiUsed) || pointsAt(stem));
}

// What a run will do after the scan.
//   recommendation  mfRecommendPath(audit): { path: 'quick' | 'forensic' }
//   canMaster       this account may master (license)
//   canSplit        this account may use stems (license)
//   allowSplit      the "split if it needs it" box is ticked
//   stemsOnHand     the loaded mix was put together from stems in this page, so its parts are already here
//   partsOnHand     this file was already split into its four parts in this page, and they are still here
function mfPlanAutoRun({ recommendation, canMaster = false, canSplit = false, allowSplit = true, stemsOnHand = false, partsOnHand = false } = {}) {
  const needsParts = recommendation?.path === 'forensic';
  if (!canMaster) return { route: 'scan-only', needsParts, steps: ['scan'], unfixed: null };
  if (stemsOnHand && canSplit) return { route: 'mix-master', needsParts, steps: ['scan', 'mix', 'master'], unfixed: null };
  if (needsParts && canSplit && allowSplit) {
    // The same song is never split twice: a split costs minutes, quota and GPU time, and gives the same parts.
    return partsOnHand
      ? { route: 'remix-master', needsParts, steps: ['scan', 'mix', 'master'], unfixed: null }
      : { route: 'split-mix-master', needsParts, steps: ['scan', 'split', 'mix', 'master'], unfixed: null };
  }
  if (needsParts) return { route: 'master', needsParts, steps: ['scan', 'master'], unfixed: allowSplit ? 'no-stem-license' : 'split-off' };
  return { route: 'master', needsParts: false, steps: ['scan', 'master'], unfixed: null };
}

// One line on what the mix stage did, from the engine's own stage log.
// A stage the engine looked at and chose to leave alone was never a planned correction, so it is not counted:
// only a move that was kept, or tried and then undone, is.
function mfMixSummary(stages) {
  const list = Array.isArray(stages) ? stages.filter(Boolean) : [];
  const moves = list.filter((stage) => stage.kind !== 'ride' && (stage.applied || stage.reverted));
  const kept = moves.filter((stage) => stage.applied).length;
  const ride = list.find((stage) => stage.kind === 'ride');
  const rides = ride?.applied ? (Array.isArray(ride.proposed?.rides) ? ride.proposed.rides.length : 0) : 0;
  const parts = [];
  if (!moves.length) parts.push('no part needed a correction');
  else if (!kept) parts.push(moves.length === 1
    ? 'the one correction tried did not make the mix measure better, so it was undone'
    : `none of the ${moves.length} corrections tried made the mix measure better, so none was kept`);
  else parts.push(`${kept} of ${moves.length} correction${moves.length === 1 ? '' : 's'} kept`);
  if (rides) parts.push(`the vocal level ridden in ${rides} place${rides === 1 ? '' : 's'}`);
  return parts.join(', ');
}

// Why a split did not finish, as a sentence. A dropped connection has no useful message of its own.
function mfSplitFailureReason(error) {
  const raw = String(error?.message || '').trim();
  const reason = !raw || /^(typeerror: )?(failed to fetch|load failed|networkerror)/i.test(raw)
    ? 'MixForge could not reach the splitting service'
    : raw;
  return /[.!?]$/.test(reason) ? reason : `${reason}.`;
}

// The last line of a run: what happened, in the order it happened, and what is still wrong.
//   plan         from mfPlanAutoRun
//   suspects     the parts the scan points at (mfScanSuspects)
//   problems     how many problems the scan listed in the mix itself (not notes for the master)
//   splitError   message, when the split was attempted and did not finish
//   retry        what pressing again would do about that: 'fetch' the parts of a finished split again,
//                'resume' a split that is still running, or start a new 'split' (mfSplitRetryKind)
//   mixSummary   from mfMixSummary, when a mix was made
//   mastered     a master exists
//   gate         evaluateExportGate(state): { allow, message }
//   lufs, peakDb the master as measured after limiting
//   canSave      the parts of this split can still be saved to the song library
function mfAutoRunOutcome({ plan, suspects = [], problems = 0, splitError = null, retry = 'split', mixSummary = '', mastered = false, gate = null, lufs = null, peakDb = null, canSave = false } = {}) {
  if (!plan || plan.route === 'scan-only') {
    return { kind: 'warn', text: 'Scan done, and it is free. Mixing and mastering need a MixForge or Forge Pass license: sign in at the top of the page, then press this again.' };
  }
  if (!mastered) {
    return { kind: 'error', text: 'The master did not render, so there is nothing to download yet. The reason is in the Release master step below.' };
  }
  const where = mfPartList(suspects);
  const needed = where ? `the ${where}` : 'the parts of the song';
  let text;
  let kind = 'ok';
  if (splitError) {
    kind = 'warn';
    const again = retry === 'fetch'
      ? 'Press the button again: the song itself is already split, so it only fetches the parts again and no more stems are counted.'
      : retry === 'resume'
        ? 'Press the button again in a minute: the split may still be running, and it picks that one up, so no more stems are counted.'
        : 'Press the button again to try the split again.';
    text = `Mastered, but not mixed. The split did not finish: ${splitError} This is a master of your mix as it was, so the problems the scan found in ${needed} are still in it. ${again}`;
  } else if (plan.route === 'split-mix-master') {
    text = `Split into its four parts, mixed and mastered. In the mix: ${mixSummary || 'see the stage log'}.`;
  } else if (plan.route === 'remix-master') {
    text = `Mixed again from the four parts split earlier, and mastered. Nothing was split again, so no stems were counted. In the mix: ${mixSummary || 'see the stage log'}.`;
  } else if (plan.route === 'mix-master') {
    text = `Mixed from the stems already here and mastered. Nothing was split. In the mix: ${mixSummary || 'see the stage log'}.`;
  } else if (plan.unfixed === 'split-off') {
    kind = 'warn';
    text = `Mastered as one mix. The scan found problems in ${needed} that can only be fixed with the song split into its parts, and splitting is switched off, so they are still in the master.`;
  } else if (plan.unfixed === 'no-stem-license') {
    kind = 'warn';
    text = `Mastered as one mix. The scan found problems in ${needed} that need the song split into its parts. Splitting needs a MixForge or Forge Pass license, so they are still in the master.`;
  } else if (where) {
    // The scan named parts, and the path rule still chose not to split. That is not "nothing found".
    kind = 'warn';
    const one = problems === 1;
    text = `Mastered as one mix. The scan noted ${one ? 'a problem' : 'problems'} in the ${where}, but not serious enough to split the song for, so ${one ? 'it is' : 'they are'} still in the master. To work on ${one ? 'it' : 'them'} anyway, choose Forensic Fix under the scan.`;
  } else if (problems > 0) {
    kind = 'warn';
    text = `Mastered as one mix. The scan listed ${problems === 1 ? 'a problem' : `${problems} problems`} in the mix that splitting the song would not fix, so ${problems === 1 ? 'it is' : 'they are'} still in the master. ${problems === 1 ? 'It is' : 'They are'} listed under the scan.`;
  } else {
    text = 'Mastered. The scan found no problems in the mix, so it was mastered as one mix.';
  }
  if (Number.isFinite(lufs) && Number.isFinite(peakDb)) text += ` The master measures ${lufs.toFixed(1)} LUFS with a ${peakDb.toFixed(1)} dB peak.`;
  if (gate && gate.allow === false) {
    kind = 'error';
    text += ` It did not pass its release checks: ${gate.message || 'see Release verification below.'}`;
  } else {
    text += ' Press B to flip between Original and Master.';
  }
  if (canSave && !splitError && (plan.route === 'split-mix-master' || plan.route === 'remix-master')) text += ' Save the mix and its parts to your song library in step 3 and this song never needs splitting again.';
  return { kind, text };
}

function mfInstallOneClick() {
  const button = $('autoRunBtn');
  if (!button) return;
  const splitBox = $('autoRunSplit');
  let running = false;
  let loading = 0;
  // The line under the button. A notice (a dropped file that was turned away) stays on it for the rest of the run.
  let line = { message: '', kind: '' };
  let notice = '';
  const show = () => setStatus('autoRunStatus', notice && line.message ? `${line.message} ${notice}` : line.message, line.kind);
  const say = (message, kind = 'busy') => { line = { message, kind }; show(); };
  // On when a mix is loaded and no file is on its way in: a file that lands mid-run ends the run.
  const sync = () => { button.disabled = running || loading > 0 || !state.original; };

  // The cost of a split is stated next to the button, from the same limits the consent step shows.
  const note = $('autoRunSplitNote');
  if (note && typeof MF_STEM_HOURLY_LIMIT === 'number' && typeof MF_STEM_DAILY_LIMIT === 'number') {
    note.textContent = `Split the song into its four parts if the scan says it needs it. A split takes a few minutes and counts as four stems (limit: ${MF_STEM_HOURLY_LIMIT} an hour, ${MF_STEM_DAILY_LIMIT} a day). Untick and a single file is mastered as it is. Stems you bring yourself are mixed either way, and never split.`;
  }

  // Nothing else may start a competing scan, split, mix or master while a run is going: the step-by-step
  // buttons, the stem desk's own two, and the ways in for another file.
  const LOCKED = ['dropzone', 'auditBtn', 'separateBtn', 'rebuildBtn', 'renderMasterBtn', 'quickMasterPathBtn', 'forensicPathBtn', 'skipStemsBtn', 'stemFilesBtn', 'rebuildMasterBtn', 'rebuildUseBtn', 'autoRunSplit'];
  // A step started by hand keeps its own button switched off until it ends.
  const STEP_BUTTONS = ['auditBtn', 'separateBtn', 'rebuildBtn', 'renderMasterBtn', 'rebuildMasterBtn', 'rebuildUseBtn'];
  const held = new Set();
  const lock = () => {
    for (const id of LOCKED) {
      const node = $(id);
      if (node && !node.disabled) { node.disabled = true; held.add(node); }
    }
  };
  const unlock = () => {
    for (const node of held) node.disabled = false;
    held.clear();
    // The scan button follows the loaded file: off if the last file chosen did not open.
    if ($('auditBtn')) $('auditBtn').disabled = !state.original;
  };

  async function run() {
    if (running || loading > 0 || !state.original) return;
    // A run does not start on top of a step that is still going: that would be two scans, two masters or,
    // worst, two splits of one song.
    if (state.splitInFlight || STEP_BUTTONS.some((id) => $(id)?.disabled)) {
      notice = '';
      say('A step you started by hand is still running. Press this again when it has finished.', 'warn');
      return;
    }
    running = true;
    notice = '';
    sync();
    const file = state.file;
    const stale = () => state.file !== file;
    const hub = globalThis.MixForgeHub;
    const allowed = (feature) => Boolean(hub?.requireEntitlement?.(feature)?.ok);
    let plan = null;
    let splitError = null;
    let retry = 'split';
    let mixSummary = '';
    let suspects = [];
    let problems = 0;
    // Every step below stops by itself if another file is loaded, before it writes anything; the checks here
    // come before this run writes anything of its own.
    try {
      lock();
      say('Scanning the mix: loudness, tone, dynamics, stereo, and a listening pass…');
      const audit = await runMixScan({ scroll: false });
      if (stale()) return;
      if (!audit) {
        say('The scan did not finish, so nothing was mixed or mastered. The reason is just below.', 'error');
        return;
      }
      lock(); // the scan puts the path cards on the page
      const inTheMix = (audit.findings || []).filter((finding) => finding && finding.stage !== 'master');
      problems = inTheMix.length;
      suspects = mfScanSuspects(audit);
      const stemsOnHand = Boolean(state.libraryRebuild && state.libraryRebuild.file === state.file && state.libraryRebuild.roles?.length);
      // Loading a file clears the parts of the one before it, so four parts here are this file's own.
      const partsOnHand = !stemsOnHand && MF_FOUR_PARTS.every((stem) => state.stemBuffers?.[stem]);
      plan = mfPlanAutoRun({
        recommendation: mfRecommendPath(audit),
        canMaster: allowed('quickMaster'),
        canSplit: allowed('forensicStems'),
        allowSplit: splitBox ? Boolean(splitBox.checked) : true,
        stemsOnHand,
        partsOnHand,
      });
      if (plan.route === 'scan-only') {
        const outcome = mfAutoRunOutcome({ plan });
        say(outcome.text, outcome.kind);
        ($('licenseBar') || $('auditPanel'))?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
        return;
      }

      let haveParts = false;
      if (plan.route === 'remix-master') {
        mfArmForensicPath();
        mfHideStemUi();
        state.mixOptions = { ...(state.mixOptions || {}), rides: true };
        haveParts = true;
        setStatus('separationStatus', 'The four parts split from this song earlier are still here. Nothing was split again.', 'ok');
      } else if (plan.route === 'split-mix-master' || plan.route === 'mix-master') {
        mfArmForensicPath();
        mfHideStemUi();
        // A plain file is mixed with the vocal ridden. Stems brought to the desk keep the choice made there
        // (the desk hands it over with the stems).
        if (!stemsOnHand) state.mixOptions = { ...(state.mixOptions || {}), rides: true };
        const framing = typeof mfStemJobFraming === 'function' ? mfStemJobFraming(state.audit?.stemsToInspect, state.original?.duration || 0) : null;
        const lead = stemsOnHand
          ? 'Getting the stems that are already here'
          : `Splitting the song into its four parts${framing ? ` (${framing.etaLabel.replace(/^Estimate:\s*/, 'about ').replace(/\s*\(.*\)$/, '')})` : ''}`;
        say(`${lead}…`);
        try {
          await splitSongIntoStems((message) => say(`${lead}: ${message}`));
          haveParts = true;
        } catch (error) {
          if (error?.staleFile || stale()) return;
          console.error('[MixForge] one-click split failed', error);
          splitError = mfSplitFailureReason(error);
          retry = typeof mfSplitRetryKind === 'function' ? mfSplitRetryKind(file) : 'split';
          setStatus('separationStatus', `Stem separation failed: ${error.message}${typeof mfSplitRetryNote === 'function' ? mfSplitRetryNote(file) : ''}`, 'error');
        }
        if (stale()) return;
        if (haveParts) setStatus('separationStatus', stemsOnHand ? 'The stems already here are in place. Nothing was split.' : 'All four parts are separated and measured.', 'ok');
      }

      if (haveParts) {
        say('Planning the mix from the parts…');
        await buildStemPlans();
        if (stale()) return;
        renderStemPlans();
        reveal('stemPanel');
        say('Mixing: placing each part against the others, then riding the vocal…');
        const corrected = await rebuildCorrectedMix();
        if (stale()) return;
        state.corrected = corrected;
        state.correctedMetrics = measureBuffer(corrected);
        setStatus('rebuildStatus', 'Corrective mix rebuilt with source-preservation safeguards.', 'ok');
        mixSummary = mfMixSummary(globalThis.mixForgeSequential?.stages);
        prepareMastering();
        say('Mastering for release: tone, dynamics, loudness and a safe peak…');
        setStatus('masterStatus', 'Rendering tonal balance, dynamics, loudness and look-ahead limiting…', 'busy');
        try {
          await renderMasterAndVerify();
        } catch (error) {
          // The step below says why, instead of being left on "Rendering…".
          if (!error?.staleFile && !stale()) setStatus('masterStatus', `Master render failed: ${error.message}`, 'error');
          throw error;
        }
        if (stale()) return;
        setStatus('masterStatus', 'Release master rendered and measured again after limiting.', 'ok');
        if (typeof mfSelectAbPreview === 'function') mfSelectAbPreview('matched');
      } else {
        say('Mastering for release: tone, dynamics, loudness and a safe peak…');
        await mfStartQuickMaster();
        if (stale()) return;
      }

      const mastered = Boolean(state.master && state.finalMetrics);
      const gate = mastered && typeof evaluateExportGate === 'function' ? evaluateExportGate(state) : null;
      // The save in step 3 takes the parts of the last split while their links are good, once.
      const kept = state.lastSeparation;
      const canSave = Boolean(kept && kept.file === file && !kept.savedSongId && Date.now() - kept.at < 55 * 60 * 1000);
      const outcome = mfAutoRunOutcome({
        plan, suspects, problems, splitError, retry, mixSummary, mastered, gate, canSave,
        lufs: state.finalMetrics?.lufs ?? null,
        peakDb: state.masterConstraint?.truePeakDb ?? state.finalMetrics?.peakDb ?? null,
      });
      say(outcome.text, outcome.kind);
      state.oneClickRun = { route: plan.route, needsParts: plan.needsParts, splitError, mixSummary, mastered, at: Date.now() };
      (mastered ? $('previewBox') : $('masterPanel'))?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
    } catch (error) {
      if (!error?.staleFile && !stale()) {
        console.error('[MixForge] one-click run stopped', error);
        say(`Stopped: ${error.message} Nothing was changed in your file. The steps below show how far it got; you can carry on from there by hand.`, 'error');
      }
    } finally {
      // Another file ends the run on the old one; say so instead of leaving a busy line behind.
      if (stale()) {
        notice = '';
        say(state.original
          ? 'A different file was loaded, so the run on the previous one was stopped.'
          : 'The run was stopped: another file was chosen while it was going, and that file did not open.', 'warn');
      }
      unlock();
      running = false;
      sync();
    }
  }

  button.addEventListener('click', () => { void run(); });

  // A switched-off button still takes a drop. While a run is going, a dropped file (or a set of stems) is
  // turned away here, before any loader sees it, and the line says so.
  const dropzone = $('dropzone');
  dropzone?.addEventListener?.('drop', (event) => {
    if (!running) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    dropzone.classList?.remove('drag');
    notice = 'What you dropped during this run was not loaded; drop it again once the run is done.';
    show();
  }, true);

  // The button follows the loaded file: on when a mix is loaded, off while one is being read, and a new file
  // clears the last run's line.
  const previousLoadFile = loadFile;
  loadFile = async function loadFileWithOneClick(...args) {
    const before = state.file;
    loading += 1;
    sync();
    try {
      return await previousLoadFile(...args);
    } finally {
      loading -= 1;
      // The record of the last run is about the file it ran on.
      if (state.file !== before) state.oneClickRun = null;
      if (state.file !== before && !running) { notice = ''; say('', ''); }
      sync();
    }
  };
  sync();
  globalThis.MixForgeOneClick = { run };
}

if (typeof globalThis !== 'undefined') {
  globalThis.mfPlanAutoRun = mfPlanAutoRun;
  globalThis.mfMixSummary = mfMixSummary;
  globalThis.mfAutoRunOutcome = mfAutoRunOutcome;
  globalThis.mfPartList = mfPartList;
  globalThis.mfSplitFailureReason = mfSplitFailureReason;
}

if (typeof document !== 'undefined' && typeof $ === 'function') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mfInstallOneClick);
  else mfInstallOneClick();
}
