import { type BinaryDataSource, BlobDataSource, RemoteDataSource } from './core/dataSource';
import {
  type AddressBase,
  type TextEncoding,
  formatByteSize,
  formatBytesAsAscii,
  formatBytesAsCArray,
  formatBytesAsHex,
  parseOffsetInput,
} from './core/format';
import { detectFileSignature } from './core/inspector';
import { SAMPLE_FILES } from './core/samples';
import {
  type SearchDirection,
  type SearchMode,
  encodeTextQuery,
  parseHexQuery,
  searchBinary,
} from './core/search';
import { type ActivePane, HexView, type NormalizedSelection } from './ui/hexView';
import { InspectorPanel } from './ui/inspectorPanel';

declare const __STATIC_PAGES__: boolean | undefined;

const MAX_COPY_BYTES = 1024 * 1024; // 1 MiB safeguard for clipboard copy

// DOM elements
const fileInput = document.getElementById('file-input') as HTMLInputElement;
const btnOpen = document.getElementById('btn-open') as HTMLButtonElement;
const btnWelcomeOpen = document.getElementById('btn-welcome-open') as HTMLButtonElement;
const filePill = document.getElementById('file-pill') as HTMLElement;
const filePillName = document.getElementById('file-pill-name') as HTMLElement;
const filePillSize = document.getElementById('file-pill-size') as HTMLElement;

const selectBpl = document.getElementById('select-bpl') as HTMLSelectElement;
const selectGroup = document.getElementById('select-group') as HTMLSelectElement;
const selectEncoding = document.getElementById('select-encoding') as HTMLSelectElement;
const btnAddrBase = document.getElementById('btn-addr-base') as HTMLButtonElement;

const btnFind = document.getElementById('btn-find') as HTMLButtonElement;
const btnJump = document.getElementById('btn-jump') as HTMLButtonElement;
const btnInspector = document.getElementById('btn-inspector') as HTMLButtonElement;
const btnTheme = document.getElementById('btn-theme') as HTMLButtonElement;

const findBar = document.getElementById('find-bar') as HTMLElement;
const searchModeHex = document.getElementById('search-mode-hex') as HTMLButtonElement;
const searchModeText = document.getElementById('search-mode-text') as HTMLButtonElement;
const findInput = document.getElementById('find-input') as HTMLInputElement;
const findCiWrap = document.getElementById('find-ci-wrap') as HTMLElement;
const findCi = document.getElementById('find-ci') as HTMLInputElement;
const btnFindPrev = document.getElementById('btn-find-prev') as HTMLButtonElement;
const btnFindNext = document.getElementById('btn-find-next') as HTMLButtonElement;
const btnFindCancel = document.getElementById('btn-find-cancel') as HTMLButtonElement;
const findStatus = document.getElementById('find-status') as HTMLElement;
const btnFindClose = document.getElementById('btn-find-close') as HTMLButtonElement;

const jumpBar = document.getElementById('jump-bar') as HTMLElement;
const jumpInput = document.getElementById('jump-input') as HTMLInputElement;
const btnJumpGo = document.getElementById('btn-jump-go') as HTMLButtonElement;
const jumpStatus = document.getElementById('jump-status') as HTMLElement;
const btnJumpClose = document.getElementById('btn-jump-close') as HTMLButtonElement;

const welcomeView = document.getElementById('welcome-view') as HTMLElement;
const sampleGrid = document.getElementById('sample-grid') as HTMLElement;
const hexviewHost = document.getElementById('hexview-host') as HTMLElement;
const inspectorSidebar = document.getElementById('inspector-sidebar') as HTMLElement;

const statusSize = document.getElementById('status-size') as HTMLElement;
const statusCursor = document.getElementById('status-cursor') as HTMLElement;
const statusSelection = document.getElementById('status-selection') as HTMLElement;
const statusCopyActions = document.getElementById('status-copy-actions') as HTMLElement;
const btnCopyHex = document.getElementById('btn-copy-hex') as HTMLButtonElement;
const btnCopyAscii = document.getElementById('btn-copy-ascii') as HTMLButtonElement;
const btnCopyC = document.getElementById('btn-copy-c') as HTMLButtonElement;

