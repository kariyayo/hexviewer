export const MAX_VIRTUAL_SCROLL_HEIGHT = 10_000_000;

export interface VirtualScrollMetrics {
  totalRows: number;
  rowHeight: number;
  viewportHeight: number;
  /** CSS height to assign to the spacer element (clamped to browser safe max). */
  spacerHeight: number;
  /** True when the file is large enough that scroll coordinates are scaled. */
  isScaled: boolean;
  /** Maximum valid top row index. */
  maxTopRow: number;
  /** Number of rows that fit inside the viewport. */
  visibleRowCount: number;
}

export interface VisibleRange {
  firstRow: number;
  lastRow: number; // exclusive
  /** Pixel offset to shift the rendered rows layer for smooth sub-row scrolling. */
  offsetY: number;
}

export function computeVirtualScrollMetrics(
  fileSize: number,
  bytesPerLine: number,
  rowHeight: number,
  viewportHeight: number,
): VirtualScrollMetrics {
  const safeBytesPerLine = Math.max(1, bytesPerLine);
  const safeRowHeight = Math.max(1, rowHeight);
  const safeViewport = Math.max(safeRowHeight, viewportHeight);

  const totalRows = fileSize > 0 ? Math.ceil(fileSize / safeBytesPerLine) : 0;
  const rawHeight = totalRows * safeRowHeight;
  const isScaled = rawHeight > MAX_VIRTUAL_SCROLL_HEIGHT;
  const spacerHeight = isScaled ? MAX_VIRTUAL_SCROLL_HEIGHT : rawHeight;
  const visibleRowCount = Math.ceil(safeViewport / safeRowHeight);
  const maxTopRow = Math.max(0, totalRows - Math.floor(safeViewport / safeRowHeight));

  return {
    totalRows,
    rowHeight: safeRowHeight,
    viewportHeight: safeViewport,
    spacerHeight,
    isScaled,
    maxTopRow,
    visibleRowCount,
  };
}

export function scrollTopToVisibleRange(
  scrollTop: number,
  metrics: VirtualScrollMetrics,
  overscan = 3,
): VisibleRange {
  if (metrics.totalRows === 0) {
    return { firstRow: 0, lastRow: 0, offsetY: 0 };
  }

  const clampedScrollTop = Math.max(0, scrollTop);

  let topRow: number;
  let offsetY: number;

  if (!metrics.isScaled) {
    topRow = Math.floor(clampedScrollTop / metrics.rowHeight);
    offsetY = -(clampedScrollTop % metrics.rowHeight);
  } else {
    const maxScrollTop = Math.max(1, metrics.spacerHeight - metrics.viewportHeight);
    const ratio = Math.min(1, clampedScrollTop / maxScrollTop);
    topRow = Math.round(ratio * metrics.maxTopRow);
    offsetY = 0;
  }

  const firstRow = Math.max(0, Math.min(topRow, metrics.totalRows - 1));
  const lastRow = Math.min(metrics.totalRows, firstRow + metrics.visibleRowCount + overscan);

  return { firstRow, lastRow, offsetY };
}

export function rowToScrollTop(row: number, metrics: VirtualScrollMetrics): number {
  if (metrics.totalRows === 0) return 0;
  const clampedRow = Math.max(0, Math.min(row, metrics.maxTopRow));

  if (!metrics.isScaled) {
    return clampedRow * metrics.rowHeight;
  }

  if (metrics.maxTopRow === 0) return 0;
  const maxScrollTop = Math.max(0, metrics.spacerHeight - metrics.viewportHeight);
  return Math.round((clampedRow / metrics.maxTopRow) * maxScrollTop);
}
