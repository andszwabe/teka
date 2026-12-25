import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC_ROOT = path.resolve(__dirname, '..', '..', 'src');

/**
 * Hints and placeholders name a historical, long-dead artist or a neutral venue, never a living
 * artist or a working gallery. This suite pins the approved names where the app shows them.
 */
function readSource(...segments: string[]): string {
  return fs.readFileSync(path.join(SRC_ROOT, ...segments), 'utf8');
}

describe('hints use the approved placeholder names', () => {
  it('names a historical artist and a neutral gallery on the first-run screen', () => {
    const firstRun = readSource('renderer', 'components', 'FirstRunIdentityGate.tsx');
    expect(firstRun).toContain('placeholder="e.g. Marcel Broodthaers"');
    expect(firstRun).toContain('placeholder="e.g. Example Gallery"');
  });

  it('names a neutral gallery in Settings', () => {
    const settings = readSource('renderer', 'components', 'SettingsDrawer.tsx');
    expect(settings).toContain('placeholder="e.g. Example Gallery"');
  });

  it('uses the same two names in the credit examples', () => {
    const credit = readSource('shared', 'credit.ts');
    expect(credit).toContain('© Marcel Broodthaers');
    expect(credit).toContain('© Marcel Broodthaers, courtesy of Example Gallery');
  });
});
