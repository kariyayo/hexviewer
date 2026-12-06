export type AddressBase = 'hex' | 'dec';
export type TextEncoding = 'ascii' | 'latin1' | 'utf-8';

/** Precomputed uppercase hex lookup table for fast rendering. */
export const HEX_UPPER: readonly string[] = Array.from({ length: 256 }, (_, i) =>
  i.toString(16).toUpperCase().padStart(2, '0'),
);

/** Precomputed lowercase hex lookup table. */
export const HEX_LOWER: readonly string[] = Array.from({ length: 256 }, (_, i) =>
  i.toString(16).padStart(2, '0'),
);

/** Precomputed printable ASCII table (non-printable mapped to '·'). */
export const ASCII_CHAR: readonly string[] = Array.from({ length: 256 }, (_, i) =>
  i >= 0x20 && i <= 0x7e ? String.fromCharCode(i) : '·',
);

/** Precomputed Latin-1 table (control chars mapped to '·'). */
export const LATIN1_CHAR: readonly string[] = Array.from({ length: 256 }, (_, i) =>
  (i >= 0x20 && i <= 0x7e) || (i >= 0xa0 && i <= 0xff) ? String.fromCharCode(i) : '·',
);

export function isPrintableAscii(byte: number): boolean {
  return byte >= 0x20 && byte <= 0x7e;
}

export function isPrintableByte(byte: number, encoding: TextEncoding): boolean {
  if (encoding === 'latin1') {
    return (byte >= 0x20 && byte <= 0x7e) || (byte >= 0xa0 && byte <= 0xff);
  }
  return byte >= 0x20 && byte <= 0x7e;
}

/**
 * Decode bytes into a per-byte array of single display characters (1 slot per byte)
 * so the text pane stays strictly aligned with the hex pane.
 * For UTF-8, valid multi-byte sequences display the decoded character on the leading byte
 * and a continuation dot on trailing bytes.
 */
export function decodeLineForDisplay(bytes: Uint8Array, encoding: TextEncoding): {
  chars: string[];
  printable: boolean[];
} {
  const len = bytes.length;
  const chars = new Array<string>(len);
  const printable = new Array<boolean>(len);

  if (encoding === 'ascii') {
    for (let i = 0; i < len; i++) {
      const b = bytes[i]!;
      chars[i] = ASCII_CHAR[b]!;
      printable[i] = b >= 0x20 && b <= 0x7e;
    }
    return { chars, printable };
  }

  if (encoding === 'latin1') {
    for (let i = 0; i < len; i++) {
      const b = bytes[i]!;
      chars[i] = LATIN1_CHAR[b]!;
      printable[i] = (b >= 0x20 && b <= 0x7e) || (b >= 0xa0 && b <= 0xff);
    }
    return { chars, printable };
  }

  // UTF-8 mode: align 1 slot per byte while surfacing valid UTF-8 chars on lead byte
  let i = 0;
  while (i < len) {
    const b0 = bytes[i]!;
    if (b0 < 0x80) {
      chars[i] = ASCII_CHAR[b0]!;
      printable[i] = b0 >= 0x20 && b0 <= 0x7e;
      i += 1;
      continue;
    }

    // Determine expected UTF-8 sequence length
    let seqLen = 0;
    if ((b0 & 0xe0) === 0xc0 && b0 >= 0xc2) seqLen = 2;
    else if ((b0 & 0xf0) === 0xe0) seqLen = 3;
    else if ((b0 & 0xf8) === 0xf0 && b0 <= 0xf4) seqLen = 4;

    if (seqLen > 0 && i + seqLen <= len) {
      let valid = true;
      for (let k = 1; k < seqLen; k++) {
        if ((bytes[i + k]! & 0xc0) !== 0x80) {
          valid = false;
          break;
        }
      }
      if (valid) {
        const decoded = tryDecodeUtf8(bytes.subarray(i, i + seqLen));
        if (decoded !== null && !isControlCodePoint(decoded.codePointAt(0) ?? 0)) {
          chars[i] = decoded;
          printable[i] = true;
          for (let k = 1; k < seqLen; k++) {
            chars[i + k] = '·';
            printable[i + k] = false;
          }
          i += seqLen;
          continue;
        }
      }
    }

    chars[i] = '·';
    printable[i] = false;
    i += 1;
  }

  return { chars, printable };
}

const strictUtf8Decoder = new TextDecoder('utf-8', { fatal: true });

function tryDecodeUtf8(slice: Uint8Array): string | null {
  try {
    return strictUtf8Decoder.decode(slice);
  } catch {
    return null;
  }
}

function isControlCodePoint(cp: number): boolean {
  return (cp >= 0x00 && cp <= 0x1f) || (cp >= 0x7f && cp <= 0x9f);
}

