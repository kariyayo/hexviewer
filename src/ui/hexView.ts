import type { BinaryDataSource } from '../core/dataSource';
import {
  type AddressBase,
  type TextEncoding,
  HEX_UPPER,
  computeAddressWidth,
  decodeLineForDisplay,
  formatOffset,
} from '../core/format';
import {
  type VirtualScrollMetrics,
  computeVirtualScrollMetrics,
  rowToScrollTop,
  scrollTopToVisibleRange,
} from '../core/virtualScroll';

export type ActivePane = 'hex' | 'text';

export interface SelectionState {
  /** Anchor offset where selection started (inclusive). */
  anchor: number;
  /** Active/cursor offset (inclusive). */
  focus: number;
}

export interface NormalizedSelection {
  start: number;
  end: number; // inclusive
  length: number;
}

export interface HexViewConfig {
  bytesPerLine: number;
  groupSize: number;
  addressBase: AddressBase;
  encoding: TextEncoding;
  dimZeros: boolean;
}

export interface HexViewCallbacks {
  onSelectionChange: (selection: NormalizedSelection | null, focusOffset: number, pane: ActivePane) => void;
  onAddressBaseToggle?: () => void;
}

const ROW_HEIGHT = 22;

export function normalizeSelection(sel: SelectionState | null): NormalizedSelection | null {
  if (!sel) return null;
  const start = Math.min(sel.anchor, sel.focus);
  const end = Math.max(sel.anchor, sel.focus);
  return { start, end, length: end - start + 1 };
}

export class HexView {
  private readonly container: HTMLElement;
  private readonly headerEl: HTMLElement;
  private readonly scrollerEl: HTMLElement;
  private readonly spacerEl: HTMLElement;
  private readonly contentEl: HTMLElement;
  private readonly callbacks: HexViewCallbacks;

  private source: BinaryDataSource | null = null;
  private config: HexViewConfig = {
    bytesPerLine: 16,
    groupSize: 1,
    addressBase: 'hex',
    encoding: 'ascii',
    dimZeros: true,
  };

  private metrics: VirtualScrollMetrics = computeVirtualScrollMetrics(0, 16, ROW_HEIGHT, 400);
  private addressWidth = 8;
  private selection: SelectionState | null = null;
  private activePane: ActivePane = 'hex';
  private hoveredOffset: number | null = null;
  private searchMatch: { start: number; end: number } | null = null;

  private isDragging = false;
  private dragPane: ActivePane = 'hex';
  private renderToken = 0;
  private rafId: number | null = null;
  private resizeObserver: ResizeObserver;

  constructor(container: HTMLElement, callbacks: HexViewCallbacks) {
    this.container = container;
    this.callbacks = callbacks;

    this.container.classList.add('hexview-root');
    this.container.tabIndex = 0;
    this.container.setAttribute('role', 'region');
    this.container.setAttribute('aria-label', 'Binary hex viewer');

    // Column header bar
    this.headerEl = document.createElement('div');
    this.headerEl.className = 'hexview-header';

    // Virtual scroller
    this.scrollerEl = document.createElement('div');
    this.scrollerEl.className = 'hexview-scroller';

    this.spacerEl = document.createElement('div');
    this.spacerEl.className = 'hexview-spacer';

    this.contentEl = document.createElement('div');
    this.contentEl.className = 'hexview-content';

    this.scrollerEl.appendChild(this.spacerEl);
    this.scrollerEl.appendChild(this.contentEl);

    this.container.appendChild(this.headerEl);
    this.container.appendChild(this.scrollerEl);

    this.bindEvents();

    this.resizeObserver = new ResizeObserver(() => {
      this.recomputeMetrics();
      this.scheduleRender();
    });
    this.resizeObserver.observe(this.scrollerEl);

    this.renderHeader();
  }

  setSource(source: BinaryDataSource | null): void {
    this.source = source;
    this.searchMatch = null;
    this.hoveredOffset = null;
    this.scrollerEl.scrollTop = 0;

    if (source && source.size > 0) {
      this.selection = { anchor: 0, focus: 0 };
      this.addressWidth = computeAddressWidth(source.size, this.config.addressBase);
    } else {
      this.selection = null;
      this.addressWidth = 8;
    }

    this.recomputeMetrics();
    this.renderHeader();
    this.renderNow();
    this.emitSelection();
  }

