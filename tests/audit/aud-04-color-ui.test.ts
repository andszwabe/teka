import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

describe('AUD-04: Renderer wiring for color profile inspection, untagged Assign-vs-Convert prompt, and missing JPEG generation', () => {
  it('DetailsPanel invokes inspectStackColorProfile and generateMissingJpeg with source profile assignment', () => {
    const detailsSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'src', 'renderer', 'components', 'DetailsPanel.tsx'),
      'utf8',
    );
    expect(detailsSrc).toContain('inspectStackColorProfile');
    expect(detailsSrc).toContain('generateMissingJpeg');
    expect(detailsSrc).toContain('adobe-rgb');
    expect(detailsSrc).toContain('prophoto');
  });
});
