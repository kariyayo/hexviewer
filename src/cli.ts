#!/usr/bin/env bun
import pkg from '../package.json';
import { formatHelpText, parseCliArgs } from './cli/args';
import { openInBrowser, startCliServer } from './cli/server';
import { formatByteSize } from './core/format';

declare const __APP_VERSION__: string | undefined;
const appVersion =
  typeof __APP_VERSION__ === 'string' && __APP_VERSION__.length > 0
    ? __APP_VERSION__
    : pkg.version;

const parsed = parseCliArgs(Bun.argv.slice(2), process.env);

if (!parsed.ok) {
  console.error(`Error: ${parsed.error}\n`);
  console.error(formatHelpText());
  process.exit(1);
}

const { command } = parsed;

if (command.kind === 'help') {
  console.log(formatHelpText());
  process.exit(0);
}

if (command.kind === 'version') {
  console.log(`hexviewer v${appVersion}`);
  process.exit(0);
}

let running;
try {
  running = startCliServer({
    filePath: command.filePath,
    port: command.port,
    host: command.host,
  });
} catch (err) {
  const e = err as NodeJS.ErrnoException;
  if (e?.code === 'EADDRINUSE') {
    console.error(
      `Error: ポート ${command.port} は既に使用されています。-p <ポート番号> で別のポートを指定してください。`,
    );
  } else {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
  }
  process.exit(1);
}

const fileSize = Bun.file(running.resolvedFilePath).size;
console.log(`HexViewer running at ${running.url}`);
console.log(`File: ${running.resolvedFilePath} (${formatByteSize(fileSize)})`);
console.log('Ctrl+C で終了します');

if (command.openBrowser) {
  openInBrowser(running.url);
}

const shutdown = () => {
  running.stop();
  process.exit(0);
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
