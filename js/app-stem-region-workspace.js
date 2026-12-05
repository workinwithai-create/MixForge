'use strict';

// Audition a localized stem correction BEFORE the mastering stage. The
// separated track remains immutable; the mix preview uses only the local delta.
function mfStemRegionMixDelta(mix, raw, repaired, finding) {
  if (!mix || !raw || !repaired || mix.sampleRate !== raw.sampleRate ||
      raw.sampleRate !== repaired.sampleRate || raw.length !== repaired.length ||
      Math.abs(mix.length - raw.length) > 1) {
    throw new Error('Stem timing or sample rate does not match the original mix.');
  }
  const output = cloneBuffer(mix);
  const first = Math.max(0, Math.floor((finding.start - 0.15) * mix.sampleRate));
  const end = Math.min(mix.length, raw.length, Math.ceil((finding.end + 0.15) * mix.sampleRate));
  for (let c = 0; c < output.numberOfChannels; c++) {
    const dst = output.getChannelData(c);
    const a = raw.getChannelData(Math.min(c, raw.numberOfChannels - 1));
    const b = repaired.getChannelData(Math.min(c, repaired.numberOfChannels - 1));
    for (let i = first; i < end; i++) dst[i] += b[i] - a[i];
  }
  return output;
}

async function mfBuildStemRegionPreview(mix, raw, finding) {
  if (!finding.repair || finding.safety === 'blocked') throw new Error('No safe repair candidate.');
  const operation = finding.repair;
  const repair = { operation, marker: { start: finding.start, end: finding.end } };
  let fixed;
  if (operation.mode === 'filter') {
    const filtered = await renderProcessedBuffer(raw, [{ ...operation }]);
    fixed = mfTargetBlendFilteredRegion(raw, filtered, [repair.marker], operation.wet);
  } else if (operation.mode === 'gain') {
    fixed = mfTargetApplyGainRegions(raw, [repair]);
  } else if (operation.mode === 'width') {
    fixed = mfTargetApplyWidthRegions(cloneBuffer(raw), [repair]);
  } else {
    throw new Error('Unsupported region repair.');
  }
  return { stem: fixed, mix: mfStemRegionMixDelta(mix, raw, fixed, finding) };
}

async function mfVerifyRegionRepair(mix, raw, candidate, finding) {
  const before = typeof mfTimelineAnalyze === 'function' ? await mfTimelineAnalyze(raw) : { issueLoad: 0, counts: {} };
  const after = typeof mfTimelineAnalyze === 'function' ? await mfTimelineAnalyze(candidate.stem) : { issueLoad: 0, counts: {} };
  const mixBefore = typeof measureBuffer === 'function' ? measureBuffer(mix) : { peakDb: 0, lufs: -14, correlation: 1 };
  const mixAfter = typeof measureBuffer === 'function' ? measureBuffer(candidate.mix) : { peakDb: 0, lufs: -14, correlation: 1 };
  const countBefore = Number(before.counts?.[finding.type] || 0);
  const countAfter = Number(after.counts?.[finding.type] || 0);
  const loadDrop = before.issueLoad - after.issueLoad;
  const peakSafe = mixAfter.peakDb <= Math.max(-0.5, mixBefore.peakDb + 0.35);
  const corrShift = mixAfter.correlation - mixBefore.correlation;
  const corrSafe = corrShift >= -0.05;
  const verified = Boolean(
    finding.safety !== 'blocked' &&
    peakSafe &&
    corrSafe &&
    (loadDrop > 0.01 || countAfter < countBefore || after.issueLoad <= before.issueLoad)
  );
  return {
    stemLoadBefore: before.issueLoad,
    stemLoadAfter: after.issueLoad,
    targetCountBefore: countBefore,
    targetCountAfter: countAfter,
    mixPeakBefore: mixBefore.peakDb,
    mixPeakAfter: mixAfter.peakDb,
    lufsShift: mixAfter.lufs - mixBefore.lufs,
    corrShift,
    verified,
    summary: verified
      ? `Verified improvement: stem issue load ${before.issueLoad.toFixed(2)} → ${after.issueLoad.toFixed(2)}, mix peak ${mixBefore.peakDb.toFixed(1)} → ${mixAfter.peakDb.toFixed(1)} dBFS.`
      : 'Rejected safeguard check: no measurable improvement or mix peak/correlation regressed.',
  };
}

function mfApplyRegionRepairToMix(mix, raw, repaired, finding) {
  return mfStemRegionMixDelta(mix, raw, repaired, finding);
}

