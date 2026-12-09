import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { fileGuardSource } from './support/file-guard.mjs';

// The split job itself: the real js/app-audit.js (the split step) on top of the real js/app-upload.js (upload,
// start, wait). Only the network, the uploader and the audio engine are stand-ins.
//
// What this pins down:
//   * a split is paid for once: a job the page stopped waiting for is picked up again, not started again;
//   * another file loaded mid-split ends the wait, and no job is started for a song that is gone;
//   * lining a part up with its mix touches only the parts the split step decodes. Nothing is left behind
//     that resamples the next file loaded.

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const FOUR = ['vocals', 'drums', 'bass', 'other'];

function makePage() {
  const nodes = {};
  const $ = (id) => (nodes[id] ||= { disabled: false, addEventListener() {}, scrollIntoView() {}, classList: { add() {}, remove() {} } });
  const songA = { sampleRate: 44100, length: 8_000_000, numberOfChannels: 2, duration: 181.4 };
  const fileA = new File(['x'], 'A.wav');
  const state = { file: fileA, original: songA, stemBuffers: {}, audit: { stemsToInspect: ['vocals'] } };
  const page = {
    state, fileA, songA,
    calls: [],            // every call to the splitting service, as 'start' or 'status'
    uploads: 0,
    statuses: [],         // answers for the status calls, in order; the last one repeats
    downloads: {},        // part -> HTTP status, or 'offline'
    onStatus: null,       // runs before each status call is answered
    onUpload: null,       // runs while the upload is going
    resampled: [],        // every buffer that was lined up, with the mix it was lined up to
  };
  class OfflineCtx {
    constructor(channels, length, sampleRate) { Object.assign(this, { channels, length, sampleRate, destination: {} }); }
    createBufferSource() { const source = { connect() {}, start() {} }; this.source = source; return source; }
    startRendering() {
      page.resampled.push({ from: this.source.buffer, toLength: this.length, toRate: this.sampleRate });
      return Promise.resolve({ sampleRate: this.sampleRate, length: this.length, numberOfChannels: this.channels, linedUp: true });
    }
  }
  // The browser's decoder: gives back what the file really is.
  const nativeDecode = (bytes) => Promise.resolve({ sampleRate: 48000, length: bytes.byteLength, numberOfChannels: 2 });
  const audioCtx = { decodeAudioData: nativeDecode };
  page.audioCtx = audioCtx;
  page.nativeDecode = nativeDecode;
  const fetchStub = async (url, init) => {
    if (String(url).includes('/functions/v1/separate-stem')) {
      const body = JSON.parse(init.body);
      page.calls.push(body.action);
      if (body.action === 'start') return { ok: true, status: 200, json: async () => ({ ok: true, jobId: `job-${page.calls.filter((c) => c === 'start').length}`, outputPaths: { vocals: 'out/vocals' } }) };
      await page.onStatus?.(body);
      const answer = page.statuses.length > 1 ? page.statuses.shift() : page.statuses[0];
      if (answer === 'offline') throw new TypeError('Failed to fetch');
      if (typeof answer === 'number') return { ok: false, status: answer, json: async () => ({ ok: false, error: `the service said ${answer}` }) };
      if (answer === 'SUCCEEDED') return { ok: true, status: 200, json: async () => ({ ok: true, status: 'SUCCEEDED', outputs: Object.fromEntries(FOUR.map((part) => [part, `https://stems.example/${body.jobId}/${part}`])) }) };
      if (answer === 'FAILED') return { ok: true, status: 200, json: async () => ({ ok: true, status: 'FAILED', error: 'The GPU ran out of memory.' }) };
      return { ok: true, status: 200, json: async () => ({ ok: true, status: 'IN_PROGRESS' }) };
    }
    const part = String(url).split('/').pop();
    const answer = page.downloads[part];
    if (answer === 'offline') throw new TypeError('Failed to fetch');
    if (answer) return { ok: false, status: answer };
    return { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(64) };
  };
  const ctx = vm.createContext({
    console: { error() {}, warn() {}, log() {} }, state, $, crypto: globalThis.crypto, File, OfflineCtx, Date,
    SUPA_URL: 'https://x.invalid', SUPA_KEY: 'k', fetch: fetchStub, sleep: async () => {},
    setStatus() {}, reveal() {}, hide() {}, clamp: (v, lo, hi) => Math.min(hi, Math.max(lo, v)),
    window: { tus: { Upload: class {
      constructor(file, options) { this.options = options; }
      findPreviousUploads() { return Promise.resolve([]); }
      start() { page.uploads += 1; Promise.resolve(page.onUpload?.()).then(() => this.options.onSuccess()); }
    } } },
    ensureAudioContext: async () => audioCtx,
    decodeAudioDataSafe: (context, bytes) => context.decodeAudioData(bytes.slice(0)), // what app-init.js does, minus its timeout
  });
  ctx.globalThis = ctx;
  vm.runInContext(fileGuardSource, ctx);
  vm.runInContext(read('../js/app-audit.js'), ctx);
  vm.runInContext(read('../js/app-upload.js'), ctx);
  page.ctx = ctx;
  page.split = (onProgress = () => {}) => ctx.splitSongIntoStems(onProgress);
  page.starts = () => page.calls.filter((call) => call === 'start').length;
  // What loading a file does to the page (app-init.js), with the decode going through the same audio context.
  page.loadFile = async (name, bytes) => {
    const decoded = await ctx.decodeAudioDataSafe(await ctx.ensureAudioContext(false), bytes);
    state.file = new File(['y'], name);
    state.original = decoded;
    state.stemBuffers = {};
    state.audit = null;
    return decoded;
  };
  return page;
}

