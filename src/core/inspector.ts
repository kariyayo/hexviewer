import { HEX_UPPER } from './format';

export type Endianness = 'little' | 'big';

export interface InspectorValues {
  availableBytes: number;
  hexByte: string | null;
  binary: string | null;
  octal: string | null;
  int8: number | null;
  uint8: number | null;
  int16: number | null;
  uint16: number | null;
  int32: number | null;
  uint32: number | null;
  int64: string | null;
  uint64: string | null;
  float32: string | null;
  float64: string | null;
  utf8Char: string | null;
  utf8CodePoint: string | null;
  utf8Preview: string | null;
  sjisPreview: string | null;
  rgbHex: string | null;
  unixTimestamp: string | null;
}

export interface FileSignature {
  name: string;
  extension: string;
  mime?: string;
  description: string;
}

const utf8Lossy = new TextDecoder('utf-8', { fatal: false });
const utf8Strict = new TextDecoder('utf-8', { fatal: true });

let sjisDecoder: TextDecoder | null = null;
try {
  sjisDecoder = new TextDecoder('shift-jis', { fatal: false });
} catch {
  sjisDecoder = null;
}

function formatFloat(val: number, precision: number): string {
  if (Number.isNaN(val)) return 'NaN';
  if (val === Infinity) return '+Infinity';
  if (val === -Infinity) return '-Infinity';
  if (Object.is(val, -0)) return '-0';
  if (val === 0) return '0';
  const abs = Math.abs(val);
  if (abs >= 1e7 || (abs > 0 && abs < 1e-4)) {
    return val.toExponential(Math.min(precision, 6));
  }
  return Number(val.toPrecision(precision)).toString();
}

function decodeFirstUtf8Char(bytes: Uint8Array): { char: string; codePoint: string } | null {
  if (bytes.length === 0) return null;
  const b0 = bytes[0]!;
  let seqLen = 1;
  if (b0 < 0x80) seqLen = 1;
  else if ((b0 & 0xe0) === 0xc0 && b0 >= 0xc2) seqLen = 2;
  else if ((b0 & 0xf0) === 0xe0) seqLen = 3;
  else if ((b0 & 0xf8) === 0xf0 && b0 <= 0xf4) seqLen = 4;
  else return null;

  if (bytes.length < seqLen) return null;
  try {
    const ch = utf8Strict.decode(bytes.subarray(0, seqLen));
    const cp = ch.codePointAt(0);
    if (cp === undefined) return null;
    const cpHex = `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`;
    const display =
      cp < 0x20 || cp === 0x7f
        ? CONTROL_CHAR_NAMES[cp] ?? `(ctrl 0x${HEX_UPPER[cp]})`
        : ch;
    return { char: display, codePoint: cpHex };
  } catch {
    return null;
  }
}

const CONTROL_CHAR_NAMES: Record<number, string> = {
  0x00: 'NUL',
  0x01: 'SOH',
  0x02: 'STX',
  0x03: 'ETX',
  0x04: 'EOT',
  0x05: 'ENQ',
  0x06: 'ACK',
  0x07: 'BEL',
  0x08: 'BS',
  0x09: 'TAB',
  0x0a: 'LF (\\n)',
  0x0b: 'VT',
  0x0c: 'FF',
  0x0d: 'CR (\\r)',
  0x0e: 'SO',
  0x0f: 'SI',
  0x1b: 'ESC',
  0x7f: 'DEL',
};

function sanitizePreview(str: string): string {
  return str.replace(/[\u0000-\u001f\u007f]/g, '·');
}