const dropOverlay = document.getElementById('drop-overlay') as HTMLElement;
const toastEl = document.getElementById('toast') as HTMLElement;

// App state
let currentSource: BinaryDataSource | null = null;
let isCliMode = false;
let searchMode: SearchMode = 'hex';
let searchAbortController: AbortController | null = null;
let lastMatchOffset: number | null = null;
let inspectorRequestId = 0;
let toastTimer: number | null = null;

function showToast(message: string): void {
  toastEl.textContent = message;
  toastEl.classList.add('visible');
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toastEl.classList.remove('visible');
    toastTimer = null;
  }, 2000);
}

async function copyText(text: string, label: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    showToast(`${label} をコピーしました`);
  } catch {
    showToast('クリップボードへのコピーに失敗しました');
  }
}

// Theme management
function initTheme(): void {
  const saved = localStorage.getItem('hexviewer-theme');
  const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  const theme = saved === 'dark' || saved === 'light' ? saved : prefersDark ? 'dark' : 'light';
  applyTheme(theme);
}

function applyTheme(theme: 'light' | 'dark'): void {
  document.documentElement.dataset.theme = theme;
  btnTheme.textContent = theme === 'dark' ? '☾' : '☀';
  btnTheme.title = theme === 'dark' ? 'ライトテーマに切り替え' : 'ダークテーマに切り替え';
  localStorage.setItem('hexviewer-theme', theme);
}

btnTheme.addEventListener('click', () => {
  const current = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
  applyTheme(current === 'dark' ? 'light' : 'dark');
});

// Initialize components
const inspectorPanel = new InspectorPanel(inspectorSidebar, {
  onEndianChange: () => {
    // Panel re-renders itself; nothing else needed
  },
  onCopyValue: (label, value) => {
    void copyText(value, label);
  },
});

const hexView = new HexView(hexviewHost, {
  onSelectionChange: (sel, focusOffset, pane) => {
    updateStatusBar(sel, focusOffset, pane);
    void refreshInspector(focusOffset);
  },
  onAddressBaseToggle: () => {
    toggleAddressBase();
  },
});

function toggleAddressBase(): void {
  const next: AddressBase = hexView.getConfig().addressBase === 'hex' ? 'dec' : 'hex';
  hexView.updateConfig({ addressBase: next });
  btnAddrBase.textContent = next.toUpperCase();
}

async function refreshInspector(offset: number): Promise<void> {
  const reqId = ++inspectorRequestId;
  if (!currentSource || currentSource.size === 0) {
    inspectorPanel.update(0, new Uint8Array(0));
    return;
  }
  const bytes = await currentSource.readRange(offset, 32);
  if (reqId !== inspectorRequestId) return;
  inspectorPanel.update(offset, bytes);
}

function updateStatusBar(
  sel: NormalizedSelection | null,
  focusOffset: number,
  _pane: ActivePane,
): void {
  if (!currentSource) {
    statusSize.textContent = 'ファイル未選択';
    statusCursor.textContent = '';
    statusSelection.textContent = '';
    statusCopyActions.hidden = true;
    return;
  }

  statusSize.textContent = `Size: ${formatByteSize(currentSource.size)} (${currentSource.size.toLocaleString()} bytes)`;

  if (currentSource.size === 0) {
    statusCursor.textContent = '空のファイル (0 bytes)';
    statusSelection.textContent = '';
    statusCopyActions.hidden = true;
    return;
  }

  const hexOff = `0x${focusOffset.toString(16).toUpperCase().padStart(8, '0')}`;
  statusCursor.textContent = `Offset: ${hexOff} (${focusOffset.toLocaleString()})`;

  if (sel && sel.length > 1) {
    const startHex = `0x${sel.start.toString(16).toUpperCase()}`;
    const endHex = `0x${sel.end.toString(16).toUpperCase()}`;
    statusSelection.textContent = `Selected: ${startHex}–${endHex} (${sel.length.toLocaleString()} bytes)`;
  } else {
    statusSelection.textContent = '';
  }

  statusCopyActions.hidden = !sel;
}

