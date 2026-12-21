// Optional, offline UI regression: install Playwright and Chromium, then run
// node tests/console-flow.mjs (or set CHROMIUM_PATH to a local Chromium binary).
// With Playwright WebKit installed, use BROWSER=webkit node tests/console-flow.mjs.
// The browser loads repository files from intercepted requests. There is no server,
// account, paid job, external upload, network fetch or persistent browser profile.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const { chromium, webkit, devices } = createRequire(import.meta.url)('playwright');

function tone(name, hz, seconds = 5) {
  const rate = 44100;
  const bytes = rate * seconds * 4;
  const buffer = Buffer.alloc(44 + bytes);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + bytes, 4);
  buffer.write('WAVEfmt ', 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(2, 22);
  buffer.writeUInt32LE(rate, 24);
  buffer.writeUInt32LE(rate * 4, 28);
  buffer.writeUInt16LE(4, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(bytes, 40);
  for (let i = 0; i < rate * seconds; i++) {
    const t = 2 * Math.PI * i / rate;
    const sample = Math.round((5500 + 3500 * Math.sin(t * 2)) * Math.sin(t * hz));
    buffer.writeInt16LE(sample, 44 + 4 * i);
    buffer.writeInt16LE(Math.round(sample * 0.85), 46 + 4 * i);
  }
  return { name, mimeType: 'audio/wav', buffer };
}

const origin = 'https://mixforge.test';
async function offline(route) {
  const url = new URL(route.request().url());
  // WebKit routes downloads and audio elements through local blob URLs.
  if (url.protocol === 'blob:' && url.origin === origin) return route.continue();
  if (url.pathname === '/api/entitlement' || url.pathname === '/api/entitlements/me') {
    return route.fulfill({ json: { ok: true, entitled: true, signedIn: true, hasMix: true } });
  }
  if (url.pathname === '/api/analyze') {
    return route.fulfill({ json: { ok: true, listeningConfigured: false, plan: null } });
  }
  if (url.origin !== origin || url.pathname.startsWith('/_vercel/')) return route.abort();
  const path = url.pathname === '/' ? '/index.html' : url.pathname;
  assert.match(path, /^\/(js\/)?[\w.-]+\.(html|css|js|webp|ico|png|svg|webmanifest)$/);
  return route.fulfill({ path: fileURLToPath(new URL('..' + path, import.meta.url)) });
}

async function flow(browser, mobile) {
  const viewport = mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 };
  // Exercise the iOS-specific UI with an emulated phone. This does not substitute for device testing.
  const userAgent = mobile ? devices['iPhone 13'].userAgent : undefined;
  const page = await browser.newPage({ viewport, userAgent, isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(25000);
  await page.route('**/*', offline);
  const step = name => page.locator(`#mfSteps button[data-step="${name}"]`);
  const click = locator => mobile ? locator.tap() : locator.click();
  const press = selector => click(page.locator(selector));
  async function checkStep(name) {
    await page.locator(`body[data-step="${name}"]`).waitFor();
    assert.equal(await step(name).getAttribute('aria-pressed'), 'true');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth) <= viewport.width + 1, `${name} overflows ${viewport.width}px`);
    if (name === 'verify') {
      assert.ok(await page.isEnabled('#mfCtl_loudness'), 'Faders stayed locked after rendering');
      assert.ok(await page.isEnabled('#targetLufs'), 'Loudness menu stayed locked after rendering');
    }
    assert.deepEqual(errors, []);
  }
  async function checkWave(container) {
    await page.waitForFunction(selector => {
      const wave = document.querySelector(selector);
      return wave?.width > 0 && wave.height > 0 && wave.clientWidth > 0;
    }, container + ' .mf-wave canvas');
  }
  async function selectFiles(button, files) {
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), press(button)]);
    await picker.setFiles(files);
  }

  await page.goto(origin);
  await checkStep('load');
  assert.ok(await step('master').isDisabled());
  assert.ok(await page.isDisabled('#autoRunBtn'));
  await selectFiles(mobile ? '#mobileOnboardStart' : '#dropzone', tone('Mix.wav', 220));
  await page.locator('#auditBtn:enabled').waitFor();
  assert.match(await page.textContent('#fileMeta'), /Mix\.wav.*stereo/);
  await checkWave('#dropzone');
  if (mobile) {
    await page.selectOption('#bitDepth', '16');
    await page.uncheck('#autoRunSplit');
    await press('#autoRunBtn');
  } else {
    await press('#auditBtn');
    await checkStep('diagnose');
    await checkWave('#problemTimeline');
    await press('#forensicPathBtn');
    await page.locator('#stemConsent').waitFor();
    await press('#quickMasterPathBtn');
  }

  await page.locator('#playBtn').waitFor();
  await checkStep('master');
  await checkWave('#previewBox');
  assert.equal(await page.locator('#masterControls input[type=range][aria-orientation=vertical]').count(), 6);
  assert.ok(await page.isChecked('#mfMatchedPreview'));
  await press('#previewSeek');
  assert.ok(Math.abs(Number(await page.inputValue('#previewSeek')) - 2.5) < 0.2);
  await press('#playBtn');
  await page.waitForFunction(() => Number(document.querySelector('#previewSeek').value) > 2.6);
  await press('#abOriginalBtn');
  assert.ok(await page.isChecked('input[name=preview][value=original]'));
  assert.equal(await page.getAttribute('#abOriginalBtn', 'aria-pressed'), 'true');
  await press('#abMasterBtn');
  assert.ok(await page.isChecked('#mfMatchedPreview'));
  assert.equal(await page.getAttribute('#abMasterBtn', 'aria-pressed'), 'true');
  await press('#playBtn');
  assert.ok(Number(await page.inputValue('#previewSeek')) > 2.6, 'A/B reset playback');
  if (mobile) {
    await page.locator('#mfNativePreview[src^="blob:"]').waitFor({ state: 'attached' });
    await click(step('verify'));
    await press('#exportBtn');
    await page.locator('#exportSaveBtn').waitFor();
    await click(step('master'));
  }
  await page.locator('#mfCtl_loudness').press('ArrowDown');
  assert.equal(await page.inputValue('#mfCtl_loudness'), '-12.5');
  assert.ok(await step('verify').isDisabled(), 'A changed master needs a fresh render');
  assert.ok(await page.isDisabled('#exportBtn'));
  await press('#renderMasterBtn');
  await checkStep('verify');
  assert.match(await page.textContent('#finalMetrics'), /LUFS/);
  assert.ok(await page.isHidden('#exportSaveBtn'), 'A stale phone export survived the fader edit');
  const bits = mobile ? 16 : 24;
  if (mobile) await press('#exportBtn');
  else {
    const [report] = await Promise.all([page.waitForEvent('download'), press('#readinessReportBtn')]);
    assert.match(await readFile(await report.path(), 'utf8'), /File: Mix.wav/);
  }
  const [download] = await Promise.all([
    page.waitForEvent('download'), press(mobile ? '#exportSaveBtn' : '#exportBtn'),
  ]);
  const wav = await readFile(await download.path());
  assert.equal(download.suggestedFilename(), `Mix-mixforge-release-${bits}bit.wav`);
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.readUInt16LE(22), 2);
  assert.equal(wav.readUInt16LE(34), bits);
  assert.equal(wav.length, 44 + wav.readUInt32LE(24) * 5 * 2 * bits / 8);
  let peak = 0;
  for (let i = 44; i < wav.length; i += bits / 8) peak = Math.max(peak, Math.abs(wav.readIntLE(i, bits / 8)));
  assert.ok(peak > 0.01 * 2 ** (bits - 1), 'Exported WAV is nearly silent');

  await click(step('load'));
  await selectFiles('#dropzone', tone('New.wav', 550, 2));
  await page.locator('#fileMeta').filter({ hasText: 'New.wav' }).waitFor();
  for (const name of ['diagnose', 'master', 'verify']) {
    assert.ok(await step(name).isDisabled(), `${name} stayed available after changing songs`);
  }
  await selectFiles('#stemFilesBtn', [tone('Vocals.wav', 330, 2), tone('Bass.wav', 110, 2)]);
  await page.locator('#rebuildMasterBtn:enabled').waitFor();
  assert.equal(await page.locator('#rebuildRows .rebuild-row').count(), 2);
  await checkStep('load');
  await press('.rebuild-row:first-child .rebuild-solo input');
  await page.locator('#rebuildSoloNote').waitFor();
  await press('#rebuildPlayBtn');
  await page.locator('#rebuildPlayBtn').filter({ hasText: 'Stop' }).waitFor();
  await press('#rebuildPlayBtn');
  await press('#rebuildMasterBtn');
  await checkStep('verify');
  assert.ok(await step('stems').isEnabled());
  assert.ok(await page.isHidden('#exportSaveBtn'), 'A staged WAV from the previous song is still visible');
  await click(step('master'));
  await checkStep('master');
  assert.equal(await page.inputValue('#mfCtl_loudness'), '-12', 'Fader carries into a different song');
  assert.equal(await page.inputValue('#previewSeek'), '0', 'New song should start at the beginning');
  await click(step('stems'));
  await checkStep('stems');
  await click(step('vocals'));
  await checkStep('vocals');
  assert.ok(await page.isDisabled('#vocalTunePreviewBtn'));
  await page.locator('#vocalTune_semitones').press('ArrowRight');
  await press('#vocalTunePreviewBtn');
  await page.locator('#vocalTunePlayer').waitFor();
  await press('#vocalTuneRebuildBtn');
  await checkStep('master');
  assert.match(await page.textContent('#vocalTuneApplied'), /pitch shift \+1/);
  await press('#renderMasterBtn');
  await checkStep('verify');
  if (!mobile) {
    // A Forensic Fix of a mix made on the desk must reuse the local parts.
    await click(step('load'));
    await press('#rebuildUseBtn');
    await page.locator('#rebuildStatusLine').filter({ hasText: 'loaded' }).waitFor({ state: 'attached' });
    await press('#auditBtn');
    await checkStep('diagnose');
    await press('#forensicPathBtn');
    await press('#separateBtn');
    await checkStep('stems');
    assert.equal(await page.locator('#stemGrid .stem-card').count(), 2);
  } else {
    // A failed replacement must clear the last song, including any staged mobile WAV.
    await press('#exportBtn');
    await page.locator('#exportSaveBtn').waitFor();
    await click(step('load'));
    await selectFiles('#dropzone', { name: 'Broken.wav', mimeType: 'audio/wav', buffer: Buffer.from('not audio') });
    await page.locator('#auditStatus.error').waitFor();
    for (const name of ['diagnose', 'stems', 'vocals', 'master', 'verify']) {
      assert.ok(await step(name).isDisabled(), `${name} stayed available after failed decode`);
    }
    assert.ok(await page.isDisabled('#autoRunBtn'));
    assert.ok(await page.locator('#exportSaveBtn').evaluate(button => button.hidden));
    assert.equal(await page.evaluate(() => evaluateExportGate(state).allow), false);
    await checkStep('load');
  }
  await page.close();
  console.log(`Console flow passed at ${viewport.width}px, ${bits}-bit WAV`);
}

const browser = process.env.BROWSER === 'webkit'
  ? await webkit.launch({ executablePath: webkit.executablePath() })
  : await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
try {
  await flow(browser, false);
  await flow(browser, true);
} finally {
  await browser.close();
}
