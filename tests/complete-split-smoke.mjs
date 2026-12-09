import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeFileGuard } from './support/file-guard.mjs';

// One split gives the whole song: whichever stems the scan points at, the separation asks for all four,
// so the stems saved on a song can always put it back together. Runs the page's real click handler.
// The split is one callable step (splitSongIntoStems) that the button and the one-click run both use.
const source = readFileSync(new URL('../js/app-audit.js', import.meta.url), 'utf8');
const start = source.indexOf('const MF_SPLIT_LINKS_MS');
assert.ok(start > 0, 'the split step and what it remembers exist');
const click = source.indexOf("$('separateBtn').addEventListener('click'", start);
assert.ok(click > start, 'the separation handler exists and follows the step it calls');
const end = source.indexOf('\n});', click) + 4;
const handlerCode = `${source.slice(start, end)}\nreturn { split: splitSongIntoStems, retryKind: mfSplitRetryKind };`;

// The step runs here exactly as on the page, with the page's real file guard. Only the splitting job, the
// network and the audio decoder are stand-ins. `job` stands in for the layers under separateRequiredStems
// (app-upload.js); like the real one it can take time, fail, or come back short.
function makePage(audit, { before = {} } = {}) {
  const asked = [];
  const statuses = [];
  const fetched = [];
  const aligned = [];
  let handler = null;
  const button = { disabled: false, addEventListener: (_type, fn) => { handler = fn; } };
  const panel = { scrollIntoView() {} };
  const mix = { name: 'the loaded mix', sampleRate: 44100, length: 1000 };
  const state = { audit, stemBuffers: { ...before }, file: { name: 'song.wav' }, original: mix };
  const page = {
    state, asked, statuses, fetched, aligned, mix,
    missing: null,          // the job comes back without this part
    download: {},           // part -> HTTP status to answer with, or 'offline' for a dropped connection
    duringJob: null,        // runs while the job is "splitting"
    duringDownload: null,   // runs while a part is downloading
    fromDesk: false,        // the parts are stems on the desk, handed over from memory
    plansFor: [],
  };
  const deps = {
    $: (id) => (id === 'separateBtn' ? button : panel),
    state,
    mfFileGuard: makeFileGuard(state),
    separateRequiredStems: async (stems) => {
      asked.push([...stems]);
      await page.duringJob?.();
      return Object.fromEntries(stems.filter((s) => s !== page.missing).map((s) => [s, `${page.fromDesk ? 'blob:desk' : 'https://stems.example'}/${asked.length}/${s}.wav`]));
    },
    setStatus: (_id, message, kind) => statuses.push(`${kind}:${message}`),
    ensureAudioContext: async () => ({}),
    fetch: async (url) => {
      fetched.push(url);
      const part = url.split('/').pop().replace('.wav', '');
      await page.duringDownload?.(part);
      const answer = page.download[part];
      if (answer === 'offline') throw new TypeError('Failed to fetch');
      if (answer) return { ok: false, status: answer };
      return { ok: true, arrayBuffer: async () => new ArrayBuffer(8) };
    },
    decodeAudioDataSafe: async () => ({ sampleRate: 48000, length: 1088 }),
    // The real one resamples; here it records which mix each part was lined up with.
    resampleBufferToOriginal: async (buffer, target) => { aligned.push(target); return { ...buffer, sampleRate: target.sampleRate, length: target.length }; },
    buildStemPlans: async () => { page.plansFor.push(state.file?.name); },
    renderStemPlans: () => {},
    reveal: () => {},
    console: { error() {} },
  };
  const made = new Function(...Object.keys(deps), handlerCode)(...Object.values(deps));
  page.split = made.split;
  page.retryKind = made.retryKind;
  page.press = () => handler();
  return page;
}
const four = ['vocals', 'drums', 'bass', 'other'];

