import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { exportInventoryCsv } from '../../src/core/export/exporter';
import type { ArtworkObjectEntry, DualLayerMetadata, ImageStack } from '../../src/shared/types';

function makeStack(invNo: string, art: Partial<ArtworkObjectEntry> | null): ImageStack {
  return {
    shotKey: `shot-${invNo}`,
    baseName: `base-${invNo}`,
    displayTitle: `Work ${invNo}`,
    logicalParentDirNfc: '/vault/2026',
    relativeFolderNfc: '2026',
    year: '2026',
    assetRole: 'work_stack',
    files: [],
    previewFile: null,
    hasJpeg: true,
    hasMaster: false,
    hasRaw: false,
    hasCloudOnlyFiles: false,
    totalSizeBytes: 0,
    latestMtimeMs: 0,
    parsed: { year: '2026', title: `Work ${invNo}`, dimensionsRaw: null, shotVariant: null, venue: null },
    metadata: art
      ? ({
          artworks: [
            {
              invNo,
              title: `Work ${invNo}`,
              year: '2026',
              ...art,
            },
          ],
          destinations: [],
        } as unknown as DualLayerMetadata)
      : ({ artworks: [], destinations: [] } as unknown as DualLayerMetadata),
    stackOrder: null,
  };
}

function parseCsvLine(line: string): string[] {
  const cells: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      cells.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur);
  return cells;
}

describe('exportInventoryCsv creator resolution', () => {
  const tmpDirs: string[] = [];

  afterEach(() => {
    for (const dir of tmpDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('uses resolveCreators for multi-creator, fallback, normalization/dedup, blank names, and commas', async () => {
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-csv-creators-'));
    tmpDirs.push(outDir);
    const outPath = path.join(outDir, 'inventory.csv');

    const stacks: ImageStack[] = [
      makeStack('INV-01', { creators: ['Marcel Broodthaers', 'Example Co-Author'] }),
      makeStack('INV-02', { creators: undefined, creator: '  Marcel Broodthaers  ' }),
      makeStack('INV-03', { creators: [], creator: '  Example Artist  ' }),
      makeStack('INV-04', {
        creators: [
          '  Marcel Broodthaers ',
          'marcel broodthaers',
          'Jose\u0301 Example',
          'José Example',
        ],
      }),
      makeStack('INV-05', { creators: ['  ', '', '\t'], creator: '   ' }),
      makeStack('INV-06', null),
      makeStack('INV-07', { creators: ['Broodthaers, Marcel', 'Example, Author'] }),
    ];

    const res = await exportInventoryCsv(stacks, outPath);
    expect(res.rowCount).toBe(7);

    const text = fs.readFileSync(outPath, 'utf8').replace(/^\uFEFF/, '');
    const lines = text.trimEnd().split('\r\n');
    const headers = parseCsvLine(lines[0]);
    const invIdx = headers.indexOf('artwork_inv_no');
    const creatorIdx = headers.indexOf('creator');
    expect(invIdx).toBeGreaterThanOrEqual(0);
    expect(creatorIdx).toBeGreaterThanOrEqual(0);

    const byInv = Object.fromEntries(
      lines.slice(1).map((line) => {
        const cols = parseCsvLine(line);
        return [cols[invIdx], cols[creatorIdx]];
      }),
    );

    expect(byInv['INV-01']).toBe('Marcel Broodthaers; Example Co-Author');
    expect(byInv['INV-02']).toBe('Marcel Broodthaers');
    expect(byInv['INV-03']).toBe('Example Artist');
    expect(byInv['INV-04']).toBe('Marcel Broodthaers; José Example');
    expect(byInv['INV-05']).toBe('');
    expect(byInv['']).toBe('');
    expect(byInv['INV-07']).toBe('Broodthaers, Marcel; Example, Author');
  });
});
