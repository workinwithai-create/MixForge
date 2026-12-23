'use strict';
function writeString(view, offset, string) { for (let i = 0; i < string.length; i++) view.setUint8(offset + i, string.charCodeAt(i)); }

function evaluateExportGate(snapshot) {
  const current = snapshot && typeof snapshot === 'object' ? snapshot : {};
  if (!current.master) {
    return { allow: false, reason: 'no-master', verified: false, clipFail: false, tpFail: false, monoWarn: false, message: 'There is no rendered master to export. Render it first.' };
  }
  if (current.masterDirty) {
    return { allow: false, reason: 'dirty', verified: false, clipFail: false, tpFail: false, monoWarn: false, message: 'This master is out of date. Render the release master again before exporting.' };
  }
  const metrics = current.finalMetrics || {};
  const clipFail = Number(metrics.clipPercent) > 0.001 || Number(metrics.peakDb) > -0.1;
  const ceiling = Number(current.masterPlan?.truePeakCeilingDb ?? current.masterPlan?.ceilingDb ?? -1);
  const truePeak = Number(current.masterConstraint?.truePeakDb ?? metrics.peakDb);
  const tpFail = Number.isFinite(truePeak) && Number.isFinite(ceiling) && truePeak > ceiling + 0.05;
  const monoWarn = Number.isFinite(Number(metrics.correlation)) && Number(metrics.correlation) < 0.15;
  const verified = !clipFail && !tpFail && !monoWarn;
  if ((clipFail || tpFail) && !current.exportOverride) {
    const bits = [];
    if (clipFail) bits.push('clipping');
    if (tpFail) bits.push('true-peak over ceiling');
    return {
      allow: false,
      reason: 'safety',
      verified: false,
      clipFail,
      tpFail,
      monoWarn,
      message: `Export blocked: ${bits.join(' and ')}. Check the override if you still want this file.`,
    };
  }
  return { allow: true, reason: 'ok', verified, clipFail, tpFail, monoWarn, message: '' };
}

function syncExportUi(snapshot = state) {
  const gate = evaluateExportGate(snapshot);
  if (mfActiveExport && (!gate.allow || !mfExportMatches(mfActiveExport, snapshot))) mfClearExport();
  const button = $('exportBtn');
  const box = $('exportSafety');
  const msg = $('exportSafetyMsg');
  if (button) button.textContent = gate.verified ? 'Download verified release WAV' : 'Download release WAV';
  if (box && msg) {
    if (gate.clipFail || gate.tpFail) {
      box.classList.remove('hidden');
      const bits = [];
      if (gate.clipFail) bits.push('clipping');
      if (gate.tpFail) bits.push('true-peak over the safety ceiling');
      msg.textContent = `Hard check failed: ${bits.join(' and ')}. Export is blocked unless you explicitly override.`;
    } else {
      box.classList.add('hidden');
    }
  }
  return gate;
}

