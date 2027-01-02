/**
 * Builds small PDFs with text and pictures at known places, so what TEKA reads can be compared with
 * what was put there. Positions are given from the top left corner of the page, in points.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

export type FixtureFont = 'regular' | 'bold' | 'italic';

export interface FixtureText {
  x: number;
  /** The baseline. */
  y: number;
  text: string;
  size?: number;
  font?: FixtureFont;
  /** Looks right on the page but reads back as private-use characters, as with a broken font map. */
  garbled?: boolean;
}

export interface FixturePicture {
  x: number;
  y: number;
  width: number;
  height: number;
  /** Only this window of the picture shows. */
  clip?: { x: number; y: number; width: number; height: number };
  /** Grey samples of the picture's own, row by row; a flat 4 × 4 square when absent. */
  samples?: { width: number; height: number; data: Buffer };
}

export interface FixturePage {
  texts?: FixtureText[];
  pictures?: FixturePicture[];
  /** Text drawn through a predefined Japanese character map, which needs the local map files. */
  japanese?: { x: number; y: number; text: string };
}

export interface FixtureOptions {
  title?: string;
  author?: string;
  bookmarks?: { title: string; page: number }[];
}

export const PAGE_WIDTH = 595;
export const PAGE_HEIGHT = 842;

const FONTS: Record<FixtureFont, string> = {
  regular: 'Fixture-Regular',
  bold: 'Fixture-Bold',
  italic: 'Fixture-Italic',
};

