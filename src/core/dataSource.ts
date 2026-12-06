export interface BinaryDataSource {
  readonly name: string;
  readonly size: number;
  readonly lastModified: number;
  /** Read a range of bytes asynchronously. Clamps cleanly to [0, size]. */
  readRange(offset: number, length: number): Promise<Uint8Array>;
  /**
   * Attempt to read a range synchronously from cache/memory.
   * Returns null if any required page is not yet cached.
   */
  readRangeSync(offset: number, length: number): Uint8Array | null;
  /** Clear any cached pages to release memory. */
  clearCache(): void;
}

const DEFAULT_PAGE_SIZE = 64 * 1024; // 64 KiB pages
const DEFAULT_MAX_PAGES = 256; // Up to 16 MiB cache

/**
 * In-memory data source backed by a Uint8Array.
 * Used for sample files and unit tests.
 */
export class MemoryDataSource implements BinaryDataSource {
  readonly name: string;
  readonly size: number;
  readonly lastModified: number;
  private readonly data: Uint8Array;

  constructor(data: Uint8Array, name = 'untitled.bin', lastModified = Date.now()) {
    this.data = data;
    this.name = name;
    this.size = data.byteLength;
    this.lastModified = lastModified;
  }

  async readRange(offset: number, length: number): Promise<Uint8Array> {
    return this.readRangeSync(offset, length);
  }

  readRangeSync(offset: number, length: number): Uint8Array {
    if (length <= 0 || offset >= this.size || offset < 0) {
      return new Uint8Array(0);
    }
    const end = Math.min(this.size, offset + length);
    return this.data.subarray(offset, end);
  }

  clearCache(): void {
    // Nothing to evict for memory-backed data
  }
}

/**
 * Streaming, on-demand data source backed by a browser File or Blob.
 * Uses an LRU page cache over Blob.slice().arrayBuffer() so multi-GB files
 * can be browsed instantaneously with constant memory usage.
 */
export class BlobDataSource implements BinaryDataSource {
  readonly name: string;
  readonly size: number;
  readonly lastModified: number;
  private readonly blob: Blob;
  private readonly pageSize: number;
  private readonly maxPages: number;
  private readonly cache = new Map<number, Uint8Array>();
  private readonly inFlight = new Map<number, Promise<Uint8Array>>();

  constructor(
    file: File | Blob,
    options?: {
      name?: string;
      lastModified?: number;
      pageSize?: number;
      maxPages?: number;
    },
  ) {
    this.blob = file;
    this.size = file.size;
    this.name = options?.name ?? (file instanceof File ? file.name : 'blob.bin');
    this.lastModified =
      options?.lastModified ?? (file instanceof File ? file.lastModified : Date.now());
    this.pageSize = options?.pageSize ?? DEFAULT_PAGE_SIZE;
    this.maxPages = options?.maxPages ?? DEFAULT_MAX_PAGES;
  }

  readRangeSync(offset: number, length: number): Uint8Array | null {
    if (length <= 0 || offset >= this.size || offset < 0) {
      return new Uint8Array(0);
    }

    const end = Math.min(this.size, offset + length);
    const actualLength = end - offset;
    const firstPage = Math.floor(offset / this.pageSize);
    const lastPage = Math.floor((end - 1) / this.pageSize);

    // Fast path: single page hit
    if (firstPage === lastPage) {
      const page = this.getCachedPage(firstPage);
      if (!page) return null;
      const startInPage = offset - firstPage * this.pageSize;
      return page.subarray(startInPage, startInPage + actualLength);
    }

    // Multi-page read: verify all pages exist before assembling
    for (let p = firstPage; p <= lastPage; p++) {
      if (!this.cache.has(p)) return null;
    }

    const out = new Uint8Array(actualLength);
    let writePos = 0;
    for (let p = firstPage; p <= lastPage; p++) {
      const page = this.getCachedPage(p)!;
      const pageStart = p * this.pageSize;
      const sliceStart = Math.max(0, offset - pageStart);
      const sliceEnd = Math.min(page.byteLength, end - pageStart);
      out.set(page.subarray(sliceStart, sliceEnd), writePos);
      writePos += sliceEnd - sliceStart;
    }
    return out;
  }

  async readRange(offset: number, length: number): Promise<Uint8Array> {
    if (length <= 0 || offset >= this.size || offset < 0) {
      return new Uint8Array(0);
    }

    const cached = this.readRangeSync(offset, length);
    if (cached !== null) {
      return cached;
    }

    const end = Math.min(this.size, offset + length);
    const actualLength = end - offset;

    // For very large reads (e.g., streaming search chunks), bypass page cache
    if (actualLength > this.pageSize * 4) {
      const buffer = await this.blob.slice(offset, end).arrayBuffer();
      return new Uint8Array(buffer);
    }

    const firstPage = Math.floor(offset / this.pageSize);
    const lastPage = Math.floor((end - 1) / this.pageSize);

    const promises: Promise<Uint8Array>[] = [];
    for (let p = firstPage; p <= lastPage; p++) {
      promises.push(this.loadPage(p));
    }
    const pages = await Promise.all(promises);

    if (pages.length === 1) {
      const startInPage = offset - firstPage * this.pageSize;
      return pages[0]!.subarray(startInPage, startInPage + actualLength);
    }

    const out = new Uint8Array(actualLength);
    let writePos = 0;
    for (let i = 0; i < pages.length; i++) {
      const page = pages[i]!;
      const pageIndex = firstPage + i;
      const pageStart = pageIndex * this.pageSize;
      const sliceStart = Math.max(0, offset - pageStart);
      const sliceEnd = Math.min(page.byteLength, end - pageStart);
      out.set(page.subarray(sliceStart, sliceEnd), writePos);
      writePos += sliceEnd - sliceStart;
    }
    return out;
  }

  clearCache(): void {
    this.cache.clear();
    this.inFlight.clear();
  }

  private getCachedPage(pageIndex: number): Uint8Array | undefined {
    const page = this.cache.get(pageIndex);
    if (page !== undefined) {
      // Refresh LRU position
      this.cache.delete(pageIndex);
      this.cache.set(pageIndex, page);
    }
    return page;
  }

  private loadPage(pageIndex: number): Promise<Uint8Array> {
    const existing = this.getCachedPage(pageIndex);
    if (existing) {
      return Promise.resolve(existing);
    }

    const pending = this.inFlight.get(pageIndex);
    if (pending) {
      return pending;
    }

    const start = pageIndex * this.pageSize;
    const end = Math.min(this.size, start + this.pageSize);
    const promise = this.blob
      .slice(start, end)
      .arrayBuffer()
      .then((buf) => {
        const bytes = new Uint8Array(buf);
        this.inFlight.delete(pageIndex);
        this.putCachedPage(pageIndex, bytes);
        return bytes;
      })
      .catch((err) => {
        this.inFlight.delete(pageIndex);
        throw err;
      });

    this.inFlight.set(pageIndex, promise);
    return promise;
  }

  private putCachedPage(pageIndex: number, bytes: Uint8Array): void {
    if (this.cache.has(pageIndex)) {
      this.cache.delete(pageIndex);
    } else if (this.cache.size >= this.maxPages) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey !== undefined) {
        this.cache.delete(oldestKey);
      }
    }
    this.cache.set(pageIndex, bytes);
  }
}
