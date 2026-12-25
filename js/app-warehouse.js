'use strict';

// Only the embedded Mix Room receives audio. Never infer the destination from a title.
(() => {
  if (window.parent === window || new URLSearchParams(location.search).get('pipe-dreams') !== '1') return;
  const hosts = new Set([
    'https://studio.workinwithai.com',
    'https://pipe-dreams-warehouse.vercel.app',
    'https://pipe-dreams-warehouse-git-pds-link-release-forge.vercel.app',
  ]);
  if (['localhost', '127.0.0.1'].includes(location.hostname)) {
    hosts.add('http://localhost:4173');
    hosts.add('http://127.0.0.1:4173');
  }
  const room = 'MIXFORGE';
  const version = '2.10.0';
  const pending = new Map();
  const links = new WeakMap(); // #53: a file belongs to its opening session, even during delayed exports.
  let binding, active, lastMaster;
  const post = (origin, data, transfer = []) => parent.postMessage({ room, version, ...data }, origin, transfer);
  const header = document.createElement('aside');
  header.className = 'license-bar';
  const status = document.createElement('div');
  status.className = 'license-copy';
  status.setAttribute('aria-live', 'polite');
  const replace = document.createElement('button');
  replace.type = 'button';
  replace.className = 'secondary';
  replace.textContent = 'Replace desk with Studio inputs';
  replace.hidden = true;
  header.append(status, replace);
  $('loadPanel').before(header);
  status.textContent = 'Waiting for the active Studio song…';
  const send = document.createElement('button');
  send.type = 'button';
  send.className = 'secondary';
  send.id = 'studioMasterBtn';
  send.hidden = true;
  $('exportBtn').after(send);

  function fields(link) {
    return { songId: link.songId, bindingId: link.bindingId, revisionId: link.revisionId, inputIds: link.inputIds };
  }
  function fail(link, error) {
    if (active !== link) return;
    status.textContent = error.message;
    replace.hidden = false;
    post(link.origin, { type: 'PIPE_DREAMS_MIXFORGE_ERROR', ...fields(link), error: error.message });
  }
  function reset() {
    active = null;
    send.hidden = true;
    replace.hidden = true;
    lastMaster = null;
    for (const entry of pending.values()) entry.finish(new Error('Studio song changed.'));
  }

  function request(link, assetId) {
    const requestId = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(new Error('A Studio input timed out. Check the recording and retry.')), 18000);
      function finish(error, file) {
        pending.delete(requestId);
        clearTimeout(timer);
        if (error) reject(error); else resolve(file);
      }
      pending.set(requestId, { link, assetId, finish });
      post(link.origin, { type: 'PIPE_DREAMS_ASSET_REQUEST', ...fields(link), requestId, assetId });
    });
  }

  function history(link, kind, blob, name) {
    if (!link || active !== link || !link.token || binding?.token !== link.token || binding.origin !== link.origin) return;
    post(link.origin, { type: 'PDS_MIX_HISTORY', ...fields(link), token: link.token, kind, blob, name });
  }

  globalThis.MixForgeWarehouse = {
    async copyStems(file, stems, outputs) {
      const link = links.get(file);
      for (const stem of stems) {
        if (!link?.token || active !== link || state.file !== file) return;
        if (!outputs?.[stem]) continue;
        try {
          const response = await fetch(outputs[stem]);
          if (!response.ok) throw new Error();
          history(link, 'stem', await response.blob(), stem);
        } catch {
          if (active === link) status.textContent = 'A separated stem could not be copied. Keep your original.';
        }
      }
    }
  };

  // Capture gains and linear stereo balance in a fresh playback buffer. Source bytes
  // and the sample-zero alignment are preserved. Faders start at unity relative to it.
  function prepare(buffer, input, ctx) {
    const gain = Number(input.gain ?? 1);
    const pan = Number(input.pan ?? 0);
    if (buffer.numberOfChannels > 2 || !Number.isFinite(gain) || gain < 0 || !Number.isFinite(pan) || Math.abs(pan) > 1) {
      throw new Error('Expected a mono or stereo track with valid gain and pan.');
    }
    if (gain === 1 && !pan) return buffer;
    const dest = ctx.createBuffer(pan ? 2 : buffer.numberOfChannels, buffer.length, buffer.sampleRate);
    for (let c = 0; c < dest.numberOfChannels; c++) {
      const src = buffer.getChannelData(Math.min(c, buffer.numberOfChannels - 1));
      const out = dest.getChannelData(c);
      const level = gain * (1 - Math.max(0, c ? -pan : pan));
      for (let i = 0; i < src.length; i++) out[i] = src[i] * level;
    }
    return dest;
  }

  function pin(link, file) {
    if (active !== link || state.file !== file || !state.original) return;
    links.set(file, link);
    send.textContent = 'Send 24-bit master to Studio · ' + link.title;
    send.hidden = false;
    history(link, 'original', file, file.name);
  }

  async function receive(link) {
    if (active !== link || link.busy) return;
    link.busy = true;
    replace.hidden = true;
    try {
      let size = 0;
      const files = [];
      for (const input of link.inputs) {
        status.textContent = 'Opening ' + link.title + ' · ' + (files.length + 1) + ' / ' + link.inputs.length;
        const response = await request(link, input.assetId);
        if (active !== link) return;
        size += response.bytes.byteLength;
        if (size > 750 * 1024 * 1024) throw new Error('Studio inputs exceed the 750 MB transfer limit.');
        const name = String(input.name || input.asset?.name || input.role || 'Studio input').slice(0, 180);
        files.push(new File([response.bytes], name + '.wav', { type: response.mimeType || 'audio/wav' }));
      }
      const first = link.inputs[0];
      if (files.length === 1 && (first.gain ?? 1) === 1 && !first.pan) {
        globalThis.MixForgeStemDesk?.closeStudio();
        await loadFile(files[0]);
        if (active !== link) return;
        if (state.file !== files[0] || !state.original) throw new Error('Studio audio could not be decoded.');
        pin(link, files[0]);
      } else {
        const opened = await globalThis.MixForgeStemDesk?.openLocal(files, {
          title: link.title, current: () => active === link,
          prepare: (buffer, i, ctx) => prepare(buffer, link.inputs[i], ctx),
          pin: file => pin(link, file)
        });
        if (active !== link) return;
        if (!opened) throw new Error('The Studio stems could not all be decoded. Check the desk and retry.');
        files.forEach(file => history(link, 'stem', file, file.name));
      }
      link.loaded = true;
      status.textContent = link.title + ' · ' + files.length + ' Studio input' + (files.length === 1 ? '' : 's') + ' loaded';
      post(link.origin, { type: 'PIPE_DREAMS_MIXFORGE_LOADED', ...fields(link), inputCount: files.length });
    } catch (error) { fail(link, error); }
    finally { link.busy = false; }
  }

  function accept(origin, payload) {
    if (payload?.contract !== 'pipe-dreams-song-v1' || payload.targetRoom !== room ||
        !['HIGH-DEA', 'AURASTUDIO'].includes(payload.sourceRoom) || !payload.songId) return;
    const inputs = payload.mix?.inputs;
    const key = JSON.stringify([payload.songId, payload.revisionId, payload.bindingId,
      Array.isArray(inputs) && inputs.map(item => [item?.assetId, item?.gain, item?.pan])]);
    if (active?.key === key && active.origin === origin) return;
    reset();
    const link = active = { key, origin, title: String(payload.title || 'Studio song').slice(0, 160),
      songId: payload.songId, bindingId: payload.bindingId, revisionId: payload.revisionId,
      token: binding?.origin === origin ? binding.token : null, inputs };
    if (!Array.isArray(inputs) || inputs.length < 1 || inputs.length > 24 ||
      inputs.some(item => !item?.assetId || (item.asset && item.asset.assetId !== item.assetId) ||
        (item.asset?.songId && item.asset.songId !== link.songId)) ||
      new Set(inputs.map(item => item.assetId)).size !== inputs.length) {
      status.textContent = 'Missing, duplicate or mismatched Studio input. Send 1–24 tracks from the same song.';
      post(origin, { type:'PIPE_DREAMS_MIXFORGE_ERROR', ...fields(link), error: status.textContent });
      return;
    }
    link.inputIds = inputs.map(item => item.assetId);
    if (state.file || globalThis.MixForgeStemDesk?.hasParts()) {
      status.textContent = 'Studio switched to ' + link.title + '. Save your work before replacing this desk.';
      replace.hidden = false;
    } else void receive(link);
  }
  replace.onclick = () => { if (active?.inputIds) void receive(active); };

  function gate(link, master, revision) {
    if (!link || active !== link || links.get(state.file) !== link || state.master !== master || state.masterRevision !== revision) {
      throw new Error('Studio song or master changed. Reopen and render the active song.');
    }
    const checked = evaluateExportGate(state);
    if (!checked.allow || !state.finalMetrics) throw new Error(checked.message || 'Verify this master before sending.');
    const client = globalThis.MixForgeHub;
    if (!client?.requireEntitlement?.('export')?.ok || !client.studioStatus?.entitled) {
      throw new Error('Verify your Studio account and MixForge export access before sending.');
    }
  }

  send.onclick = async () => {
    const link = active;
    const { master, masterRevision } = state;
    const account = () => globalThis.MixForgeHub?.studioStatus?.userId || globalThis.MixForgeHub?.studioStatus?.email;
    const owner = account();
    send.disabled = true;
    try {
      gate(link, master, masterRevision);
      setStatus('exportStatus', 'Preparing 24-bit master…', 'busy');
      const blob = await encodeWav(master, 24);
      gate(link, master, masterRevision);
      if (owner !== account()) throw new Error('The Studio account changed during export.');
      const assetId = crypto.randomUUID();
      const asset = { assetId, localBlobId:assetId, originRoom:room, kind:'release-master',
        songId: link.songId, name:link.title + ' - MixForge.wav', mimeType:blob.type,
        sampleRate:master.sampleRate, duration:master.duration, bitDepth:24, createdAt:Date.now(),
        finalMetrics:state.finalMetrics, masterConstraint:state.masterConstraint };
      lastMaster = { link, blob, assetId };
      post(link.origin, { type:'PIPE_DREAMS_MIXFORGE_RELEASE_READY', ...fields(link), asset, blob });
      setStatus('exportStatus', 'Sent to Studio for review. Keep a WAV copy until Studio confirms the save.', 'warn');
    } catch (error) { setStatus('exportStatus', error.message, 'error'); }
    finally { send.disabled = false; }
  };

  window.addEventListener('message', async event => {
    if (event.source !== parent || !hosts.has(event.origin)) return;
    const data = event.data;
    if (data?.type === 'PDS_MIX_BIND') {
      if (binding?.token && data.token !== binding.token) {
        reset();
        status.textContent = 'Studio song changed. Previous work is unlinked until you load the new inputs.';
      }
      binding = { origin:event.origin, token:data.token };
      // A ready signal may race the first iframe load callback.
      if (active && !active.token && active.origin === binding.origin && !active.loaded) active.token = data.token;
    } else if (data?.type === 'PIPE_DREAMS_SONG_HANDOFF') {
      accept(event.origin, data.payload);
    } else if (data?.type === 'PIPE_DREAMS_ASSET_RESPONSE') {
      const request = pending.get(data.requestId);
      if (!request || request.link !== active || data.songId !== active.songId ||
          data.assetId !== request.assetId || event.origin !== active.origin) return;
      if (!data.ok || !(data.bytes instanceof ArrayBuffer) || !data.bytes.byteLength) {
        request.finish(new Error(data.error || 'Studio audio is unavailable.'));
      } else request.finish(null, data);
    } else if (lastMaster && data?.songId === lastMaster.link.songId &&
               event.origin === lastMaster.link.origin && data.assetId === lastMaster.assetId) {
      if (data.type === 'PIPE_DREAMS_ASSET_REQUEST' && data.requestId) {
        const copy = lastMaster;
        const bytes = await copy.blob.arrayBuffer();
        if (lastMaster === copy) post(event.origin, { type:'PIPE_DREAMS_ASSET_RESPONSE', ok:true,
          requestId:data.requestId, songId:data.songId, assetId:data.assetId, mimeType:copy.blob.type, bytes }, [bytes]);
      } else if (data.type === 'PIPE_DREAMS_MIXFORGE_RELEASE_SAVED') {
        setStatus('exportStatus', 'Master saved in Studio.', 'ok');
      }
    }
  });
  // No song data or credentials in the ready announcement.
  const host = document.referrer ? new URL(document.referrer).origin : location.ancestorOrigins?.[0];
  for (const origin of hosts) {
    if (!host || origin === host) post(origin, { type: 'PIPE_DREAMS_ROOM_READY' });
  }
})();
