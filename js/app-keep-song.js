'use strict';

// Keep the loaded song through sign-in and checkout.
//
// Hearing a master is free; the license is asked for at the Download button. Paying means leaving this
// page for sign-in and Stripe, and a page that comes back empty after someone has just paid is the worst
// moment to lose their song. So before MixForge sends anyone to sign in or check out, the loaded file is
// put aside in this browser (IndexedDB, on this device only: it is not uploaded anywhere). When the page
// opens again the file is loaded back and the copy is deleted.
//
// Everything here is best effort. If the browser refuses storage, or the file is very large, nothing is
// kept and sign-in and checkout go ahead exactly as they did before this file existed.
//
// Loads after app-hub-entitlement.js (it wraps the checkout call) and app-init.js (it calls loadFile).

const MF_KEEP_DB = 'mixforge-keep';
const MF_KEEP_STORE = 'song';
const MF_KEEP_KEY = 'pending';
const MF_KEEP_MAX_AGE_MS = 12 * 60 * 60 * 1000; // a song put aside yesterday is not what they came back for
const MF_KEEP_MAX_BYTES = 400 * 1024 * 1024;
const MF_KEEP_WAIT_MS = 4000; // never hold up sign-in or checkout for longer than this

// Is a file worth putting aside? Pure.
function mfKeepWorthStashing(file) {
  return Boolean(file && Number(file.size) > 0 && Number(file.size) <= MF_KEEP_MAX_BYTES);
}

// Is a record that was put aside still the song they came back for? Pure.
function mfKeepUsable(record, now = Date.now()) {
  if (!record || !record.blob || !(Number(record.blob.size) > 0) || !record.name) return false;
  const age = now - Number(record.at);
  return Number.isFinite(age) && age >= 0 && age <= MF_KEEP_MAX_AGE_MS;
}

// What to say once the song is back. Pure.
function mfKeepWelcome(name, purchased) {
  const song = name ? `"${name}"` : 'Your song';
  return purchased
    ? `Thanks for getting MixForge. ${song} is loaded again: run Quick Master, then download the WAV. If the bar at the top does not show your license yet, give it a moment or sign in there.`
    : `Welcome back. ${song} is loaded again, so you can pick up where you left off.`;
}

// Give a promise this long, then carry on without it. Never rejects.
function mfKeepWithin(promise, ms = MF_KEEP_WAIT_MS) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (value) => { if (!done) { done = true; resolve(value); } };
    setTimeout(() => finish(false), ms);
    Promise.resolve(promise).then(finish, () => finish(false));
  });
}

function mfKeepOpen() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(MF_KEEP_DB, 1);
    request.onupgradeneeded = () => { if (!request.result.objectStoreNames.contains(MF_KEEP_STORE)) request.result.createObjectStore(MF_KEEP_STORE); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('The browser refused storage.'));
    request.onblocked = () => reject(new Error('Storage is busy in another tab.'));
  });
}

async function mfKeepRun(mode, work) {
  const db = await mfKeepOpen();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(MF_KEEP_STORE, mode);
      const request = work(tx.objectStore(MF_KEEP_STORE));
      tx.oncomplete = () => resolve(request ? request.result : undefined);
      tx.onerror = () => reject(tx.error || new Error('Storage failed.'));
      tx.onabort = () => reject(tx.error || new Error('Storage was interrupted.'));
    });
  } finally {
    db.close();
  }
}

const mfKeepSong = {
  // Put the loaded file aside. Resolves true when it was kept.
  async stash(file) {
    if (!mfKeepWorthStashing(file)) return false;
    await mfKeepRun('readwrite', (store) => store.put({
      blob: file, name: file.name || 'mix.wav', type: file.type || '', lastModified: file.lastModified || Date.now(), at: Date.now(),
    }, MF_KEEP_KEY));
    return true;
  },
  // Take back whatever was put aside, and delete the copy. Resolves the record or null.
  async take() {
    const record = await mfKeepRun('readonly', (store) => store.get(MF_KEEP_KEY));
    if (record) await mfKeepRun('readwrite', (store) => store.delete(MF_KEEP_KEY));
    return record || null;
  },
};

// ---------------------------------------------------------------------------------------------------
// Page wiring. Nothing below runs in the tests.
// ---------------------------------------------------------------------------------------------------
if (typeof document !== 'undefined' && typeof indexedDB !== 'undefined' && typeof state !== 'undefined' && typeof loadFile === 'function') {
  const stashLoaded = () => (state.file ? mfKeepWithin(mfKeepSong.stash(state.file)) : Promise.resolve(false));

  // Every road to checkout goes through the Hub client's startCheckout: the button in the license bar, the
  // Download button when there is no license, and the phone welcome card.
  const client = typeof MixForgeHubClient !== 'undefined' ? MixForgeHubClient : null;
  if (client && typeof client.startCheckout === 'function') {
    const checkout = client.startCheckout.bind(client);
    client.startCheckout = async function startCheckoutKeepingTheSong(lookupKey) {
      await stashLoaded();
      return checkout(lookupKey);
    };
  }

  // Signing in leaves the page too. With no song loaded the link works as a plain link.
  const signIn = document.getElementById('licenseSignInBtn');
  if (signIn) {
    signIn.addEventListener('click', (event) => {
      if (!state.file || event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || signIn.target === '_blank') return;
      event.preventDefault();
      const go = () => { globalThis.location.href = signIn.href; };
      stashLoaded().then(go, go);
    });
  }

  const comeBack = async () => {
    let params = null;
    try { params = new URLSearchParams(globalThis.location.search || ''); } catch (_) {}
    // A song opened from the library by its link is the song they asked for; leave that to app-song-handoff.js.
    if (params?.get('song')) return;
    const record = await mfKeepWithin(mfKeepSong.take());
    if (!mfKeepUsable(record) || state.file) return;
    try {
      const file = new File([record.blob], record.name, { type: record.type || '', lastModified: record.lastModified || Date.now() });
      await loadFile(file);
      if (state.file !== file) return;
      const purchased = params?.get('purchased') === '1';
      if (typeof setStatus === 'function') setStatus('auditStatus', mfKeepWelcome(record.name, purchased), 'ok');
    } catch (error) {
      console.warn('MixForge could not bring the song back after sign-in or checkout.', error);
    }
  };
  if (document.readyState === 'complete') void comeBack();
  else globalThis.addEventListener('load', () => { void comeBack(); }, { once: true });
}

if (typeof module !== 'undefined') module.exports = { MF_KEEP_MAX_AGE_MS, MF_KEEP_MAX_BYTES, mfKeepWorthStashing, mfKeepUsable, mfKeepWelcome, mfKeepWithin };