export function inspectBytes(bytes: Uint8Array, endian: Endianness): InspectorValues {
  const len = bytes.byteLength;
  const little = endian === 'little';

  if (len === 0) {
    return {
      availableBytes: 0,
      hexByte: null,
      binary: null,
      octal: null,
      int8: null,
      uint8: null,
      int16: null,
      uint16: null,
      int32: null,
      uint32: null,
      int64: null,
      uint64: null,
      float32: null,
      float64: null,
      utf8Char: null,
      utf8CodePoint: null,
      utf8Preview: null,
      sjisPreview: null,
      rgbHex: null,
      unixTimestamp: null,
    };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const b0 = bytes[0]!;
  const uint32Val = len >= 4 ? view.getUint32(0, little) : null;
  const utf8Info = decodeFirstUtf8Char(bytes);

  const previewSlice = bytes.subarray(0, Math.min(len, 24));
  const utf8Preview = sanitizePreview(utf8Lossy.decode(previewSlice));
  const sjisPreview = sjisDecoder ? sanitizePreview(sjisDecoder.decode(previewSlice)) : null;

  let unixTimestamp: string | null = null;
  if (uint32Val !== null && uint32Val > 0 && uint32Val <= 4102444800) {
    // Valid range up to 2100-01-01
    unixTimestamp = new Date(uint32Val * 1000).toISOString().replace('.000Z', 'Z');
  }

  return {
    availableBytes: len,
    hexByte: `0x${HEX_UPPER[b0]}`,
    binary: b0.toString(2).padStart(8, '0'),
    octal: `0o${b0.toString(8).padStart(3, '0')}`,
    int8: view.getInt8(0),
    uint8: view.getUint8(0),
    int16: len >= 2 ? view.getInt16(0, little) : null,
    uint16: len >= 2 ? view.getUint16(0, little) : null,
    int32: len >= 4 ? view.getInt32(0, little) : null,
    uint32: uint32Val,
    int64: len >= 8 ? view.getBigInt64(0, little).toString() : null,
    uint64: len >= 8 ? view.getBigUint64(0, little).toString() : null,
    float32: len >= 4 ? formatFloat(view.getFloat32(0, little), 7) : null,
    float64: len >= 8 ? formatFloat(view.getFloat64(0, little), 12) : null,
    utf8Char: utf8Info?.char ?? null,
    utf8CodePoint: utf8Info?.codePoint ?? null,
    utf8Preview,
    sjisPreview,
    rgbHex:
      len >= 3
        ? `#${HEX_UPPER[bytes[0]!]!}${HEX_UPPER[bytes[1]!]!}${HEX_UPPER[bytes[2]!]!}`
        : null,
    unixTimestamp,
  };
}

interface MagicRule {
  offset?: number;
  bytes: number[];
  signature: FileSignature;
}

const MAGIC_RULES: MagicRule[] = [
  {
    bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    signature: { name: 'PNG Image', extension: 'png', mime: 'image/png', description: 'Portable Network Graphics' },
  },
  {
    bytes: [0xff, 0xd8, 0xff],
    signature: { name: 'JPEG Image', extension: 'jpg', mime: 'image/jpeg', description: 'JPEG / JFIF / Exif Image' },
  },
  {
    bytes: [0x47, 0x49, 0x46, 0x38, 0x39, 0x61],
    signature: { name: 'GIF89a Image', extension: 'gif', mime: 'image/gif', description: 'Graphics Interchange Format' },
  },
  {
    bytes: [0x47, 0x49, 0x46, 0x38, 0x37, 0x61],
    signature: { name: 'GIF87a Image', extension: 'gif', mime: 'image/gif', description: 'Graphics Interchange Format' },
  },
  {
    bytes: [0x25, 0x50, 0x44, 0x46, 0x2d],
    signature: { name: 'PDF Document', extension: 'pdf', mime: 'application/pdf', description: 'Portable Document Format' },
  },
  {
    bytes: [0x7f, 0x45, 0x4c, 0x46],
    signature: { name: 'ELF Binary', extension: 'elf', description: 'Executable and Linkable Format' },
  },
  {
    bytes: [0xcf, 0xfa, 0xed, 0xfe],
    signature: { name: 'Mach-O 64-bit (LE)', extension: 'macho', description: 'macOS / iOS 64-bit Executable' },
  },
  {
    bytes: [0xfe, 0xed, 0xfa, 0xcf],
    signature: { name: 'Mach-O 64-bit (BE)', extension: 'macho', description: 'macOS 64-bit Big-Endian Executable' },
  },
  {
    bytes: [0xce, 0xfa, 0xed, 0xfe],
    signature: { name: 'Mach-O 32-bit (LE)', extension: 'macho', description: 'macOS 32-bit Executable' },
  },
  {
    bytes: [0xca, 0xfe, 0xba, 0xbe],
    signature: { name: 'Java Class / Universal Mach-O', extension: 'class', description: 'JVM Bytecode or Fat Mach-O' },
  },
  {
    bytes: [0x00, 0x61, 0x73, 0x6d],
    signature: { name: 'WebAssembly', extension: 'wasm', mime: 'application/wasm', description: 'WebAssembly Binary Module' },
  },
  {
    bytes: [0x50, 0x4b, 0x03, 0x04],
    signature: { name: 'ZIP Archive', extension: 'zip', mime: 'application/zip', description: 'ZIP / JAR / DOCX / APK Archive' },
  },
  {
    bytes: [0x1f, 0x8b],
    signature: { name: 'GZIP Archive', extension: 'gz', mime: 'application/gzip', description: 'GNU Zip Compressed Data' },
  },
  {
    bytes: [0x28, 0xb5, 0x2f, 0xfd],
    signature: { name: 'Zstandard', extension: 'zst', description: 'Zstandard Compressed Stream' },
  },
  {
    bytes: [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c],
    signature: { name: '7-Zip Archive', extension: '7z', description: '7z Compressed Archive' },
  },
  {
    bytes: [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00],
    signature: { name: 'XZ Archive', extension: 'xz', description: 'XZ Compressed Stream' },
  },
  {
    bytes: [0x42, 0x5a, 0x68],
    signature: { name: 'BZIP2 Archive', extension: 'bz2', description: 'BZIP2 Compressed Data' },
  },
  {
    bytes: [0x53, 0x51, 0x4c, 0x69, 0x74, 0x65, 0x20, 0x66, 0x6f, 0x72, 0x6d, 0x61, 0x74, 0x20, 0x33, 0x00],
    signature: { name: 'SQLite 3 Database', extension: 'sqlite', description: 'SQLite 3 Database File' },
  },
  {
    bytes: [0x4d, 0x5a],
    signature: { name: 'PE / DOS Executable', extension: 'exe', description: 'Windows Portable Executable' },
  },
  {
    bytes: [0x49, 0x44, 0x33],
    signature: { name: 'MP3 Audio (ID3)', extension: 'mp3', mime: 'audio/mpeg', description: 'MP3 with ID3v2 Header' },
  },
  {
    bytes: [0x66, 0x4c, 0x61, 0x43],
    signature: { name: 'FLAC Audio', extension: 'flac', mime: 'audio/flac', description: 'Free Lossless Audio Codec' },
  },
  {
    bytes: [0x4f, 0x67, 0x67, 0x53],
    signature: { name: 'OGG Container', extension: 'ogg', mime: 'audio/ogg', description: 'Ogg Multimedia Container' },
  },
  {
    bytes: [0x42, 0x4d],
    signature: { name: 'BMP Image', extension: 'bmp', mime: 'image/bmp', description: 'Windows Bitmap Image' },
  },
  {
    bytes: [0xef, 0xbb, 0xbf],
    signature: { name: 'UTF-8 with BOM', extension: 'txt', description: 'UTF-8 Byte Order Mark Text' },
  },
  {
    offset: 4,
    bytes: [0x66, 0x74, 0x79, 0x70],
    signature: { name: 'ISO Media (MP4 / MOV)', extension: 'mp4', mime: 'video/mp4', description: 'ISO Base Media File Format' },
  },
];

export function detectFileSignature(header: Uint8Array): FileSignature | null {
  // RIFF container check (WEBP / WAV / AVI)
  if (
    header.length >= 12 &&
    header[0] === 0x52 &&
    header[1] === 0x49 &&
    header[2] === 0x46 &&
    header[3] === 0x46
  ) {
    const fourCC = String.fromCharCode(header[8]!, header[9]!, header[10]!, header[11]!);
    if (fourCC === 'WEBP') {
      return { name: 'WebP Image', extension: 'webp', mime: 'image/webp', description: 'RIFF WebP Image' };
    }
    if (fourCC === 'WAVE') {
      return { name: 'WAV Audio', extension: 'wav', mime: 'audio/wav', description: 'RIFF WAVE Audio' };
    }
    if (fourCC === 'AVI ') {
      return { name: 'AVI Video', extension: 'avi', mime: 'video/x-msvideo', description: 'RIFF AVI Video' };
    }
    return { name: `RIFF (${fourCC})`, extension: 'riff', description: 'RIFF Container' };
  }

  for (const rule of MAGIC_RULES) {
    const start = rule.offset ?? 0;
    if (header.length < start + rule.bytes.length) continue;
    let matched = true;
    for (let i = 0; i < rule.bytes.length; i++) {
      if (header[start + i] !== rule.bytes[i]) {
        matched = false;
        break;
      }
    }
    if (matched) return rule.signature;
  }

  return null;
}
