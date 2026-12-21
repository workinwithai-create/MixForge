'use strict';

// Pin each decoded input to its opening Studio song, including delayed exports.
const mfHistoryFiles = new WeakMap();
let mfHistoryBinding;
if (typeof window !== 'undefined' && window.parent !== window && window.addEventListener) {
  window.addEventListener('message', event => {
    if (event.source !== window.parent || !['https://studio.workinwithai.com','https://pipe-dreams-warehouse.vercel.app'].includes(event.origin)) return;
    if (event.data?.type !== 'PDS_MIX_BIND' || !event.data.token) return;
    mfHistoryBinding = {origin:event.origin,token:event.data.token};
  });
}
function mfHistory(file,kind,blob,name,bitDepth) {
  const link = mfHistoryFiles.get(file);
  if (!link || link.token !== mfHistoryBinding?.token) return;
  try {
    window.parent.postMessage({type:'PDS_MIX_HISTORY',token:link.token,kind,blob,name,bitDepth},link.origin);
  } catch (error) { console.warn('Catalog copy unavailable',error); }
}

const $ = (id) => document.getElementById(id);
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
const dbToGain = (db) => Math.pow(10, db / 20);
const gainToDb = (g) => 20 * Math.log10(Math.max(g, 1e-12));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;

const SUPA_URL = 'https://xbzypzgnwgrmmvtrmdzl.supabase.co';
const SUPA_KEY = 'sb_publishable_lhVBmqHvnAiAUR7Q7L_aQQ_BZH05ZGj';
const STEMS = ['vocals', 'bass', 'drums', 'other'];
const STEM_ALIASES = { guitars: 'other', keys: 'other' };

function normalizeStemName(stem) {
  if (stem == null || stem === '') return null;
  const actual = STEM_ALIASES[stem] || String(stem);
  return STEMS.includes(actual) ? actual : null;
}
const BANDS = [
  { name: 'Sub', lo: 20, hi: 60 },
  { name: 'Bass', lo: 60, hi: 250 },
  { name: 'Low-mids', lo: 250, hi: 500 },
  { name: 'Mids', lo: 500, hi: 2000 },
  { name: 'Presence', lo: 2000, hi: 5000 },
  { name: 'Air', lo: 5000, hi: 16000 },
];

const IS_IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const FILE_READ_TIMEOUT_MS = 180000;
const AUDIO_DECODE_TIMEOUT_MS = 180000;

const state = {
  audioCtx: null,
  file: null,
  storagePath: null,
  original: null,
  corrected: null,
  master: null,
  mixMetrics: null,
  correctedMetrics: null,
  finalMetrics: null,
  audit: null,
  stemBuffers: {},
  stemPlans: {},
  masterPlan: null,
  masterDirty: true,
  masterRevision: 0,
  exportOverride: false,
  source: null,
  analyser: null,
  meterFrame: null,
  loadToken: 0,
};

// A step that takes time (a scan, a split, a mix, a master) keeps the file it started on. Calling the guard
// throws once another file is loaded, so the step stops before it writes anything: what it worked out
// belongs to a song that is no longer on the page. The error is marked, so a button's own handler can tell
// "this run is over" from "this step failed" and say nothing about the new file.
function mfFileGuard(doing = 'this step was running') {
  const file = state.file;
  const guard = () => {
    if (state.file !== file) throw Object.assign(new Error(`A different file was loaded while ${doing}.`), { staleFile: true });
  };
  guard.stale = () => state.file !== file;
  return guard;
}

function setStatus(id, message = '', kind = '') {
  const el = $(id);
  el.textContent = message;
  el.className = `status${kind ? ` ${kind}` : ''}`;
}

function reveal(id) { $(id).classList.remove('hidden'); }
function hide(id) { $(id).classList.add('hidden'); }

function formatDuration(seconds) {
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
}

function timeoutError(message) {
  const error = new Error(message);
  error.name = 'TimeoutError';
  return error;
}

