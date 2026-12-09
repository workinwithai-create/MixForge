'use strict';
function fallbackMixAudit(metrics, notes, targetLufs) {
  const findings = [];
  const add = (severity, stage, problem, evidence, action, stem = null) => findings.push({ severity, stage, problem, evidence, action, stem });
  if (metrics.clipPercent > 0.001 || metrics.peakDb > -0.1) add('high', 'mix', 'Clipped or overloaded source', `${metrics.clipPercent.toFixed(3)}% of frames touch digital full scale; sample peak is ${metrics.peakDb.toFixed(2)} dBFS.`, 'Repairing distortion after the fact is limited. Lower the mix bus before export or use a clean pre-limiter bounce.');
  if (Math.abs(metrics.dcOffset) > 0.003) add('medium', 'mix', 'DC offset', `Average waveform offset is ${(metrics.dcOffset * 100).toFixed(2)}%.`, 'Remove DC before compression or limiting so the waveform has equal headroom in both directions.');
  const centerMud = band(metrics, 'Low-mids') - band(metrics, 'Mids');
  if (centerMud > 7) add('medium', 'mix', 'Center low-mid congestion', `Center low-mids are ${centerMud.toFixed(1)} dB above the mids.`, 'Inspect vocals, guitars/keys and bass separately instead of cutting the entire mix.', 'vocals');
  const presenceGap = band(metrics, 'Low-mids') - band(metrics, 'Presence');
  if (presenceGap > 14) add('medium', 'mix', 'Lead clarity is masked', `Center presence is ${presenceGap.toFixed(1)} dB below the low-mids.`, 'Isolate the vocal and determine whether it needs level, subtractive low-mid EQ, or presence EQ.', 'vocals');
  const subExcess = band(metrics, 'Sub') - band(metrics, 'Bass');
  if (subExcess > 2.5) add('medium', 'mix', 'Sub energy is consuming headroom', `Sub energy is ${subExcess.toFixed(1)} dB above the bass band.`, 'Inspect the bass stem before applying a broad master-bus cut.', 'bass');
  const sideMud = band(metrics, 'Low-mids', true) - band(metrics, 'Mids', true);
  if (sideMud > 8) add('medium', 'mix', 'Wide low-mid smear', `Side-channel low-mids are ${sideMud.toFixed(1)} dB above side mids.`, 'Inspect residual other (guitars/keys/ambience share this Demucs bucket) and clean the source of the width.', 'other');
  const sibDelta = metrics.sibilance.p95Db - metrics.sibilance.medianDb;
  if (metrics.sibilance.flares > metrics.sibilance.frames * 0.05 && sibDelta > 7) add('medium', 'mix', 'Sibilance or cymbal spikes', `${metrics.sibilance.flares} high-frequency flares rise ${sibDelta.toFixed(1)} dB above the normal top end.`, 'Separate vocals first; use dynamic de-essing only on the stem that creates the flare.', 'vocals');
  if (metrics.correlation < 0.15) add('high', 'mix', 'Mono compatibility risk', `Stereo correlation is ${metrics.correlation.toFixed(2)}.`, 'Inspect residual other and ambience for polarity or excessive decorrelation.', 'other');
  if (metrics.crestDb < 8) add('high', 'mix', 'Dynamics already over-controlled', `Crest factor is only ${metrics.crestDb.toFixed(1)} dB.`, 'Do not add mastering compression. Return to a less-limited mix if punch and transients are missing.');
  if (metrics.lra > 15) add('low', 'master', 'Very wide macro-dynamics', `Approximate loudness range is ${metrics.lra.toFixed(1)} LU.`, 'Use gentle automation or compression only if sections fail to translate consistently.');
  const stemsToInspect = [...new Set(findings.map((f) => f.stem).filter(Boolean))];
  if (!stemsToInspect.length && findings.some((f) => f.stage === 'mix')) stemsToInspect.push('other');
  const penalty = findings.reduce((sum, f) => sum + (f.severity === 'high' ? 18 : f.severity === 'medium' ? 10 : 5), 0);
  const readinessScore = clamp(Math.round(96 - penalty), 20, 98);
  const summary = findings.length
    ? `The mix has ${findings.filter((f) => f.stage === 'mix').length} corrective issue${findings.filter((f) => f.stage === 'mix').length === 1 ? '' : 's'} to address before mastering. The mastering stage should stay conservative until those source-level problems are repaired.`
    : 'No major source-level defects were detected. The song can move directly into conservative release mastering.';
  return { readinessScore, summary, findings, stemsToInspect, targetLufs, notes };
}

