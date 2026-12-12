import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import pkg from '../package.json';

const ROOT = join(import.meta.dir, '..');
const ENTRY = join(ROOT, 'src', 'cli.ts');

const { values } = parseArgs({
  args: Bun.argv.slice(2),
  options: {
    target: { type: 'string' },
    outfile: { type: 'string' },
    version: { type: 'string' },
  },
  strict: true,
});

const target = values.target;
const isWindows = target ? target.includes('windows') : process.platform === 'win32';
const defaultOutfile = join(ROOT, 'dist-bin', isWindows ? 'hexviewer.exe' : 'hexviewer');
const outfile = values.outfile ? resolve(values.outfile) : defaultOutfile;
const version = (values.version ?? pkg.version).replace(/^v/, '');

mkdirSync(dirname(outfile), { recursive: true });

const args = [
  process.execPath,
  'build',
  '--compile',
  '--minify',
  `--define`,
  `__APP_VERSION__=${JSON.stringify(version)}`,
  ...(target ? [`--target=${target}`] : []),
  ENTRY,
  '--outfile',
  outfile,
];

const proc = Bun.spawn(args, {
  cwd: ROOT,
  stdout: 'inherit',
  stderr: 'inherit',
});

const exitCode = await proc.exited;
if (exitCode !== 0) {
  process.exit(exitCode);
}

const sizeMB = (Bun.file(outfile).size / (1024 * 1024)).toFixed(2);
console.log(`Built binary: ${outfile} (${sizeMB} MB, v${version})`);
