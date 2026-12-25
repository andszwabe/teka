import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { resolvePreferencesPath } from '../../src/core/db/paths';
import { runImportCommand } from '../../src/core/import-session/commands';
import { getPlannedImport } from '../../src/core/import-session/plan';
import type { ImportResult, SessionRecord } from '../../src/core/import-session/types';
import type { ExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import type { ImportContext } from '../../src/shared/import-context';

const DATE = '2026-05-04T10:00:00.000Z';

function context(): ImportContext {
  return {
    captureType: 'studio',
    photographer: 'Anna Nowak',
    eventName: '',
    credit: '',
    year: '2026',
    venue: '',
    city: '',
    country: '',
    curator: '',
    untitledWord: 'untitled',
    withArtists: [],
  };
}

function dataOf<T>(result: ImportResult<unknown>): T {
  if (!result.ok) throw new Error(`expected ok, got ${result.code}: ${result.message}`);
  return result.data as T;
}

describe('Import session headless command surface', () => {
  const tmpDirs: string[] = [];

  afterEach(() => {
    for (const dir of tmpDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeVault(): string {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-import-agent-'));
    tmpDirs.push(root);
    const vault = path.join(root, 'vault');
    fs.mkdirSync(vault, { recursive: true });
    return vault;
  }

  it('drives a session through stages anonymously: create, context, source, summary, decide, abandon', async () => {
    const vault = makeVault();
    const importsRoot = path.join(vault, 'imports');

    const created = dataOf<SessionRecord>(
      await runImportCommand('create', {
        vault,
        branch: 'studio',
        context: context(),
        dateIso: DATE,
      }),
    );
    expect(created.stage).toBe('type');

    const stages = ['context', 'source', 'summary'] as const;
    for (const stage of stages) {
      const moved = dataOf<SessionRecord>(
        await runImportCommand('setStage', {
          importsRoot,
          sessionId: created.id,
          to: stage,
        }),
      );
      expect(moved.stage).toBe(stage);

      const status = dataOf<{ stage: string; shotsDecided: number }>(
        await runImportCommand('status', { importsRoot, sessionId: created.id }),
      );
      expect(status.stage).toBe(stage);
    }

    const decided = dataOf<SessionRecord>(
      await runImportCommand('decideShot', {
        importsRoot,
        sessionId: created.id,
        cardId: 'card-1',
        cls: 'artwork',
      }),
    );
    expect(decided.shots['card-1']?.classification).toBe('artwork');

    const status = dataOf<{ stage: string; shotsDecided: number }>(
      await runImportCommand('status', { importsRoot, sessionId: created.id }),
    );
    expect(status.shotsDecided).toBe(1);

    const abandoned = dataOf<SessionRecord>(
      await runImportCommand('abandon', { importsRoot, sessionId: created.id }),
    );
    expect(abandoned.stage).toBe('abandoned');

    const afterAbandon = dataOf<{ stage: string }>(
      await runImportCommand('status', { importsRoot, sessionId: created.id }),
    );
    expect(afterAbandon.stage).toBe('abandoned');
  });

  it('P-15: a headless plan uses the preference the app saved in the default config folder', async () => {
    const vault = makeVault();
    const importsRoot = path.join(vault, 'imports');
    const delivery = path.join(path.dirname(vault), 'delivery');
    fs.mkdirSync(delivery);
    await sharp({
      create: { width: 120, height: 80, channels: 3, background: { r: 90, g: 80, b: 160 } },
    })
      .jpeg()
      .toFile(path.join(delivery, 'shot-001.jpg'));

    const { id: sessionId } = dataOf<SessionRecord>(
      await runImportCommand('create', {
        vault,
        branch: 'studio',
        context: context(),
        dateIso: DATE,
      }),
    );
    const run = async <T>(verb: string, args: Record<string, unknown> = {}): Promise<T> =>
      dataOf<T>(await runImportCommand(verb, { importsRoot, sessionId, ...args }));

    await run('setStage', { to: 'context' });
    await run('setStage', { to: 'source' });
    await run('setSource', { sourcePath: delivery, kind: 'folder' });
    await run('setStage', { to: 'summary' });
    await run('confirm');
    await run('setStage', { to: 'copy' });
    await run('setStage', { to: 'classify' });
    const cards = await run<Array<{ cardId: string }>>('cards');
    expect(cards).toHaveLength(1);
    await run('decideShot', { cardId: cards[0].cardId, cls: 'artwork' });
    await run('setStage', { to: 'describe' });

    const plannedLongEdge = async (): Promise<number | undefined> => {
      const { planId } = await run<{ planId: string }>('plan');
      const plan = getPlannedImport(planId);
      expect(plan).toBeTruthy();
      return plan?.jpegLongEdge;
    };

    // tests/setup-env.ts points the default config folder at a temporary directory.
    const prefsPath = resolvePreferencesPath(createDefaultPlatformAdapter().getConfigBaseDir());
    expect(fs.existsSync(prefsPath)).toBe(false);
    expect(await plannedLongEdge()).not.toBe(777);

    const app = new ArchiveService(undefined, {
      close: async () => {},
    } as unknown as ExifToolEngine);
    try {
      app.saveAppSettings({ ...app.getAppSettings(), jpegLongEdge: 777 });
      expect(app.getPreferencesPath()).toBe(prefsPath);
      expect(await plannedLongEdge()).toBe(777);
    } finally {
      await app.close();
      fs.rmSync(prefsPath, { force: true });
    }
  });

  it('returns UNKNOWN_VERB for an unknown verb instead of throwing', async () => {
    const result = await runImportCommand('teleport', {});
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('UNKNOWN_VERB');
    expect(result.message.length).toBeGreaterThan(0);
  });

  it('gives every refusal a code and a non-empty message', async () => {
    const vault = makeVault();
    const importsRoot = path.join(vault, 'imports');
    const created = dataOf<SessionRecord>(
      await runImportCommand('create', {
        vault,
        branch: 'studio',
        context: context(),
        dateIso: DATE,
      }),
    );

    const results = [
      await runImportCommand('nonsense', {}),
      await runImportCommand('setStage', { importsRoot, sessionId: created.id, to: 'copy' }),
      await runImportCommand('get', { importsRoot, sessionId: 'ses_missing' }),
      await runImportCommand('create', {
        vault: path.join(vault, 'not-there'),
        branch: 'studio',
        context: context(),
      }),
    ];

    for (const result of results) {
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(result.code).toBeTruthy();
      expect(result.message.length).toBeGreaterThan(0);
    }
  });

  it('imports no Electron API into the import-session core', () => {
    const dir = path.resolve(__dirname, '..', '..', 'src', 'core', 'import-session');
    const files = fs.readdirSync(dir).filter((name) => name.endsWith('.ts'));
    expect(files.length).toBeGreaterThan(0);

    for (const file of files) {
      const text = fs.readFileSync(path.join(dir, file), 'utf8');
      expect(text, file).not.toContain("from 'electron'");
      expect(text, file).not.toContain('require(\'electron\')');
    }
  });
});
