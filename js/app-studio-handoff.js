(() => {
  const id = location.hash.match(/^#stem-studio=([a-f0-9-]{36})$/)?.[1];
  if (!id || !window.opener || !window.MixForgeStemDesk) return;
  function receive(event) {
    if (
      event.origin !== location.origin ||
      event.source !== window.opener ||
      event.data?.type !== 'stems' ||
      event.data.id !== id
    )
      return;
    const files = event.data.files;
    if (!Array.isArray(files) || !files.every((f) => f instanceof File && f.type === 'audio/wav'))
      return;
    window.removeEventListener('message', receive);
    history.replaceState(null, '', location.pathname);
    window.opener.postMessage({ type: 'received', id }, location.origin);
    void window.MixForgeStemDesk.openLocal(files);
  }
  window.addEventListener('message', receive);
  window.opener.postMessage({ type: 'ready', id }, location.origin);
})();
