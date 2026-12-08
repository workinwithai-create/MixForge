'use strict';

// Adapted from Geekatplay Studio Music Suite's _marker_regression.
// MIT attribution and pinned source: docs/music-suite-adoption.md.
// A lower aggregate issue score must not buy more glare, clipping or phase loss.
const MF_PROTECTED_MARKERS = Object.freeze([
  'harshness_band', 'sibilance', 'clipping', 'peak_risk', 'mono_incompatibility',
]);

function mfMarkerCoverage(analysis, type) {
  const intervals = (analysis?.markers || [])
    .filter((marker) => marker.type === type && Number.isFinite(marker.start)
      && Number.isFinite(marker.end) && marker.end > marker.start)
    .map((marker) => [Math.max(0, marker.start), Math.max(0, marker.end)])
    .sort((a, b) => a[0] - b[0]);
  let seconds = 0, end = 0;
  for (const [start, stop] of intervals) {
    seconds += Math.max(0, stop - Math.max(start, end));
    end = Math.max(end, stop);
  }
  return seconds;
}

function mfProtectedMarkerRegressions(before, after) {
  return MF_PROTECTED_MARKERS.filter((type) => {
    const was = Number(before?.counts?.[type] || 0);
    const now = Number(after?.counts?.[type] || 0);
    // One extra event is tolerated as detector jitter, as in Music Suite.
    const countWorse = now > was + 1 && now > was * 1.25;
    // Merging several bad sections into one long section must not evade the gate.
    const beforeSeconds = mfMarkerCoverage(before, type);
    const afterSeconds = mfMarkerCoverage(after, type);
    const window = Math.max(1, Number(before?.windowSeconds) || 0, Number(after?.windowSeconds) || 0);
    return countWorse || (afterSeconds > beforeSeconds + window && afterSeconds > beforeSeconds * 1.25);
  });
}
