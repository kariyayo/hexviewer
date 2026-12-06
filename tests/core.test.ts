import { describe, expect, test } from 'bun:test';
import { BlobDataSource, MemoryDataSource } from '../src/core/dataSource';
import {
  computeAddressWidth,
  decodeLineForDisplay,
  formatByteSize,
  formatBytesAsAscii,
  formatBytesAsCArray,
  formatBytesAsHex,
  formatOffset,
  parseOffsetInput,
} from '../src/core/format';
import { detectFileSignature, inspectBytes } from '../src/core/inspector';
import { SAMPLE_FILES } from '../src/core/samples';
import { encodeTextQuery, parseHexQuery, searchBinary } from '../src/core/search';
import {
  MAX_VIRTUAL_SCROLL_HEIGHT,
  computeVirtualScrollMetrics,
  rowToScrollTop,
  scrollTopToVisibleRange,
} from '../src/core/virtualScroll';

describe('DataSource', () => {
  test('MemoryDataSource reads ranges and clamps bounds', async () => {
    const raw = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7]);
    const ds = new MemoryDataSource(raw, 'test.bin');

    expect(ds.size).toBe(8);
    expect(ds.name).toBe('test.bin');
    expect(Array.from(await ds.readRange(2, 4))).toEqual([2, 3, 4, 5]);
    expect(Array.from(await ds.readRange(6, 10))).toEqual([6, 7]);
    expect(Array.from(await ds.readRange(20, 4))).toEqual([]);
  });

  test('BlobDataSource caches pages, reads across page boundaries, and evicts LRU', async () => {
    const raw = new Uint8Array(256);
    for (let i = 0; i < raw.length; i++) raw[i] = i;

    const blob = new Blob([raw]);
    const ds = new BlobDataSource(blob, { name: 'paged.bin', pageSize: 32, maxPages: 3 });

    // Before reading, cache is cold
    expect(ds.readRangeSync(0, 16)).toBeNull();

    // Cross-page read (page 0 and page 1)
    const slice = await ds.readRange(24, 16);
    expect(Array.from(slice)).toEqual(Array.from(raw.subarray(24, 40)));

    // Now sync read hits cache
    const cached = ds.readRangeSync(24, 16);
    expect(cached).not.toBeNull();
    expect(Array.from(cached!)).toEqual(Array.from(raw.subarray(24, 40)));

    // Load 2 more pages (page 2 and page 3) -> page 0 should be evicted (maxPages=3)
    await ds.readRange(64, 16); // page 2
    await ds.readRange(96, 16); // page 3
    expect(ds.readRangeSync(0, 8)).toBeNull();
    expect(ds.readRangeSync(96, 8)).not.toBeNull();
  });
});

