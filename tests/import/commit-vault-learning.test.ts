import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, describe, expect, it } from 'vitest';
import { readJson } from '../../src/core/import-session/atomic-json';
import { deriveSessionCards } from '../../src/core/import-session/cards';
import { commitImport } from '../../src/core/import-session/commit';
import { confirmImport } from '../../src/core/import-session/copy';
import {
  createSession,
  decideShot,
  describeShot,
  getSession,
  setSource,
  setStage,
} from '../../src/core/import-session/service';
import { resolveVaultStatePath, type VaultVocabularyEntry } from '../../src/core/vocab/vault-vocabulary';
import type { ImportContext } from '../../src/shared/import-context';

const DATE = '2026-05-04T10:00:00.000Z';

const CONTEXT: ImportContext = {
  captureType: 'exhibition',
  photographer: 'Jan Kowalski',
  eventName: 'Vault Learning',
  credit: '',
  year: '2026',
  venue: 'indica gallery',
  city: 'Warsaw',
  country: 'Poland',
  curator: '',
  untitledWord: 'untitled',
  withArtists: [],
  artistName: 'Meret Oppenheim Katarzyna Kobro',
};

const SEEDED_DEFAULTS = {
  defaultMedia: ['oil on canvas'],
  defaultTypes: ['painting'],
  creditTemplate: '© Test',
  requiredFields: ['title'],
  viewKinds: ['Installation view'],
};

interface VaultState {
  vaultId?: unknown;
  schemaVersion: number;
  vocabulary: Record<string, VaultVocabularyEntry[]>;
  defaults?: Record<string, unknown>;
  recent?: Record<string, string[]>;
  [key: string]: unknown;
}

const tmpDirs: string[] = [];

