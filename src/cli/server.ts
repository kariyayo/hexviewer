import { statSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import homepage from '../index.html';

export const MAX_CHUNK_LENGTH = 8 * 1024 * 1024; // 8 MiB per HTTP chunk request

export interface CliFileMeta {
  mode: 'cli';
  name: string;
  path: string;
  size: number;
  lastModified: number;
}

export interface CliServerOptions {
  filePath: string;
  port: number;
  host: string;
}

export interface RunningCliServer {
  url: string;
  port: number;
  resolvedFilePath: string;
  stop: () => void;
}

export function resolveTargetFile(filePath: string): { path: string; size: number; lastModified: number } {
  const resolved = resolve(filePath);
  let stats;
  try {
    stats = statSync(resolved);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT') {
      throw new Error(`ファイルが見つかりません: ${resolved}`);
    }
    if (code === 'EACCES') {
      throw new Error(`ファイルの読み取り権限がありません: ${resolved}`);
    }
    throw new Error(
      `ファイルを開けません: ${resolved} (${err instanceof Error ? err.message : String(err)})`,
    );
  }

  if (!stats.isFile()) {
    throw new Error(`通常ファイルを指定してください (ディレクトリ等は非対応): ${resolved}`);
  }

  return {
    path: resolved,
    size: stats.size,
    lastModified: Math.floor(stats.mtimeMs),
  };
}

export function startCliServer(options: CliServerOptions): RunningCliServer {
  const resolvedFilePath = resolveTargetFile(options.filePath).path;

  const server = Bun.serve({
    port: options.port,
    hostname: options.host,
    routes: {
      // ビューア本体 (HTML/CSS/TS) を配信する。
      // Bun の HTML ルート機能を使うことで、事前の dist ビルドなしでそのまま起動できる。
      '/': homepage,

      // CLI で指定されたファイルのメタ情報 (名前・パス・サイズ等) を JSON で返す。
      // Why: ブラウザはセキュリティ上ローカルパスを直接読めないため、まずは中身を送る前に
      //      ファイルサイズや CLI モードであることを伝え、仮想スクロール全体の高さを確定させる。
      '/api/file/meta': {
        GET() {
          try {
            const stats = statSync(resolvedFilePath);
            const payload: CliFileMeta = {
              mode: 'cli',
              name: basename(resolvedFilePath),
              path: resolvedFilePath,
              size: stats.size,
              lastModified: Math.floor(stats.mtimeMs),
            };
            return Response.json(payload, {
              headers: { 'Cache-Control': 'no-store' },
            });
          } catch {
            return Response.json(
              { error: 'ファイルが利用できなくなりました' },
              { status: 404, headers: { 'Cache-Control': 'no-store' } },
            );
          }
        },
      },

      // 指定された offset から length バイト分の生データのみを切り出して返す。
      // Why: 数 GB のファイルを丸ごと送信するとメモリ不足や待機が発生するため、
      //      表示・検索に必要な範囲だけをオンデマンド配信して軽快な閲覧を実現する。
      '/api/file/chunk': {
        GET(req) {
          const url = new URL(req.url);
          const rawOffset = url.searchParams.get('offset');
          const rawLength = url.searchParams.get('length');

          if (rawOffset === null || rawLength === null) {
            return new Response('Missing offset or length query parameter', { status: 400 });
          }

          if (!/^\d+$/.test(rawOffset) || !/^\d+$/.test(rawLength)) {
            return new Response('Invalid offset or length', { status: 400 });
          }

          const offset = Number.parseInt(rawOffset, 10);
          const length = Number.parseInt(rawLength, 10);

          if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || length > MAX_CHUNK_LENGTH) {
            return new Response('Out-of-range offset or length', { status: 400 });
          }

          const file = Bun.file(resolvedFilePath);
          const fileSize = file.size;

          if (length === 0 || offset >= fileSize) {
            return new Response(new Uint8Array(0), {
              headers: {
                'Content-Type': 'application/octet-stream',
                'Cache-Control': 'no-store',
              },
            });
          }

          const end = Math.min(fileSize, offset + length);
          const slice = file.slice(offset, end);

          return new Response(slice, {
            headers: {
              'Content-Type': 'application/octet-stream',
              'Cache-Control': 'no-store',
            },
          });
        },
      },
    },
  });

  const displayHost = options.host === '0.0.0.0' ? 'localhost' : options.host;
  const actualPort = server.port ?? options.port;

  return {
    url: `http://${displayHost}:${actualPort}`,
    port: actualPort,
    resolvedFilePath,
    stop: () => {
      server.stop(true);
    },
  };
}

export function openInBrowser(url: string): void {
  let cmd: string[];
  if (process.platform === 'darwin') {
    cmd = ['open', url];
  } else if (process.platform === 'win32') {
    cmd = ['cmd', '/c', 'start', '', url];
  } else {
    cmd = ['xdg-open', url];
  }

  try {
    const proc = Bun.spawn(cmd, {
      stdin: 'ignore',
      stdout: 'ignore',
      stderr: 'ignore',
    });
    proc.unref();
  } catch {
    // Headless or missing opener command — fail silently since URL is printed to terminal
  }
}
