import assert from 'node:assert/strict';
import handler from '../api/generate-patch.js';
import { presets, SynthPatchSchema } from '../src/audio/SynthPatchSchema.js';

const patch = presets[0];
const request = { prompt: 'more space', refinementMode: true, currentPatch: patch };
async function call(body, origin = 'http://localhost') {
  const res = {
    setHeader() {},
    status(s) {
      this.code = s;
      return this;
    },
    json(data) {
      return [this.code, data];
    },
  };
  return handler({ method: 'POST', headers: { origin }, body }, res);
}
delete process.env.GEMINI_API_KEY;
assert.equal((await call(request))[0], 503);
process.env.GEMINI_API_KEY = 'test-only';
assert.equal((await call({ prompt: 'x', refinementMode: true }))[0], 400);
assert.equal((await call(request, 'https://example.org'))[0], 403);
for (const invalid of [
  { outputGainDb: 0 },
  { fx: { ...patch.fx, feedback: 0.8 } },
  { filter: { ...patch.filter, resonance: 13 } },
  { oscillator: { ...patch.oscillator, unisonCount: 2.5 } },
]) {
  assert.equal(SynthPatchSchema.safeParse({ ...patch, ...invalid }).success, false);
}
let reply = { ...patch, fx: { ...patch.fx, reverbWet: 0.5 } };
globalThis.fetch = async (_url, opts) => {
  const b = JSON.parse(opts.body);
  const schema = b.generationConfig.responseJsonSchema;
  assert.equal(schema.additionalProperties, false);
  assert.equal(schema.properties.outputGainDb.maximum, -3);
  assert(schema.required.includes('outputGainDb'));
  assert.deepEqual(JSON.parse(b.contents[0].parts[0].text).currentPatch, patch);
  assert.match(b.systemInstruction.parts[0].text, /Preserve/);
  return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(reply) }] } }] });
};
assert.deepEqual(await call(request), [200, reply]);
reply.outputGainDb = 1;
assert.equal((await call(request))[0], 502);
console.log('generate-patch-smoke: ok');
