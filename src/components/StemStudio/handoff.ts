import type { AudioStemTrack } from '../../audio/StemPrinter';

// Restrict the transfer to the specific same-origin tab opened by this click.
export function openDesk(tracks: AudioStemTrack[], message: (s: string) => void) {
  const id = crypto.randomUUID();
  const target = window.open('/#stem-studio=' + id, '_blank');
  if (!target) return message('Allow a new tab to open the MixForge mixer.');
  const timeout = window.setTimeout(() => {
    window.removeEventListener('message', receive);
    message('MixForge did not respond. Your WAVs are still available here.');
  }, 30000);
  function receive(e: MessageEvent) {
    if (e.source !== target || e.origin !== location.origin || e.data?.id !== id) return;
    if (e.data.type === 'ready') {
      const files = tracks.map(
        (t, i) =>
          new File([t.blob], i + 1 + '-' + t.name.replace(/[^a-zA-Z0-9_-]+/g, '-') + '.wav', {
            type: 'audio/wav',
          }),
      );
      target!.postMessage({ type: 'stems', id, files }, location.origin);
    } else if (e.data.type === 'received') {
      clearTimeout(timeout);
      window.removeEventListener('message', receive);
      message('MixForge received ' + tracks.length + ' original WAVs. Set your final levels there.');
    }
  }
  window.addEventListener('message', receive);
}
