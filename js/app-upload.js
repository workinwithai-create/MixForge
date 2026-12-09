'use strict';

// MixForge 2.0.1 large-source handling.
// The full-resolution source remains in browser memory for analysis/rebuild.
// Storage receives only a temporary, size-safe PCM proxy for separation.

const SEPARATION_OBJECT_BUDGET = 45 * 1024 * 1024;
const FORENSIC_SEPARATION_REQUEST = Object.freeze({ engine: 'auto', mode: 'quality' });
const SEPARATION_POLL_INTERVAL_MS = 2500;
const SEPARATION_MAX_POLLS = 240;

function uploadWithTus(file, path, onProgress) {
  if (!window.tus?.Upload) throw new Error('Large-file upload engine did not load. Refresh the page and try again.');
  return new Promise((resolve, reject) => {
    const upload = new window.tus.Upload(file, {
      endpoint: `${SUPA_URL}/storage/v1/upload/resumable`,
      retryDelays: [0, 1000, 3000, 5000, 10000],
      chunkSize: 6 * 1024 * 1024,
      removeFingerprintOnSuccess: true,
      headers: {
        Authorization: `Bearer ${SUPA_KEY}`,
        apikey: SUPA_KEY,
        'x-upsert': 'false',
      },
      metadata: {
        bucketName: 'audio',
        objectName: path,
        contentType: file.type || 'application/octet-stream',
        cacheControl: '3600',
      },
      onError(error) {
        reject(new Error(`Resumable private upload failed: ${error?.message || error}`));
      },
      onProgress(bytesUploaded, bytesTotal) {
        if (!bytesTotal) return;
        const percent = Math.max(1, Math.min(100, Math.round(bytesUploaded / bytesTotal * 100)));
        onProgress?.(`Uploading private separation proxy… ${percent}%`);
      },
      onSuccess() { resolve(path); },
    });
    upload.findPreviousUploads().then((previous) => {
      if (previous.length) upload.resumeFromPreviousUpload(previous[0]);
      upload.start();
    }).catch(reject);
  });
}

function chooseProxyFormat(buffer) {
  const duration = Math.max(1, buffer.duration);
  const candidates = [44100, 40000, 36000, 32000, 28000, 24000, 22050, 18000, 16000];
  for (const channels of [Math.min(2, buffer.numberOfChannels), 1]) {
    for (const sampleRate of candidates) {
      const estimated = 44 + Math.ceil(duration * sampleRate) * channels * 2;
      if (estimated <= SEPARATION_OBJECT_BUDGET) return { sampleRate, channels, estimated };
    }
  }
  throw new Error('This recording is too long for the separation service. Export the song in sections shorter than about 20 minutes.');
}

async function renderSeparationProxy(buffer, onProgress) {
  if (!OfflineCtx) throw new Error('This browser cannot prepare a separation proxy.');
  const format = chooseProxyFormat(buffer);
  const length = Math.ceil(buffer.duration * format.sampleRate);
  onProgress?.(`Preparing ${format.sampleRate / 1000} kHz, 16-bit ${format.channels === 1 ? 'mono' : 'stereo'} separation proxy…`);

  const offline = new OfflineCtx(format.channels, length, format.sampleRate);
  const source = offline.createBufferSource();
  source.buffer = buffer;
  source.connect(offline.destination);
  source.start();
  const rendered = await offline.startRendering();
  const blob = await encodeWav(rendered, 16, (percent) => onProgress?.(`Encoding separation proxy… ${percent}%`));
  if (blob.size > SEPARATION_OBJECT_BUDGET) throw new Error(`Prepared proxy is still too large (${Math.round(blob.size / 1024 / 1024)} MB).`);
  return { blob, format };
}

// Brings a separated part to the sample rate and length of the mix it came from. The split step calls this for
// the parts it decodes itself (app-audit.js); nothing else on the page is resampled.
async function resampleBufferToOriginal(buffer, target) {
  if (!target || (buffer.sampleRate === target.sampleRate && buffer.length === target.length)) return buffer;
  if (!OfflineCtx) throw new Error('This browser cannot realign separated stems.');
  const channels = Math.max(1, Math.min(target.numberOfChannels, buffer.numberOfChannels));
  const offline = new OfflineCtx(channels, target.length, target.sampleRate);
  const source = offline.createBufferSource();
  source.buffer = buffer;
  source.connect(offline.destination);
  source.start();
  return offline.startRendering();
}

