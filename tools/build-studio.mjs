import { cpSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { build } from 'esbuild';

rmSync('dist', { recursive: true, force: true });
mkdirSync('dist');
for (const file of readdirSync('.')) {
  if (/\.(css|html|svg|webp|png|ico|webmanifest|xml|txt)$/.test(file) || file === 'js') {
    cpSync(file, 'dist/' + file, { recursive: true });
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