afterAll(() => {
  for (const dir of tmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

/** Three real JPEGs: the plan and the commit read them, so they must decode. */
async function makeDelivery(): Promise<string> {
  const root = makeTempDir('teka-vault-delivery-');
  for (let i = 1; i <= 3; i += 1) {
    const filePath = path.join(root, `teka-vault-${String(i).padStart(3, '0')}.jpg`);
    await sharp({
      create: {
        width: 96 + i,
        height: 64,
        channels: 3,
        background: { r: 30 * i, g: 80, b: 160 },
      },
    })
      .jpeg({ quality: 85 })
      .toFile(filePath);
  }
  return root;
}

interface Session {
  vault: string;
  importsRoot: string;
  id: string;
}

function makeSession(vault?: string): Session {
  const vaultRoot = vault ?? makeTempDir('teka-vault-vault-');
  const record = createSession({ vault: vaultRoot, branch: 'event', context: CONTEXT, dateIso: DATE });
  return { vault: vaultRoot, importsRoot: path.join(vaultRoot, 'imports'), id: record.id };
}

/** The wizard's own order: create → context → source → summary → copy → classify. */
async function stageToClassify(session: Session, deliveryRoot: string): Promise<void> {
  setStage(session.importsRoot, session.id, 'context');
  setStage(session.importsRoot, session.id, 'source');
  setSource(session.importsRoot, session.id, deliveryRoot, 'folder');
  setStage(session.importsRoot, session.id, 'summary');
  await confirmImport(session.importsRoot, session.id);
  setStage(session.importsRoot, session.id, 'copy');
  setStage(session.importsRoot, session.id, 'classify');
}

function readVaultState(vault: string): VaultState {
  const statePath = resolveVaultStatePath(vault);
  const state = readJson<VaultState>(statePath);
  if (!state) throw new Error(`The vault state at ${statePath} does not exist`);
  return state;
}

function valuesOf(state: VaultState, field: string): string[] {
  return (state.vocabulary[field] ?? []).map((entry) => entry.value);
}

describe('the import commit learns the committed vocabulary', () => {
  it(
    'writes medium parts, view kind and photographer into <vault>/.teka/vault.json',
    async () => {
      const deliveryRoot = await makeDelivery();
      const session = makeSession();
      await stageToClassify(session, deliveryRoot);

      const cards = await deriveSessionCards(session.importsRoot, session.id);
      expect(cards).toHaveLength(3);

      decideShot(session.importsRoot, session.id, cards[0].cardId, 'artwork');
      describeShot(session.importsRoot, session.id, cards[0].cardId, {
        workTitle: 'Vault Work',
        medium: 'charcoal on canvas',
      });
      decideShot(session.importsRoot, session.id, cards[1].cardId, 'view');
      decideShot(session.importsRoot, session.id, cards[2].cardId, 'artwork');
      describeShot(session.importsRoot, session.id, cards[2].cardId, {
        workTitle: 'Vault Work 2',
      });
      setStage(session.importsRoot, session.id, 'describe');

      const committed = await commitImport(session.importsRoot, session.id);
      expect(committed.filesWritten).toBeGreaterThan(0);
      expect(getSession(session.importsRoot, session.id).stage).toBe('committed');

      const state = readVaultState(session.vault);
      expect(state.schemaVersion).toBe(1);

      const photographer = state.vocabulary.photographer ?? [];
      expect(photographer.some((entry) => entry.value === 'Jan Kowalski')).toBe(true);

      const medium = valuesOf(state, 'medium');
      expect(medium).toContain('charcoal');
      expect(medium).toContain('on canvas');

      expect(valuesOf(state, 'view_kind')).toContain('Installation view');
    },
    600000,
  );

  it(
    'never rewrites what the vault already learned (defaults and earlier entries survive)',
    async () => {
      const deliveryRoot = await makeDelivery();
      const session = makeSession();

      const seeded: VaultState = {
        vaultId: '5d1f0c0e-7a4b-4c55-9d0e-3b8a1f2c6e90',
        schemaVersion: 1,
        vocabulary: {
          medium: [{ value: 'oil on canvas', count: 5, lastUsed: 1 }],
        },
        defaults: SEEDED_DEFAULTS,
        recent: {},
      };
      const statePath = resolveVaultStatePath(session.vault);
      fs.mkdirSync(path.dirname(statePath), { recursive: true });
      fs.writeFileSync(statePath, `${JSON.stringify(seeded, null, 2)}\n`, 'utf8');

      await stageToClassify(session, deliveryRoot);

      const cards = await deriveSessionCards(session.importsRoot, session.id);
      expect(cards).toHaveLength(3);
      decideShot(session.importsRoot, session.id, cards[0].cardId, 'artwork');
      describeShot(session.importsRoot, session.id, cards[0].cardId, {
        workTitle: 'Vault Work',
        medium: 'charcoal on canvas',
      });
      decideShot(session.importsRoot, session.id, cards[1].cardId, 'view');
      decideShot(session.importsRoot, session.id, cards[2].cardId, 'artwork');
      describeShot(session.importsRoot, session.id, cards[2].cardId, {
        workTitle: 'Vault Work 2',
      });
      setStage(session.importsRoot, session.id, 'describe');

      const committed = await commitImport(session.importsRoot, session.id);
      expect(committed.filesWritten).toBeGreaterThan(0);

      const state = readVaultState(session.vault);
      // Extras and the seeded defaults survive: learning only merges counts and recents.
      expect(state.vaultId).toBe('5d1f0c0e-7a4b-4c55-9d0e-3b8a1f2c6e90');
      expect(state.defaults).toEqual(SEEDED_DEFAULTS);

      const oil = (state.vocabulary.medium ?? []).filter((entry) => entry.value === 'oil on canvas');
      expect(oil).toHaveLength(1);
      expect(oil[0].count).toBe(5);
      expect(oil[0].lastUsed).toBe(1);

      // The new values still landed next to the untouched one.
      const medium = valuesOf(state, 'medium');
      expect(medium).toContain('charcoal');
      expect(medium).toContain('on canvas');
      expect(
        (state.vocabulary.photographer ?? []).some((entry) => entry.value === 'Jan Kowalski'),
      ).toBe(true);
    },
    600000,
  );

  it(
    'a delivery with no camera originals still commits and still learns',
    async () => {
      const deliveryRoot = await makeDelivery();
      const session = makeSession();
      await stageToClassify(session, deliveryRoot);

      const cards = await deriveSessionCards(session.importsRoot, session.id);
      expect(cards).toHaveLength(3);
      decideShot(session.importsRoot, session.id, cards[0].cardId, 'artwork');
      describeShot(session.importsRoot, session.id, cards[0].cardId, {
        workTitle: 'Vault Work',
        medium: 'charcoal on canvas',
      });
      decideShot(session.importsRoot, session.id, cards[1].cardId, 'reject');
      decideShot(session.importsRoot, session.id, cards[2].cardId, 'reject');
      setStage(session.importsRoot, session.id, 'describe');

      const committed = await commitImport(session.importsRoot, session.id);
      expect(committed.filesWritten).toBeGreaterThan(0);
      expect(getSession(session.importsRoot, session.id).stage).toBe('committed');
      expect(fs.existsSync(committed.reportPath)).toBe(true);

      const state = readVaultState(session.vault);
      expect(state.schemaVersion).toBe(1);
      expect(valuesOf(state, 'medium')).toContain('charcoal');
      expect(
        (state.vocabulary.photographer ?? []).some((entry) => entry.value === 'Jan Kowalski'),
      ).toBe(true);
    },
    600000,
  );
});
