import { describe, expect, it } from 'vitest';
import type { Snapshot } from '../../src/core/portfolio/types';
import { planWebsiteKit } from '../../src/core/website/kit';

describe('website kit file names', () => {
  it('keeps unsafe and case-only different ids inside the kit and apart', () => {
    const works = ['../escape', 'ab', 'AB', 'a/b'].map((id) => ({ id, shots: [] }));
    const pages = [...planWebsiteKit({ works } as unknown as Snapshot).workPages.values()];

    for (const page of pages) expect(page).toMatch(/^works\/[A-Za-z0-9_-]+\.md$/);
    expect(new Set(pages.map((p) => p.toLowerCase())).size).toBe(4);
  });
});
