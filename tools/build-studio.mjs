import { cpSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { build } from 'esbuild';

rmSync('dist', { recursive: true, force: true });
mkdirSync('dist');
for (const file of readdirSync('.')) {
  if (/\.(css|html|svg|webp|png|ico|webmanifest|xml|txt)$/.test(file) || file === 'js') {
    cpSync(file, 'dist/' + file, { recursive: true });
  }
}
// Salamander Grand Piano V3 by Alexander Holm (CC BY 3.0). See the studio footer.
mkdirSync('dist/piano');
for (const velocity of [6, 12]) {
  const folder = 'node_modules/@audio-samples/piano-mp3-velocity' + velocity + '/audio';
  for (const name of readdirSync(folder).filter((n) => n.endsWith('.mp3'))) {
    cpSync(folder + '/' + name, 'dist/piano/' + name.replace('#', 's'));
  }
}
await build({
  entryPoints: ['src/studio.tsx'],
  bundle: true,
  minify: true,
  outdir: 'dist',
  target: ['safari16', 'chrome109', 'firefox115'],
  logLevel: 'info',
});
