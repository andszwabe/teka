import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  evidenceRowsToCsv,
  groupByEvidence,
  parseCaptureMoment,
  type CaptureEvidence,
  type EvidenceRow,
  type StackFile,
} from '../../src/core/ingest/stacking';
import {
  dihedral,
  hexToPdq,
  minQuarterTurnHamming,
  pdqToHex,
} from '../../src/core/provenance/pdq';

/** A 256-bit fingerprint for `seed`, with the first `flipped` bits changed. From no picture. */
function hash(seed: string, flipped = 0): string {
  const bytes = createHash('sha256').update(seed).digest();
  for (let bit = 0; bit < flipped; bit += 1) bytes[bit >> 3] ^= 1 << (bit & 7);
  return bytes.toString('hex');
}

/** The fingerprint the same picture has after a quarter turn. */
function turned(hex: string): string {
  const bits = hexToPdq(hex);
  const variant = dihedral(bits).find((candidate) => minQuarterTurnHamming(candidate, bits) === 0);
  return pdqToHex(variant as Uint8Array);
}

function capture(over: Partial<CaptureEvidence> = {}): CaptureEvidence {
  return {
    moment: null,
    make: null,
    model: null,
    serial: null,
    lens: null,
    focalLength: null,
    exposureTime: null,
    fNumber: null,
    iso: null,
    stored: null,
    oriented: null,
    orientation: null,
    imageUniqueId: null,
    documentId: null,
    originalDocumentId: null,
    instanceId: null,
    derivedFrom: null,
    rawFileName: null,
    preservedFileName: null,
    creatorTool: null,
    software: null,
    hasSettings: false,
    history: [],
    ...over,
  };
}

const at = (time: string): CaptureEvidence => capture({ moment: parseCaptureMoment(time) });

function file(relativePath: string, pdq: string | null, over: Partial<StackFile> = {}): StackFile {
  const segments = relativePath.split('/');
  const name = segments.pop() as string;
  const dot = name.lastIndexOf('.');
  return {
    fsPath: `/invented/${relativePath}`,
    relativePath,
    directorySegments: segments,
    name,
    stem: name.slice(0, dot),
    extension: name.slice(dot).toLowerCase(),
    family: 'raster',
    size: 1000,
    mtimeMs: 0,
    width: 4000,
    height: 3000,
    dataless: false,
    device: null,
    tokens: [],
    analysisTokens: [],
    qualityHint: null,
    reducedCopy: false,
    variantLabel: null,
    verdict: 'pending',
    role: null,
    flags: [],
    pdq: pdq === null ? null : { hex: pdq, quality: 90 },
    ...over,
  };
}

/** The smaller of two compared files, so that the other one is the main picture. */
const small = (relativePath: string, pdq: string | null, over: Partial<StackFile> = {}): StackFile =>
  file(relativePath, pdq, { width: 2000, height: 1500, size: 500, ...over });

function rowsOf(files: StackFile[]): Map<string, EvidenceRow> {
  return new Map(groupByEvidence(files).rows.map((row) => [row.relativePath, row]));
}

/** The row of the second file of a pair. */
function second(a: StackFile, b: StackFile): EvidenceRow {
  return rowsOf([a, b]).get(b.relativePath) as EvidenceRow;
}

// One pair for each strength of name link.
const strong = (
  distance: number,
  over: Partial<StackFile> = {},
  mainOver: Partial<StackFile> = {},
): EvidenceRow =>
  second(file('Moules.tif', hash('a'), mainOver), small('Moules.jpg', hash('a', distance), over));
const supporting = (distance: number): EvidenceRow =>
  second(file('a/Moules.jpg', hash('a')), small('b/Moules.jpg', hash('a', distance)));
const weak = (distance: number, metadata?: CaptureEvidence): EvidenceRow =>
  second(
    file('a/001.jpg', hash('a'), { capture: metadata }),
    small('b/001.jpg', hash('a', distance), { capture: metadata }),
  );
const unlinked = (distance: number, metadata?: CaptureEvidence): EvidenceRow =>
  second(
    file('Casserole.jpg', hash('a'), { capture: metadata }),
    small('Pense.jpg', hash('a', distance), { capture: metadata }),
  );