// A split from start to finish: one upload, one job, four parts on the page, each lined up with the mix.
{
  const page = makePage();
  page.statuses = ['IN_PROGRESS', 'IN_PROGRESS', 'SUCCEEDED'];
  const heard = [];
  assert.deepEqual([...await page.split((message) => heard.push(message))], FOUR);
  assert.equal(page.uploads, 1);
  assert.deepEqual(page.calls, ['start', 'status', 'status', 'status']);
  assert.deepEqual(Object.keys(page.state.stemBuffers), FOUR);
  assert.ok(FOUR.every((part) => page.state.stemBuffers[part].linedUp && page.state.stemBuffers[part].length === page.songA.length));
  assert.equal(page.resampled.length, 4);
  assert.equal(page.state.pendingSeparation, null, 'a finished job is not waiting to be picked up');
  assert.equal(page.state.splitResult.file, page.fileA);
  assert.ok(heard.some((line) => /^Separating stems… IN_PROGRESS/.test(line)));
  assert.equal(page.audioCtx.decodeAudioData, page.nativeDecode, 'the page\'s decoder is left as the browser made it');
}

// The reviewer's case. One part fails to download, then another song is loaded: it is decoded as the file it
// is. (Before, a countdown left over from the failed split resampled and cut the next file to the old song.)
{
  const page = makePage();
  page.statuses = ['SUCCEEDED'];
  page.downloads.bass = 503;
  await assert.rejects(page.split(), /Could not download bass \(503\)/);
  assert.deepEqual(Object.keys(page.state.stemBuffers), []);
  const before = page.resampled.length;
  const songB = await page.loadFile('B.wav', new ArrayBuffer(13_000_000));
  assert.deepEqual({ ...songB }, { sampleRate: 48000, length: 13_000_000, numberOfChannels: 2 });
  assert.equal(page.resampled.length, before, 'nothing was resampled when the next file was loaded');
  assert.equal('_stemDecodesRemaining' in page.state, false);
}
// And a file loaded while the parts are still coming down is decoded as itself too.
{
  const page = makePage();
  page.statuses = ['SUCCEEDED'];
  let songB = null;
  const realFetchPart = page.ctx.fetch;
  page.ctx.fetch = async (url, init) => {
    if (String(url).endsWith('/drums')) songB = await page.loadFile('B.wav', new ArrayBuffer(5_000_000));
    return realFetchPart(url, init);
  };
  await assert.rejects(page.split(), (error) => error.staleFile === true);
  assert.deepEqual({ ...songB }, { sampleRate: 48000, length: 5_000_000, numberOfChannels: 2 });
  assert.equal(page.state.original, songB);
  assert.deepEqual(Object.keys(page.state.stemBuffers), [], 'and none of the old song\'s parts are on it');
  assert.equal(page.ctx.mfSplitRetryKind(), 'split', 'nor is it offered the old song\'s links');
}