async function encodeWav(buffer, bitDepth, onProgress) {
  const channels = buffer.numberOfChannels, length = buffer.length, sampleRate = buffer.sampleRate;
  const bytesPerSample = bitDepth === 24 ? 3 : 2;
  const dataSize = length * channels * bytesPerSample;
  const arrayBuffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(arrayBuffer);
  writeString(view, 0, 'RIFF'); view.setUint32(4, 36 + dataSize, true); writeString(view, 8, 'WAVE'); writeString(view, 12, 'fmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, channels, true); view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channels * bytesPerSample, true); view.setUint16(32, channels * bytesPerSample, true); view.setUint16(34, bitDepth, true);
  writeString(view, 36, 'data'); view.setUint32(40, dataSize, true);
  const channelData = Array.from({ length: channels }, (_, c) => buffer.getChannelData(c));
  const chunk = 131072;
  let offset = 44;
  for (let start = 0; start < length; start += chunk) {
    const end = Math.min(length, start + chunk);
    for (let i = start; i < end; i++) {
      for (let c = 0; c < channels; c++) {
        let sample = clamp(channelData[c][i], -1, 1);
        if (bitDepth === 24) {
          let value = Math.round(sample < 0 ? sample * 0x800000 : sample * 0x7fffff);
          if (value < 0) value += 0x1000000;
          view.setUint8(offset++, value & 0xff); view.setUint8(offset++, (value >> 8) & 0xff); view.setUint8(offset++, (value >> 16) & 0xff);
        } else {
          const dither = (Math.random() - Math.random()) / 65536;
          sample = clamp(sample + dither, -1, 1);
          view.setInt16(offset, Math.round(sample < 0 ? sample * 0x8000 : sample * 0x7fff), true); offset += 2;
        }
      }
    }
    onProgress?.(Math.round(end / length * 100));
    await sleep(0);
  }
  return new Blob([arrayBuffer], { type: 'audio/wav' });
}

// A WAV awaiting a fresh iPhone tap belongs to exactly one render. The same check
// protects a slow encode while the musician changes files or renders another pass.
let mfActiveExport = null;
const mfExportDepth = () => Number($('bitDepth').value) === 16 ? 16 : 24;
function mfExportMatches(job, snapshot = state) {
  return job === mfActiveExport && job.master === snapshot.master && job.file === snapshot.file
    && job.revision === snapshot.masterRevision && job.bitDepth === mfExportDepth();
}

function mfClearExport() {
  if (!mfActiveExport) return;
  mfActiveExport = null;
  globalThis.MixForgePendingExport = null;
  if (exportSaveBtn) {
    exportSaveBtn.hidden = true;
    delete exportSaveBtn.dataset.filename;
  }
  $('exportBtn').disabled = !state.master || state.masterDirty;
  setStatus('exportStatus', '');
}

function mfCanDeliver(job) {
  if (job !== mfActiveExport) return false;
  const gate = evaluateExportGate(state);
  if (!mfExportMatches(job) || !gate.allow) {
    mfClearExport();
    setStatus('exportStatus', gate.message || 'The release changed. Encode the WAV again.', 'warn');
    return false;
  }
  if (!globalThis.MixForgeHub?.requireEntitlement?.('export')?.ok) {
    mfClearExport();
    setStatus('exportStatus', 'Check your MixForge license, then download the WAV again.', 'error');
    return false;
  }
  return true;
}

$('bitDepth')?.addEventListener?.('change', mfClearExport);
if (typeof resetResults === 'function') {
  const resetBeforeExport = resetResults;
  resetResults = function resetWithExport(...args) {
    mfClearExport();
    return resetBeforeExport(...args);
  };
}

$('exportBtn').addEventListener('click', async () => {
  mfClearExport();
  const gate = evaluateExportGate(state);
  if (!gate.allow) {
    setStatus('exportStatus', gate.message, 'error');
    syncExportUi(state);
    return;
  }
  const license = (globalThis.MixForgeHub && typeof MixForgeHub.requireEntitlement === 'function')
    ? MixForgeHub.requireEntitlement('export')
    : { ok: false, reason: 'login', redirectUrl: 'https://workinwithai.com/#pricing' };
  if (!license.ok && !globalThis.MixForgeHub) {
    // The license client did not load at all: fail closed, and say so as the fault it is.
    setStatus('exportStatus', `Release WAV download needs a MixForge or Forge Pass license (${license.reason}).`, 'error');
    if (license.redirectUrl && globalThis.location && typeof globalThis.location.href === 'string') {
      globalThis.location.href = license.redirectUrl;
    }
    return;
  }
  if (!license.ok) {
    // The master has been heard; this is where the license is asked for. The loaded song is put aside in
    // this browser first (app-keep-song.js), so it is here again when they come back from checkout.
    setStatus('exportStatus', `Downloading the WAV needs a MixForge ($9/mo) or Forge Pass ($24/mo) license. Opening ${license.reason === 'login' ? 'sign-in' : 'checkout'} — your song will be here when you come back.`, 'warn');
    if (typeof globalThis.MixForgeHub?.startCheckout === 'function') {
      void globalThis.MixForgeHub.startCheckout('mix-monthly');
    } else if (license.redirectUrl && globalThis.location && typeof globalThis.location.href === 'string') {
      globalThis.location.href = license.redirectUrl;
    }
    return;
  }
  const { file, master, masterRevision: revision } = state;
  const bitDepth = mfExportDepth();
  const job = { file, master, revision, bitDepth };
  mfActiveExport = job;
  $('exportBtn').disabled = true;
  setStatus('exportStatus', 'Encoding release WAV…', 'busy');
  try {
    const blob = await encodeWav(master, bitDepth, (percent) => {
      if (mfExportMatches(job)) setStatus('exportStatus', `Encoding ${bitDepth}-bit WAV… ${percent}%`, 'busy');
    });
    if (!mfCanDeliver(job)) return;
    const base = (file?.name || 'mix').replace(/\.[^.]+$/, '').replace(/[^a-z0-9._-]/gi, '_');
    const filename = `${base}-mixforge-release-${bitDepth}bit.wav`;
    if (mfNeedsSaveGesture()) {
      mfStagePhoneExport(blob, filename, gate, job);
      return;
    }
    await mfDeliverWav(blob, filename, job);
    if (mfExportMatches(job)) setStatus('exportStatus', gate.verified ? 'Verified release WAV exported.' : 'Release WAV exported. Hard checks did not all pass.', gate.verified ? 'ok' : 'warn');
  } catch (error) {
    if (!mfExportMatches(job)) return;
    console.error(error);
    setStatus('exportStatus', `Export failed: ${error.message}`, 'error');
  } finally {
    if (job === mfActiveExport) {
      $('exportBtn').disabled = !state.master || state.masterDirty;
      if (!globalThis.MixForgePendingExport) mfActiveExport = null;
    }
  }
});

function mfNeedsSaveGesture() {
  try {
    const ua = navigator.userAgent || '';
    const ios = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const narrow = window.matchMedia && window.matchMedia('(max-width: 660px)').matches;
    return Boolean(ios || narrow);
  } catch (_) {
    return false;
  }
}

function mfStagePhoneExport(blob, filename, gate, job) {
  const save = $('exportSaveBtn');
  if (save) {
    save.hidden = false;
    save.disabled = false;
    save.dataset.filename = filename;
    save.textContent = 'Save release WAV to Files';
  }
  globalThis.MixForgePendingExport = { blob, filename, verified: Boolean(gate.verified), job };
  const note = gate.verified ? 'Verified WAV is ready.' : 'WAV is ready. Hard checks did not all pass.';
  setStatus('exportStatus', `${note} Tap Save release WAV to Files — iPhone drops the download if it is not a fresh tap after encoding.`, 'warn');
}

async function mfDeliverWav(blob, filename, job) {
  try {
    if (typeof File === 'function' && typeof navigator !== 'undefined' && navigator.canShare) {
      const file = new File([blob], filename, { type: 'audio/wav' });
      if (navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: filename });
        return 'share';
      }
    }
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    // A rejected share may settle after the user has switched to a different song.
    if (!mfCanDeliver(job)) return;
  }
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  return 'anchor';
}

