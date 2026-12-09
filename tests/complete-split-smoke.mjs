import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// One split gives the whole song: whichever stems the scan points at, the separation asks for all four,
// so the stems saved on a song can always put it back together. Runs the page's real click handler.
// The split is one callable step (splitSongIntoStems) that the button and the one-click run both use.
const source = readFileSync(new URL('../js/app-audit.js', import.meta.url), 'utf8');
const start = source.indexOf('async function splitSongIntoStems(');
assert.ok(start > 0, 'the split step exists');
const click = source.indexOf("$('separateBtn').addEventListener('click'", start);
assert.ok(click > start, 'the separation handler exists and follows the step it calls');
const end = source.indexOf('\n});', click) + 4;
const handlerCode = `${source.slice(start, end)}\nreturn splitSongIntoStems;`;

async function run(audit, { missing = null, swapFile = false, before = {} } = {}) {
  const asked = [];
  const statuses = [];
  let handler = null;
  const button = { disabled: false, addEventListener: (_type, fn) => { handler = fn; } };
  const panel = { scrollIntoView() {} };
  const state = { audit, stemBuffers: { ...before }, file: { name: 'song.wav' } };
  const deps = {
    $: (id) => (id === 'separateBtn' ? button : panel),
    state,
    separateRequiredStems: async (stems) => {
      asked.push([...stems]);
      if (swapFile) state.file = { name: 'another.wav' };
      return Object.fromEntries(stems.filter((s) => s !== missing).map((s) => [s, `https://stems.example/${s}.wav`]));
    },
    setStatus: (_id, message, kind) => statuses.push(`${kind}:${message}`),
    ensureAudioContext: async () => ({}),
    fetch: async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) }),
    decodeAudioDataSafe: async () => ({ length: 8 }),
    buildStemPlans: async () => {},
    renderStemPlans: () => {},
    reveal: () => {},
    console: { error() {} },
  };
  const split = new Function(...Object.keys(deps), handlerCode)(...Object.values(deps));
  await handler();
  return { asked, state, statuses, split };
}

// The scan pointed at three stems (the usual vocals, bass, other): all four are split and loaded.
{
  const { asked, state, statuses } = await run({ stemsToInspect: ['vocals', 'bass', 'other'] });
  assert.deepEqual(asked, [['vocals', 'drums', 'bass', 'other']]);
  assert.deepEqual(Object.keys(state.stemBuffers), ['vocals', 'drums', 'bass', 'other'], 'every part is downloaded and measured');
  assert.deepEqual(state.audit.stemSuspects, ['vocals', 'bass', 'other'], 'what the scan pointed at is kept for the record');
  assert.deepEqual(state.audit.stemsToInspect, ['vocals', 'drums', 'bass', 'other']);
  assert.ok(statuses.at(-1).startsWith('ok:'));
}
// One suspect is enough to split the whole song.
assert.deepEqual((await run({ stemsToInspect: ['other'] })).asked, [['vocals', 'drums', 'bass', 'other']]);
// Suspects recorded earlier (by the Forensic path screen) are not overwritten.
assert.deepEqual((await run({ stemsToInspect: ['vocals', 'drums', 'bass', 'other'], stemSuspects: ['vocals'] })).state.audit.stemSuspects, ['vocals']);
// Nothing pointed at: no split is started.
assert.deepEqual((await run({ stemsToInspect: [] })).asked, []);

// A split that comes back without one of the parts fails as a whole: what was loaded before is untouched,
// never half replaced.
{
  const { state, statuses } = await run({ stemsToInspect: ['vocals'] }, { missing: 'bass', before: { vocals: 'earlier vocals' } });
  assert.deepEqual(state.stemBuffers, { vocals: 'earlier vocals' });
  assert.match(statuses.at(-1), /^error:Stem separation failed: The separation job did not return a bass stem\./);
}
// A split takes minutes. If another file is loaded meanwhile, its parts are not put on the new file.
{
  const { state, statuses } = await run({ stemsToInspect: ['vocals'] }, { swapFile: true });
  assert.deepEqual(state.stemBuffers, {});
  assert.match(statuses.at(-1), /^error:Stem separation failed: A different file was loaded while this one was being split\./);
}
// Called as a step (the one-click run), it reports progress to its caller and returns the parts it loaded.
{
  const { split, state } = await run({ stemsToInspect: [] });
  state.audit = { stemsToInspect: ['other'] };
  const heard = [];
  assert.deepEqual(await split((message) => heard.push(message)), ['vocals', 'drums', 'bass', 'other']);
  assert.deepEqual(Object.keys(state.stemBuffers), ['vocals', 'drums', 'bass', 'other']);
  assert.ok(heard.some((line) => /Downloading and measuring drums/.test(line)));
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