describe('Format utilities', () => {
  test('computeAddressWidth and formatOffset', () => {
    expect(computeAddressWidth(1024, 'hex')).toBe(8);
    expect(computeAddressWidth(0x1_0000_0001, 'hex')).toBe(10);
    expect(formatOffset(0x1a2b, 'hex', 8)).toBe('00001A2B');
    expect(formatOffset(42, 'dec', 8)).toBe('00000042');
  });

  test('formatByteSize', () => {
    expect(formatByteSize(0)).toBe('0 B');
    expect(formatByteSize(512)).toBe('512 B');
    expect(formatByteSize(1536)).toBe('1.50 KB');
    expect(formatByteSize(1024 * 1024 * 12.5)).toBe('12.50 MB');
  });

  test('parseOffsetInput handles hex, dec, relative, percentage, and clamping', () => {
    expect(parseOffsetInput('0x100', 0, 1024, 'hex')).toBe(256);
    expect(parseOffsetInput('ff', 0, 1024, 'hex')).toBe(255);
    expect(parseOffsetInput('100', 0, 1024, 'dec')).toBe(100);
    expect(parseOffsetInput('+0x10', 32, 1024, 'hex')).toBe(48);
    expect(parseOffsetInput('-10', 32, 1024, 'dec')).toBe(22);
    expect(parseOffsetInput('50%', 0, 1001, 'hex')).toBe(500);
    expect(parseOffsetInput('999999', 0, 100, 'dec')).toBe(99);
    expect(parseOffsetInput('invalid!', 0, 100, 'hex')).toBeNull();
  });

  test('decodeLineForDisplay preserves 1-to-1 byte alignment for ASCII and UTF-8', () => {
    const utf8 = new TextEncoder().encode('AあB'); // 1 + 3 + 1 = 5 bytes
    expect(utf8.length).toBe(5);

    const decoded = decodeLineForDisplay(utf8, 'utf-8');
    expect(decoded.chars).toEqual(['A', 'あ', '·', '·', 'B']);
    expect(decoded.printable).toEqual([true, true, false, false, true]);

    const ascii = decodeLineForDisplay(new Uint8Array([0x00, 0x41, 0x7f]), 'ascii');
    expect(ascii.chars).toEqual(['·', 'A', '·']);
    expect(ascii.printable).toEqual([false, true, false]);
  });

  test('formatBytesAsHex, Ascii, and CArray', () => {
    const data = new Uint8Array([0x48, 0x69, 0x00, 0xff]);
    expect(formatBytesAsHex(data)).toBe('48 69 00 FF');
    expect(formatBytesAsAscii(data)).toBe('Hi..');
    expect(formatBytesAsCArray(data, 'buf')).toContain('0x48, 0x69, 0x00, 0xFF');
  });
});

describe('Data Inspector & File Signatures', () => {
  test('inspectBytes decodes Little Endian and Big Endian accurately', () => {
    const buf = new Uint8Array(8);
    const view = new DataView(buf.buffer);
    view.setInt32(0, -123456, true);
    view.setFloat32(4, 3.5, true);

    const le = inspectBytes(buf, 'little');
    expect(le.int32).toBe(-123456);
    expect(le.uint8).toBe(buf[0]);
    expect(le.binary).toBe(buf[0]!.toString(2).padStart(8, '0'));

    const floatBytes = buf.subarray(4, 8);
    const leFloat = inspectBytes(floatBytes, 'little');
    expect(leFloat.float32).toBe('3.5');
    expect(leFloat.int64).toBeNull(); // only 4 bytes available

    // Big endian check
    const beBytes = new Uint8Array([0x01, 0x02, 0x03, 0x04]);
    const be = inspectBytes(beBytes, 'big');
    expect(be.uint16).toBe(0x0102);
    expect(be.uint32).toBe(0x01020304);
    expect(be.rgbHex).toBe('#010203');
  });

  test('detectFileSignature identifies common binary formats', () => {
    expect(detectFileSignature(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))?.name).toBe('PNG Image');
    expect(detectFileSignature(new Uint8Array([0x7f, 0x45, 0x4c, 0x46]))?.name).toBe('ELF Binary');
    expect(detectFileSignature(new Uint8Array([0x00, 0x61, 0x73, 0x6d]))?.name).toBe('WebAssembly');
    expect(detectFileSignature(new Uint8Array([0x50, 0x4b, 0x03, 0x04]))?.name).toBe('ZIP Archive');
    expect(
      detectFileSignature(new TextEncoder().encode('RIFF\x00\x00\x00\x00WEBP'))?.name,
    ).toBe('WebP Image');
    expect(detectFileSignature(new Uint8Array([0x00, 0x01, 0x02, 0x03]))).toBeNull();
  });
});