describe('evidence table', () => {
  it('joins identical pictures whatever the names say', () => {
    expect(unlinked(0)).toMatchObject({ decision: 'join', relation: 'same-version', isMain: false });
  });

  it('joins a strong link up to 20 bits and asks beyond', () => {
    expect(strong(20)).toMatchObject({
      decision: 'join',
      nameLinkStrength: 'strong',
      pictureDistance: 20,
    });
    expect(strong(21).decision).toBe('ask');
  });

  it('never trusts a poor fingerprint alone', () => {
    expect(strong(4, { pdq: { hex: hash('a', 4), quality: 20 } }).decision).toBe('ask');
  });

  it('asks about a strong link with different pictures, and separates when times differ too', () => {
    expect(strong(100).decision).toBe('ask');
    const row = strong(
      100,
      { capture: at('2031:09:16 10:00:00') },
      { capture: at('2031:09:18 10:00:00') },
    );
    expect(row).toMatchObject({ decision: 'separate', blockedBy: ['capture-time'] });
  });

  it('needs very close pictures for a supporting link', () => {
    expect(supporting(12).decision).toBe('join');
    expect(supporting(13).decision).toBe('ask');
    expect(supporting(100).decision).toBe('separate');
  });

  it('asks about a weak or missing link unless metadata agrees', () => {
    expect(weak(8)).toMatchObject({ decision: 'ask', nameLinkStrength: 'weak' });
    expect(unlinked(8)).toMatchObject({ decision: 'ask', nameLinkStrength: null });
    expect(weak(8, at('2031:09:16 10:00:00')).decision).toBe('join');
    expect(unlinked(8, capture({ originalDocumentId: 'doc-1' })).decision).toBe('join');
    expect(unlinked(16, at('2031:09:16 10:00:00')).decision).not.toBe('join');
  });

  it('does not join on the capture moment alone', () => {
    expect(unlinked(100, at('2031:09:16 10:00:00')).decision).toBe('same-event');
  });
});

describe('blocks', () => {
  const pair = (
    left: string,
    right: string,
    over: [Partial<StackFile>, Partial<StackFile>] = [{}, {}],
  ): EvidenceRow => second(file(left, hash('a'), over[0]), small(right, hash('a', 4), over[1]));

  it('stops a join on conflicting capture times', () => {
    const row = pair('Moules.tif', 'Moules.jpg', [
      { capture: at('2031:09:16 10:00:00') },
      { capture: at('2031:09:16 10:00:05') },
    ]);
    expect(row).toMatchObject({ decision: 'ask', blockedBy: ['capture-time'] });
  });

  it('keeps different camera bodies and camera numbers apart', () => {
    const bodies = pair('Moules.tif', 'Moules.jpg', [
      { capture: capture({ serial: '1' }) },
      { capture: capture({ serial: '2' }) },
    ]);
    expect(bodies).toMatchObject({ decision: 'ask', blockedBy: ['different-camera'] });
    expect(pair('_ABC7028.jpg', '_ABC7029.jpg')).toMatchObject({
      decision: 'separate',
      blockedBy: ['camera-number'],
    });
  });

  const copies = (
    left: Partial<StackFile> = {},
    right: Partial<StackFile> = left,
  ): EvidenceRow =>
    second(file('_ABC7028.jpg', hash('a'), left), file('_ABC7029.jpg', hash('a'), right));

  it('does not take equal fingerprint, size and dimensions as an identical file', () => {
    expect(copies()).toMatchObject({ decision: 'separate', blockedBy: ['camera-number'] });
    expect(copies({ contentHash: '' }).decision).toBe('separate');
    expect(copies({ contentHash: 'one' }, { contentHash: 'two' }).decision).toBe('separate');
  });

  it('lets a copy proven by content hash or capture moment through', () => {
    expect(copies({ contentHash: 'one' }).decision).toBe('join');
    expect(copies({ capture: at('2031:09:16 10:00:00') }).decision).toBe('join');
  });

  it('keeps two conflicting files from meeting through the main picture', () => {
    const rows = rowsOf([
      file('Moules.tif', hash('a')),
      small('Moules.jpg', hash('a', 2), { capture: at('2031:09:16 10:00:00') }),
      small('Moules.png', hash('a', 3), { capture: at('2031:09:18 10:00:00') }),
    ]);
    expect(rows.get('Moules.jpg')?.decision).toBe('join');
    expect(rows.get('Moules.png')).toMatchObject({ decision: 'ask', blockedBy: ['capture-time'] });
  });
});

