import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

describe('AUD-01: Renderer wiring for cross-file reference propagation and atomic stack rename', () => {
  it('DetailsPanel routes propagation through saveMetadataCommand rather than propagateArtworkEdit, and invokes previewArtworkPropagation and renameShotImages', () => {
    const detailsSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'src', 'renderer', 'components', 'DetailsPanel.tsx'),
      'utf8',
    );
    expect(detailsSrc).toContain('previewArtworkPropagation');
    expect(detailsSrc).toContain('saveMetadataCommand');
    expect(detailsSrc).toContain('propagate:');
    expect(detailsSrc).toContain('renameShotImages');
    expect(detailsSrc).not.toContain('window.teka.propagateArtworkEdit');
  });
});