function validateAudit(value, fallback) {
  if (!value || typeof value !== 'object') return fallback;
  const findings = Array.isArray(value.findings) ? value.findings.slice(0, 12).map((f) => ({
    severity: ['high', 'medium', 'low'].includes(f.severity) ? f.severity : 'medium',
    stage: f.stage === 'master' ? 'master' : 'mix',
    problem: String(f.problem || 'Mix issue').slice(0, 120),
    evidence: String(f.evidence || '').slice(0, 400),
    action: String(f.action || '').slice(0, 500),
    stem: typeof normalizeStemName === 'function' ? normalizeStemName(f.stem) : (STEMS.includes(f.stem) ? f.stem : null),
  })) : fallback.findings;
  const requestedStems = Array.isArray(value.stemsToInspect) ? value.stemsToInspect : [];
  const stemsToInspect = [...new Set(requestedStems.map((stem) => (
    typeof normalizeStemName === 'function' ? normalizeStemName(stem) : (STEMS.includes(stem) ? stem : null)
  )).filter(Boolean))];
  const measuredFacts = (fallback.findings || []).filter((finding) => /clip|overload|peak|correlation|mono|dc offset|lufs/i.test(`${finding.problem} ${finding.evidence}`));
  const mergedFindings = Array.isArray(value.findings)
    ? [...measuredFacts.filter((fact) => !findings.some((item) => item.problem === fact.problem)), ...findings]
    : fallback.findings;
  return {
    readinessScore: fallback.readinessScore,
    summary: String(value.summary || fallback.summary).slice(0, 700),
    findings: mergedFindings,
    stemsToInspect: stemsToInspect.length ? stemsToInspect : fallback.stemsToInspect,
    aiUsed: true,
    aiFindingsAdded: Array.isArray(value.findings) ? findings.length : 0,
  };
}