describe('event-series prefixes', () => {
  const near = (
    left = 'QRS1583.jpg',
    right = 'QRS1584.jpg',
    over: [Partial<StackFile>, Partial<StackFile>] = [{}, {}],
  ): StackFile[] => [file(left, hash('a'), over[0]), small(right, hash('a', 4), over[1])];
  const dated = (stem: string): StackFile => file(`2031_09_16 ${stem}.jpg`, hash('unrelated'));
  const rowOf = (files: StackFile[], path = 'QRS1584.jpg', prefixes?: string[]): EvidenceRow =>
    groupByEvidence(files, { eventSeriesPrefixes: prefixes }).rows.find(
      (row) => row.relativePath === path,
    ) as EvidenceRow;
  const blocked = { decision: 'separate', blockedBy: ['camera-number'] };
  const open = { decision: 'ask', blockedBy: [] };

  it('reads the number as a camera number without other evidence', () => {
    expect(rowOf(near())).toMatchObject(blocked);
  });

  it('learns the series from a word beside another camera number', () => {
    expect(rowOf([...near(), dated('Show QRS _XYZ7008')])).toMatchObject(open);
  });

  it('takes the series from the supplied list', () => {
    expect(rowOf(near(), 'QRS1584.jpg', ['QRS'])).toMatchObject(open);
  });

  it('learns nothing from a date alone', () => {
    const files = near('2031_09_16 Show _ABC7001.jpg', '2031_09_16 Show _ABC7002.jpg');
    expect(rowOf(files, '2031_09_16 Show _ABC7002.jpg')).toMatchObject(blocked);
  });

  it('learns nothing from a word beside the same prefix', () => {
    expect(rowOf([...near(), dated('Show QRS _QRS7008')])).toMatchObject(blocked);
  });

  it('still blocks on conflicting capture times', () => {
    const files = near('QRS1583.jpg', 'QRS1584.jpg', [
      { capture: at('2031:09:16 10:00:00') },
      { capture: at('2031:09:16 10:00:05') },
    ]);
    const row = rowOf([...files, dated('Show QRS _XYZ7008')]);
    expect(row.blockedBy).toEqual(['capture-time']);
  });

  it('never learns a prefix that cameras write', () => {
    const files = [...near('IMG_1583.jpg', 'IMG_1584.jpg'), dated('Show IMG _XYZ7008')];
    expect(rowOf(files, 'IMG_1584.jpg')).toMatchObject(blocked);
  });

  it('gives the same report in any file order', () => {
    const files = [...near(), dated('Show QRS _XYZ7008')];
    expect(groupByEvidence([files[2], files[1], files[0]])).toEqual(groupByEvidence(files));
  });
});

