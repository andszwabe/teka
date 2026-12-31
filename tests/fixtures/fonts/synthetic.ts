import zlib from 'node:zlib';

export interface SyntheticFont {
  family?: string;
  weight?: number;
  italic?: boolean;
  width?: number;
  fsType?: number;
  signature?: string;
  omit?: string;
}

/** A tiny made-up font: enough structure to be read, with no real letter shapes. */
function syntheticTables(spec: SyntheticFont): Array<[string, Buffer]> {
  const records: Array<[number, string]> = [
    [1, spec.family ?? 'Example Grotesk'],
    [2, spec.italic ? 'Italic' : 'Regular'],
  ];
  const strings = records.map(([, text]) => Buffer.from(text, 'utf16le').swap16());
  const name = Buffer.alloc(6 + records.length * 12);
  name.writeUInt16BE(records.length, 2);
  name.writeUInt16BE(name.length, 4);
  let offset = 0;
  records.forEach(([id], i) => {
    const at = 6 + i * 12;
    name.writeUInt16BE(3, at);
    name.writeUInt16BE(1, at + 2);
    name.writeUInt16BE(0x409, at + 4);
    name.writeUInt16BE(id, at + 6);
    name.writeUInt16BE(strings[i].length, at + 8);
    name.writeUInt16BE(offset, at + 10);
    offset += strings[i].length;
  });
  const os2 = Buffer.alloc(96);
  os2.writeUInt16BE(spec.weight ?? 400, 4);
  os2.writeUInt16BE(spec.width ?? 5, 6);
  os2.writeUInt16BE(spec.fsType ?? 0, 8);
  os2.writeUInt16BE(spec.italic ? 1 : 0, 62);
  const tables: Array<[string, Buffer]> = [
    ['name', Buffer.concat([name, ...strings])],
    ['OS/2', os2],
    ['head', Buffer.alloc(54)],
    ['cmap', Buffer.alloc(4)],
    ['glyf', Buffer.alloc(4)],
  ];
  return tables.filter(([tag]) => tag !== spec.omit);
}

export function syntheticTtf(spec: SyntheticFont = {}): Buffer {
  const tables = syntheticTables(spec);
  const header = Buffer.alloc(12 + tables.length * 16);
  header.write(spec.signature ?? '\x00\x01\x00\x00', 0, 'latin1');
  header.writeUInt16BE(tables.length, 4);
  let offset = header.length;
  tables.forEach(([tag, data], i) => {
    const at = 12 + i * 16;
    header.write(tag, at, 'latin1');
    header.writeUInt32BE(offset, at + 8);
    header.writeUInt32BE(data.length, at + 12);
    offset += data.length;
  });
  return Buffer.concat([header, ...tables.map(([, data]) => data)]);
}

export function syntheticWoff2(spec: SyntheticFont = {}): Buffer {
  // Every tag is written out in full (index 63); glyf says "not transformed" (version 3).
  const tables = syntheticTables(spec);
  const directory = tables.map(([tag, data]) =>
    Buffer.concat([
      Buffer.from([tag === 'glyf' ? 0xff : 0x3f]),
      Buffer.from(tag, 'latin1'),
      Buffer.from(data.length > 127 ? [0x80 | (data.length >> 7), data.length & 0x7f] : [data.length]),
    ]),
  );
  const compressed = zlib.brotliCompressSync(Buffer.concat(tables.map(([, data]) => data)));
  const header = Buffer.alloc(48);
  header.write('wOF2', 0, 'latin1');
  header.writeUInt16BE(tables.length, 12);
  header.writeUInt32BE(compressed.length, 20);
  return Buffer.concat([header, ...directory, compressed]);
}
