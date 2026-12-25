import type { ImageStack } from '../shared/types';

/**
 * A stack index: `shotKey -> ImageStack`, built once per refresh.
 *
 * `cachedStacks.find(s => s.shotKey === key)` is O(n) per lookup, and the callers that need it run inside loops over
 * stacks (batch metadata save, ordering), so a 5 000-stack archive was doing tens of millions of comparisons
 * (A-P1-4). Callers that hold a stack key should go through this map instead of scanning the array.
 *
 * Duplicate keys keep the first stack, matching `Array.prototype.find`, so replacing a scan with the index cannot
 * change which stack a caller gets back.
 */
export function buildStackIndex(stacks: readonly ImageStack[]): Map<string, ImageStack> {
  const index = new Map<string, ImageStack>();
  for (const stack of stacks) {
    if (!index.has(stack.shotKey)) index.set(stack.shotKey, stack);
  }
  return index;
}

/** Convenience for a one-off lookup when no index is at hand. */
export function findStack(
  stacks: readonly ImageStack[],
  shotKey: string,
): ImageStack | null {
  return stacks.find((s) => s.shotKey === shotKey) ?? null;
}
