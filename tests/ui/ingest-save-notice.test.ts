import { readFileSync } from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

type SaveNoticeState = 'saved' | 'writing' | 'hidden';

interface SaveNoticeModule {
  IngestSaveNotice: React.FC<{ state: SaveNoticeState }>;
  resolveIngestSaveNotice: (input: {
    resumable: boolean;
    writing: boolean;
    failed: boolean;
  }) => SaveNoticeState;
}

/**
 * S5A-5: the notice beside [Back to Browse] may only claim the import progress is saved while
 * that is true. It is green when idle, grey `Writing…` while a write is pending, and absent when
 * there is nothing to resume.
 */
describe('ingest save notice (S5A-5)', () => {
  let server: ViteDevServer;
  let mod: SaveNoticeModule;

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    mod = (await server.ssrLoadModule(
      '/src/renderer/components/IngestWizard.tsx',
    )) as unknown as SaveNoticeModule;
  }, 30_000);

  afterAll(async () => {
    await server?.close();
  });

  function render(state: SaveNoticeState): string {
    return renderToStaticMarkup(React.createElement(mod.IngestSaveNotice, { state }));
  }

  it('is green when the session is resumable and nothing is being written', () => {
    expect(
      mod.resolveIngestSaveNotice({ resumable: true, writing: false, failed: false }),
    ).toBe('saved');

    const html = render('saved');
    expect(html).toContain('data-testid="ingest-save-notice"');
    expect(html).toContain('Import progress is saved — safe to close and resume later.');
    expect(html).toContain('var(--alert-success)');
    expect(html).not.toContain('Writing…');
  });

  it('turns grey Writing… while a write is pending and never claims saved', () => {
    expect(
      mod.resolveIngestSaveNotice({ resumable: true, writing: true, failed: false }),
    ).toBe('writing');

    const html = render('writing');
    expect(html).toContain('Writing…');
    expect(html).toContain('var(--text-muted)');
    expect(html).not.toContain('Import progress is saved');
  });

  it('is absent when there is nothing resumable or the last write failed', () => {
    expect(
      mod.resolveIngestSaveNotice({ resumable: false, writing: false, failed: false }),
    ).toBe('hidden');
    expect(mod.resolveIngestSaveNotice({ resumable: false, writing: true, failed: false })).toBe(
      'hidden',
    );
    expect(mod.resolveIngestSaveNotice({ resumable: true, writing: false, failed: true })).toBe(
      'hidden',
    );
    expect(render('hidden')).toBe('');
  });

  it('sits inside the header immediately to the left of Back to Browse', () => {
    const source = readFileSync(
      path.join(REPO_ROOT, 'src/renderer/components/IngestWizard.tsx'),
      'utf8',
    );
    const noticeIdx = source.indexOf('<IngestSaveNotice state={saveNoticeState} />');
    const backIdx = source.indexOf('Back to Browse');
    expect(noticeIdx).toBeGreaterThan(-1);
    expect(backIdx).toBeGreaterThan(noticeIdx);

    const between = source.slice(noticeIdx, backIdx);
    expect(between).toContain('<button');
    expect(between).not.toContain('</div>');
  });
});