  getSource(): BinaryDataSource | null {
    return this.source;
  }

  getConfig(): Readonly<HexViewConfig> {
    return this.config;
  }

  updateConfig(partial: Partial<HexViewConfig>): void {
    const prevBytesPerLine = this.config.bytesPerLine;
    const focusBefore = this.selection?.focus ?? 0;

    this.config = { ...this.config, ...partial };
    this.addressWidth = computeAddressWidth(this.source?.size ?? 0, this.config.addressBase);

    this.recomputeMetrics();
    this.renderHeader();

    if (prevBytesPerLine !== this.config.bytesPerLine && this.source && this.source.size > 0) {
      this.scrollToOffset(focusBefore, 'nearest');
    } else {
      this.renderNow();
    }
  }

  getSelection(): NormalizedSelection | null {
    return normalizeSelection(this.selection);
  }

  getFocusOffset(): number {
    return this.selection?.focus ?? 0;
  }

  getActivePane(): ActivePane {
    return this.activePane;
  }

  setSelection(start: number, end = start, pane?: ActivePane): void {
    if (!this.source || this.source.size === 0) return;
    const max = this.source.size - 1;
    const clampedStart = Math.max(0, Math.min(max, start));
    const clampedEnd = Math.max(0, Math.min(max, end));
    this.selection = { anchor: clampedStart, focus: clampedEnd };
    if (pane) this.activePane = pane;
    this.renderNow();
    this.emitSelection();
  }

  setSearchMatch(match: { offset: number; length: number } | null): void {
    if (!match) {
      this.searchMatch = null;
    } else {
      this.searchMatch = { start: match.offset, end: match.offset + match.length - 1 };
    }
    this.renderNow();
  }

  scrollToOffset(offset: number, align: 'center' | 'nearest' | 'top' = 'center'): void {
    if (!this.source || this.source.size === 0) return;
    const clamped = Math.max(0, Math.min(this.source.size - 1, offset));
    const targetRow = Math.floor(clamped / this.config.bytesPerLine);

    const currentRange = scrollTopToVisibleRange(this.scrollerEl.scrollTop, this.metrics, 0);
    const fullVisibleRows = Math.max(1, Math.floor(this.metrics.viewportHeight / ROW_HEIGHT));

    if (align === 'nearest') {
      if (targetRow >= currentRange.firstRow && targetRow < currentRange.firstRow + fullVisibleRows) {
        this.renderNow();
        return;
      }
      const desiredTop =
        targetRow < currentRange.firstRow
          ? targetRow
          : Math.max(0, targetRow - fullVisibleRows + 1);
      this.scrollerEl.scrollTop = rowToScrollTop(desiredTop, this.metrics);
    } else if (align === 'top') {
      this.scrollerEl.scrollTop = rowToScrollTop(targetRow, this.metrics);
    } else {
      const desiredTop = Math.max(0, targetRow - Math.floor(fullVisibleRows / 3));
      this.scrollerEl.scrollTop = rowToScrollTop(desiredTop, this.metrics);
    }

    this.renderNow();
  }

  focus(): void {
    this.container.focus({ preventScroll: true });
  }

  destroy(): void {
    this.resizeObserver.disconnect();
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
  }

  private bindEvents(): void {
    this.scrollerEl.addEventListener(
      'scroll',
      () => {
        this.scheduleRender();
      },
      { passive: true },
    );

    // Mouse selection & hover
    this.contentEl.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || !this.source || this.source.size === 0) return;
      const cell = this.findByteCell(e.target);
      if (!cell) return;

      e.preventDefault();
      this.container.focus({ preventScroll: true });

      const offset = Number(cell.dataset.offset);
      const pane = (cell.dataset.pane as ActivePane) || 'hex';
      this.activePane = pane;
      this.dragPane = pane;
      this.isDragging = true;