// The scan as one callable step: measure, run the listening pass if it is available, show the result.
// Returns the audit, or null if the scan failed (the reason is already on screen) or another file was
// loaded while it ran (nothing is written about that file, and nothing is said).
async function runMixScan({ scroll = true } = {}) {
  if (!state.original) return null;
  const sameFile = mfFileGuard('this one was being scanned');
  const original = state.original;
  $('auditBtn').disabled = true;
  setStatus('auditStatus', 'Measuring loudness, spectrum, dynamics, stereo field, clipping and translation risks…', 'busy');
  await sleep(30);
  try {
    sameFile();
    const metrics = measureBuffer(original);
    state.mixMetrics = metrics;
    const notes = $('notes').value.trim();
    const targetLufs = Number($('targetLufs').value);
    const fallback = fallbackMixAudit(metrics, notes, targetLufs);
    let audit = fallback;
    try {
      const listeningStatus = typeof probeListeningStatus === 'function'
        ? await probeListeningStatus()
        : { listeningConfigured: null };
      sameFile();
      if (listeningStatus.listeningConfigured === false) {
        throw Object.assign(new Error('GEMINI_API_KEY is not configured.'), { status: 400 });
      }
      setStatus('auditStatus', 'Building a compact listening excerpt from loudest/problem windows…', 'busy');
      const listeningClip = typeof buildListeningClip === 'function'
        ? await buildListeningClip(original, { markers: state.timelineAnalysis?.markers })
        : null;
      sameFile();
      if (!listeningClip) throw new Error('Listening clip unavailable');
      setStatus('auditStatus', 'Gemini is listening to the mix excerpt — not a vocal performance take…', 'busy');
      const ai = await requestAI({ phase: 'mix', metrics, notes, targetLufs, listeningClip }, {
        onRetry() {
          if (!sameFile.stale()) setStatus('auditStatus', 'Listening pass is retrying after a timeout…', 'busy');
        },
      });
      sameFile();
      audit = validateAudit(ai, fallback);
      const statusText = typeof auditCompleteStatusMessage === 'function'
        ? auditCompleteStatusMessage(audit)
        : 'Audit complete. Measurements kept as facts.';
      setStatus('auditStatus', statusText, 'ok');
    } catch (error) {
      if (error?.staleFile) throw error;
      // The listening pass can take a while to fail. The measurements are only this file's.
      sameFile();
      console.warn('Listening pass unavailable; using measured rule engine.', error);
      setStatus('auditStatus', aiFallbackStatusMessage(error), 'warn');
    }
    state.audit = audit;
    renderAudit(audit, metrics);
    reveal('auditPanel');
    if (scroll) $('auditPanel').scrollIntoView({ behavior: 'smooth', block: 'start' });
    // renderAudit is wrapped by later scripts and may refine the audit; hand back what is on screen.
    return state.audit || audit;
  } catch (error) {
    if (error?.staleFile) return null;
    console.error(error);
    setStatus('auditStatus', `Audit failed: ${error.message}`, 'error');
    return null;
  } finally {
    // The button belongs to whatever is loaded now: off if the file that replaced this one did not open.
    $('auditBtn').disabled = !state.original;
  }
}

$('auditBtn').addEventListener('click', () => { void runMixScan(); });

function renderMetrics(containerId, metrics) {
  const items = [
    ['LUFS', metrics.lufs.toFixed(1)],
    ['Sample peak', `${metrics.peakDb.toFixed(2)} dBFS`],
    ['Crest factor', `${metrics.crestDb.toFixed(1)} dB`],
    ['Loudness range', `${metrics.lra.toFixed(1)} LU`],
    ['Stereo correlation', metrics.correlation.toFixed(2)],
    ['Side / mid energy', `${metrics.widthDb.toFixed(1)} dB`],
  ];
  const root = $(containerId);
  root.replaceChildren(...items.map(([label, value]) => {
    const card = document.createElement('div'); card.className = 'metric';
    const b = document.createElement('b'); b.textContent = value;
    const span = document.createElement('span'); span.textContent = label;
    card.append(b, span); return card;
  }));
}

function renderAudit(audit, metrics) {
  $('readinessScore').textContent = Math.round(audit.readinessScore);
  $('auditSummary').textContent = audit.summary;
  renderMetrics('mixMetrics', metrics);
  const root = $('auditFindings');
  root.replaceChildren();
  for (const finding of audit.findings) {
    const card = document.createElement('article'); card.className = `finding ${finding.severity}`;
    const top = document.createElement('div'); top.className = 'finding-top';
    const title = document.createElement('h3'); title.textContent = finding.problem;
    const badge = document.createElement('span'); badge.className = 'badge'; badge.textContent = `${finding.stage}${finding.stem ? ` · ${finding.stem}` : ''}`;
    top.append(title, badge);
    const evidence = document.createElement('p'); evidence.textContent = finding.evidence;
    const action = document.createElement('p'); action.className = 'action'; action.textContent = `Fix: ${finding.action}`;
    card.append(top, evidence, action); root.append(card);
  }
  if (audit.stemsToInspect.length) {
    reveal('separateActions');
    $('stemListLabel').textContent = `Required: ${audit.stemsToInspect.join(', ')}`;
  } else {
    hide('separateActions');
    state.corrected = state.original;
    prepareMastering();
  }
}