async function ensureAudioContext(resumeForPlayback = true) {
  if (!state.audioCtx) state.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  if (resumeForPlayback && state.audioCtx.state === 'suspended') {
    await Promise.race([
      state.audioCtx.resume(),
      new Promise((_, reject) => setTimeout(() => reject(timeoutError('iPhone blocked audio playback. Tap Play again.')), 8000)),
    ]);
  }
  return state.audioCtx;
}

function readFileBytes(file, onProgress) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    let settled = false;
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      callback(value);
    };
    const timer = setTimeout(() => {
      try { reader.abort(); } catch (_) {}
      const message = IS_IOS
        ? 'The file did not finish downloading from iCloud. In Files, tap and hold the song, choose Download Now, then select it again.'
        : 'The browser could not finish reading this file. Save a local copy and try again.';
      finish(reject, timeoutError(message));
    }, FILE_READ_TIMEOUT_MS);

    reader.onprogress = (event) => {
      if (event.lengthComputable && onProgress) onProgress(Math.round((event.loaded / event.total) * 100));
    };
    reader.onload = () => {
      if (!(reader.result instanceof ArrayBuffer) || reader.result.byteLength === 0) {
        finish(reject, new Error('The selected file was empty or still stored only in iCloud. Download it to this iPhone first.'));
        return;
      }
      finish(resolve, reader.result);
    };
    reader.onerror = () => finish(reject, reader.error || new Error('iPhone could not read the selected file.'));
    reader.onabort = () => finish(reject, new Error('File reading was interrupted.'));

    try { reader.readAsArrayBuffer(file); }
    catch (error) { finish(reject, error); }
  });
}

function decodeAudioDataSafe(ctx, bytes, transfer = false) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      callback(value);
    };
    const timer = setTimeout(() => {
      const message = IS_IOS
        ? 'iPhone could not decode this file in time. Export it as WAV, AIFF, MP3, or M4A and try again.'
        : 'The browser could not decode this audio file in time.';
      finish(reject, timeoutError(message));
    }, AUDIO_DECODE_TIMEOUT_MS);

    const success = (decoded) => finish(resolve, decoded);
    const failure = (error) => finish(reject, error instanceof Error ? error : new Error('Unsupported or damaged audio file.'));
    try {
      const maybePromise = ctx.decodeAudioData(transfer ? bytes : bytes.slice(0), success, failure);
      if (maybePromise && typeof maybePromise.then === 'function') maybePromise.then(success, failure);
    } catch (error) {
      failure(error);
    }
  });
}

