import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { collectDelivery, deriveCards } from '../../src/core/ingest/stacking';
import type { CardGroup } from '../../src/core/ingest/stacking';
import { LinuxPosixAdapter } from '../../src/core/platform';

/**
 * Runs the stacking pass over your own deliveries, read-only. Set `TEKA_DELIVERIES_ROOT` to a folder
 * whose subfolders are one delivery each; without it the suite is skipped.
 *
 * File and folder names are private: this suite prints and compares counts only, so that neither
 * the log nor a failure message can name one.
 */
const DELIVERIES_ROOT = process.env.TEKA_DELIVERIES_ROOT?.trim() ?? '';

function listDeliveries(): string[] {
  return fs
    .readdirSync(DELIVERIES_ROOT, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .map((entry) => path.join(DELIVERIES_ROOT, entry.name))
    .sort();
}

/** Size and time per path, to prove the source was left alone. */
function snapshot(root: string): Map<string, string> {
  const result = new Map<string, string>();
  for (const entry of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const filePath = path.join(entry.parentPath, entry.name);
    const stat = fs.statSync(filePath);
    result.set(filePath, `${stat.size}:${stat.mtimeMs}`);
  }
  return result;
}

function countChanges(before: Map<string, string>, after: Map<string, string>): number {
  let changes = 0;
  for (const [filePath, value] of before) if (after.get(filePath) !== value) changes += 1;
  for (const filePath of after.keys()) if (!before.has(filePath)) changes += 1;
  return changes;
}

function countRole(card: CardGroup, role: 'master' | 'web'): number {
  return card.files.filter((file) => file.role === role).length;
}

describe.skipIf(!DELIVERIES_ROOT)('real deliveries (TEKA_DELIVERIES_ROOT)', () => {
  it('keeps the stacking invariants on every delivery and changes nothing', async () => {
    let deliveries: string[];
    try {
      deliveries = listDeliveries();
    } catch {
      throw new Error('TEKA_DELIVERIES_ROOT is set, but it is not a readable folder.');
    }
    expect(deliveries.length, 'delivery folders found').toBeGreaterThan(0);

    for (const [index, root] of deliveries.entries()) {
      const label = `delivery ${index + 1}`;
      const platform = new LinuxPosixAdapter();
      const before = snapshot(root);

      const collected = await collectDelivery(root, platform);
      const cards = await deriveCards(root, {}, platform);
      const again = await deriveCards(root, {}, platform);
      const files = cards.flatMap((card) => card.files);
      const rasters = files.filter((file) => file.family === 'raster');

      console.log(
        `[real-delivery] ${label}: ${files.length} files, ${cards.length} cards, ` +
          `${rasters.length} rasters, ` +
          `${rasters.filter((file) => file.role === 'master').length} masters, ` +
          `${rasters.filter((file) => file.role === 'web').length} web, ` +
          `${rasters.filter((file) => file.role === 'other').length} kept, ` +
          `${files.filter((file) => file.flags.length > 0).length} flagged`,
      );

      expect(files.length, `${label}: files on cards`).toBe(collected.length);
      expect(new Set(files.map((file) => file.fsPath)).size, `${label}: distinct files`).toBe(
        files.length,
      );
      expect(new Set(cards.map((card) => card.cardId)).size, `${label}: distinct card ids`).toBe(
        cards.length,
      );
      expect(
        cards.filter((card) => countRole(card, 'master') > 1 || countRole(card, 'web') > 1).length,
        `${label}: cards with a duplicate role`,
      ).toBe(0);
      expect(
        rasters.filter(
          (file) =>
            (file.role === 'master' || file.role === 'web') &&
            (file.verdict === 'divergent' || file.verdict === 'uncertain'),
        ).length,
        `${label}: unconfirmed files chosen for the archive`,
      ).toBe(0);

      const firstIds = cards.map((card) => card.cardId).join();
      expect(again.map((card) => card.cardId).join() === firstIds, `${label}: stable card ids`).toBe(
        true,
      );
      expect(countChanges(before, snapshot(root)), `${label}: source files changed`).toBe(0);
    }
  }, 3_600_000);
});