async function openDataSource(source: BinaryDataSource): Promise<void> {
  // Cancel any in-progress search
  searchAbortController?.abort();
  searchAbortController = null;
  lastMatchOffset = null;
  findStatus.textContent = '';
  findStatus.classList.remove('is-error');

  currentSource?.clearCache();
  currentSource = source;

  welcomeView.hidden = true;
  filePill.hidden = false;
  filePillName.textContent = source.name;
  filePillName.title = source.path ?? source.name;
  filePillSize.textContent = formatByteSize(source.size);

  btnFind.disabled = source.size === 0;
  btnJump.disabled = source.size === 0;

  document.title = `${source.name} — HexViewer`;

  hexView.setSource(source);
  hexView.focus();

  // Detect file signature from first 32 bytes
  if (source.size > 0) {
    const header = await source.readRange(0, 32);
    if (currentSource === source) {
      inspectorPanel.setFileSignature(detectFileSignature(header));
    }
  } else {
    inspectorPanel.setFileSignature(null);
  }
}

function openFile(file: File): void {
  const ds = new BlobDataSource(file);
  void openDataSource(ds);
}

// File picker wiring
btnOpen.addEventListener('click', () => fileInput.click());
btnWelcomeOpen.addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0];
  if (file) {
    openFile(file);
    fileInput.value = '';
  }
});

// Sample buttons
for (const sample of SAMPLE_FILES) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'sample-btn';
  btn.innerHTML = `
    <span class="sample-btn-name">${sample.label}</span>
    <span class="sample-btn-desc">${sample.description}</span>
  `;
  btn.addEventListener('click', () => {
    void openDataSource(sample.create());
  });
  sampleGrid.appendChild(btn);
}

// Toolbar controls
selectBpl.addEventListener('change', () => {
  hexView.updateConfig({ bytesPerLine: Number(selectBpl.value) });
});

selectGroup.addEventListener('change', () => {
  hexView.updateConfig({ groupSize: Number(selectGroup.value) });
});

selectEncoding.addEventListener('change', () => {
  hexView.updateConfig({ encoding: selectEncoding.value as TextEncoding });
});

btnAddrBase.addEventListener('click', () => toggleAddressBase());

btnInspector.addEventListener('click', () => toggleInspector());

function toggleInspector(): void {
  const nextHidden = !inspectorSidebar.hidden;
  inspectorSidebar.hidden = nextHidden;
  btnInspector.classList.toggle('is-active', !nextHidden);
}

// ===== Search =====
function setSearchMode(mode: SearchMode): void {
  searchMode = mode;
  searchModeHex.classList.toggle('active', mode === 'hex');
  searchModeText.classList.toggle('active', mode === 'text');
  findCiWrap.hidden = mode !== 'text';
  findInput.placeholder =
    mode === 'hex'
      ? '例: 89 50 4E 47 または 89504e47'
      : '例: IHDR, ELF, テキスト (UTF-8)';
  lastMatchOffset = null;
}

searchModeHex.addEventListener('click', () => setSearchMode('hex'));
searchModeText.addEventListener('click', () => setSearchMode('text'));

function openFindBar(): void {
  if (!currentSource || currentSource.size === 0) return;
  jumpBar.hidden = true;
  findBar.hidden = false;
  btnFind.classList.add('is-active');
  btnJump.classList.remove('is-active');
  findInput.focus();
  findInput.select();
}

function closeFindBar(): void {
  searchAbortController?.abort();
  findBar.hidden = true;
  btnFind.classList.remove('is-active');
  hexView.setSearchMatch(null);
  hexView.focus();
}

btnFind.addEventListener('click', () => {
  if (findBar.hidden) openFindBar();
  else closeFindBar();
});
btnFindClose.addEventListener('click', () => closeFindBar());