// The scan pointed at three stems (the usual vocals, bass, other): all four are split and loaded.
{
  const page = makePage({ stemsToInspect: ['vocals', 'bass', 'other'] });
  await page.press();
  assert.deepEqual(page.asked, [four]);
  assert.deepEqual(Object.keys(page.state.stemBuffers), four, 'every part is downloaded and measured');
  assert.deepEqual(page.state.audit.stemSuspects, ['vocals', 'bass', 'other'], 'what the scan pointed at is kept for the record');
  assert.deepEqual(page.state.audit.stemsToInspect, four);
  assert.ok(page.statuses.at(-1).startsWith('ok:'));
  // Each part is lined up with the mix it was split from, by the step itself: no other decode on the page is touched.
  assert.equal(page.aligned.length, 4);
  assert.ok(page.aligned.every((target) => target === page.mix));
  assert.equal(page.state.stemBuffers.vocals.length, page.mix.length);
  assert.equal('_stemDecodesRemaining' in page.state, false);
  assert.equal(page.state.splitInFlight, false);
}
// One suspect is enough to split the whole song.
{
  const page = makePage({ stemsToInspect: ['other'] });
  await page.press();
  assert.deepEqual(page.asked, [four]);
}
// Suspects recorded earlier (by the Forensic path screen) are not overwritten.
{
  const page = makePage({ stemsToInspect: four, stemSuspects: ['vocals'] });
  await page.press();
  assert.deepEqual(page.state.audit.stemSuspects, ['vocals']);
}
// Nothing pointed at: no split is started.
{
  const page = makePage({ stemsToInspect: [] });
  await page.press();
  assert.deepEqual(page.asked, []);
}

// A split that comes back without one of the parts fails as a whole. The parts of an earlier split are let go
// when a new one starts (two full sets do not fit in a phone), so nothing is left: never half a song.
{
  const page = makePage({ stemsToInspect: ['vocals'] }, { before: { vocals: 'earlier vocals' } });
  page.missing = 'bass';
  await page.press();
  assert.deepEqual(page.state.stemBuffers, {});
  assert.match(page.statuses.at(-1), /^error:Stem separation failed: The separation job did not return a bass stem\.$/);
  // A job that came back short is no use again: the next try is a new split, and the line does not promise otherwise.
  assert.equal(page.state.splitResult, null);
  assert.equal(page.retryKind(), 'split');
}

// A split takes minutes. If another file is loaded meanwhile, its parts are not put on the new file, no plans
// are made for it, and its page is told nothing about the song that is gone.
{
  const page = makePage({ stemsToInspect: ['vocals'] });
  const other = { name: 'another.wav' };
  page.duringJob = () => { page.state.file = other; page.state.stemBuffers = {}; };
  await page.press();
  assert.deepEqual(page.state.stemBuffers, {});
  assert.deepEqual(page.fetched, [], 'nothing is downloaded for a song that is gone');
  assert.deepEqual(page.plansFor, []);
  assert.equal(page.statuses.some((line) => line.startsWith('error:')), false);
  assert.equal(page.state.splitResult, null, 'and nothing of it is remembered against the new file');
  assert.equal(page.state.splitInFlight, false);
}
// The same while the parts are downloading.
{
  const page = makePage({ stemsToInspect: ['vocals'] });
  page.duringDownload = (part) => { if (part === 'bass') { page.state.file = { name: 'another.wav' }; page.state.stemBuffers = {}; } };
  await page.press();
  assert.deepEqual(page.state.stemBuffers, {});
  assert.deepEqual(page.plansFor, []);
  assert.equal(page.statuses.some((line) => line.startsWith('error:')), false);
  assert.equal(page.statuses.some((line) => /other/.test(line)), false, 'the download stops there');
}

// Called as a step (the one-click run), it reports progress to its caller and returns the parts it loaded.
{
  const page = makePage({ stemsToInspect: [] });
  page.state.audit = { stemsToInspect: ['other'] };
  const heard = [];
  assert.deepEqual(await page.split((message) => heard.push(message)), four);
  assert.deepEqual(Object.keys(page.state.stemBuffers), four);
  assert.ok(heard.some((line) => /Downloading and measuring drums/.test(line)));
}

// One split at a time, whichever button asked for it. A second one while the first is going is refused
// before it starts a job: two would be two paid jobs for one song.
{
  const page = makePage({ stemsToInspect: ['vocals'] });
  let release;
  page.duringJob = () => new Promise((resolve) => { release = resolve; });
  const first = page.split(() => {});
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(page.state.splitInFlight, true);
  await assert.rejects(page.split(() => {}), /A split is already running/);
  assert.deepEqual(page.asked, [four], 'one job');
  release();
  assert.deepEqual(await first, four);
  assert.equal(page.state.splitInFlight, false);
  // ...and once it has ended, a split can be asked for again.
  page.state.splitResult = null;
  page.duringJob = null;
  await page.split(() => {});
  assert.equal(page.asked.length, 2);
}

