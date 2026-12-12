import { rmSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '..');
const OUT_DIR = join(ROOT, 'dist');
const ENTRY = join(ROOT, 'src', 'index.html');

rmSync(OUT_DIR, { recursive: true, force: true });

const result = await Bun.build({
  entrypoints: [ENTRY],
  outdir: OUT_DIR,
  target: 'browser',
  minify: true,
  sourcemap: 'linked',
  publicPath: './',
  define: {
    __STATIC_PAGES__: 'true',
  },
});

if (!result.success) {
  console.error('Build failed:');
  for (const log of result.logs) {
    console.error(log);
  }
  process.exit(1);
}

// Add .nojekyll so GitHub Pages serves all static files without Jekyll processing
await Bun.write(join(OUT_DIR, '.nojekyll'), '');

console.log(`Built ${result.outputs.length} files to dist/:`);
for (const output of result.outputs) {
  const rel = output.path.replace(`${ROOT}/`, '');
  const kb = (output.size / 1024).toFixed(2);
  console.log(`  - ${rel} (${kb} KB)`);
}
