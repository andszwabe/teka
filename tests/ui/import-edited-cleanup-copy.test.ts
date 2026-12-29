import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  formatEditedCleanupCopy,
  summarizeEditedCopies,
} from '../../src/shared/import-wizard-rules';
import type { IngestCard, IngestCardFile } from '../../src/shared/types';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function makeFile(rawFsPath: string, stSize: number): IngestCardFile {
  return {
    rawFsPath,
    fileNameNfc: path.basename(rawFsPath),
    extension: path.extname(rawFsPath),
    imageRole: 'master',
    mediaFamily: 'raster',
    pixelWidth: 1000,
    pixelHeight: 800,
    stSize,
    isDataless: false,
    verdict: 'verified',
    qualityHint: null,
    reducedCopy: false,
    variantLabel: null,
    flags: [],
  };
}

function makeCard(cardId: string, files: IngestCardFile[]): IngestCard {
  return {
    cardId,
    baseName: cardId,
    seq: null,
    seriesTemplate: cardId,
    files,
    previewFsPath: files[0]?.rawFsPath ?? null,
    hasJpeg: false,
    hasDerivative: false,
    hasMaster: true,
    hasRaw: false,
    flags: [],
  };
}

interface EditedCopiesCleanupPromptProps {
  fileCount: number;
  totalBytes: number;
  sessionName?: string | null;
  busy: boolean;
  onKeep: () => void;
  onDelete: () => void;
}

interface IngestWizardModule {
  EditedCopiesCleanupPrompt: React.FC<EditedCopiesCleanupPromptProps>;
}

describe('edited/ staging-copy cleanup prompt', () => {
  let server: ViteDevServer;
  let mod: IngestWizardModule;

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    mod = (await server.ssrLoadModule(
      '/src/renderer/components/IngestWizard.tsx',
    )) as IngestWizardModule;
  }, 30_000);

  afterAll(async () => {
    await server?.close();
  });

  it('summarizes unique edited/ files and total byte size across cards', () => {
    const cards: IngestCard[] = [
      makeCard('c1', [
        makeFile('/tmp/edited/a.tif', 2 * 1024 * 1024),
        makeFile('/tmp/edited/a.jpg', 1 * 1024 * 1024),
      ]),
      makeCard('c2', [
        makeFile('/tmp/edited/a.jpg', 1 * 1024 * 1024), // duplicate path
        makeFile('/tmp/edited/b.tif', 5 * 1024 * 1024),
      ]),
    ];

    expect(summarizeEditedCopies(cards)).toEqual({
      fileCount: 3,
      totalBytes: 8 * 1024 * 1024,
    });
  });

  it('formats singular/plural file counts, byte size, and reassurance copy', () => {
    const single = formatEditedCleanupCopy({
      fileCount: 1,
      totalBytes: 512 * 1024,
      sessionName: null,
    });
    expect(single.explanation).toContain('1 file');
    expect(single.explanation).toContain('512 KB');
    expect(single.explanation).toContain('edited/');
    expect(single.deleteLabel).toBe('Delete 1 file (512 KB)');

    const many = formatEditedCleanupCopy({
      fileCount: 8,
      totalBytes: 24 * 1024 * 1024,
      sessionName: '2026-12-05_gallery-show',
    });
    expect(many.explanation).toContain('8 files');
    expect(many.explanation).toContain('24 MB');
    expect(many.explanation).toContain('imports/2026-12-05_gallery-show/edited/');
    expect(many.reassurance).toContain('vault');
    expect(many.reassurance).toContain('raw/');
    expect(many.reassurance).toContain('source folder');
    expect(many.deleteLabel).toBe('Delete 8 files (24 MB)');
  });

  it('says the import is done, how many files were added and to which vault folder', () => {
    const copy = formatEditedCleanupCopy({
      fileCount: 8,
      totalBytes: 1024,
      filesAdded: 12,
      vaultFolder: '/home/k/Vault',
    });
    expect(copy.heading).toBe('Done — 12 image files were added to your vault');
    expect(copy.destination).toBe('Vault folder: /home/k/Vault');
    expect(copy.keepLabel).toBe('Keep working copies');

    // A pass that only found its files already in place wrote none, but the import is still done.
    const nothingNew = formatEditedCleanupCopy({ fileCount: 0, totalBytes: 0, filesAdded: 0 });
    expect(nothingNew.heading).toBe('Done — your photos are in your vault');
  });

  it('renders EditedCopiesCleanupPrompt with session path, size, reassurance, and clean terminology', () => {
    const htmlWithSession = renderToStaticMarkup(
      React.createElement(mod.EditedCopiesCleanupPrompt, {
        fileCount: 8,
        totalBytes: 24 * 1024 * 1024,
        sessionName: '2026-12-05_gallery-show',
        busy: false,
        onKeep: () => undefined,
        onDelete: () => undefined,
      }),
    );

    expect(htmlWithSession).toContain('data-testid="import-committed"');
    expect(htmlWithSession).toContain('data-testid="import-keep-copies"');
    expect(htmlWithSession).toContain('data-testid="import-delete-copies"');
    expect(htmlWithSession).toContain('8 files');
    expect(htmlWithSession).toContain('24 MB');
    expect(htmlWithSession).toContain('imports/2026-12-05_gallery-show/edited/');
    expect(htmlWithSession).toContain('vault');
    expect(htmlWithSession).toContain('raw/');
    expect(htmlWithSession).toContain('source folder');

    const textOnly = htmlWithSession.replace(/<[^>]+>/g, ' ');
    expect(textOnly).not.toMatch(/\bingest\b/i);
    expect(textOnly).not.toMatch(/\bstacks?\b/i);

    const htmlFallback = renderToStaticMarkup(
      React.createElement(mod.EditedCopiesCleanupPrompt, {
        fileCount: 8,
        totalBytes: 24 * 1024 * 1024,
        sessionName: null,
        busy: false,
        onKeep: () => undefined,
        onDelete: () => undefined,
      }),
    );
    expect(htmlFallback).toContain('edited/');
    expect(htmlFallback).not.toContain('imports/null/edited/');
  });
});