async function runSearch(direction: SearchDirection): Promise<void> {
  if (!currentSource || currentSource.size === 0) return;
  const query = findInput.value;
  if (!query.trim()) {
    findStatus.textContent = '検索パターンを入力してください';
    findStatus.classList.add('is-error');
    return;
  }

  let pattern: Uint8Array | null;
  if (searchMode === 'hex') {
    pattern = parseHexQuery(query);
    if (!pattern) {
      findStatus.textContent = '16進数は偶数桁の 0-9 / A-F で入力してください';
      findStatus.classList.add('is-error');
      return;
    }
  } else {
    pattern = encodeTextQuery(query);
  }

  // Abort any running search
  searchAbortController?.abort();
  const controller = new AbortController();
  searchAbortController = controller;

  btnFindCancel.hidden = false;
  findStatus.classList.remove('is-error');
  findStatus.textContent = '検索中…';

  const baseOffset = lastMatchOffset ?? hexView.getFocusOffset();
  const startOffset =
    direction === 'forward'
      ? lastMatchOffset !== null
        ? baseOffset + 1
        : baseOffset
      : lastMatchOffset !== null
        ? Math.max(0, baseOffset - 1)
        : Math.max(0, baseOffset - 1);

  try {
    const match = await searchBinary(currentSource, pattern, {
      startOffset,
      direction,
      caseInsensitive: searchMode === 'text' && findCi.checked,
      wrapAround: true,
      signal: controller.signal,
      onProgress: (scanned, total) => {
        if (total > 4 * 1024 * 1024) {
          const pct = Math.min(100, Math.round((scanned / total) * 100));
          findStatus.textContent = `検索中… ${pct}%`;
        }
      },
    });

    if (controller.signal.aborted) {
      findStatus.textContent = '検索を中止しました';
      return;
    }

    if (!match) {
      lastMatchOffset = null;
      hexView.setSearchMatch(null);
      findStatus.textContent = '一致するデータが見つかりません';
      findStatus.classList.add('is-error');
      return;
    }

    lastMatchOffset = match.offset;
    hexView.setSearchMatch(match);
    hexView.setSelection(match.offset, match.offset + match.length - 1);
    hexView.scrollToOffset(match.offset, 'center');
    findStatus.textContent = `一致: 0x${match.offset.toString(16).toUpperCase().padStart(8, '0')} (${match.length} B)`;
  } finally {
    if (searchAbortController === controller) {
      searchAbortController = null;
      btnFindCancel.hidden = true;
    }
  }
}

btnFindNext.addEventListener('click', () => void runSearch('forward'));
btnFindPrev.addEventListener('click', () => void runSearch('backward'));
btnFindCancel.addEventListener('click', () => searchAbortController?.abort());
findInput.addEventListener('input', () => {
  lastMatchOffset = null;
});
findInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    void runSearch(e.shiftKey ? 'backward' : 'forward');
  } else if (e.key === 'Escape') {
    e.preventDefault();
    closeFindBar();
  }
});

// ===== Jump to Offset =====
function openJumpBar(): void {
  if (!currentSource || currentSource.size === 0) return;
  findBar.hidden = true;
  jumpBar.hidden = false;
  btnJump.classList.add('is-active');
  btnFind.classList.remove('is-active');
  jumpStatus.textContent = '';
  jumpStatus.classList.remove('is-error');
  jumpInput.focus();
  jumpInput.select();
}

function closeJumpBar(): void {
  jumpBar.hidden = true;
  btnJump.classList.remove('is-active');
  hexView.focus();
}

function executeJump(): void {
  if (!currentSource || currentSource.size === 0) return;
  const parsed = parseOffsetInput(
    jumpInput.value,
    hexView.getFocusOffset(),
    currentSource.size,
    hexView.getConfig().addressBase,
  );

  if (parsed === null) {
    jumpStatus.textContent = '無効なオフセットです (例: 0x100, +16, 50%)';
    jumpStatus.classList.add('is-error');
    return;
  }

  hexView.setSelection(parsed, parsed);
  hexView.scrollToOffset(parsed, 'center');
  jumpStatus.classList.remove('is-error');
  jumpStatus.textContent = `0x${parsed.toString(16).toUpperCase().padStart(8, '0')} に移動しました`;
  closeJumpBar();
}

btnJump.addEventListener('click', () => {
  if (jumpBar.hidden) openJumpBar();
  else closeJumpBar();
});
btnJumpClose.addEventListener('click', () => closeJumpBar());
btnJumpGo.addEventListener('click', () => executeJump());
jumpInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    executeJump();
  } else if (e.key === 'Escape') {
    e.preventDefault();
    closeJumpBar();
  }
});