const hex = (value: number): string => value.toString(16).padStart(4, '0').toUpperCase();
const codes = (text: string): string => [...text].map((c) => hex(c.charCodeAt(0))).join('');
const utf16 = (text: string): string => `<FEFF${codes(text)}>`;
const byteCodes = (text: string): string =>
  [...text].map((c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('');

const BROKEN_TO_UNICODE = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap
/CMapName /Broken-UCS def /CMapType 2 def
1 begincodespacerange <00> <FF> endcodespacerange
1 beginbfrange <20> <7E> <E020> endbfrange
endcmap CMapName currentdict /CMap defineresource pop end end`;

/** A free font shipped with PDF.js, put inside the fixture so that it has real letter shapes. */
const letterShapes = (): Buffer =>
  fs.readFileSync(
    path.join(
      path.dirname(require.resolve('pdfjs-dist/package.json')),
      'standard_fonts/LiberationSans-Regular.ttf',
    ),
  );

/** Character codes are the Unicode values themselves, so any letter reads back as written. */
const TO_UNICODE = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap
/CMapName /Adobe-Identity-UCS def /CMapType 2 def
1 begincodespacerange <0000> <FFFF> endcodespacerange
1 beginbfrange <0000> <FFFF> <0000> endbfrange
endcmap CMapName currentdict /CMap defineresource pop end end`;

export function syntheticLayoutPdf(pages: FixturePage[], options: FixtureOptions = {}): Buffer {
  const objects: Buffer[] = [];
  const add = (body: string | Buffer): number =>
    objects.push(Buffer.isBuffer(body) ? body : Buffer.from(body, 'latin1'));
  const stream = (dictionary: string, bytes: Buffer): Buffer =>
    Buffer.concat([
      Buffer.from(`<< ${dictionary} /Length ${bytes.length} >>\nstream\n`, 'latin1'),
      bytes,
      Buffer.from('\nendstream', 'latin1'),
    ]);

  const catalog = add('');
  const tree = add('');
  const toUnicode = add(stream('', Buffer.from(TO_UNICODE, 'latin1')));
  const type0 = (name: string, encoding: string, ordering: string, extra: string): number => {
    const descriptor = add(
      `<< /Type /FontDescriptor /FontName /${name} /Flags 32 /FontBBox [0 -200 1000 800] /ItalicAngle 0 /Ascent 800 /Descent -200 /CapHeight 700 /StemV 80 >>`,
    );
    const descendant = add(
      `<< /Type /Font /Subtype /CIDFontType0 /BaseFont /${name} /CIDSystemInfo << /Registry (Adobe) /Ordering (${ordering}) /Supplement 0 >> /FontDescriptor ${descriptor} 0 R /DW 500 >>`,
    );
    return add(
      `<< /Type /Font /Subtype /Type0 /BaseFont /${name} /Encoding /${encoding} /DescendantFonts [${descendant} 0 R]${extra} >>`,
    );
  };
  const fonts = Object.entries(FONTS).map(
    ([key, name]) =>
      `/${key} ${type0(name, 'Identity-H', 'Identity', ` /ToUnicode ${toUnicode} 0 R`)} 0 R`,
  );
  if (pages.some((p) => p.japanese)) {
    fonts.push(`/japanese ${type0('Fixture-Mincho', 'UniJIS-UCS2-H', 'Japan1', '')} 0 R`);
  }
  if (pages.some((p) => p.texts?.some((t) => t.garbled))) {
    const file = letterShapes();
    const program = add(
      stream(`/Length1 ${file.length} /Filter /FlateDecode`, zlib.deflateSync(file)),
    );
    const map = add(stream('', Buffer.from(BROKEN_TO_UNICODE, 'latin1')));
    const descriptor = add(
      `<< /Type /FontDescriptor /FontName /Helvetica /Flags 32 /FontBBox [-544 -303 1302 980] /ItalicAngle 0 /Ascent 905 /Descent -212 /CapHeight 729 /StemV 80 /FontFile2 ${program} 0 R >>`,
    );
    const font = add(
      `<< /Type /Font /Subtype /TrueType /BaseFont /Helvetica /Encoding /WinAnsiEncoding /FontDescriptor ${descriptor} 0 R /ToUnicode ${map} 0 R >>`,
    );
    fonts.push(`/garbled ${font} 0 R`);
  }
  const addImage =(width: number, height: number, data: Buffer): number =>
    add(
      stream(
        `/Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode`,
        zlib.deflateSync(data),
      ),
    );
  const image = addImage(4, 4, Buffer.alloc(16, 128));

  const kids = pages.map((page) => {
    const own: string[] = [];
    const pictures = (page.pictures ?? []).map((p, i) => {
      const clip = p.clip
        ? `${p.clip.x} ${PAGE_HEIGHT - p.clip.y - p.clip.height} ${p.clip.width} ${p.clip.height} re W n `
        : '';
      let name = 'Im';
      if (p.samples) {
        name = `Im${i}`;
        own.push(`/${name} ${addImage(p.samples.width, p.samples.height, p.samples.data)} 0 R`);
      }
      return `q ${clip}${p.width} 0 0 ${p.height} ${p.x} ${PAGE_HEIGHT - p.y - p.height} cm /${name} Do Q`;
    });
    const texts = [
      ...(page.texts ?? []).map((t) => ({
        ...t,
        name: t.garbled ? 'garbled' : (t.font ?? 'regular'),
      })),
      ...(page.japanese ? [{ ...page.japanese, size: 12, name: 'japanese' }] : []),
    ].map(
      (t) =>
        `BT /${t.name} ${t.size ?? 10} Tf ${t.x} ${PAGE_HEIGHT - t.y} Td <${
          t.name === 'garbled' ? byteCodes(t.text) : codes(t.text)
        }> Tj ET`,
    );
    const content = add(stream('', Buffer.from([...pictures, ...texts].join('\n'), 'latin1')));
    return add(
      `<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] /Contents ${content} 0 R /Resources << /Font << ${fonts.join(' ')} >> /XObject << /Im ${image} 0 R ${own.join(' ')} >> >> >>`,
    );
  });

  const marks = options.bookmarks ?? [];
  let outlines = '';
  if (marks.length > 0) {
    const root = add('');
    const first = objects.length + 1;
    marks.forEach((mark, i) => {
      const previous = i > 0 ? ` /Prev ${first + i - 1} 0 R` : '';
      const next = i < marks.length - 1 ? ` /Next ${first + i + 1} 0 R` : '';
      add(
        `<< /Title ${utf16(mark.title)} /Parent ${root} 0 R /Dest [${kids[mark.page - 1]} 0 R /Fit]${previous}${next} >>`,
      );
    });
    objects[root - 1] = Buffer.from(
      `<< /Type /Outlines /First ${first} 0 R /Last ${first + marks.length - 1} 0 R /Count ${marks.length} >>`,
    );
    outlines = ` /Outlines ${root} 0 R`;
  }
  const info = add(
    `<< ${options.title ? `/Title ${utf16(options.title)}` : ''} ${options.author ? `/Author ${utf16(options.author)}` : ''} >>`,
  );
  objects[catalog - 1] = Buffer.from(`<< /Type /Catalog /Pages ${tree} 0 R${outlines} >>`);
  objects[tree - 1] = Buffer.from(
    `<< /Type /Pages /Count ${kids.length} /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] >>`,
  );

  const parts: Buffer[] = [Buffer.from('%PDF-1.7\n')];
  let length = parts[0].length;
  const offsets = objects.map((body, i) => {
    const offset = length;
    const object = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), body, Buffer.from('\nendobj\n')]);
    parts.push(object);
    length += object.length;
    return offset;
  });
  const table = offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  parts.push(
    Buffer.from(
      `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${table}trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${length}\n%%EOF\n`,
    ),
  );
  return Buffer.concat(parts);
}