/**
 * Compute minimum character width for the offset/address gutter.
 * Matches Hex Fiend's clean 8-digit hex minimum (e.g. 00000000), expanding for >4GB files.
 */
export function computeAddressWidth(fileSize: number, base: AddressBase): number {
  const maxOffset = Math.max(0, fileSize - 1);
  if (base === 'hex') {
    const digits = maxOffset.toString(16).length;
    if (digits <= 8) return 8;
    return digits % 2 === 0 ? digits : digits + 1;
  }
  const digits = maxOffset.toString(10).length;
  return Math.max(8, digits);
}

export function formatOffset(
  offset: number,
  base: AddressBase,
  width: number,
  uppercase = true,
): string {
  const raw = base === 'hex' ? offset.toString(16) : offset.toString(10);
  const formatted = uppercase && base === 'hex' ? raw.toUpperCase() : raw;
  return formatted.padStart(width, '0');
}

export function formatByteSize(bytes: number): string {
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const k = 1024;
  const idx = Math.min(Math.floor(Math.log(bytes) / Math.log(k)), units.length - 1);
  const value = bytes / k ** idx;
  if (idx === 0) return `${bytes} B`;
  return `${value >= 100 ? value.toFixed(1) : value.toFixed(2)} ${units[idx]}`;
}

/**
 * Parse a user-entered offset expression.
 * Supports:
 *  - Hex with prefix: `0x1A0`, `0Xff`
 *  - Hex without prefix (when defaultBase === 'hex' or contains a-f): `1A0`, `ff`
 *  - Decimal: `4096` (when defaultBase === 'dec')
 *  - Relative offsets: `+16`, `+0x20`, `-0x10`
 *  - Percentage: `50%`, `12.5%`
 * Returns a clamped integer offset in [0, Math.max(0, maxSize - 1)], or null if invalid.
 */
export function parseOffsetInput(
  rawInput: string,
  currentOffset: number,
  maxSize: number,
  defaultBase: AddressBase = 'hex',
): number | null {
  const input = rawInput.trim().replaceAll('_', '').replaceAll(',', '').replaceAll(' ', '');
  if (!input || maxSize <= 0) return null;

  const maxValid = Math.max(0, maxSize - 1);

  // Percentage e.g. "50%"
  if (input.endsWith('%')) {
    const pct = Number(input.slice(0, -1));
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) return null;
    const offset = Math.floor((pct / 100) * maxValid);
    return Math.min(maxValid, Math.max(0, offset));
  }

  // Relative offset e.g. "+0x10", "-16"
  let relativeSign = 0;
  let body = input;
  if (input.startsWith('+')) {
    relativeSign = 1;
    body = input.slice(1);
  } else if (input.startsWith('-')) {
    relativeSign = -1;
    body = input.slice(1);
  }

  if (!body) return null;

  let value: number;
  if (/^0[xX][0-9a-fA-F]+$/.test(body)) {
    value = Number.parseInt(body.slice(2), 16);
  } else if (defaultBase === 'hex') {
    if (!/^[0-9a-fA-F]+$/.test(body)) return null;
    value = Number.parseInt(body, 16);
  } else {
    if (/^[0-9]+$/.test(body)) {
      value = Number.parseInt(body, 10);
    } else if (/^[0-9a-fA-F]+$/.test(body)) {
      // Allow bare hex containing a-f even in dec mode
      value = Number.parseInt(body, 16);
    } else {
      return null;
    }
  }

  if (!Number.isSafeInteger(value)) return null;

  const target = relativeSign !== 0 ? currentOffset + relativeSign * value : value;
  return Math.min(maxValid, Math.max(0, target));
}

export function formatBytesAsHex(
  bytes: Uint8Array,
  uppercase = true,
  separator = ' ',
): string {
  const table = uppercase ? HEX_UPPER : HEX_LOWER;
  const parts = new Array<string>(bytes.length);
  for (let i = 0; i < bytes.length; i++) {
    parts[i] = table[bytes[i]!]!;
  }
  return parts.join(separator);
}

export function formatBytesAsAscii(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i]!;
    out += b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : '.';
  }
  return out;
}

export function formatBytesAsCArray(bytes: Uint8Array, name = 'data'): string {
  const lines: string[] = [];
  for (let i = 0; i < bytes.length; i += 12) {
    const chunk: string[] = [];
    const end = Math.min(bytes.length, i + 12);
    for (let j = i; j < end; j++) {
      chunk.push(`0x${HEX_UPPER[bytes[j]!]}`);
    }
    lines.push(`  ${chunk.join(', ')}`);
  }
  return `const unsigned char ${name}[${bytes.length}] = {\n${lines.join(',\n')}\n};`;
}