// The connection drops while the page is waiting. The job itself carries on, so trying again picks it up:
// no second upload, no second job, nothing more counted.
{
  const page = makePage();
  page.statuses = ['IN_PROGRESS', 'offline'];
  await assert.rejects(page.split(), /Failed to fetch/);
  assert.equal(page.state.pendingSeparation.jobId, 'job-1');
  assert.equal(page.ctx.mfSplitRetryKind(), 'resume');
  assert.match(page.ctx.mfSplitRetryNote(), /The split may still be running: trying again picks the same one up, and no more stems are counted\./);
  page.statuses = ['IN_PROGRESS', 'SUCCEEDED'];
  const picked = [];
  page.onStatus = (body) => picked.push(body.jobId);
  const heard = [];
  await page.split((message) => heard.push(message));
  assert.equal(page.uploads, 1, 'one upload');
  assert.equal(page.starts(), 1, 'one job');
  assert.deepEqual([...new Set(picked)], ['job-1'], 'the same job');
  assert.match(heard[0], /^Picking up the split that was already running for this song\. Nothing new is started/);
  assert.deepEqual(Object.keys(page.state.stemBuffers), FOUR);
  assert.equal(page.state.pendingSeparation, null);
}

// The wait runs out (ten minutes of asking). Same thing: the next try picks the job up.
{
  const page = makePage();
  page.statuses = ['IN_PROGRESS'];
  await assert.rejects(page.split(), /^Error: The split is still running after 10 minutes of waiting\.$/);
  assert.equal(page.calls.filter((call) => call === 'status').length, 240);
  assert.equal(page.ctx.mfSplitRetryKind(), 'resume');
  page.statuses = ['SUCCEEDED'];
  await page.split();
  assert.equal(page.starts(), 1);
  assert.equal(page.uploads, 1);
}

// A job the splitter says has failed is over: the next try is a new split.
{
  const page = makePage();
  page.statuses = ['FAILED'];
  await assert.rejects(page.split(), /The GPU ran out of memory\./);
  assert.equal(page.state.pendingSeparation, null);
  assert.equal(page.ctx.mfSplitRetryKind(), 'split');
  assert.equal(page.ctx.mfSplitRetryNote(), '');
  page.statuses = ['SUCCEEDED'];
  await page.split();
  assert.equal(page.starts(), 2);
}

// Picking a job up when the service no longer knows it: said once, and the try after that starts afresh.
{
  const page = makePage();
  page.statuses = ['offline'];
  await assert.rejects(page.split(), /Failed to fetch/);
  page.statuses = [400];
  await assert.rejects(page.split(), /the service said 400/);
  assert.equal(page.starts(), 1, 'the pick-up itself starts nothing');
  assert.equal(page.state.pendingSeparation, null);
  assert.equal(page.ctx.mfSplitRetryKind(), 'split');
  page.statuses = ['SUCCEEDED'];
  await page.split();
  assert.equal(page.starts(), 2);
}
// A sign-in that lapsed, or the service being down, says nothing about the job: it is still there to pick up.
for (const answer of [401, 503]) {
  const page = makePage();
  page.statuses = ['offline'];
  await assert.rejects(page.split(), /Failed to fetch/);
  page.statuses = [answer];
  await assert.rejects(page.split(), new RegExp(`the service said ${answer}`));
  assert.equal(page.ctx.mfSplitRetryKind(), 'resume', `after a ${answer}`);
  page.statuses = ['SUCCEEDED'];
  await page.split();
  assert.equal(page.starts(), 1);
}
// One blip on a job this page started itself does not lose it either.
{
  const page = makePage();
  page.statuses = [400];
  await assert.rejects(page.split(), /the service said 400/);
  assert.equal(page.ctx.mfSplitRetryKind(), 'resume');
}
// Nor does one on a job that was picked up and has already answered: it is there, the service just said so.
{
  const page = makePage();
  page.statuses = ['offline'];
  await assert.rejects(page.split(), /Failed to fetch/);
  page.statuses = ['IN_PROGRESS', 400];
  await assert.rejects(page.split(), /the service said 400/);
  assert.equal(page.ctx.mfSplitRetryKind(), 'resume');
  page.statuses = ['SUCCEEDED'];
  await page.split();
  assert.equal(page.starts(), 1);
}