// ===== Copy Selected Bytes =====
async function copySelected(format: 'hex' | 'ascii' | 'c'): Promise<void> {
  if (!currentSource) return;
  const sel = hexView.getSelection();
  if (!sel) return;

  if (sel.length > MAX_COPY_BYTES) {
    showToast(`選択範囲が大きすぎます (上限 ${formatByteSize(MAX_COPY_BYTES)})`);
    return;
  }

  const bytes = await currentSource.readRange(sel.start, sel.length);
  if (format === 'hex') {
    await copyText(formatBytesAsHex(bytes), `Hex (${bytes.length} B)`);
  } else if (format === 'ascii') {
    await copyText(formatBytesAsAscii(bytes), `Text (${bytes.length} B)`);
  } else {
    await copyText(formatBytesAsCArray(bytes), `C Array (${bytes.length} B)`);
  }
}

btnCopyHex.addEventListener('click', () => void copySelected('hex'));
btnCopyAscii.addEventListener('click', () => void copySelected('ascii'));
btnCopyC.addEventListener('click', () => void copySelected('c'));

// ===== Drag & Drop anywhere on window =====
let dragDepth = 0;

window.addEventListener('dragenter', (e) => {
  if (isCliMode || !e.dataTransfer?.types.includes('Files')) return;
  e.preventDefault();
  dragDepth++;
  dropOverlay.hidden = false;
});

window.addEventListener('dragover', (e) => {
  if (isCliMode || !e.dataTransfer?.types.includes('Files')) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
});

window.addEventListener('dragleave', () => {
  if (isCliMode) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) {
    dropOverlay.hidden = true;
  }
});

window.addEventListener('drop', (e) => {
  if (isCliMode) return;
  e.preventDefault();
  dragDepth = 0;
  dropOverlay.hidden = true;
  const file = e.dataTransfer?.files[0];
  if (file) {
    openFile(file);
  }
});

// ===== Global Keyboard Shortcuts =====
window.addEventListener('keydown', (e) => {
  const mod = e.metaKey || e.ctrlKey;

  if (mod && e.key.toLowerCase() === 'o') {
    if (isCliMode) return;
    e.preventDefault();
    fileInput.click();
    return;
  }

  if (mod && e.key.toLowerCase() === 'f') {
    e.preventDefault();
    openFindBar();
    return;
  }

  if (mod && e.key.toLowerCase() === 'g') {
    e.preventDefault();
    openJumpBar();
    return;
  }

  if (mod && e.key.toLowerCase() === 'i') {
    e.preventDefault();
    toggleInspector();
    return;
  }

  if (mod && e.key.toLowerCase() === 'c') {
    // Only intercept copy when user isn't selecting text inside an input element
    const active = document.activeElement;
    if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) return;
    if (window.getSelection()?.toString()) return;
    if (currentSource && hexView.getSelection()) {
      e.preventDefault();
      void copySelected(hexView.getActivePane() === 'text' ? 'ascii' : 'hex');
    }
    return;
  }

  if (e.key === 'Escape') {
    if (!findBar.hidden) closeFindBar();
    else if (!jumpBar.hidden) closeJumpBar();
  }
});

async function tryLoadCliFile(): Promise<void> {
  if (typeof __STATIC_PAGES__ !== 'undefined' && __STATIC_PAGES__) {
    return;
  }

  try {
    const res = await fetch('./api/file/meta', { cache: 'no-store' });
    if (!res.ok) return;
    const contentType = res.headers.get('content-type') ?? '';
    if (!contentType.includes('application/json')) return;

    const meta = (await res.json()) as {
      mode?: string;
      name?: string;
      path?: string;
      size?: number;
      lastModified?: number;
    };

    if (
      meta.mode === 'cli' &&
      typeof meta.name === 'string' &&
      typeof meta.size === 'number'
    ) {
      isCliMode = true;
      btnOpen.hidden = true;
      welcomeView.hidden = true;

      const remote = new RemoteDataSource({
        endpoint: './api/file/chunk',
        name: meta.name,
        path: meta.path,
        size: meta.size,
        lastModified: meta.lastModified ?? Date.now(),
      });
      await openDataSource(remote);
    }
  } catch {
    // Ignore when running purely as a static site without CLI backend
  }
}

initTheme();
void tryLoadCliFile();