async function uploadOriginal() {
  if (state.storagePath) return state.storagePath;
  if (!state.file) throw new Error('No source file is loaded.');
  const safeName = state.file.name.replace(/[^a-z0-9._-]/gi, '_').slice(-120) || 'mix.wav';
  const id = (crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`).replace(/[^a-z0-9-]/gi, '');
  const path = `uploads/${id}-${safeName}`;
  const response = await fetch(`${SUPA_URL}/storage/v1/object/audio/${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${SUPA_KEY}`,
      apikey: SUPA_KEY,
      'Content-Type': state.file.type || 'application/octet-stream',
      'x-upsert': 'false',
    },
    body: state.file,
  });
  if (!response.ok) throw new Error(`Private audio upload failed (${response.status}): ${(await response.text()).slice(0, 220)}`);
  state.storagePath = path;
  return path;
}

async function callStemFunction(body) {
  const response = await fetch(`${SUPA_URL}/functions/v1/separate-stem`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${SUPA_KEY}`, apikey: SUPA_KEY },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  // The status tells an answer from the service ("no") apart from a connection that dropped.
  if (!response.ok || !data.ok) throw Object.assign(new Error(data.error || `Stem service failed (${response.status})`), { status: response.status });
  return data;
}

async function separateRequiredStems(stems, onProgress) {
  onProgress('Uploading the unreleased mix to private storage…');
  const storagePath = await uploadOriginal();
  onProgress(`Starting separation for ${stems.join(', ')}…`);
  const started = await callStemFunction({ action: 'start', storagePath, stems });
  for (let attempt = 0; attempt < 90; attempt++) {
    await sleep(2500);
    const status = await callStemFunction({ action: 'status', jobId: started.jobId, stems, storagePath });
    if (status.status === 'SUCCEEDED') return status.outputs;
    if (status.status === 'FAILED') throw new Error(status.error || 'The separation provider reported a failed job.');
    onProgress(`Separating stems… ${status.status || 'processing'} (${Math.min(99, Math.round((attempt + 1) / 90 * 100))}%)`);
  }
  throw new Error('Stem separation timed out. Try again with a shorter or lossless source file.');
}

// A split is paid for once. Two things are remembered for the file a split was started on, so that trying
// again never starts, or counts, a second one when the first can still be used:
//   state.splitResult        the links a finished split returned (they stay good for about an hour)
//   state.pendingSeparation  a split the page stopped waiting for; the job itself carries on (app-upload.js)
const MF_SPLIT_LINKS_MS = 55 * 60 * 1000;
const MF_SPLIT_RESUME_MS = 40 * 60 * 1000;

// What trying the split again would do for this file: 'fetch' the parts of a finished split again,
// 'resume' the split that is still running, or start a new 'split'.
function mfSplitRetryKind(file = state.file) {
  const done = state.splitResult;
  if (file && done && done.file === file && Date.now() - done.at < MF_SPLIT_LINKS_MS) return 'fetch';
  const pending = state.pendingSeparation;
  if (file && pending && pending.file === file && Date.now() - pending.startedAt < MF_SPLIT_RESUME_MS) return 'resume';
  return 'split';
}

function mfSplitRetryNote(file = state.file) {
  const kind = mfSplitRetryKind(file);
  if (kind === 'fetch') return ' The song itself is already split: trying again only fetches the parts again, and no more stems are counted.';
  if (kind === 'resume') return ' The split may still be running: trying again picks the same one up, and no more stems are counted.';
  return '';
}

// The split as one callable step: one job, all four parts, each downloaded, decoded and lined up with the
// loaded mix, then put in state.stemBuffers. Throws if the job fails, any part is missing, or another file is
// loaded meanwhile (nothing is put on that file).
async function splitSongIntoStems(onProgress = () => {}) {
  // One split at a time, whichever button asked for it: two would be two jobs for one song.
  if (state.splitInFlight) throw new Error('A split is already running. Wait for it to finish.');
  const sameFile = mfFileGuard('this one was being split');
  const file = state.file;
  const original = state.original;
  const progress = (message) => { if (!sameFile.stale()) onProgress(message); };
  state.splitInFlight = true;
  try {
    const asked = state.audit?.stemsToInspect || [];
    // A song is split once, into all four parts. The splitter computes all four on every job anyway;
    // keeping only the ones the scan pointed at left saved songs that could not be put back together.
    if (state.audit && !state.audit.stemSuspects) state.audit.stemSuspects = [...asked];
    const stems = ['vocals', 'drums', 'bass', 'other'];
    if (state.audit) state.audit.stemsToInspect = stems;
    // The parts of an earlier split are let go before new ones arrive: eight decoded parts at once is more
    // than a phone holds. So a split that fails leaves none behind, never half a song.
    state.stemBuffers = {};
    let outputs;
    const earlier = mfSplitRetryKind(file) === 'fetch' && stems.every((stem) => state.splitResult.outputs[stem]) ? state.splitResult : null;
    if (earlier) {
      progress('This song is already split. Fetching its parts again; nothing more is split or counted…');
      outputs = earlier.outputs;
      state.separationInfo = earlier.info;
    } else {
      state.splitResult = null;
      outputs = await separateRequiredStems(stems, progress);
      sameFile();
      // Links to a finished split. Stems already on the desk are handed over from memory and never cost a split.
      if (stems.every((stem) => /^https?:/i.test(String(outputs?.[stem] || '')))) {
        state.splitResult = { file, outputs: { ...outputs }, at: Date.now(), info: state.separationInfo || null };
      }
    }
    // Separation can take several minutes. By the time it finishes, Safari's
    // original tap permission has expired. Decoding does not need playback,
    // so keep the AudioContext suspended and resume only from the Play button.
    const ctx = await ensureAudioContext(false);
    const decoded = {};
    try {
      for (const stem of stems) {
        const url = outputs?.[stem];
        if (!url) throw new Error(`The separation job did not return a ${stem} stem.`);
        progress(`Downloading and measuring ${stem}…`);
        const response = await fetch(url);
        sameFile();
        if (!response.ok) throw Object.assign(new Error(`Could not download ${stem} (${response.status}).`), { linksDead: response.status < 500 });
        const bytes = await response.arrayBuffer();
        sameFile();
        const buffer = await decodeAudioDataSafe(ctx, bytes);
        // The splitter may work at another sample rate: each part is brought to the rate and length of the mix
        // it came from. Only the parts decoded here are touched; no other decode on the page is.
        decoded[stem] = typeof resampleBufferToOriginal === 'function' ? await resampleBufferToOriginal(buffer, original) : buffer;
        sameFile();
      }
    } catch (error) {
      // Links that answer "no" are of no further use. A dropped connection says nothing about them, so they
      // are kept and the next try fetches from them again.
      if (error?.linksDead && state.splitResult?.file === file) state.splitResult = null;
      throw error;
    }
    // Only a complete set is put on the page.
    state.stemBuffers = decoded;
    return stems;
  } finally {
    state.splitInFlight = false;
  }
}

$('separateBtn').addEventListener('click', async () => {
  const asked = state.audit?.stemsToInspect || [];
  if (!asked.length) return;
  const sameFile = mfFileGuard('its parts were being measured');
  $('separateBtn').disabled = true;
  setStatus('separationStatus', 'Preparing stem separation…', 'busy');
  try {
    await splitSongIntoStems((message) => setStatus('separationStatus', message, 'busy'));
    await buildStemPlans();
    sameFile();
    renderStemPlans();
    reveal('stemPanel');
    $('stemPanel').scrollIntoView({ behavior: 'smooth', block: 'start' });
    setStatus('separationStatus', 'Required stems are isolated and measured. Review the source-level repairs below.', 'ok');
  } catch (error) {
    // Another file was loaded: this run is over, and nothing is said about it on that file's page.
    if (error?.staleFile) return;
    console.error(error);
    setStatus('separationStatus', `Stem separation failed: ${error.message}${mfSplitRetryNote()}`, 'error');
  } finally {
    $('separateBtn').disabled = false;
  }
});