const exportSaveBtn = $('exportSaveBtn');
if (exportSaveBtn && exportSaveBtn.addEventListener) {
  exportSaveBtn.addEventListener('click', async () => {
    const pending = globalThis.MixForgePendingExport;
    if (!pending?.blob) {
      setStatus('exportStatus', 'Encode the release WAV first, then save it.', 'error');
      return;
    }
    if (!mfCanDeliver(pending.job)) return;
    exportSaveBtn.disabled = true;
    try {
      const mode = await mfDeliverWav(pending.blob, pending.filename, pending.job);
      if (!mfExportMatches(pending.job)) return;
      setStatus('exportStatus', mode === 'share' ? 'Share sheet opened. Save the WAV to Files.' : 'Release WAV download started.', pending.verified ? 'ok' : 'warn');
    } catch (error) {
      if (!mfExportMatches(pending.job)) return;
      if (error && error.name === 'AbortError') {
        setStatus('exportStatus', 'Save cancelled. The WAV is still ready.', 'warn');
      } else {
        setStatus('exportStatus', `Save failed: ${error.message}`, 'error');
      }
    } finally {
      if (pending === globalThis.MixForgePendingExport) exportSaveBtn.disabled = false;
    }
  });
}

if ($('exportOverride')) {
  $('exportOverride').addEventListener('change', (event) => {
    state.exportOverride = Boolean(event.target.checked);
    syncExportUi(state);
  });
}

if (typeof globalThis !== 'undefined') {
  globalThis.evaluateExportGate = evaluateExportGate;
  globalThis.syncExportUi = syncExportUi;
}