describe('Binary Search', () => {
  test('parseHexQuery parses flexible hex input formats', () => {
    expect(Array.from(parseHexQuery('89 50 4E 47')!)).toEqual([0x89, 0x50, 0x4e, 0x47]);
    expect(Array.from(parseHexQuery('0xDE, 0xAD, 0xBE, 0xEF')!)).toEqual([0xde, 0xad, 0xbe, 0xef]);
    expect(Array.from(parseHexQuery('cafe')!)).toEqual([0xca, 0xfe]);
    expect(parseHexQuery('abc')).toBeNull(); // odd number of nibbles
    expect(parseHexQuery('zz')).toBeNull();
    expect(parseHexQuery('   ')).toBeNull();
  });

  test('searchBinary finds matches across chunk boundaries (forward, backward, wrap, CI)', async () => {
    const raw = new Uint8Array(200);
    const enc = new TextEncoder();
    raw.set(enc.encode('MagicMarker'), 28); // straddles chunkSize=32 boundary (28..38)
    raw.set(enc.encode('magicmarker'), 120);

    const ds = new MemoryDataSource(raw);
    const pattern = encodeTextQuery('MAGICMARKER');

    // Forward case-insensitive with tiny chunkSize to force cross-chunk matching
    const m1 = await searchBinary(ds, pattern, {
      startOffset: 0,
      direction: 'forward',
      caseInsensitive: true,
      chunkSize: 32,
    });
    expect(m1).toEqual({ offset: 28, length: 11 });

    // Next match forward
    const m2 = await searchBinary(ds, pattern, {
      startOffset: 29,
      direction: 'forward',
      caseInsensitive: true,
      chunkSize: 32,
    });
    expect(m2).toEqual({ offset: 120, length: 11 });

    // Wrap around back to offset 28
    const m3 = await searchBinary(ds, pattern, {
      startOffset: 121,
      direction: 'forward',
      caseInsensitive: true,
      wrapAround: true,
      chunkSize: 32,
    });
    expect(m3).toEqual({ offset: 28, length: 11 });

    // Backward search from 100 finds 28
    const m4 = await searchBinary(ds, pattern, {
      startOffset: 100,
      direction: 'backward',
      caseInsensitive: true,
      chunkSize: 32,
    });
    expect(m4).toEqual({ offset: 28, length: 11 });
  });
});

describe('Virtual Scroll Metrics', () => {
  test('handles normal files with sub-row scrolling', () => {
    const metrics = computeVirtualScrollMetrics(1600, 16, 22, 440);
    expect(metrics.totalRows).toBe(100);
    expect(metrics.isScaled).toBe(false);
    expect(metrics.spacerHeight).toBe(2200);

    const range = scrollTopToVisibleRange(50, metrics, 2);
    expect(range.firstRow).toBe(2); // floor(50 / 22)
    expect(range.offsetY).toBe(-6); // -(50 % 22)
    expect(rowToScrollTop(10, metrics)).toBe(220);
  });

  test('handles multi-gigabyte files with scaled virtual height', () => {
    const tenGB = 10 * 1024 * 1024 * 1024;
    const metrics = computeVirtualScrollMetrics(tenGB, 16, 22, 660);
    expect(metrics.isScaled).toBe(true);
    expect(metrics.spacerHeight).toBe(MAX_VIRTUAL_SCROLL_HEIGHT);

    // Jumping to bottom row maps cleanly to max scrollTop and back
    const bottomScroll = rowToScrollTop(metrics.maxTopRow, metrics);
    const range = scrollTopToVisibleRange(bottomScroll, metrics, 0);
    expect(range.firstRow).toBe(metrics.maxTopRow);
  });
});

describe('Sample Files', () => {
  test('all built-in sample files generate valid data', async () => {
    expect(SAMPLE_FILES.length).toBeGreaterThanOrEqual(3);
    const png = SAMPLE_FILES.find((s) => s.id === 'png')!.create();
    const pngHeader = await png.readRange(0, 16);
    expect(detectFileSignature(pngHeader)?.name).toBe('PNG Image');

    const elf = SAMPLE_FILES.find((s) => s.id === 'elf')!.create();
    const elfHeader = await elf.readRange(0, 16);
    expect(detectFileSignature(elfHeader)?.name).toBe('ELF Binary');
  });
});
