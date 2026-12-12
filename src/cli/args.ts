import { parseArgs } from 'node:util';

export const DEFAULT_PORT = 22222;
export const DEFAULT_HOST = '127.0.0.1';

export type CliCommand =
  | { kind: 'help' }
  | { kind: 'version' }
  | {
      kind: 'serve';
      filePath: string;
      port: number;
      host: string;
      openBrowser: boolean;
    };

export type CliParseResult =
  | { ok: true; command: CliCommand }
  | { ok: false; error: string };

export function parseCliArgs(
  argv: string[],
  env: Record<string, string | undefined> = process.env,
): CliParseResult {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: argv,
      options: {
        port: { type: 'string', short: 'p' },
        host: { type: 'string', short: 'H' },
        'no-open': { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
        version: { type: 'boolean', short: 'v', default: false },
      },
      allowPositionals: true,
      strict: true,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: msg };
  }

  const values = parsed.values;
  const positionals = parsed.positionals;

  if (values.help) {
    return { ok: true, command: { kind: 'help' } };
  }

  if (values.version) {
    return { ok: true, command: { kind: 'version' } };
  }

  if (positionals.length === 0) {
    return { ok: false, error: '表示するファイルを指定してください' };
  }

  if (positionals.length > 1) {
    return {
      ok: false,
      error: `ファイルは1つだけ指定してください (受け取った引数: ${positionals.join(', ')})`,
    };
  }

  const rawPort =
    typeof values.port === 'string'
      ? values.port
      : env.PORT && env.PORT.trim() !== ''
        ? env.PORT.trim()
        : undefined;

  let port = DEFAULT_PORT;
  if (rawPort !== undefined) {
    if (!/^\d+$/.test(rawPort)) {
      return {
        ok: false,
        error: `無効なポート番号です: "${rawPort}" (0〜65535 の整数を指定してください)`,
      };
    }
    const num = Number.parseInt(rawPort, 10);
    if (!Number.isInteger(num) || num < 0 || num > 65535) {
      return { ok: false, error: `ポート番号は 0〜65535 の範囲で指定してください: ${rawPort}` };
    }
    port = num;
  }

  const host =
    typeof values.host === 'string' && values.host.trim() !== ''
      ? values.host.trim()
      : DEFAULT_HOST;

  return {
    ok: true,
    command: {
      kind: 'serve',
      filePath: positionals[0]!,
      port,
      host,
      openBrowser: !values['no-open'],
    },
  };
}

export function formatHelpText(): string {
  return `HexViewer — Browser Binary Viewer CLI

Usage:
  hexviewer [options] <file>
  bun run src/cli.ts [options] <file>

Options:
  -p, --port <number>   待ち受けポート番号 (デフォルト: ${DEFAULT_PORT}, PORT環境変数可)
  -H, --host <host>     バインドアドレス (デフォルト: ${DEFAULT_HOST})
      --no-open         起動時にブラウザを自動で開かない
  -h, --help            ヘルプを表示
  -v, --version         バージョンを表示

Examples:
  hexviewer ./sample.bin
  hexviewer -p 30000 /path/to/binary.dat
  hexviewer --no-open ./image.png`;
}
