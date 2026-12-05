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
    title.textContent = 'Find and audition source-specific repairs';
    const note = document.createElement('p');
    note.textContent = 'Scan actual separated audio for time-local problems. Findings are measured hypotheses, not proof of instrument identity. Preview corrections in the original mix before mastering.';
    const scan = document.createElement('button');
    scan.type = 'button'; scan.className = 'secondary';
    scan.textContent = 'Analyze every isolated track';
    const results = document.createElement('div');
    results.setAttribute('aria-live', 'polite');
    section.append(title, note, scan, results);
    panel.append(section);
    scan.onclick = async () => {
      const mix = state.original;
      const sources = { ...state.stemBuffers };
      scan.disabled = true;
      results.textContent = 'Analyzing source regions…';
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
            button('Build repair preview', async () => {
              candidate = await mfBuildStemRegionPreview(mix, raw, finding);
              if (state.original !== mix || !card.isConnected) return;
              const before = await mfTimelineAnalyze(raw);
              const after = await mfTimelineAnalyze(candidate.stem);
              const mixBefore = measureBuffer(mix), mixAfter = measureBuffer(candidate.mix);
              status.textContent = 'Stem issue load: ' + before.issueLoad.toFixed(2) + ' → ' + after.issueLoad.toFixed(2) +
                '; mix peak: ' + mixBefore.peakDb.toFixed(1) + ' → ' + mixAfter.peakDb.toFixed(1) + ' dBFS. Audition before accepting. No changes saved.';
              audition.disabled = false;
            });
            const audition = button('Hear repaired mix', () => mfTargetPlayBuffer(candidate.mix, start, duration));
            audition.disabled = true;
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
