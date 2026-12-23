'use strict';

// The console uses the existing controls and their listeners. Group the secondary
// content once the transport, engineer profile and preview sources have mounted.
function mfInstallConsole() {
  if (!document.body.classList.contains('mf-steps-on')) return;

  function disclosure(title, ...nodes) {
    const details = document.createElement('details');
    details.className = 'console-details';
    const summary = document.createElement('summary');
    summary.textContent = title;
    details.append(summary, ...nodes);
    return details;
  }

  const header = document.querySelector('header.hero');
  const version = header.querySelector('h1 span');
  version.className = 'console-version';
  const entry = header.querySelector('.library-entry');
  const library = entry.querySelector('a');
  header.append(library, version);
  entry.prepend(library.cloneNode(true));
  const intro = header.querySelector('p');
  const about = disclosure('How MixForge works', header.querySelector('.eyebrow'), intro,
    header.querySelector('.pipeline'), $('pipelineNote'), $('heroModeRow'), entry);
  const footer = document.querySelector('.shell > footer');
  footer.before($('licenseBar'), about);
  // Keep the existing audio disclosure visible beside the scan options.
  const notice = document.createElement('p');
  notice.className = 'console-notice';
  notice.textContent = 'Gemini may listen to a short clip of the mix; it does not judge your singing.';
  document.querySelector('.one-click-option').after(notice);

  const profile = $('forensicProfile');
  const profileTitle = profile.querySelector('h3');
  const options = disclosure(profileTitle.textContent);
  profileTitle.remove();
  profile.before(options);
  options.append(profile);
  profile.querySelectorAll('.field-label').forEach(label => { label.htmlFor = label.nextElementSibling.id; });
  const stems = $('stemsDoor');
  stems.append(disclosure('Preparing stems', stems.querySelector('small')));

  // Keep the timeline, path choice and any consent or safety notices in view.
  // Longer evidence remains available in the same step.
  $('auditPanel').append(disclosure('Source profile and measured conditions', $('auditFindings')));
  const changes = $('whatChanged');
  $('verificationList').after(disclosure('What changed', changes));
  const depth = document.createElement('span');
  depth.className = 'console-depth';
  const refreshDepth = () => { depth.textContent = $('bitDepth').selectedOptions[0].text; };
  refreshDepth();
  $('bitDepth').addEventListener('change', refreshDepth);
  document.querySelector('.export-actions').append(depth);

  const master = $('masterPanel');
  const title = master.querySelector('.panel-title');
  const preview = $('previewBox');
  const song = document.createElement('span');
  song.className = 'console-song';
  title.querySelector('h2').after(song);
  const refreshSong = () => { song.textContent = state.file?.name || ''; };
  new MutationObserver(refreshSong).observe($('fileMeta'), { childList: true });
  refreshSong();

  // Reserve the listening area for the processing chain while a render is
  // pending. A fader must stay under the pointer when a change hides preview.
  const description = title.querySelector('p');
  description.className = 'master-description';
  const chain = disclosure('Processing chain and measurements', $('masterChain'), $('correctedMetrics'), description);
  chain.id = 'masterDetails';
  master.append(chain);
  // Put all markers within reach without clipping a partial row. The pins
  // stay interactive whether or not the rest of the list is expanded.
  const timeline = $('problemTimeline');
  new MutationObserver(() => {
    const list = timeline.querySelector('.timeline-list');
    if (!list || list.children.length < 3) return;
    const rest = Array.from(list.children).slice(2);
    const extra = disclosure(`Show ${rest.length} more`, ...rest);
    extra.addEventListener('toggle', () => {
      extra.firstChild.textContent = extra.open ? 'Show fewer' : `Show ${rest.length} more`;
    });
    list.append(extra);
  }).observe(timeline, { childList: true });

  const sources = disclosure('Preview source', preview.querySelector('.preview-select'));
  sources.classList.add('console-sources');
  preview.append(sources);
  title.after(preview);
  const sourceName = sources.querySelector('summary');
  const ab = preview.querySelector('.ab-toggle-group');
  title.append(ab);
  function syncSource() {
    const radio = sources.querySelector(':checked');
    for (const button of ab.querySelectorAll('button')) {
      const selected = radio?.value === button.dataset.ab;
      button.classList.toggle('active', selected);
      button.setAttribute('aria-pressed', String(selected));
    }
    // Extra sources (including the unattenuated master) must never show a
    // misleading highlighted "matched" button.
    sourceName.textContent = ['matched', 'original'].includes(radio?.value)
      ? 'Preview source' : radio?.parentElement.textContent.trim() || 'Preview source';
  }
  sources.addEventListener('change', syncSource);
  function syncPreview() {
    const pending = preview.classList.contains('hidden');
    ab.hidden = pending;
    chain.open = pending;
    master.classList.toggle('awaiting-render', pending);
    if (!pending && state.master && state.masterLevelMatched && $('mfMatchedPreview') && !$('mfMatchedPreview').checked) {
      mfSelectAbPreview('matched');
    }
    syncSource();
  }
  syncPreview();
  new MutationObserver(syncPreview).observe(preview, { attributes: true, attributeFilter: ['class'] });
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(() => {
      if (preview.offsetHeight) master.style.setProperty('--preview-height', preview.offsetHeight + 'px');
    }).observe(preview);
  }

  // Render a horizontal level fill for DAW tracks, including automatic
  // adjustments and undo (which set .value without an input event).
  function paintLevel(slider) {
    const fraction = (Number(slider.value) - Number(slider.min)) / (Number(slider.max) - Number(slider.min));
    slider.style.setProperty('--p', (100 * fraction) + '%');
  }
  function watchDesk() {
    const desk = $('rebuildRows');
    if (!desk) return false;
    const paint = () => desk.querySelectorAll('input[type="range"]').forEach(paintLevel);
    new MutationObserver(paint).observe(desk, { childList: true, subtree: true });
    paint();
    return true;
  }
  if (!watchDesk()) {
    const observer = new MutationObserver(() => { if (watchDesk()) observer.disconnect(); });
    observer.observe($('loadPanel').parentNode, { childList: true });
  }
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mfInstallConsole);
else mfInstallConsole();
