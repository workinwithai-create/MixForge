'use strict';

// DC offset guard for the release master.
//
// Some mixes sit slightly off the zero line: every sample is shifted up or down by the same small amount.
// It cannot be heard, but a master should not carry it. It takes a little headroom on one side, it can
// click where the file starts and stops, and a release checker can flag it. The master chain passes an
// offset straight through and its make-up gain makes it bigger.
//
// Before the master is rendered, the mix going in is measured. An offset larger than -70 dBFS is taken
// out of the copy the master is rendered from; the mix itself (Corrected mix in the A/B) is put back
// afterwards. A mix with no offset is not touched at all, so its master is sample for sample what it
// was before this file existed.
//
//   steady offset (the same all the way through)  -> that amount is subtracted
//   offset that comes and goes                    -> a 5 Hz high-pass takes it out instead
//
// Deep bass in a short file can make one stretch of it average a hair off zero without any offset being
// there. So an offset that is not steady has to be four times bigger (-58 dBFS) before anything is done.
//
// Loads after every other file that wraps renderReleaseMaster(), so the whole chain sees the clean copy.

const MF_DC_FLOOR = 10 ** (-70 / 20); // offsets smaller than this are left alone
const MF_DC_WANDERING_FLOOR = MF_DC_FLOOR * 4; // an offset that comes and goes has to be this big to count
const MF_DC_HIGHPASS_HZ = 5;

// Mean of each channel, and of each quarter of it. Arrays of Float32Array in. Pure.
function mfDcMeasure(channels) {
  return channels.map((data) => {
    const n = data.length;
    const quarters = [0, 0, 0, 0];
    let total = 0;
    for (let q = 0; q < 4; q++) {
      const from = Math.floor(n * q / 4), to = Math.floor(n * (q + 1) / 4);
      let sum = 0;
      for (let i = from; i < to; i++) sum += data[i];
      total += sum;
      quarters[q] = to > from ? sum / (to - from) : 0;
    }
    return { mean: n ? total / n : 0, quarters };
  });
}

// What to do about one channel's offset: 'none', 'subtract' (steady) or 'highpass' (it moves about). Pure.
function mfDcDecide(measure, floor = MF_DC_FLOOR) {
  const steady = Math.abs(measure.mean) >= floor
    && measure.quarters.every((q) => Math.sign(q) === Math.sign(measure.mean) && Math.abs(q - measure.mean) <= Math.abs(measure.mean) * 0.5);
  if (steady) return 'subtract';
  const worst = Math.max(...measure.quarters.map(Math.abs));
  return worst >= floor * (MF_DC_WANDERING_FLOOR / MF_DC_FLOOR) ? 'highpass' : 'none';
}

// Take the offset out. Returns new arrays, or null when no channel needed anything. Pure.
function mfDcRemove(channels, sampleRate, floor = MF_DC_FLOOR) {
  const measures = mfDcMeasure(channels);
  const plan = measures.map((m) => mfDcDecide(m, floor));
  if (plan.every((p) => p === 'none')) return null;
  const out = channels.map((data, c) => {
    const copy = Float32Array.from(data);
    if (plan[c] === 'subtract') {
      const mean = measures[c].mean;
      for (let i = 0; i < copy.length; i++) copy[i] -= mean;
    } else if (plan[c] === 'highpass') {
      // One-pole DC blocker, started as if the first quarter's offset had always been there, so it does not thump.
      const r = 1 - (2 * Math.PI * MF_DC_HIGHPASS_HZ) / sampleRate;
      let previousIn = measures[c].quarters[0], previousOut = 0;
      for (let i = 0; i < copy.length; i++) {
        const input = data[i];
        previousOut = input - previousIn + r * previousOut;
        previousIn = input;
        copy[i] = previousOut;
      }
    }
    return copy;
  });
  // How big it was: the steady amount where it was steady, the worst stretch where it came and went.
  const worst = Math.max(...measures.map((m, c) => (plan[c] === 'subtract' ? Math.abs(m.mean) : plan[c] === 'highpass' ? Math.max(...m.quarters.map(Math.abs)) : 0)));
  return { channels: out, plan, offsetDb: 20 * Math.log10(worst), steady: plan.every((p) => p !== 'highpass') };
}

// The line for the verification list. Pure.
function mfDcNote(removed) {
  if (!removed) return '';
  return `The mix sat ${removed.offsetDb.toFixed(0)} dBFS off the zero line (${removed.steady ? 'a steady offset' : 'an offset that came and went'}). It was taken out before mastering; it cannot be heard, and it is not in the master.`;
}

// ---------------------------------------------------------------------------------------------------
// Page wiring. Nothing below runs in the tests.
// ---------------------------------------------------------------------------------------------------
if (typeof document !== 'undefined' && typeof state !== 'undefined' && typeof renderReleaseMaster === 'function') {
  const previousRender = renderReleaseMaster;
  renderReleaseMaster = async function renderReleaseMasterWithoutDcOffset() {
    const mix = state.corrected;
    state.masterDcRemoved = null;
    let clean = null;
    try {
      if (mix && mix.length) {
        const removed = mfDcRemove(Array.from({ length: mix.numberOfChannels }, (_, c) => mix.getChannelData(c)), mix.sampleRate);
        if (removed) {
          clean = state.audioCtx.createBuffer(mix.numberOfChannels, mix.length, mix.sampleRate);
          removed.channels.forEach((data, c) => clean.copyToChannel(data, c));
          state.masterDcRemoved = { offsetDb: removed.offsetDb, steady: removed.steady };
        }
      }
    } catch (error) {
      console.warn('MixForge could not check the mix for a DC offset; mastering it as it is.', error);
      clean = null;
      state.masterDcRemoved = null;
    }
    if (!clean) return previousRender();
    state.corrected = clean;
    try {
      return await previousRender();
    } finally {
      if (state.corrected === clean) state.corrected = mix;
    }
  };

  // Say so in the verification list, where everything else done to the master is listed.
  if (typeof renderVerification === 'function') {
    const previousVerification = renderVerification;
    renderVerification = function renderVerificationWithDcNote(metrics, plan) {
      previousVerification(metrics, plan);
      const note = mfDcNote(state.masterDcRemoved);
      const root = document.getElementById('verificationList');
      if (!note || !root) return;
      const row = document.createElement('div'); row.className = 'check';
      const icon = document.createElement('b'); icon.textContent = '✓';
      const text = document.createElement('div');
      const strong = document.createElement('strong'); strong.textContent = 'DC offset removed: ';
      text.append(strong, document.createTextNode(note));
      row.append(icon, text); root.append(row);
    };
  }
}

if (typeof module !== 'undefined') module.exports = { MF_DC_FLOOR, mfDcMeasure, mfDcDecide, mfDcRemove, mfDcNote };
