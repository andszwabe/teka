import { expect } from 'vitest';
import { snapshotLockedValues } from '../../src/core/metadata/field-locks';

/**
 * S5B-08 §3(c): value-level lock invariant over REAL readback data.
 *
 * Compares the tag values a lock protects before and after a write. InstanceID, DocumentID and
 * digests are intentionally absent from the snapshot, so a normal write never trips it.
 */
export function expectLockedInvariant(
  beforeRaw: Record<string, unknown>,
  afterRaw: Record<string, unknown>,
  keys: readonly string[],
): void {
  const before = snapshotLockedValues(beforeRaw, keys);
  const after = snapshotLockedValues(afterRaw, keys);
  const differingTags = Object.keys(before).filter((tag) => before[tag] !== after[tag]);

  expect(
    differingTags,
    `Locked field invariant failed; differing tags: ${
      differingTags.length > 0 ? differingTags.join(', ') : '(none)'
    }`,
  ).toEqual([]);
  expect(after).toEqual(before);
}
