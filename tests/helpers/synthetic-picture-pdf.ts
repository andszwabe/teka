import zlib from 'node:zlib';

export interface SyntheticPicture {
  width: number;
  height: number;
  /** Raw RGB rows from the top, or JPEG bytes when `jpeg` is set. */
  data: Buffer;
  jpeg?: boolean;
}

export interface Placement {
  picture: number;
  /** `[a b c d e f]` for the `cm` operator: where the unit square lands on the page. */
  matrix: [number, number, number, number, number, number];
}

/** A small valid PDF, 200 × 160 points a page, that draws the given pictures where asked. */
export function syntheticPicturePdf(
  pictures: SyntheticPicture[],
  pages: { place: Placement[]; rotate?: number }[],
  options: { openScript?: string } = {},
): Buffer {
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
  const images = pictures.map((p) =>
    add(
      stream(
        `/Type /XObject /Subtype /Image /Width ${p.width} /Height ${p.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter ${p.jpeg ? '/DCTDecode' : '/FlateDecode'}`,
        p.jpeg ? p.data : zlib.deflateSync(p.data),
      ),
    ),
  );
  const resources = images.map((id, i) => `/Im${i} ${id} 0 R`).join(' ');
  const kids = pages.map(({ place, rotate }) => {
    const drawing = place
      .map((p) => `q ${p.matrix.join(' ')} cm /Im${p.picture} Do Q`)
      .join('\n');
    const content = add(stream('', Buffer.from(drawing, 'latin1')));
    return add(
      `<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 200 160] /Rotate ${rotate ?? 0} /Contents ${content} 0 R /Resources << /XObject << ${resources} >> >> >>`,
    );
  });
  const action = options.openScript
    ? ` /OpenAction << /S /JavaScript /JS (${options.openScript}) >>`
    : '';
  objects[catalog - 1] = Buffer.from(`<< /Type /Catalog /Pages ${tree} 0 R${action} >>`);
  objects[tree - 1] = Buffer.from(
    `<< /Type /Pages /Count ${kids.length} /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] >>`,
  );

  const parts: Buffer[] = [Buffer.from('%PDF-1.7\n')];
  let length = parts[0].length;
  const offsets = objects.map((body, i) => {
    const offset = length;
    const object = Buffer.concat([
      Buffer.from(`${i + 1} 0 obj\n`),
      body,
      Buffer.from('\nendobj\n'),
    ]);
    parts.push(object);
    length += object.length;
    return offset;
  });
  const table = offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  parts.push(
    Buffer.from(
      `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${table}trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${length}\n%%EOF\n`,
    ),
  );
  return Buffer.concat(parts);
}