// Another file is loaded while the first is uploading: no job is started for a song that is gone.
{
  const page = makePage();
  page.statuses = ['SUCCEEDED'];
  page.onUpload = () => page.loadFile('B.wav', new ArrayBuffer(1000));
  await assert.rejects(page.split(), (error) => error.staleFile === true && /A different file was loaded while this one was being split\./.test(error.message));
  assert.equal(page.uploads, 1);
  assert.deepEqual(page.calls, [], 'the splitting service was never called');
  assert.equal(page.state.storagePath ?? null, null, 'the upload is not recorded against the new file');
  assert.equal(page.state.splitInFlight, false);
}
// Once the file has changed the job writes nothing more: whatever is on the page then is the new file's.
{
  const page = makePage();
  page.statuses = ['SUCCEEDED'];
  page.onUpload = async () => {
    await page.loadFile('B.wav', new ArrayBuffer(1000));
    page.state.storagePath = 'uploads/of-B';
    page.state.separationInfo = { engine: 'of B' };
  };
  await assert.rejects(page.split(), (error) => error.staleFile === true);
  assert.equal(page.state.storagePath, 'uploads/of-B');
  assert.deepEqual(page.state.separationInfo, { engine: 'of B' });
}
// The file changes while the answer "finished" is on its way: the finished job is not put on the new file.
{
  const page = makePage();
  page.statuses = ['SUCCEEDED'];
  page.onStatus = () => page.loadFile('B.wav', new ArrayBuffer(1000));
  await assert.rejects(page.split(), (error) => error.staleFile === true);
  assert.equal(page.state.separationInfo ?? null, null, 'the splitter that worked on A is not named on B');
  assert.deepEqual(Object.keys(page.state.stemBuffers), []);
  assert.equal(page.ctx.mfSplitRetryKind(), 'split');
}
// Another file is loaded while the job is running: the page stops asking about it.
{
  const page = makePage();
  page.statuses = ['IN_PROGRESS'];
  let asked = 0;
  const heard = [];
  let heardBefore = null;
  page.onStatus = async () => { asked += 1; if (asked === 3) { await page.loadFile('B.wav', new ArrayBuffer(1000)); heardBefore = heard.length; } };
  await assert.rejects(page.split((message) => heard.push(message)), (error) => error.staleFile === true);
  assert.equal(asked, 3, 'no more status calls after the file changed');
  assert.ok(heardBefore > 0, 'progress was reported while the file was still the one being split');
  assert.equal(heard.length, heardBefore, 'and none of it after: the new file\'s page hears nothing about the old split');
  assert.deepEqual(Object.keys(page.state.stemBuffers), []);
  // The new file is not offered the old song's job.
  assert.equal(page.ctx.mfSplitRetryKind(), 'split');
  page.state.audit = { stemsToInspect: ['vocals'] };
  page.statuses = ['SUCCEEDED'];
  page.onStatus = null;
  await page.split();
  assert.equal(page.starts(), 2, 'the new file gets its own split');
  assert.equal(page.state.splitResult.file, page.state.file);
}

// A part is lined up with the mix it was split from, even if asked while another mix is on the page.
{
  const page = makePage();
  const part = { sampleRate: 48000, length: 500, numberOfChannels: 2 };
  const other = { sampleRate: 22050, length: 999, numberOfChannels: 1 };
  const out = await page.ctx.resampleBufferToOriginal(part, other);
  assert.deepEqual({ rate: out.sampleRate, length: out.length, channels: out.numberOfChannels }, { rate: 22050, length: 999, channels: 1 });
  // Already at the mix's rate and length: handed back untouched.
  const same = { sampleRate: 44100, length: 8_000_000, numberOfChannels: 2 };
  assert.equal(await page.ctx.resampleBufferToOriginal(same, page.songA), same);
}

// Nothing on the page hooks the decoder any more.
const upload = read('../js/app-upload.js');
assert.doesNotMatch(upload, /decodeAudioData\s*=|_stemDecodesRemaining/);
for (const script of ['app-audit.js', 'app-stem-rebuild.js', 'app-signal-integrity.js', 'app-init.js']) {
  assert.doesNotMatch(read(`../js/${script}`), /_stemDecodesRemaining|installStemDecodeAlignment/, script);
}
assert.match(read('../package.json'), /node tests\/split-job-smoke\.mjs/);
console.log('split job smoke ok');