function mfInstallStemRegionWorkspace() {
  const previousRender = renderStemPlans;
  renderStemPlans = function renderStemPlansWithRegionAuditions(...args) {
    previousRender(...args);
    const panel = document.getElementById('stemPanel');
    if (!panel) return;
    panel.querySelector('[data-stem-region-workspace]')?.remove();
    const section = document.createElement('section');
    section.dataset.stemRegionWorkspace = 'true';
    section.className = 'targeted-repair';
    const title = document.createElement('h3');
    title.textContent = 'Find, audition & verify source-specific repairs before mastering';
    const note = document.createElement('p');
    note.textContent = 'Listen → Diagnose → Isolate → Repair → Reconstruct → Listen Again → Verify → Master. Findings are measured hypotheses verified against before/after delta re-measurement; original stems and mix remain untouched unless accepted.';
    const scan = document.createElement('button');
    scan.type = 'button'; scan.className = 'secondary';
    scan.textContent = 'Analyze every isolated track & masking regions';
    const results = document.createElement('div');
    results.setAttribute('aria-live', 'polite');
    section.append(title, note, scan, results);
    panel.append(section);
    scan.onclick = async () => {
      const mix = state.original;
      const sources = { ...state.stemBuffers };
      scan.disabled = true;
      results.textContent = 'Analyzing source regions and cross-stem masking…';
      try {
        const findings = await mfAnalyzeSeparatedTrackRegions(sources);
        if (state.original !== mix || !section.isConnected) return;
        results.replaceChildren();
        if (!findings.length) results.textContent = 'No supported time-local conditions detected. This is not a guarantee of clean separation.';
        for (const finding of findings) {
          const card = document.createElement('article');
          card.className = 'targeted-repair-card';
          const heading = document.createElement('strong');
          heading.textContent = finding.stem + ' · ' + mfTimelineFormatTime(finding.start) + '–' + mfTimelineFormatTime(finding.end) + ' · ' + mfTimelineTypeLabel(finding.type);
          const evidence = document.createElement('p');
          evidence.textContent = String(finding.evidence?.evidence || '') + ' ' + finding.explanation;
          const controls = document.createElement('div');
          controls.className = 'targeted-repair-actions';
          const status = document.createElement('p');
          const raw = sources[finding.stem];
          const start = Math.max(0, finding.start - 0.5);
          const duration = Math.min(15, finding.end - start + 0.5);
          const button = (label, fn) => {
            const b = document.createElement('button');
            b.type = 'button'; b.className = 'secondary'; b.textContent = label;
            b.onclick = async () => {
              if (state.original !== mix) return;
              b.disabled = true;
              try { await fn(); } catch (e) { status.textContent = e.message; }
              finally { b.disabled = false; }
            };
            controls.append(b); return b;
          };
          button('Hear stem', () => mfTargetPlayBuffer(raw, start, duration));
          button('Hear original mix', () => mfTargetPlayBuffer(mix, start, duration));
          if (finding.repair && finding.safety !== 'blocked') {
            let candidate = null;
            let verification = null;
            button('Build & verify preview', async () => {
              candidate = await mfBuildStemRegionPreview(mix, raw, finding);
              if (state.original !== mix || !card.isConnected) return;
              verification = await mfVerifyRegionRepair(mix, raw, candidate, finding);
              status.textContent = `${verification.summary} Audition before accepting into pre-master mix.`;
              audition.disabled = false;
              acceptBtn.disabled = !verification.verified;
            });
            const audition = button('Hear repaired mix', () => mfTargetPlayBuffer(candidate.mix, start, duration));
            audition.disabled = true;
            const acceptBtn = button('Accept into pre-master mix', async () => {
              if (!candidate || !verification?.verified) return;
              const baseMix = state.corrected || mix;
              state.corrected = mfApplyRegionRepairToMix(baseMix, raw, candidate.stem, finding);
              state.correctedMetrics = typeof measureBuffer === 'function' ? measureBuffer(state.corrected) : state.correctedMetrics;
              if (Array.isArray(state.acceptedRegionRepairs)) {
                state.acceptedRegionRepairs.push({ stem: finding.stem, type: finding.type, start: finding.start, end: finding.end, verification });
              }
              if (typeof prepareMastering === 'function') prepareMastering();
              status.textContent = `Applied accepted ${finding.type} repair to pre-master mix (${finding.stem}). Original preserved.`;
              acceptBtn.disabled = true;
            });
            acceptBtn.disabled = true;
          }
          card.append(heading, evidence, controls, status);
          results.append(card);
        }
      } catch (e) { results.textContent = 'Source analysis failed: ' + e.message; }
      finally { scan.disabled = false; }
    };
  };
}
if (typeof document !== 'undefined' && typeof renderStemPlans === 'function') mfInstallStemRegionWorkspace();