      if (e.shiftKey && this.selection) {
        this.selection = { anchor: this.selection.anchor, focus: offset };
      } else {
        this.selection = { anchor: offset, focus: offset };
      }
      this.renderNow();
      this.emitSelection();
    });

    this.contentEl.addEventListener('mousemove', (e) => {
      const cell = this.findByteCell(e.target);
      const nextHover = cell ? Number(cell.dataset.offset) : null;

      if (this.isDragging && nextHover !== null && this.selection) {
        if (this.selection.focus !== nextHover) {
          this.selection = { anchor: this.selection.anchor, focus: nextHover };
          this.activePane = this.dragPane;
          this.renderNow();
          this.emitSelection();
        }
      }

      if (nextHover !== this.hoveredOffset) {
        this.hoveredOffset = nextHover;
        this.updateHoverHighlight();
      }
    });

    this.contentEl.addEventListener('mouseleave', () => {
      if (this.hoveredOffset !== null) {
        this.hoveredOffset = null;
        this.updateHoverHighlight();
      }
    });

    window.addEventListener('mouseup', () => {
      this.isDragging = false;
    });

    // Keyboard navigation inside hex viewer
    this.container.addEventListener('keydown', (e) => {
      if (!this.source || this.source.size === 0) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      const max = this.source.size - 1;
      const bpl = this.config.bytesPerLine;
      const current = this.selection?.focus ?? 0;
      const pageBytes = Math.max(1, Math.floor(this.metrics.viewportHeight / ROW_HEIGHT) - 1) * bpl;

      let next: number | null = null;
      switch (e.key) {
        case 'ArrowRight':
          next = Math.min(max, current + 1);
          break;
        case 'ArrowLeft':
          next = Math.max(0, current - 1);
          break;
        case 'ArrowDown':
          next = Math.min(max, current + bpl);
          break;
        case 'ArrowUp':
          next = Math.max(0, current - bpl);
          break;
        case 'PageDown':
          next = Math.min(max, current + pageBytes);
          break;
        case 'PageUp':
          next = Math.max(0, current - pageBytes);
          break;
        case 'Home':
          next = Math.floor(current / bpl) * bpl;
          break;
        case 'End':
          next = Math.min(max, Math.floor(current / bpl) * bpl + bpl - 1);
          break;
        case 'Tab':
          e.preventDefault();
          this.activePane = this.activePane === 'hex' ? 'text' : 'hex';
          this.renderNow();
          this.emitSelection();
          return;
        default:
          return;
      }

      if (next !== null) {
        e.preventDefault();
        if (e.shiftKey && this.selection) {
          this.selection = { anchor: this.selection.anchor, focus: next };
        } else {
          this.selection = { anchor: next, focus: next };
        }
        this.scrollToOffset(next, 'nearest');
        this.emitSelection();
      }
    });
  }

  private findByteCell(target: EventTarget | null): HTMLElement | null {
    if (!(target instanceof HTMLElement)) return null;
    return target.closest<HTMLElement>('[data-offset]');
  }

  private recomputeMetrics(): void {
    const viewportHeight = this.scrollerEl.clientHeight || 400;
    this.metrics = computeVirtualScrollMetrics(
      this.source?.size ?? 0,
      this.config.bytesPerLine,
      ROW_HEIGHT,
      viewportHeight,
    );
    this.spacerEl.style.height = `${this.metrics.spacerHeight}px`;
  }

  private scheduleRender(): void {
    if (this.rafId !== null) return;
    this.rafId = requestAnimationFrame(() => {
      this.rafId = null;
      this.renderNow();
    });
  }

  private renderHeader(): void {
    const { bytesPerLine, groupSize, addressBase } = this.config;
    const addrLabel = addressBase === 'hex' ? 'OFFSET (HEX)' : 'OFFSET (DEC)';

    const addrHeader = document.createElement('div');
    addrHeader.className = 'hex-col-addr header-addr-btn';
    addrHeader.style.width = `${Math.max(this.addressWidth, 8) + 2}ch`;
    addrHeader.title = 'クリックで16進 / 10進表示を切り替え';
    addrHeader.textContent = addrLabel;
    addrHeader.addEventListener('click', () => {
      this.callbacks.onAddressBaseToggle?.();
    });

    const hexHeader = document.createElement('div');
    hexHeader.className = 'hex-col-bytes';
    for (let i = 0; i < bytesPerLine; i++) {
      const cell = document.createElement('span');
      cell.className = 'hex-byte hex-header-col';
      cell.dataset.col = String(i);
      if (i > 0 && i % groupSize === 0) {
        cell.classList.add('group-gap');
      }
      if (bytesPerLine >= 16 && i === Math.floor(bytesPerLine / 2)) {
        cell.classList.add('mid-gap');
      }
      cell.textContent = HEX_UPPER[i] ?? i.toString(16).toUpperCase().padStart(2, '0');
      hexHeader.appendChild(cell);
    }

    const textHeader = document.createElement('div');
    textHeader.className = 'hex-col-text';
    textHeader.textContent =
      this.config.encoding === 'ascii'
        ? 'ASCII'
        : this.config.encoding === 'utf-8'
          ? 'UTF-8'
          : 'LATIN-1';

    this.headerEl.replaceChildren(addrHeader, hexHeader, textHeader);
    this.updateActiveHeaderColumn();
  }

  private renderNow(): void {
    const token = ++this.renderToken;
    const source = this.source;

    if (!source || source.size === 0) {
      this.contentEl.replaceChildren();
      return;
    }

    const range = scrollTopToVisibleRange(this.scrollerEl.scrollTop, this.metrics, 4);
    const { bytesPerLine } = this.config;
    const byteStart = range.firstRow * bytesPerLine;
    const byteLength = (range.lastRow - range.firstRow) * bytesPerLine;

    // Position the content layer smoothly at the current scroll position
    const layerTop = this.scrollerEl.scrollTop + range.offsetY;
    this.contentEl.style.transform = `translateY(${layerTop}px)`;
    this.headerEl.scrollLeft = this.scrollerEl.scrollLeft;

    // Try synchronous cache read first for zero-flicker 60fps scrolling
    const syncBytes = source.readRangeSync(byteStart, byteLength);
    if (syncBytes !== null) {
      this.paintRows(range.firstRow, range.lastRow, byteStart, syncBytes);
      return;
    }

    // Async page load for uncached regions (large files)
    source.readRange(byteStart, byteLength).then((bytes) => {
      if (token !== this.renderToken) return;
      this.paintRows(range.firstRow, range.lastRow, byteStart, bytes);
    });
  }

  private paintRows(
    firstRow: number,
    lastRow: number,
    byteStart: number,
    bytes: Uint8Array,
  ): void {
    const { bytesPerLine, groupSize, addressBase, encoding, dimZeros } = this.config;
    const normSel = normalizeSelection(this.selection);
    const focusOffset = this.selection?.focus ?? -1;
    const match = this.searchMatch;
    const addrWidthStyle = `${Math.max(this.addressWidth, 8) + 2}ch`;

    const fragment = document.createDocumentFragment();

    for (let row = firstRow; row < lastRow; row++) {
      const rowOffset = row * bytesPerLine;
      const relStart = rowOffset - byteStart;
      const rowLen = Math.min(bytesPerLine, Math.max(0, bytes.length - relStart));
      if (rowLen <= 0) break;

      const rowSlice = bytes.subarray(relStart, relStart + rowLen);
      const { chars, printable } = decodeLineForDisplay(rowSlice, encoding);

      const rowEl = document.createElement('div');
      rowEl.className = row % 2 === 1 ? 'hex-row hex-row-alt' : 'hex-row';
      rowEl.style.height = `${ROW_HEIGHT}px`;

      // Highlight row address if cursor is on this row
      const hasCursorInRow = focusOffset >= rowOffset && focusOffset < rowOffset + rowLen;
      if (hasCursorInRow) {
        rowEl.classList.add('hex-row-current');
      }

      // 1. Address gutter
      const addrEl = document.createElement('div');
      addrEl.className = 'hex-col-addr';
      addrEl.style.width = addrWidthStyle;
      addrEl.textContent = formatOffset(rowOffset, addressBase, this.addressWidth);
      rowEl.appendChild(addrEl);

      // 2. Hex bytes column
      const hexCol = document.createElement('div');
      hexCol.className = 'hex-col-bytes';

      // 3. Text column
      const textCol = document.createElement('div');
      textCol.className = 'hex-col-text';

      for (let i = 0; i < bytesPerLine; i++) {
        const isGap = i > 0 && i % groupSize === 0;
        const isMid = bytesPerLine >= 16 && i === Math.floor(bytesPerLine / 2);

        if (i < rowLen) {
          const absOffset = rowOffset + i;
          const byteVal = rowSlice[i]!;

          const inSel = normSel !== null && absOffset >= normSel.start && absOffset <= normSel.end;
          const isFocus = absOffset === focusOffset;
          const inMatch = match !== null && absOffset >= match.start && absOffset <= match.end;
          const isZero = dimZeros && byteVal === 0;
          const isHover = absOffset === this.hoveredOffset;

          // Hex span
          const hexSpan = document.createElement('span');
          hexSpan.dataset.offset = String(absOffset);
          hexSpan.dataset.pane = 'hex';
          let hexCls = 'hex-byte';
          if (isGap) hexCls += ' group-gap';
          if (isMid) hexCls += ' mid-gap';
          if (isZero) hexCls += ' byte-zero';
          if (inMatch) hexCls += ' byte-match';
          if (inSel) {
            hexCls += this.activePane === 'hex' ? ' byte-sel-primary' : ' byte-sel-secondary';
          }
          if (isFocus) hexCls += ' byte-focus';
          if (isHover) hexCls += ' byte-hover';
          hexSpan.className = hexCls;
          hexSpan.textContent = HEX_UPPER[byteVal]!;
          hexCol.appendChild(hexSpan);

          // Text span
          const textSpan = document.createElement('span');
          textSpan.dataset.offset = String(absOffset);
          textSpan.dataset.pane = 'text';
          let textCls = 'text-char';
          if (!printable[i]) textCls += ' char-nonprint';
          if (inMatch) textCls += ' byte-match';
          if (inSel) {
            textCls += this.activePane === 'text' ? ' byte-sel-primary' : ' byte-sel-secondary';
          }
          if (isFocus) textCls += ' byte-focus';
          if (isHover) textCls += ' byte-hover';
          textSpan.className = textCls;
          textSpan.textContent = chars[i]!;
          textCol.appendChild(textSpan);
        } else {
          // Padding cells on final short row for clean alignment
          const emptyHex = document.createElement('span');
          let emptyCls = 'hex-byte hex-byte-empty';
          if (isGap) emptyCls += ' group-gap';
          if (isMid) emptyCls += ' mid-gap';
          emptyHex.className = emptyCls;
          emptyHex.textContent = '  ';
          hexCol.appendChild(emptyHex);
        }
      }

      rowEl.appendChild(hexCol);
      rowEl.appendChild(textCol);
      fragment.appendChild(rowEl);
    }

    this.contentEl.replaceChildren(fragment);
    this.updateActiveHeaderColumn();
  }

  private updateHoverHighlight(): void {
    const prev = this.contentEl.querySelectorAll('.byte-hover');
    for (const el of prev) el.classList.remove('byte-hover');

    if (this.hoveredOffset !== null) {
      const cells = this.contentEl.querySelectorAll(`[data-offset="${this.hoveredOffset}"]`);
      for (const el of cells) el.classList.add('byte-hover');
    }

    this.updateActiveHeaderColumn();
  }

  private updateActiveHeaderColumn(): void {
    const targetOffset = this.hoveredOffset ?? this.selection?.focus ?? null;
    const activeCol = targetOffset !== null ? targetOffset % this.config.bytesPerLine : -1;
    const cols = this.headerEl.querySelectorAll<HTMLElement>('.hex-header-col');
    for (const col of cols) {
      col.classList.toggle('col-active', Number(col.dataset.col) === activeCol);
    }
  }

  private emitSelection(): void {
    this.callbacks.onSelectionChange(
      normalizeSelection(this.selection),
      this.selection?.focus ?? 0,
      this.activePane,
    );
  }
}
