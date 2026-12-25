import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { scanIncomingFolder } from '../../src/core/ingest/ingest-engine';
import { LinuxPosixAdapter } from '../../src/core/platform';
import type { IngestCard } from '../../src/shared/types';
import { cleanupTempDir, createTempDir } from '../fixtures/helpers';
import { createShotSeriesDelivery, SERIES_STEM as STEM } from './synthetic-deliveries';

const CONTEXT = {
  venue: 'indica gallery',
  artistName: 'Meret Oppenheim Katarzyna Kobro',
  eventTitle: 'Open Field',
};

function findByName(root: string, fileName: string): string {
  const pending = [root];
  while (pending.length > 0) {
    const directory = pending.pop() as string;
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        pending.push(fullPath);
      } else if (entry.name === fileName) {
        return fullPath;
      }
    }
  }
  throw new Error(`Missing fixture file ${fileName}`);
}

describe('card id stability', () => {
  const platform = new LinuxPosixAdapter();
  let source = '';
  let cards: IngestCard[] = [];
  let tempDir: string | null = null;

  beforeAll(async () => {
    source = await createShotSeriesDelivery();
    cards = await scanIncomingFolder(source, platform, CONTEXT);
  }, 240000);

  afterAll(() => {
    if (source) cleanupTempDir(source);
    if (tempDir) cleanupTempDir(tempDir);
  });

  it('derives identical sorted card ids for two scans of the same delivery', async () => {
    expect(cards).toHaveLength(28);
    const second = await scanIncomingFolder(source, platform, CONTEXT);
    expect(second.map((card) => card.cardId).sort()).toEqual(
      cards.map((card) => card.cardId).sort(),
    );
  }, 240000);

  it('is a 16-hex sha256 slice of the template and the sequence', () => {
    for (const card of cards) {
      expect(card.cardId).toMatch(/^[0-9a-f]{16}$/);
      const expected = crypto
        .createHash('sha256')
        .update(`${card.seriesTemplate}|${card.seq === null ? '' : String(card.seq)}`)
        .digest('hex')
        .slice(0, 16);
      expect(card.cardId).toBe(expected);
    }
  });

  it('changes the id and carries the new sequence when a copy is renamed', async () => {
    tempDir = createTempDir('teka-card-id-');
    const copies: Array<[string, string]> = [
      [`Web_${STEM}_014.jpg`, `Web_${STEM}_099.jpg`],
      [`Hr_${STEM}_014.jpg`, `Hr_${STEM}_099.jpg`],
      // The numeric slot only qualifies as a sequence with three or more distinct values, so two
      // sibling shots travel with the renamed pair and keep the 099 slot a sequence.
      [`Web_${STEM}_015.jpg`, `Web_${STEM}_015.jpg`],
      [`Web_${STEM}_016.jpg`, `Web_${STEM}_016.jpg`],
    ];
    for (const [from, to] of copies) {
      fs.copyFileSync(findByName(source, from), path.join(tempDir, to));
    }

    const renamedCards = await scanIncomingFolder(tempDir, platform, CONTEXT);
    const renamed = renamedCards.find((card) => card.seq === 99);
    expect(renamed).toBeDefined();
    expect(renamed?.files).toHaveLength(2);

    const original = cards.find((card) => card.seq === 14);
    expect(original?.cardId).toBeTruthy();
    expect(renamed?.cardId).not.toBe(original?.cardId);
  }, 240000);
});