async function loadFile(file) {
  if (!file) return;
  const historyLink = typeof mfHistoryBinding === 'undefined' ? null : mfHistoryBinding;
  const token = ++state.loadToken;
  // iOS sometimes labels an audio file video/mp4. Respect known audio extensions.
  const video = /\.(mov|mp4|m4v|webm|mkv|avi|3gp)$/i.test(file.name) ||
    (/^video\//i.test(file.type) && !/\.(wav|mp3|m4a|aac|aiff?|caf|flac|ogg)$/i.test(file.name));
  if (file.size === 0) {
    setStatus('auditStatus', 'This file is not downloaded to the phone yet. Download it in Files, then choose it again.', 'error');
    return;
  }
  if (file.size > 750 * 1024 * 1024) {
    setStatus('auditStatus', video ? 'This video is over 750 MB. Trim it or choose an audio-only copy.' : 'This file is over 750 MB. Export a standard WAV or AIFF mix first.', 'error');
    return;
  }

  stopPreview();
  const current = () => token === state.loadToken;
  const busy = message => { if (current()) setStatus('auditStatus', message, 'busy'); };
  busy(video ? 'Extracting the soundtrack on this device…' : IS_IOS ? 'Reading audio from your iPhone…' : 'Reading audio file…');
  try {
    let source = file;
    if (video && /\.(mov|mp4|m4v)$/i.test(file.name)) {
      try {
        source = await mfCameraAudio(file, current);
      } catch (error) {
        // Let the browser try other layouts (e.g. fragmented MP4) directly.
        if (error.noAudio) throw error;
      }
      if (!current()) return;
    }
    const bytes = await readFileBytes(source, percent => busy(`Reading audio… ${percent}%`));
    if (!current()) return;

    busy('Decoding audio…');
    // Do not wait for playback permission after the iPhone picker closes.
    const ctx = await ensureAudioContext(false);
    const decoded = await decodeAudioDataSafe(ctx, bytes, video);
    if (!current()) return;
    if (!decoded.length || !decoded.numberOfChannels) throw new Error('The file contained no decodable audio.');

    // Separation, checkout recovery and library saves all reuse state.file.
    // Never hand them the camera original or the video's metadata.
    if (video) {
      const wav = await encodeWav(decoded, 24, percent => busy(`Preparing soundtrack… ${percent}%`));
      if (!current()) return;
      file = new File([wav], file.name.replace(/\.[^.]+$/, '') + '.wav', { type: 'audio/wav' });
    }
    state.file = file;
    if (historyLink) {
      mfHistoryFiles.set(file,historyLink);
      mfHistory(file,'original',file,file.name);
    }
    state.original = decoded;
    state.corrected = null;
    state.master = null;
    state.masterDirty = true;
    state.masterRevision += 1;
    state.exportOverride = false;
    state.audit = null;
    // A new file starts with none of the last one's measurements, the same as the first file loaded.
    state.mixMetrics = null;
    state.correctedMetrics = null;
    state.finalMetrics = null;
    state.storagePath = null;
    state.stemBuffers = {};
    state.stemPlans = {};
    state.mixBase = null;
    resetResults();
    $('dropzone').classList.add('loaded');
    $('fileMeta').textContent = `${file.name} · ${formatDuration(decoded.duration)} · ${decoded.sampleRate / 1000} kHz · ${decoded.numberOfChannels === 1 ? 'mono' : 'stereo'}`;
    $('auditBtn').disabled = false;
    setStatus('auditStatus', video ? 'Video soundtrack ready to mix.' : 'Ready to audit.', 'ok');
  } catch (error) {
    if (token !== state.loadToken) return;
    console.error(error);
    state.file = null;
    state.original = null;
    $('auditBtn').disabled = true;
    const detail = error?.message || 'Unknown audio error';
    $('dropzone').classList.remove('loaded');
    $('fileMeta').textContent = 'No file loaded';
    const message = error?.noAudio ? detail : 'Could not read the soundtrack. Choose a video with audio, or try an M4A or WAV copy.';
    setStatus('auditStatus', video ? message : `Could not open this audio file: ${detail}`, 'error');
  }
}

function resetResults() {
  ['auditPanel', 'stemPanel', 'masterPanel', 'verifyPanel'].forEach(hide);
  // The step lines of the last file say nothing about this one: not its results, and not a step of its
  // that was still going when this file was loaded.
  for (const id of ['separationStatus', 'rebuildStatus', 'masterStatus']) setStatus(id, '', '');
  $('auditFindings').replaceChildren();
  $('stemGrid').replaceChildren();
  $('masterChain').replaceChildren();
  $('verificationList').replaceChildren();
}

$('dropzone').addEventListener('click', () => {
  // Clearing the value lets iPhone users retry the same file after a failed read.
  $('fileInput').value = '';
  $('fileInput').click();
});
$('fileInput').addEventListener('change', (event) => loadFile(event.target.files?.[0]));
for (const eventName of ['dragenter', 'dragover']) {
  $('dropzone').addEventListener(eventName, (event) => {
    event.preventDefault();
    $('dropzone').classList.add('drag');
  });
}
for (const eventName of ['dragleave', 'drop']) {
  $('dropzone').addEventListener(eventName, (event) => {
    event.preventDefault();
    $('dropzone').classList.remove('drag');
  });
}
$('dropzone').addEventListener('drop', (event) => loadFile(event.dataTransfer.files?.[0]));
