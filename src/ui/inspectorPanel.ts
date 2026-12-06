import {
  type Endianness,
  type FileSignature,
  type InspectorValues,
  inspectBytes,
} from '../core/inspector';

export interface InspectorPanelCallbacks {
  onEndianChange: (endian: Endianness) => void;
  onCopyValue: (label: string, value: string) => void;
}

interface RowSpec {
  label: string;
  key: keyof InspectorValues;
  mono?: boolean;
  swatchKey?: keyof InspectorValues;
  suffixKey?: keyof InspectorValues;
}

const INSPECTOR_ROWS: { group: string; items: RowSpec[] }[] = [
  {
    group: 'Single Byte',
    items: [
      { label: 'Hex', key: 'hexByte', mono: true },
      { label: 'Binary (8-bit)', key: 'binary', mono: true },
      { label: 'Octal', key: 'octal', mono: true },
      { label: 'Int8', key: 'int8', mono: true },
      { label: 'UInt8', key: 'uint8', mono: true },
    ],
  },
  {
    group: 'Integers',
    items: [
      { label: 'Int16', key: 'int16', mono: true },
      { label: 'UInt16', key: 'uint16', mono: true },
      { label: 'Int32', key: 'int32', mono: true },
      { label: 'UInt32', key: 'uint32', mono: true },
      { label: 'Int64', key: 'int64', mono: true },
      { label: 'UInt64', key: 'uint64', mono: true },
    ],
  },
  {
    group: 'Floating Point',
    items: [
      { label: 'Float32', key: 'float32', mono: true },
      { label: 'Float64', key: 'float64', mono: true },
    ],
  },
  {
    group: 'Text & Special',
    items: [
      { label: 'UTF-8 Char', key: 'utf8Char', suffixKey: 'utf8CodePoint' },
      { label: 'UTF-8 Text', key: 'utf8Preview' },
      { label: 'Shift_JIS', key: 'sjisPreview' },
      { label: 'RGB Color', key: 'rgbHex', mono: true, swatchKey: 'rgbHex' },
      { label: 'Unix Time (32b)', key: 'unixTimestamp', mono: true },
    ],
  },
];

export class InspectorPanel {
  private readonly container: HTMLElement;
  private readonly callbacks: InspectorPanelCallbacks;
  private readonly signatureBox: HTMLElement;
  private readonly offsetBanner: HTMLElement;
  private readonly rowsHost: HTMLElement;
  private readonly littleBtn: HTMLButtonElement;
  private readonly bigBtn: HTMLButtonElement;

  private endian: Endianness = 'little';
  private lastBytes: Uint8Array = new Uint8Array(0);

  constructor(container: HTMLElement, callbacks: InspectorPanelCallbacks) {
    this.container = container;
    this.callbacks = callbacks;

    this.container.innerHTML = `
      <div class="inspector-header">
        <span class="inspector-title">Data Inspector</span>
        <div class="segmented-control" role="radiogroup" aria-label="Byte Order">
          <button type="button" class="seg-btn active" data-endian="little" title="Little Endian (x86 / ARM)">LE</button>
          <button type="button" class="seg-btn" data-endian="big" title="Big Endian (Network)">BE</button>
        </div>
      </div>
      <div class="inspector-body">
        <div class="inspector-signature" hidden></div>
        <div class="inspector-offset-banner">オフセット未選択</div>
        <div class="inspector-groups"></div>
      </div>
    `;

    this.signatureBox = this.container.querySelector('.inspector-signature')!;
    this.offsetBanner = this.container.querySelector('.inspector-offset-banner')!;
    this.rowsHost = this.container.querySelector('.inspector-groups')!;
    this.littleBtn = this.container.querySelector('[data-endian="little"]')!;
    this.bigBtn = this.container.querySelector('[data-endian="big"]')!;

    this.littleBtn.addEventListener('click', () => this.setEndian('little'));
    this.bigBtn.addEventListener('click', () => this.setEndian('big'));

    this.renderValues(inspectBytes(new Uint8Array(0), this.endian));
  }

  setEndian(endian: Endianness): void {
    if (this.endian === endian) return;
    this.endian = endian;
    this.littleBtn.classList.toggle('active', endian === 'little');
    this.bigBtn.classList.toggle('active', endian === 'big');
    this.renderValues(inspectBytes(this.lastBytes, this.endian));
    this.callbacks.onEndianChange(endian);
  }

  getEndian(): Endianness {
    return this.endian;
  }

  setFileSignature(sig: FileSignature | null): void {
    if (!sig) {
      this.signatureBox.hidden = true;
      this.signatureBox.replaceChildren();
      return;
    }

    this.signatureBox.hidden = false;
    this.signatureBox.innerHTML = `
      <div class="sig-badge">${escapeHtml(sig.name)}</div>
      <div class="sig-desc">${escapeHtml(sig.description)}</div>
    `;
  }

  update(offset: number, bytes: Uint8Array): void {
    this.lastBytes = bytes;

    if (bytes.length === 0) {
      this.offsetBanner.textContent = 'ファイルを開くとデータが表示されます';
    } else {
      const hex = `0x${offset.toString(16).toUpperCase().padStart(8, '0')}`;
      this.offsetBanner.textContent = `Offset: ${hex} (${offset.toLocaleString()})`;
    }

    this.renderValues(inspectBytes(bytes, this.endian));
  }

  private renderValues(values: InspectorValues): void {
    const frag = document.createDocumentFragment();

    for (const section of INSPECTOR_ROWS) {
      const groupEl = document.createElement('div');
      groupEl.className = 'inspector-group';

      const heading = document.createElement('div');
      heading.className = 'inspector-group-title';
      heading.textContent = section.group;
      groupEl.appendChild(heading);

      const list = document.createElement('div');
      list.className = 'inspector-list';

      for (const spec of section.items) {
        const rawVal = values[spec.key];
        const hasVal = rawVal !== null && rawVal !== undefined && rawVal !== '';
        const textVal = hasVal ? String(rawVal) : '—';
        const suffixVal = spec.suffixKey ? values[spec.suffixKey] : null;
        const displayVal =
          hasVal && suffixVal ? `${textVal} (${String(suffixVal)})` : textVal;

        const row = document.createElement('button');
        row.type = 'button';
        row.className = hasVal ? 'inspector-row' : 'inspector-row inspector-row-empty';
        row.disabled = !hasVal;
        if (hasVal) {
          row.title = `クリックしてコピー: ${displayVal}`;
          row.addEventListener('click', () => {
            this.callbacks.onCopyValue(spec.label, textVal);
          });
        }

        const labelEl = document.createElement('span');
        labelEl.className = 'inspector-label';
        labelEl.textContent = spec.label;

        const valEl = document.createElement('span');
        valEl.className = spec.mono ? 'inspector-value mono' : 'inspector-value';

        if (spec.swatchKey && hasVal) {
          const swatch = document.createElement('span');
          swatch.className = 'color-swatch';
          swatch.style.backgroundColor = String(values[spec.swatchKey]);
          valEl.appendChild(swatch);
        }

        valEl.appendChild(document.createTextNode(displayVal));

        row.appendChild(labelEl);
        row.appendChild(valEl);
        list.appendChild(row);
      }

      groupEl.appendChild(list);
      frag.appendChild(groupEl);
    }

    this.rowsHost.replaceChildren(frag);
  }
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}
