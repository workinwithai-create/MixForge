// "Save mix + stems to my song library", the real js/app-library-save.js with a stand-in page and library.
//
// The save puts two things on one song: the loaded file (as the original mix) and the stems of the last
// split. They have to be the same song. A split is therefore remembered together with the file it was
// made from, and the save refuses when that file is no longer the one loaded.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../js/app-library-save.js', import.meta.url), 'utf8');
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const STEMS = ['vocals', 'drums', 'bass', 'other'];

function makePage({ during } = {}) {
  const nodes = {};
  const status = {};
  const listeners = {};
  const saved = []; // what reached the library, in order
  const makeNode = (id) => ({
    id, disabled: false, textContent: '', className: '',
    append() {}, setAttribute() {},
    addEventListener(type, fn) { (listeners[id] ||= {})[type] = fn; },
  });
  nodes.stemPanel = makeNode('stemPanel');
  const $ = (id) => nodes[id] || null;
  const fileA = { name: 'Song A.wav', size: 5_000_000 };
  const state = { file: fileA, original: { duration: 180 }, librarySong: null };
  const ctx = vm.createContext({
    console: { error() {}, warn() {}, log() {} }, setTimeout, Date, Blob,
    state, $,
    setStatus(id, message, kind) { status[id] = { message, kind }; },
    document: {
      // Elements made with innerHTML: the ids in the markup become elements of the page.
      createElement() {
        const element = makeNode('');
        Object.defineProperty(element, 'innerHTML', { set(html) { for (const [, id] of html.matchAll(/id="([^"]+)"/g)) nodes[id] = makeNode(id); } });
        Object.defineProperty(element, 'id', { set(id) { nodes[id] = element; }, get() { return ''; } });
        return element;
      },
    },
    // The split itself (upload, job, links). The file can be swapped while it runs.
    async separateRequiredStems(stems) {
      await during?.();
      return Object.fromEntries(stems.map((stem) => [stem, `https://x.supabase.co/storage/v1/object/sign/mixforge/u/job/${stem}.wav?token=t`]));
    },
    fetch: async () => ({ ok: true, blob: async () => new Blob(['x']) }),
    MixForgeSongLibrary: {
      titleFromFileName: (name) => String(name || 'Untitled').replace(/\.[^.]+$/, ''),
      formatBytes: (bytes) => `${bytes} bytes`,
      mixforgeStoragePath: (url) => new URL(url).pathname.split('/mixforge/')[1],
      async call(action, body) { saved.push(`${action}:${body.title}`); return { song: { id: 'song-1' } }; },
      async saveFile(songId, { kind, blob, label }) { saved.push(`file:${kind}:${blob.name || label}`); },
      async copyFromMixForge(songId, { stem }) { saved.push(`copy:${stem}`); },
    },
  });
  ctx.globalThis = ctx;
  vm.runInContext(source, ctx);
  const split = () => ctx.separateRequiredStems(STEMS, () => {});
  const save = async () => { listeners.librarySaveBtn.click(); for (let i = 0; i < 30; i++) await tick(); };
  return { ctx, state, nodes, status, saved, split, save, fileA };
}

// A split is remembered with the file it was made from, and saves as that file's song.
{
  const page = makePage();
  const outputs = await page.split();
  assert.deepEqual(Object.keys(outputs), STEMS);
  const kept = page.state.lastSeparation;
  assert.equal(kept.file, page.fileA, 'remembered for the file it was split from');
  assert.deepEqual([...kept.stems], STEMS);
  assert.equal(kept.savedSongId, null);
  assert.equal(page.nodes.librarySaveBtn.disabled, false);

  await page.save();
  assert.deepEqual(page.saved, ['create-song:Song A', 'file:mix:Song A.wav', 'copy:vocals', 'copy:drums', 'copy:bass', 'copy:other']);
  assert.equal(page.state.lastSeparation.savedSongId, 'song-1');
  assert.equal(page.status.librarySaveStatus.kind, 'ok');
  assert.match(page.status.librarySaveStatus.message, /^Saved “Song A” with 4 stems\./);
  assert.equal(page.nodes.librarySaveBtn.disabled, true);
  assert.equal(page.nodes.librarySaveBtn.textContent, 'Saved to your song library');

  // Pressing again saves nothing twice.
  await page.save();
  assert.equal(page.saved.length, 6);
}

// Another file is loaded after the split, and the save is pressed. Before this check, file B went into
// the library as the "Original mix" of a song whose stems were file A's.
{
  const page = makePage();
  await page.split();
  const fileB = { name: 'Song B.wav', size: 6_000_000 };
  page.state.file = fileB;
  page.state.original = { duration: 95 };
  await page.save();
  assert.deepEqual(page.saved, [], 'nothing reached the library');
  assert.deepEqual(page.status.librarySaveStatus, {
    message: 'Not saved: These stems were split from a file that is no longer loaded. Load that file and split it again, then save.',
    kind: 'error',
  });
  assert.equal(page.state.lastSeparation.savedSongId, null);
  assert.equal(page.state.lastSeparation.songId, null, 'no song was made for it');
  assert.equal(page.nodes.librarySaveBtn.disabled, false);

  // With file A back on the page (the same file, still within the hour) the save goes through, as A's song.
  page.state.file = page.fileA;
  await page.save();
  assert.deepEqual(page.saved.slice(0, 2), ['create-song:Song A', 'file:mix:Song A.wav']);
  assert.equal(page.state.lastSeparation.savedSongId, 'song-1');
}

// Another file is loaded while the split is still running: its stems are not remembered at all, so there
// is nothing to save under the new file's name. The earlier file's record, if any, is left as it was.
{
  let page = null;
  let swap = false;
  page = makePage({ during: async () => { if (swap) page.state.file = { name: 'Song B.wav', size: 1 }; } });
  await page.split();
  const first = page.state.lastSeparation;
  swap = true;
  page.state.file = page.fileA;
  const outputs = await page.split();
  assert.deepEqual(Object.keys(outputs), STEMS, 'the split still hands its links back to whoever asked');
  assert.equal(page.state.lastSeparation, first, 'nothing new was remembered');
  assert.equal(page.state.lastSeparation.file, page.fileA);
  await page.save();
  assert.deepEqual(page.saved, [], 'the save is refused: file A is not the one loaded');
}
{
  let page = null;
  page = makePage({ during: async () => { page.state.file = { name: 'Song B.wav', size: 1 }; } });
  await page.split();
  assert.equal(page.state.lastSeparation, undefined, 'a first split that lost its file leaves nothing to save');
  assert.equal(page.nodes.librarySaveBtn, undefined, 'and no save button');
}

// Links last about an hour. After 55 minutes the save says so instead of failing part of the way through.
{
  const page = makePage();
  await page.split();
  page.state.lastSeparation.at = Date.now() - 56 * 60 * 1000;
  await page.save();
  assert.deepEqual(page.saved, []);
  assert.match(page.status.librarySaveStatus.message, /^Not saved: These stems are more than an hour old\./);
}

console.log('library save smoke ok');
