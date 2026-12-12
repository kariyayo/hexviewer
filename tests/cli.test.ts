import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_HOST, DEFAULT_PORT, parseCliArgs } from '../src/cli/args';
import { resolveTargetFile, startCliServer } from '../src/cli/server';
import { RemoteDataSource } from '../src/core/dataSource';
import { encodeTextQuery, searchBinary } from '../src/core/search';

describe('CLI argument parser', () => {
  test('uses port 22222 and localhost by default', () => {
    const res = parseCliArgs(['./sample.bin'], {});
    expect(res.ok).toBe(true);
    if (!res.ok || res.command.kind !== 'serve') return;
    expect(res.command.filePath).toBe('./sample.bin');
    expect(res.command.port).toBe(22222);
    expect(res.command.port).toBe(DEFAULT_PORT);
    expect(res.command.host).toBe(DEFAULT_HOST);
    expect(res.command.openBrowser).toBe(true);
  });

  test('supports -p / --port, PORT env, -H, --no-open, --help, --version', () => {
    const r1 = parseCliArgs(['-p', '30000', '--no-open', 'test.bin'], {});
    expect(r1.ok).toBe(true);
    if (r1.ok && r1.command.kind === 'serve') {
      expect(r1.command.port).toBe(30000);
      expect(r1.command.openBrowser).toBe(false);
      expect(r1.command.filePath).toBe('test.bin');
    }

    const r2 = parseCliArgs(['--port=18080', '-H', '0.0.0.0', 'data.bin'], { PORT: '9999' });
    expect(r2.ok).toBe(true);
    if (r2.ok && r2.command.kind === 'serve') {
      expect(r2.command.port).toBe(18080); // CLI option overrides PORT env
      expect(r2.command.host).toBe('0.0.0.0');
      expect(r2.command.filePath).toBe('data.bin');
    }

    const rEnv = parseCliArgs(['data.bin'], { PORT: '23456' });
    expect(rEnv.ok).toBe(true);
    if (rEnv.ok && rEnv.command.kind === 'serve') {
      expect(rEnv.command.port).toBe(23456);
    }

    const rHelp = parseCliArgs(['--help'], {});
    expect(rHelp.ok && rHelp.command.kind === 'help').toBe(true);

    const rVer = parseCliArgs(['-v'], {});
    expect(rVer.ok && rVer.command.kind === 'version').toBe(true);
  });

  test('requires a single file argument and rejects invalid ports or flags', () => {
    expect(parseCliArgs([], {}).ok).toBe(false);
    expect(parseCliArgs(['-p', '22222'], {}).ok).toBe(false);
    expect(parseCliArgs(['-p', 'abc', 'a.bin'], {}).ok).toBe(false);
    expect(parseCliArgs(['-p', '70000', 'a.bin'], {}).ok).toBe(false);
    expect(parseCliArgs(['-p', '-5', 'a.bin'], {}).ok).toBe(false);
    expect(parseCliArgs(['a.bin', 'b.bin'], {}).ok).toBe(false);
    expect(parseCliArgs(['--unknown-flag', 'a.bin'], {}).ok).toBe(false);
  });
});

describe('CLI server & RemoteDataSource integration', () => {
  test('serves UI, file metadata, and byte chunks over HTTP and supports RemoteDataSource + search', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hexviewer-cli-test-'));
    const filePath = join(dir, 'fixture.bin');
    const payload = new Uint8Array(512);
    for (let i = 0; i < payload.length; i++) payload[i] = i & 0xff;
    payload.set(new TextEncoder().encode('CLI_MARKER_OK'), 200);
    writeFileSync(filePath, payload);

    const server = startCliServer({
      filePath,
      port: 0,
      host: '127.0.0.1',
    });

    try {
      // Root HTML page
      const htmlRes = await fetch(`${server.url}/`);
      expect(htmlRes.status).toBe(200);
      const html = await htmlRes.text();
      expect(html).toContain('HexViewer');

      // Metadata API
      const metaRes = await fetch(`${server.url}/api/file/meta`);
      expect(metaRes.status).toBe(200);
      const meta = (await metaRes.json()) as {
        mode: string;
        name: string;
        path: string;
        size: number;
        lastModified: number;
      };
      expect(meta.mode).toBe('cli');
      expect(meta.name).toBe('fixture.bin');
      expect(meta.size).toBe(512);

      // Chunk API validation
      const badRes = await fetch(`${server.url}/api/file/chunk?offset=-1&length=10`);
      expect(badRes.status).toBe(400);

      // RemoteDataSource reading + caching + cross-page reads + search
      const remote = new RemoteDataSource({
        endpoint: `${server.url}/api/file/chunk`,
        name: meta.name,
        path: meta.path,
        size: meta.size,
        lastModified: meta.lastModified,
        pageSize: 64,
        maxPages: 4,
      });

      expect(remote.readRangeSync(0, 16)).toBeNull();
      const crossPage = await remote.readRange(48, 32);
      expect(Array.from(crossPage)).toEqual(Array.from(payload.subarray(48, 80)));

      // Sync cache hit now succeeds
      const cached = remote.readRangeSync(48, 32);
      expect(cached).not.toBeNull();
      expect(Array.from(cached!)).toEqual(Array.from(payload.subarray(48, 80)));

      // Streaming binary search over RemoteDataSource
      const match = await searchBinary(remote, encodeTextQuery('CLI_MARKER_OK'), {
        startOffset: 0,
        chunkSize: 128,
      });
      expect(match).toEqual({ offset: 200, length: 13 });
    } finally {
      server.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('rejects missing files or directories', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hexviewer-cli-err-'));
    try {
      expect(() => resolveTargetFile(join(dir, 'does-not-exist.bin'))).toThrow();
      expect(() => resolveTargetFile(dir)).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
