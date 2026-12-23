'use strict';

// Reduce the decoded samples once per buffer. Retain transients as well as
// sustained energy, and keep a shared scale for both sides of a stereo pair.
async function mfWaveEnvelope(buffer) {
  const bins = Math.min(buffer.length, 4096);
  const channels = [];
  let peak = 0;
  let started = performance.now();
  for (let channel = 0; channel < Math.min(buffer.numberOfChannels, 2); channel++) {
    const peaks = new Float32Array(bins);
    const rms = new Float32Array(bins);
    let data = buffer.getChannelData(channel);
    for (let i = 0; i < bins; i++) {
      if (i % 64 === 0 && performance.now() - started > 8) {
        await new Promise(resolve => setTimeout(resolve, 0));
        // Starting playback can detach previously acquired channel views.
        data = buffer.getChannelData(channel);
        started = performance.now();
      }
      const start = Math.floor(i * buffer.length / bins);
      const end = Math.floor((i + 1) * buffer.length / bins);
      let max = 0, energy = 0;
      for (let j = start; j < end; j++) {
        const v = data[j];
        max = Math.max(max, Math.abs(v));
        energy += v * v;
      }
      peaks[i] = max;
      rms[i] = Math.sqrt(energy / (end - start));
      peak = Math.max(max, peak);
    }
    channels.push({ peaks, rms });
  }
  return { channels, peak };
}

function mfInstallWaveforms() {
  if (!document.body.classList.contains('mf-steps-on') || !window.ResizeObserver) return;
  const envelopes = new WeakMap();
  const resized = new ResizeObserver(entries => {
    for (const entry of entries) entry.target.redraw();
  });

  function draw(canvas, envelope, played) {
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const width = canvas.width = Math.round(canvas.clientWidth * ratio);
    const height = canvas.height = Math.round(canvas.clientHeight * ratio);
    const ctx = canvas.getContext('2d');
    const { channels, peak } = envelope;
    const lane = height / channels.length;
    for (const [channel, { peaks, rms }] of channels.entries()) {
      const mid = lane * (channel + 0.5);
      const scale = lane * 0.47 / Math.max(peak, 0.01);
      ctx.fillStyle = played ? '#cc925c' : '#6a391a';
      ctx.fillRect(0, mid, width, 1);
      for (let x = 0; x < width; x++) {
        const start = Math.floor(x * peaks.length / width);
        const end = Math.max(start + 1, Math.floor((x + 1) * peaks.length / width));
        let max = 0, energy = 0;
        for (let i = start; i < end; i++) {
          max = Math.max(max, peaks[i]);
          energy += rms[i] * rms[i];
        }
        const tip = max * scale;
        const core = Math.min(tip, Math.sqrt(energy / (end - start)) * scale * 1.75);
        ctx.fillStyle = played ? '#cc874a' : '#813217';
        ctx.fillRect(x, mid - tip, 1, tip * 2);
        ctx.fillStyle = played ? '#ffd89b' : '#c15b27';
        ctx.fillRect(x, mid - core, 1, core * 2);
      }
    }
  }

  function createWave(bufferFor, playback = false) {
    const wave = document.createElement('span');
    wave.className = 'mf-wave';
    const base = document.createElement('canvas');
    base.width = 0;
    base.setAttribute('aria-hidden', 'true');
    wave.append(base);
    const played = playback ? base.cloneNode() : null;
    if (played) {
      played.className = 'mf-played';
      wave.append(played);
    }

    let current = null;
    wave.redraw = () => {
      const buffer = bufferFor();
      if (!buffer || !wave.clientWidth) {
        current = null;
        base.width = 0;
        if (played) played.width = 0;
        return;
      }
      if (!envelopes.has(buffer)) envelopes.set(buffer, mfWaveEnvelope(buffer));
      const loading = current = envelopes.get(buffer);
      loading.then(envelope => {
        if (current !== loading || !wave.clientWidth) return;
        draw(base, envelope, false);
        if (played) draw(played, envelope, true);
      });
    };
    wave.position = (buffer, seconds) => {
      if (buffer && current !== envelopes.get(buffer) && wave.clientWidth) wave.redraw();
      const fraction = buffer?.duration ? clamp(seconds / buffer.duration, 0, 1) : 0;
      wave.style.setProperty('--played', `${fraction * 100}%`);
    };
    resized.observe(wave);
    return wave;
  }

  const fileWave = createWave(() => state.original);
  $('fileMeta').before(fileWave);
  new MutationObserver(fileWave.redraw).observe($('fileMeta'), { childList: true });

  const timeline = $('problemTimeline');
  const timelineWave = createWave(() => state.original, true);
  new MutationObserver(() => {
    const track = timeline.querySelector('.timeline-track');
    if (!track) return;
    track.prepend(timelineWave);
    timelineWave.style.removeProperty('--played');
    timelineWave.redraw();
  }).observe(timeline, { childList: true });
  state.onTimelinePlay = (source, start) => {
    const began = source.context.currentTime;
    const tick = () => {
      if (state.timelineSource !== source) return;
      timelineWave.position(source.buffer, start + source.context.currentTime - began);
      requestAnimationFrame(tick);
    };
    tick();
  };

  // Preserve the existing keyboard- and touch-accessible range as the hit area.
  const seek = $('previewSeek');
  const previewWave = createWave(transportBuffer, true);
  seek.before(previewWave);
  previewWave.append(seek);
  transportState.onPosition = previewWave.position;
  updateTransportUI();
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mfInstallWaveforms);
  else mfInstallWaveforms();
}
