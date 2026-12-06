import { MemoryDataSource } from './dataSource';

export interface SampleFileDescriptor {
  id: string;
  label: string;
  description: string;
  create: () => MemoryDataSource;
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i]!;
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  const crcVal = crc32(out.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, crcVal, false);
  return out;
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function buildSamplePng(): MemoryDataSource {
  const enc = new TextEncoder();
  const signature = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  // IHDR: 16x16, 8-bit RGBA
  const ihdrData = new Uint8Array(13);
  const ihdrView = new DataView(ihdrData.buffer);
  ihdrView.setUint32(0, 16, false);
  ihdrView.setUint32(4, 16, false);
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = 6; // RGBA
  ihdrData[10] = 0;
  ihdrData[11] = 0;
  ihdrData[12] = 0;

  const text1 = pngChunk(
    'tEXt',
    concatBytes([enc.encode('Software'), new Uint8Array([0]), enc.encode('HexViewer (Bun.js)')]),
  );
  const text2 = pngChunk(
    'tEXt',
    concatBytes([
      enc.encode('Comment'),
      new Uint8Array([0]),
      enc.encode('Mac Hex Fiend inspired browser binary viewer! 日本語UTF-8テスト'),
    ]),
  );

  // Minimal zlib-wrapped raw block (uncompressed deflate block of a tiny payload)
  const rawPayload = new Uint8Array(128);
  for (let i = 0; i < rawPayload.length; i++) {
    rawPayload[i] = (i * 19 + 7) & 0xff;
  }
  const idat = pngChunk('IDAT', rawPayload);
  const iend = pngChunk('IEND', new Uint8Array(0));

  const bytes = concatBytes([signature, pngChunk('IHDR', ihdrData), text1, text2, idat, iend]);
  return new MemoryDataSource(bytes, 'sample-icon.png');
}

function buildSampleElf(): MemoryDataSource {
  const size = 2048;
  const buf = new Uint8Array(size);
  const view = new DataView(buf.buffer);
  const enc = new TextEncoder();

  // ELF64 header (little endian, x86-64 executable)
  buf.set([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00], 0);
  view.setUint16(16, 2, true); // ET_EXEC
  view.setUint16(18, 0x3e, true); // EM_X86_64
  view.setUint32(20, 1, true); // EV_CURRENT
  view.setBigUint64(24, 0x0000000000401000n, true); // e_entry
  view.setBigUint64(32, 64n, true); // e_phoff
  view.setBigUint64(40, 1024n, true); // e_shoff
  view.setUint16(52, 64, true); // e_ehsize
  view.setUint16(54, 56, true); // e_phentsize
  view.setUint16(56, 2, true); // e_phnum

  // Data inspector showcase section at 0x100
  const label = enc.encode('--- DATA INSPECTOR TEST VALUES ---\n');
  buf.set(label, 0x100);
  view.setInt32(0x140, -123456789, true);
  view.setUint32(0x144, 0xdeadbeef, true);
  view.setFloat32(0x148, Math.PI, true);
  view.setFloat64(0x150, Math.E, true);
  view.setUint32(0x158, 1796515200, true); // Unix timestamp (2026-12-06)
  // RGB accent swatch bytes at 0x15C
  buf.set([0x3b, 0x82, 0xf6, 0xff], 0x15c);

  // String table at 0x200
  const strings = [
    '.shstrtab',
    '.text',
    '.rodata',
    '.data',
    '.bss',
    'Hello from HexViewer!',
    'こんにちは、バイナリビューア！',
  ];
  let cursor = 0x200;
  for (const s of strings) {
    const encoded = enc.encode(s);
    buf.set(encoded, cursor);
    cursor += encoded.length + 1; // null terminated
  }

  // Simulated x86-64 machine code pattern at 0x300
  const codePattern = [
    0x55, 0x48, 0x89, 0xe5, 0x48, 0x83, 0xec, 0x10, 0xb8, 0x2a, 0x00, 0x00, 0x00, 0xc9, 0xc3, 0x90,
  ];
  for (let i = 0; i < 32; i++) {
    buf.set(codePattern, 0x300 + i * 16);
  }

  // Structured gradient bytes from 0x500 to end
  for (let i = 0x500; i < size; i++) {
    buf[i] = i & 0xff;
  }

  return new MemoryDataSource(buf, 'sample-program.elf');
}

function buildSampleLargeBinary(): MemoryDataSource {
  // 256 KiB generated binary to test smooth virtual scrolling & search
  const size = 256 * 1024;
  const buf = new Uint8Array(size);
  const enc = new TextEncoder();

  // Fill with deterministic pseudo-random + structured blocks
  let seed = 0x12345678;
  for (let i = 0; i < size; i++) {
    if ((i & 0x3ff) < 32) {
      buf[i] = 0x00;
    } else {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      buf[i] = (seed >>> 24) & 0xff;
    }
  }

  // Embed searchable markers at known offsets
  buf.set(enc.encode('HEXVIEWER_HEADER_V1\0'), 0);
  buf.set(enc.encode('MARKER_ALPHA_0x10000'), 0x10000);
  buf.set(enc.encode('MARKER_BETA_0x28000_日本語'), 0x28000);
  buf.set(enc.encode('HEXVIEWER_FOOTER_EOF'), size - 20);

  return new MemoryDataSource(buf, 'sample-256kb.bin');
}

export const SAMPLE_FILES: SampleFileDescriptor[] = [
  {
    id: 'png',
    label: 'sample-icon.png',
    description: 'PNGヘッダー・チャンク構造 (249 B)',
    create: buildSamplePng,
  },
  {
    id: 'elf',
    label: 'sample-program.elf',
    description: 'ELF64バイナリ・数値/UTF-8サンプル (2 KB)',
    create: buildSampleElf,
  },
  {
    id: 'large',
    label: 'sample-256kb.bin',
    description: '仮想スクロール・検索テスト用 (256 KB)',
    create: buildSampleLargeBinary,
  },
];