// A part that fails to download after the job has finished: the song is already split, so trying again
// fetches the parts from the same links. No second job, nothing more counted.
{
  const page = makePage({ stemsToInspect: ['vocals'] });
  page.download.bass = 'offline';
  await page.press();
  assert.deepEqual(page.asked, [four]);
  assert.deepEqual(page.state.stemBuffers, {});
  assert.equal(page.retryKind(), 'fetch');
  assert.match(page.statuses.at(-1), /^error:Stem separation failed: Failed to fetch The song itself is already split: trying again only fetches the parts again, and no more stems are counted\.$/);
  // The connection is back.
  page.download = {};
  page.fetched.length = 0;
  const heard = [];
  assert.deepEqual(await page.split((message) => heard.push(message)), four);
  assert.deepEqual(page.asked, [four], 'still one job');
  assert.match(heard[0], /^This song is already split\. Fetching its parts again; nothing more is split or counted/);
  assert.deepEqual(page.fetched, four.map((part) => `https://stems.example/1/${part}.wav`), 'the same links');
  assert.deepEqual(Object.keys(page.state.stemBuffers), four);
  // The service being down for a moment (a 5xx) says nothing about the links either.
  page.download.drums = 503;
  await assert.rejects(page.split(() => {}), /Could not download drums \(503\)/);
  assert.equal(page.retryKind(), 'fetch');
  // Links that answer "no" are finished: the next try is a new split, and the page no longer says otherwise.
  page.download.drums = 403;
  await assert.rejects(page.split(() => {}), /Could not download drums \(403\)/);
  assert.equal(page.state.splitResult, null);
  assert.equal(page.retryKind(), 'split');
  page.download = {};
  await page.split(() => {});
  assert.equal(page.asked.length, 2, 'now it is split again');
}
// The links are good for about an hour, and only for the file they were split from.
{
  const page = makePage({ stemsToInspect: ['vocals'] });
  await page.split(() => {});
  assert.equal(page.retryKind(), 'fetch');
  page.state.splitResult.at = Date.now() - 56 * 60 * 1000;
  assert.equal(page.retryKind(), 'split');
  await page.split(() => {});
  assert.equal(page.asked.length, 2);
  assert.equal(page.retryKind({ name: 'another.wav' }), 'split');
  // A split the page stopped waiting for is picked up again (the job itself is in app-upload.js).
  page.state.splitResult = null;
  page.state.pendingSeparation = { file: page.state.file, jobId: 'job-1', startedAt: Date.now() - 12 * 60 * 1000 };
  assert.equal(page.retryKind(), 'resume');
  page.state.pendingSeparation.startedAt = Date.now() - 41 * 60 * 1000;
  assert.equal(page.retryKind(), 'split');
}
// Stems already on the desk are handed over from memory (blob: links), not split: there is nothing to
// remember, and they are handed over afresh each time.
{
  const page = makePage({ stemsToInspect: ['vocals'] });
  page.fromDesk = true;
  await page.split(() => {});
  assert.deepEqual(Object.keys(page.state.stemBuffers), four);
  assert.equal(page.state.splitResult, null);
  assert.equal(page.retryKind(), 'split');
  await page.split(() => {});
  assert.equal(page.asked.length, 2);
}

// The Forensic path says so before the split, and the server-side separator is unchanged
// (it has always computed all four and uploaded the ones asked for).
const ux = readFileSync(new URL('../js/app-musician-ux.js', import.meta.url), 'utf8');
assert.match(ux, /stemsToInspect: \['vocals', 'drums', 'bass', 'other'\]/);
assert.match(ux, /split once into all four parts and all four are kept/);
assert.match(ux, /One split counts as four stems/);
const handler = readFileSync(new URL('../runpod-separator/handler.py', import.meta.url), 'utf8');
assert.match(handler, /for stem in requested:/);
console.log('complete split smoke ok');
