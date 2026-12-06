import type { BinaryDataSource } from './dataSource';

export type SearchMode = 'hex' | 'text';
export type SearchDirection = 'forward' | 'backward';

export interface SearchMatch {
  offset: number;
  length: number;
}

export interface SearchOptions {
  startOffset: number;
  direction?: SearchDirection;
  caseInsensitive?: boolean;
  wrapAround?: boolean;
  chunkSize?: number;
  signal?: AbortSignal;
  onProgress?: (scannedBytes: number, totalBytes: number) => void;
}

const DEFAULT_SEARCH_CHUNK = 2 * 1024 * 1024; // 2 MiB

/**
 * Parse a hex query string into bytes.
 * Accepts formats like: "89 50 4E 47", "89504e47", "0x89, 0x50", "89-50-4E".
 * Returns null if invalid or empty.
 */
export function parseHexQuery(input: string): Uint8Array | null {
  const cleaned = input
    .trim()
    .replace(/0[xX]/g, '')
    .replace(/[\s,:-]+/g, '');

  if (cleaned.length === 0 || cleaned.length % 2 !== 0) {
    return null;
  }
  if (!/^[0-9a-fA-F]+$/.test(cleaned)) {
    return null;
  }

  const bytes = new Uint8Array(cleaned.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(cleaned.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

const utf8Encoder = new TextEncoder();

export function encodeTextQuery(input: string): Uint8Array {
  return utf8Encoder.encode(input);
}

function toAsciiLower(b: number): number {
  return b >= 0x41 && b <= 0x5a ? b + 32 : b;
}

function indexOfPattern(
  haystack: Uint8Array,
  needle: Uint8Array,
  fromIndex: number,
  caseInsensitive: boolean,
): number {
  const nLen = needle.length;
  const hLen = haystack.length;
  if (nLen === 0 || nLen > hLen || fromIndex > hLen - nLen) return -1;

  const start = Math.max(0, fromIndex);
  const first = caseInsensitive ? toAsciiLower(needle[0]!) : needle[0]!;

  if (!caseInsensitive) {
    outer: for (let i = start; i <= hLen - nLen; i++) {
      if (haystack[i] !== first) continue;
      for (let j = 1; j < nLen; j++) {
        if (haystack[i + j] !== needle[j]) continue outer;
      }
      return i;
    }
    return -1;
  }

  const lowerNeedle = new Uint8Array(nLen);
  for (let j = 0; j < nLen; j++) lowerNeedle[j] = toAsciiLower(needle[j]!);

  outerCI: for (let i = start; i <= hLen - nLen; i++) {
    if (toAsciiLower(haystack[i]!) !== first) continue;
    for (let j = 1; j < nLen; j++) {
      if (toAsciiLower(haystack[i + j]!) !== lowerNeedle[j]) continue outerCI;
    }
    return i;
  }
  return -1;
}

function lastIndexOfPattern(
  haystack: Uint8Array,
  needle: Uint8Array,
  fromIndex: number,
  caseInsensitive: boolean,
): number {
  const nLen = needle.length;
  const hLen = haystack.length;
  if (nLen === 0 || nLen > hLen || fromIndex < 0) return -1;

  const start = Math.min(fromIndex, hLen - nLen);
  const first = caseInsensitive ? toAsciiLower(needle[0]!) : needle[0]!;

  if (!caseInsensitive) {
    outer: for (let i = start; i >= 0; i--) {
      if (haystack[i] !== first) continue;
      for (let j = 1; j < nLen; j++) {
        if (haystack[i + j] !== needle[j]) continue outer;
      }
      return i;
    }
    return -1;
  }

  const lowerNeedle = new Uint8Array(nLen);
  for (let j = 0; j < nLen; j++) lowerNeedle[j] = toAsciiLower(needle[j]!);

  outerCI: for (let i = start; i >= 0; i--) {
    if (toAsciiLower(haystack[i]!) !== first) continue;
    for (let j = 1; j < nLen; j++) {
      if (toAsciiLower(haystack[i + j]!) !== lowerNeedle[j]) continue outerCI;
    }
    return i;
  }
  return -1;
}

/**
 * Chunked streaming binary search over a BinaryDataSource.
 * Handles arbitrarily large files without loading the whole file into memory,
 * preserving overlap across chunk boundaries so matches spanning chunks are always found.
 */
export async function searchBinary(
  source: BinaryDataSource,
  pattern: Uint8Array,
  options: SearchOptions,
): Promise<SearchMatch | null> {
  const totalSize = source.size;
  const pLen = pattern.length;
  if (pLen === 0 || pLen > totalSize) return null;

  const direction = options.direction ?? 'forward';
  const caseInsensitive = options.caseInsensitive ?? false;
  const wrapAround = options.wrapAround ?? true;
  const chunkSize = Math.max(options.chunkSize ?? DEFAULT_SEARCH_CHUNK, pLen * 2);
  const overlap = pLen - 1;
  const signal = options.signal;

  const clampedStart = Math.min(Math.max(0, options.startOffset), totalSize);
  let scanned = 0;

  if (direction === 'forward') {
    const firstPass = await scanForwardRange(
      source,
      pattern,
      clampedStart,
      totalSize,
      chunkSize,
      overlap,
      caseInsensitive,
      signal,
      (delta) => {
        scanned += delta;
        options.onProgress?.(Math.min(scanned, totalSize), totalSize);
      },
    );
    if (firstPass !== null) return firstPass;

    if (wrapAround && clampedStart > 0) {
      const wrapEnd = Math.min(totalSize, clampedStart + overlap);
      return await scanForwardRange(
        source,
        pattern,
        0,
        wrapEnd,
        chunkSize,
        overlap,
        caseInsensitive,
        signal,
        (delta) => {
          scanned += delta;
          options.onProgress?.(Math.min(scanned, totalSize), totalSize);
        },
      );
    }
    return null;
  }

  // Backward search: search [0, clampedStart + overlap] backwards, then wrap to end
  const firstEnd = Math.min(totalSize, clampedStart + pLen);
  const firstPass = await scanBackwardRange(
    source,
    pattern,
    0,
    firstEnd,
    chunkSize,
    overlap,
    caseInsensitive,
    signal,
    (delta) => {
      scanned += delta;
      options.onProgress?.(Math.min(scanned, totalSize), totalSize);
    },
  );
  if (firstPass !== null) return firstPass;

  if (wrapAround && clampedStart < totalSize - pLen) {
    return await scanBackwardRange(
      source,
      pattern,
      clampedStart + 1,
      totalSize,
      chunkSize,
      overlap,
      caseInsensitive,
      signal,
      (delta) => {
        scanned += delta;
        options.onProgress?.(Math.min(scanned, totalSize), totalSize);
      },
    );
  }

  return null;
}

async function scanForwardRange(
  source: BinaryDataSource,
  pattern: Uint8Array,
  rangeStart: number,
  rangeEnd: number,
  chunkSize: number,
  overlap: number,
  caseInsensitive: boolean,
  signal: AbortSignal | undefined,
  onChunk: (bytes: number) => void,
): Promise<SearchMatch | null> {
  let pos = rangeStart;
  while (pos + pattern.length <= rangeEnd) {
    if (signal?.aborted) return null;
    const readEnd = Math.min(rangeEnd, pos + chunkSize);
    const chunk = await source.readRange(pos, readEnd - pos);
    if (signal?.aborted) return null;

    const idx = indexOfPattern(chunk, pattern, 0, caseInsensitive);
    if (idx !== -1) {
      return { offset: pos + idx, length: pattern.length };
    }

    const advance = Math.max(1, chunk.length - overlap);
    onChunk(advance);
    if (readEnd >= rangeEnd) break;
    pos += advance;
  }
  return null;
}

async function scanBackwardRange(
  source: BinaryDataSource,
  pattern: Uint8Array,
  rangeStart: number,
  rangeEnd: number,
  chunkSize: number,
  overlap: number,
  caseInsensitive: boolean,
  signal: AbortSignal | undefined,
  onChunk: (bytes: number) => void,
): Promise<SearchMatch | null> {
  let end = rangeEnd;
  while (end - rangeStart >= pattern.length) {
    if (signal?.aborted) return null;
    const readStart = Math.max(rangeStart, end - chunkSize);
    const chunk = await source.readRange(readStart, end - readStart);
    if (signal?.aborted) return null;

    const idx = lastIndexOfPattern(chunk, pattern, chunk.length - pattern.length, caseInsensitive);
    if (idx !== -1) {
      return { offset: readStart + idx, length: pattern.length };
    }

    const step = Math.max(1, chunk.length - overlap);
    onChunk(step);
    if (readStart <= rangeStart) break;
    end -= step;
  }
  return null;
}