uploadOriginal = async function uploadOriginalProxy(onProgress) {
  // The file this upload is for, held from the start: preparing a long song takes a while.
  const file = state.file;
  const original = state.original;
  if (!file || !original) throw new Error('No source file is loaded.');
  state.storagePath = null;

  let uploadBody = file;
  let proxyFormat = null;
  if (file.size > SEPARATION_OBJECT_BUDGET) {
    const proxy = await renderSeparationProxy(original, onProgress);
    uploadBody = new File([proxy.blob], `${file.name.replace(/\.[^.]+$/, '')}-separation-proxy.wav`, {
      type: 'audio/wav',
      lastModified: Date.now(),
    });
    proxyFormat = proxy.format;
  }

  const safeBase = file.name.replace(/\.[^.]+$/, '').replace(/[^a-z0-9._-]/gi, '_').slice(-100) || 'mix';
  const id = (crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`).replace(/[^a-z0-9-]/gi, '');
  const path = `uploads/${id}-${safeBase}-separation.wav`;
  await uploadWithTus(uploadBody, path, onProgress);
  // The caller stops here if another file was loaded meanwhile; nothing about this upload is kept on that one.
  if (state.file !== file) return path;
  state.storagePath = path;
  state.separationProxy = proxyFormat ? {
    sourceBytes: file.size,
    proxyBytes: uploadBody.size,
    sampleRate: proxyFormat.sampleRate,
    channels: proxyFormat.channels,
  } : null;
  return path;
};

// One split job. The job is remembered for the file it was started on (state.pendingSeparation) until it is
// known to have ended. If the page stops waiting first (a dropped connection, the wait running out), the job
// itself carries on, so asking again for the same file picks that job up instead of starting a second one.
separateRequiredStems = async function separateRequiredStemsFresh(stems, onProgress) {
  const sameFile = mfFileGuard('this one was being split');
  const file = state.file;
  state.storagePath = null;
  state.stemBuffers = {};
  state.separationInfo = null;

  let job = typeof mfSplitRetryKind === 'function' && mfSplitRetryKind(file) === 'resume' ? state.pendingSeparation : null;
  const resumed = Boolean(job);
  let answered = false;
  try {
    if (job) {
      onProgress('Picking up the split that was already running for this song. Nothing new is started…');
    } else {
      state.pendingSeparation = null;
      onProgress('Preparing private source for separation…');
      const storagePath = await uploadOriginal(onProgress);
      // Another file arrived during the upload: no job is started for a song that is gone.
      sameFile();
      onProgress(`Starting quality separation for ${stems.join(', ')}…`);
      const started = await callStemFunction({
        action: 'start',
        storagePath,
        stems,
        ...FORENSIC_SEPARATION_REQUEST,
      });
      job = {
        file,
        jobId: started.jobId,
        storagePath,
        outputPaths: started.outputPaths || {},
        engine: started.requestedEngine || FORENSIC_SEPARATION_REQUEST.engine,
        mode: started.mode || FORENSIC_SEPARATION_REQUEST.mode,
        startedAt: Date.now(),
      };
      state.pendingSeparation = job;
    }
    for (let attempt = 0; attempt < SEPARATION_MAX_POLLS; attempt++) {
      await sleep(SEPARATION_POLL_INTERVAL_MS);
      // Loading another file ends the wait for this one.
      sameFile();
      const status = await callStemFunction({
        action: 'status',
        jobId: job.jobId,
        stems,
        storagePath: job.storagePath,
        outputPaths: job.outputPaths,
      });
      answered = true;
      if (status.status === 'SUCCEEDED') {
        state.pendingSeparation = null;
        sameFile();
        state.storagePath = null;
        state.separationInfo = status.separator || { engine: job.engine, mode: job.mode };
        return status.outputs;
      }
      if (status.status === 'FAILED') {
        state.pendingSeparation = null;
        throw new Error(status.error || 'The separation provider reported a failed job.');
      }
      onProgress(`Separating stems… ${status.status || 'processing'} (${Math.min(99, Math.round((attempt + 1) / SEPARATION_MAX_POLLS * 100))}%)`);
    }
    throw new Error(`The split is still running after ${Math.round(SEPARATION_MAX_POLLS * SEPARATION_POLL_INTERVAL_MS / 60000)} minutes of waiting.`);
  } catch (error) {
    // Once another file is loaded, nothing more is written: what is on the page is that file's.
    if (!error?.staleFile) {
      state.storagePath = null;
      state.separationInfo = null;
    }
    // A job being picked up that the service will not answer for is gone: the next try starts a new one.
    // (400 is the service's own "no". A sign-in that lapsed, or the service being down, says nothing about the job.)
    if (resumed && !answered && error?.status === 400 && state.pendingSeparation === job) state.pendingSeparation = null;
    throw error;
  }
};