describe('groups', () => {
  it('judges every member against the main picture, never along a chain', () => {
    const linked = capture({ documentId: 'doc-1' });
    const rows = rowsOf([
      file('Casserole.jpg', hash('a'), { capture: linked }),
      small('Pense.jpg', hash('a', 10), { capture: linked }),
      file('Pot.jpg', hash('a', 20), { width: 1000, height: 750, capture: linked }),
    ]);
    expect(rows.get('Pense.jpg')?.groupId).toBe(rows.get('Casserole.jpg')?.groupId);
    expect(rows.get('Pot.jpg')?.groupId).not.toBe(rows.get('Casserole.jpg')?.groupId);
  });

  it('finds a quarter-turned copy without a name link', () => {
    const rows = rowsOf([
      file('Casserole.jpg', hash('a')),
      small('Pense.jpg', turned(hash('a')), { width: 1500, height: 2000 }),
    ]);
    expect(rows.get('Pense.jpg')).toMatchObject({ isMain: false, pictureDistance: 0 });
  });

  it('keeps an unchecked file with its name card and marks it', () => {
    const rows = rowsOf([file('Moules.tif', hash('a')), small('Moules.jpg', null)]);
    expect(rows.get('Moules.jpg')).toMatchObject({
      decision: 'not_checked',
      groupId: rows.get('Moules.tif')?.groupId,
    });
    expect(rows.get('Moules.jpg')?.reasons).toContain('No picture fingerprint');
  });

  it('lists the same work and the same event without merging them', () => {
    const report = groupByEvidence([
      file('Moules 1968.jpg', hash('a'), { capture: at('2031:09:16 10:00:00') }),
      file('Moules detail.jpg', hash('b'), { capture: at('2031:09:16 11:00:00') }),
    ]);
    expect(report.suggestions.map((s) => s.relation)).toEqual(['same-work', 'same-event']);
    expect(new Set(report.rows.map((row) => row.groupId)).size).toBe(2);
    expect(report.rows.map((row) => row.decision)).toEqual(['same-work', 'same-work']);
  });

  it('proves a scheme from its pictures and then settles an unclear pair', () => {
    const delivery = (unclear: number, different: number): StackFile[] =>
      Array.from({ length: 30 }, (_, i) => {
        const title = `Study_Moules_${String(i + 1).padStart(3, '0')}`;
        const distance = i < unclear ? 30 : i < unclear + different ? 100 : 2;
        return [
          file(`full/${title}.jpg`, hash(title)),
          small(`web/${title}.jpg`, hash(title, distance)),
        ];
      }).flat();
    const first = 'web/Study_Moules_001.jpg';
    expect(rowsOf(delivery(1, 0)).get(first)).toMatchObject({
      decision: 'join',
      schemeProven: true,
      folderLink: 'quality-folders',
    });
    expect(rowsOf(delivery(3, 0)).get(first)).toMatchObject({
      decision: 'ask',
      schemeProven: false,
    });
    expect(rowsOf(delivery(1, 1)).get(first)).toMatchObject({
      decision: 'ask',
      schemeProven: false,
    });
  });

  it('gives the same report in any file order and changes no file', () => {
    const files = [
      file('Moules.tif', hash('a')),
      small('Moules.jpg', hash('a', 4)),
      file('a/001.jpg', hash('b')),
      small('b/001.jpg', hash('b', 6)),
      small('_ABC7001.jpg', null),
    ];
    const before = structuredClone(files);
    const shuffled = [files[3], files[0], files[4], files[2], files[1]];
    expect(groupByEvidence(shuffled)).toEqual(groupByEvidence(files));
    expect(files).toEqual(before);
  });
});

describe('CSV', () => {
  it('writes one quoted row per file under fixed columns', () => {
    const { rows } = groupByEvidence([
      file('Moules, Example.tif', hash('a')),
      small('Moules, Example.jpg', hash('a', 4)),
    ]);
    const lines = evidenceRowsToCsv(rows).trimEnd().split('\r\n');
    expect(lines[0]).toBe(
      'relative_path,group_id,is_main,relation,decision,compared_with,reasons,scheme,scheme_confidence,scheme_proven,name_link_strength,name_link,folder_link,removed_markers,blocked_by,picture_distance,picture_quality',
    );
    expect(lines).toHaveLength(3);
    expect(lines[1]).toMatch(/^"Moules, Example\.jpg",evidence-[0-9a-f]{12},false,same-version,join,/);
  });

  it.each(['=', '+', '-', '@'])('keeps a name starting with "%s" from being a formula', (start) => {
    const name = `${start}Moules.jpg`;
    const { rows } = groupByEvidence([file(name, hash('a'))]);

    expect(evidenceRowsToCsv(rows).split('\r\n')[1].startsWith(`'${name},`)).toBe(true);
    expect(rows[0].relativePath).toBe(name);
  });

  it('leaves an ordinary name as it is', () => {
    const { rows } = groupByEvidence([file('Moules.jpg', hash('a'))]);

    expect(evidenceRowsToCsv(rows).split('\r\n')[1].startsWith('Moules.jpg,')).toBe(true);
  });
});

describe('timing', () => {
  it.each([300, 10_000])(
    'reports %i files',
    (count) => {
      const files = Array.from({ length: count }, (_, i) => {
        const title = `Study_Moules_${String(Math.floor(i / 2)).padStart(5, '0')}`;
        return i % 2 === 0
          ? file(`full/${title}.jpg`, hash(title))
          : small(`web/${title}.jpg`, hash(title, 4));
      });
      const started = performance.now();
      const { rows } = groupByEvidence(files);
      console.log(`evidence groups, ${count} files: ${Math.round(performance.now() - started)} ms`);
      expect(rows).toHaveLength(count);
      expect(new Set(rows.map((row) => row.groupId)).size).toBe(count / 2);
    },
    120_000,
  );
});
