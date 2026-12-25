import { describe, expect, it } from 'vitest';
import { buildStackIndex, findStack } from '../../src/core/stack-index';
import type { ImageStack } from '../../src/shared/types';

/**
 * A-P1-4. `cachedStacks.find(...)` inside a loop over stacks made an archive quadratic: at 5 000 stacks a batch save of
 * 5 000 keys did 25 million comparisons. The index answers a key in one step and, because it keeps the first stack for
 * a duplicate key, it cannot change which stack a caller gets.
 */

function stack(key: string): ImageStack {
  return { shotKey: key, files: [] } as unknown as ImageStack;
}

describe('stack index', () => {
  it('finds every key without scanning, and keeps the first stack on a duplicate key', () => {
    const first = stack('a');
    const stacks: ImageStack[] = [first, stack('b'), stack('c'), stack('a')];
    const index = buildStackIndex(stacks);

    expect(index.get('a')).toBe(first); // same precedence as Array.prototype.find
    expect(index.get('b')?.shotKey).toBe('b');
    expect(index.get('missing')).toBeUndefined();
    expect(findStack(stacks, 'a')).toBe(first);
    expect(findStack(stacks, 'missing')).toBe(null);
  });

  it('answers 20 000 lookups across 5 000 stacks in constant time', () => {
    const stacks = Array.from({ length: 5000 }, (_, i) => stack(`stack-${i}`));
    const index = buildStackIndex(stacks);
    expect(index.size).toBe(5000);

    const started = performance.now();
    let hits = 0;
    for (let i = 0; i < 20000; i++) {
      if (index.get(`stack-${i % 5000}`)) hits++;
    }
    const elapsed = performance.now() - started;

    expect(hits).toBe(20000);
    // The same loop against the array is ~100 million comparisons and takes seconds; a map is well under this.
    expect(elapsed).toBeLessThan(250);
  });
});
