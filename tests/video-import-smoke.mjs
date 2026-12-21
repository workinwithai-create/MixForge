import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import vm from 'node:vm';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const html = read('index.html');
const picker = html.match(/<input id="fileInput"[^>]*>/)[0];
for (const type of ['audio/*', 'video/*', '.mov', '.mp4']) assert.ok(picker.includes(type));
assert.doesNotMatch(html.match(/<input id="stemFilesInput"[^>]*>/)[0], /video|\.mov/);
assert.ok(html.includes('/js/app-video-audio.js'));
const nodes = {};
const node = id => nodes[id] ||= {
  classList: { add() {}, remove() {} }, addEventListener() {}, replaceChildren() {},
};
const sandbox = vm.createContext({
  navigator: { userAgent: 'iPhone' }, document: { getElementById: node },
  window: {}, console: { error() {} }, setTimeout, clearTimeout, File, Blob, TextEncoder,
  stopPreview() {},
});
for (const path of ['js/app-video-audio.js', 'js/app-init.js']) vm.runInContext(read(path), sandbox);
const encoder = read('js/app-critical-listening.js');
vm.runInContext(read('js/app-export.js').split('\n')[1] + '\nvar encodeWav;\n' +
  encoder.slice(encoder.indexOf('encodeWav = async function'), encoder.indexOf('function mfInstallCriticalListeningUI')), sandbox);
const state = vm.runInContext('state', sandbox);
sandbox.readFileBytes = file => file.arrayBuffer();
sandbox.ensureAudioContext = async resume => { assert.equal(resume, false); };
const buffer = samples => ({
  numberOfChannels: 1, sampleRate: 48000, length: samples.length,
  duration: samples.length / 48000, getChannelData: () => samples,
});
sandbox.decodeAudioDataSafe = async () => buffer(new Float32Array([0.1, 0.2]));
const wav = new File(['mix'], 'mix.wav', { type: 'video/mp4' });
await sandbox.loadFile(wav);
assert.equal(state.file, wav, 'iOS sometimes labels a WAV video/mp4');
const webm = new File(['clip'], 'recording.webm', { type: 'video/webm' });
await sandbox.loadFile(webm);
assert.equal(state.file.name, 'recording.wav');
assert.equal(state.file.type, 'audio/wav');
assert.equal(await state.file.slice(0, 4).text(), 'RIFF');
const encode = sandbox.encodeWav;
sandbox.encodeWav = async () => { await sandbox.loadFile(wav); return new Blob(); };
await sandbox.loadFile(webm);
assert.equal(state.file, wav, 'an older video must not replace a newer selection');
sandbox.encodeWav = encode;

// Run real container and PCM checks wherever FFmpeg is installed. No external media or network.
if (spawnSync('ffmpeg', ['-version']).status === 0) {
  const dir = mkdtempSync(join(tmpdir(), 'mixforge-video-'));
  const ff = (args, input) => execFileSync('ffmpeg', ['-v', 'error', ...args], { input });
  const pcm = input => ff(['-i', 'pipe:0', '-map', '0:a:0', '-ac', '1', '-ar', '48000', '-f', 'f32le', '-'], input);
  try {
    for (const ext of ['MOV', 'mp4']) {
      const name = 'camera.' + ext;
      const path = join(dir, name);
      ff(['-f', 'lavfi', '-i', 'color=size=64x64:duration=1', '-f', 'lavfi', '-i', 'sine=duration=1',
        '-c:v', 'mpeg4', '-c:a', 'aac', '-ac', '2', ...(ext === 'mp4' ? ['-movflags', '+faststart'] : []), path]);
      const bytes = readFileSync(path);
      const original = pcm(bytes);
      sandbox.decodeAudioDataSafe = async (_, data) => {
        const extracted = pcm(Buffer.from(data));
        assert.deepEqual(extracted, original);
        return buffer(new Float32Array(extracted.buffer, extracted.byteOffset, extracted.length / 4));
      };
      await sandbox.loadFile(new File([bytes], name));
      assert.equal(state.file?.name, 'camera.wav', node('auditStatus').textContent);
      const result = Buffer.from(await state.file.arrayBuffer());
      assert.equal(result.readUInt16LE(34), 24);
      assert.equal(result.length, 44 + 3 * original.length / 4);
      assert.equal(node('auditBtn').disabled, false);
    }
    const silent = join(dir, 'silent.mov');
    ff(['-i', join(dir, 'camera.MOV'), '-an', '-c', 'copy', silent]);
    await sandbox.loadFile(new File([readFileSync(silent)], 'silent.mov'));
    assert.equal(state.file, null);
    assert.match(node('auditStatus').textContent, /no audio track/);
    assert.equal(node('auditBtn').disabled, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
} else console.log('FFmpeg unavailable, skipping container checks');
console.log('video-import-smoke: ok');
