import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { OpsDb, OPS_SCHEMA_VERSION } from '../../src/core/db/ops-db';
import {
  resolveArchiveCachePaths,
  resolveVaultHistoryStatePath,
} from '../../src/core/db/paths';
import {
  canonicalSnapshotDigest,
  computeSelfDigest,
  extractRestorableSnapshot,
  parseJournalRecords,
  v2RecordKey,
  type JournalRecordV2,
  type MetadataCommandRecordV2,
  type MetadataFileRecordV2,
  type MetadataRetirementRecordV2,
  type MetadataSessionRecordV2,
  type MetadataSnapshotV2,
} from '../../src/core/history/journal-records';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import {
  MetadataJournal,
  migrateLegacyVaultJournalOnce,
  resolveVaultJournalPath,
} from '../../src/core/metadata/journal';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import {
  WalTransactionEngine,
  type TxHistoryContext,
} from '../../src/core/transactions/tx-engine';
import { readOrCreateVaultId } from '../../src/core/vault/vault-id';
import {
  classifyTag,
  classifyWritePlanArgument,
  RESTORABLE_TAG_NAMES,
} from '../../src/core/metadata/mutation-tags';
import {
  buildCleanLegacyTokensArgs,
  buildDualLayerWritePlan,
  buildKeywordPatchArgs,
  buildUndoLegacyCleanupArgs,
} from '../../src/core/metadata/write-plan';
import {
  HISTORY_CORRUPT_SAVE_MESSAGE,
  HistoryCorruptError,
} from '../../src/shared/history';
import type { DualLayerMetadata } from '../../src/shared/types';
import {
  cleanupTempDir,
  createTempDir,
  makeJpegBuffer,
} from '../fixtures/helpers';

const NOW = '2026-12-03T10:00:00.000Z';

function fingerprint(seed = 1): {
  stSize: number;
  stMtimeMs: number;
  stDev: number;
  stIno: number;
} {
  return { stSize: 1000 + seed, stMtimeMs: 1_700_000_000_000 + seed, stDev: 7, stIno: 100 + seed };
}

function snapshot(tags: Record<string, unknown> = {}): MetadataSnapshotV2 {
  return { tags, digest: canonicalSnapshotDigest({ tags }) };
}

function withDigest<T extends Record<string, unknown>>(record: T): T & { selfDigest: string } {
  return { ...record, selfDigest: computeSelfDigest(record) };
}

function sessionRecord(
  overrides: Partial<Omit<MetadataSessionRecordV2, 'selfDigest'>> = {},
): MetadataSessionRecordV2 {
  return withDigest({
    schemaVersion: 2 as const,
    recordType: 'session' as const,
    activationId: 'activation-1',
    historySessionId: 'hist-1',
    previousSessionId: null,
    timestamp: NOW,
    ...overrides,
  }) as MetadataSessionRecordV2;
}

function fileRecord(
  overrides: Partial<Omit<MetadataFileRecordV2, 'selfDigest'>> = {},
): MetadataFileRecordV2 {
  return withDigest({
    schemaVersion: 2 as const,
    recordType: 'file' as const,
    opId: 'tx-1-op-0',
    txId: 'tx-1',
    historySessionId: 'hist-1',
    sequence: 1,
    timestamp: NOW,
    operation: 'metadata_save' as const,
    documentId: 'doc-1',
    originalDocumentId: null,
    instanceIdBefore: 'iid-before',
    instanceIdAfter: 'iid-after',
    filePath: '/vault/2026/26_x_100x80cm.jpg',
    before: snapshot({ 'XMP-dc:Title': 'Before' }),
    after: snapshot({ 'XMP-dc:Title': 'After' }),
    beforeStat: fingerprint(1),
    afterStat: fingerprint(2),
    ...overrides,
  }) as MetadataFileRecordV2;
}

function commandRecord(
  overrides: Partial<Omit<MetadataCommandRecordV2, 'selfDigest'>> = {},
): MetadataCommandRecordV2 {
  return withDigest({
    schemaVersion: 2 as const,
    recordType: 'command' as const,
    outcome: 'committed' as const,
    txId: 'tx-1',
    historySessionId: 'hist-1',
    sequence: 2,
    timestamp: NOW,
    kind: 'save' as const,
    targetTxId: null,
    label: "Save 'After'",
    opIds: ['tx-1-op-0'],
    snapshotDigest: 'snapshot-digest',
    ...overrides,
  }) as MetadataCommandRecordV2;
}

function retirementRecord(
  overrides: Partial<Omit<MetadataRetirementRecordV2, 'selfDigest'>> = {},
): MetadataRetirementRecordV2 {
  return withDigest({
    schemaVersion: 2 as const,
    recordType: 'retirement' as const,
    retirementId: 'retirement-1',
    historySessionId: 'hist-1',
    sequence: 3,
    targetTxId: 'tx-1',
    timestamp: NOW,
    reason: 'HISTORY_CONFLICT' as const,
    ...overrides,
  }) as MetadataRetirementRecordV2;
}

function v1Entry(txId: string, ageDays = 0): Record<string, unknown> {
  return {
    txId,
    timestamp: new Date(Date.parse(NOW) - ageDays * 86_400_000).toISOString(),
    operation: 'legacy_cleanup',
    documentId: `xmp.did:${txId}`,
    instanceIdBefore: null,
    instanceIdAfter: null,
    filePath: `/tmp/work_${txId}.jpg`,
    before: { xmpSubject: ['type:artwork'], iptcKeywords: ['type:artwork'], teka: {} },
    after: { xmpSubject: [], iptcKeywords: [], teka: { AssetType: 'artwork' } },
  };
}

function writeLegacyLines(journalPath: string, lines: Array<string | object>, terminate = true): void {
  fs.mkdirSync(path.dirname(journalPath), { recursive: true });
  const body = lines
    .map((line) => (typeof line === 'string' ? line : JSON.stringify(line)))
    .join('\n');
  fs.writeFileSync(journalPath, terminate ? `${body}\n` : body, 'utf8');
}

function insertRawRows(ops: OpsDb, rows: Array<string | object>): void {
  const stmt = ops.db.prepare(
    `INSERT INTO journal_entries (
       schema_version, record_type, record_key, history_session_id,
       tx_id, document_id, timestamp, payload_json, self_digest
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const item of rows) {
    if (typeof item === 'string') {
      stmt.run(2, 'unknown', null, null, null, null, NOW, item, null);
      continue;
    }
    const rec = item as Record<string, unknown>;
    const isV2 = rec.schemaVersion === 2 || typeof rec.recordType === 'string';
    let key: string | null = null;
    if (isV2 && typeof rec.recordType === 'string' && typeof rec.selfDigest === 'string') {
      try {
        key = v2RecordKey(rec as unknown as JournalRecordV2);
      } catch {
        key = null;
      }
    }
    stmt.run(
      isV2 ? 2 : 1,
      isV2 ? String(rec.recordType ?? 'unknown') : 'v1',
      key,
      typeof rec.historySessionId === 'string' ? rec.historySessionId : null,
      typeof rec.txId === 'string' ? rec.txId : null,
      typeof rec.documentId === 'string' ? rec.documentId : null,
      typeof rec.timestamp === 'string' ? rec.timestamp : NOW,
      JSON.stringify(item),
      typeof rec.selfDigest === 'string' ? rec.selfDigest : null,
    );
  }
}

function readRawPayloads(ops: OpsDb): string[] {
  return (
    ops.db.prepare('SELECT payload_json FROM journal_entries ORDER BY seq ASC').all() as Array<{
      payload_json: string;
    }>
  ).map((row) => row.payload_json);
}

function makeMeta(): DualLayerMetadata {
  return {
    assetType: 'artwork',
    shotVariant: 'crop',
    stackOrder: 2,
    artworks: [
      {
        invNo: 'TK-26-ABCDEF',
        title: 'Ruiny zamku',
        creator: 'Katarzyna Kobro',
        year: '2026',
        medium: 'oil on canvas',
        heightCm: 80,
        widthCm: 100,
        depthCm: null,
        dimensionsRaw: '80 × 100 cm',
        copyright: '© Katarzyna Kobro',
      },
    ],
    eventTitle: 'Ciche ogrody',
    eventKind: 'gallery',
    eventYear: '2026',
    openingDate: '2026-03-01',
    closingDate: '2026-05-02',
    showKind: 'solo',
    venue: 'Galeria Repassage',
    city: 'Warszawa',
    country: 'Polska',
    countryCode: 'PL',
    curator: ['Anna Nowak'],
    photographer: 'Ugo Mulas',
    credit: 'Fot. Ugo Mulas',
    copyright: '© Katarzyna Kobro',
    destinations: ['website', 'press'],
    autoGeneratedJpeg: false,
    captionExtra: 'Widok z boku',
    documentId: null,
    instanceId: null,
    preservedFileName: 'DSC01234.JPG',
    importSession: 'sess-1',
    sourceRawHash: 'abc123',
    sourceRawName: 'DSC01234.CR3',
    provenance: {
      schemaVersion: '1',
      linkStatus: 'linked',
      matchMethod: 'hash',
      matchConfidence: 'deterministic',
      matchEvidence: { score: 1 },
      assetPdq: 'pdq123',
      masterImageDataSha256: 'deadbeef',
      sourceSha256: 'source-sha',
      sourceFileName: 'DSC01234.CR3',
      historyAgent: 'TEKA',
      historyWhen: NOW,
    },
  };
}

describe('P4-JOURNAL mutation tag classification', () => {
  it('classifies every tag emitted by the write plans into exactly one class', () => {
    const plan = buildDualLayerWritePlan(makeMeta(), {
      keywordPatch: { add: ['nowy'], remove: ['stary'] },
      existingKeywords: { xmpSubject: ['stary'], iptcKeywords: ['stary'] },
      existingRawTags: {},
    });

    for (const tag of Object.keys(plan.jsonPayload)) {
      expect(classifyTag(tag), `jsonPayload tag ${tag}`).not.toBeNull();
    }
    for (const arg of plan.args) {
      if (!arg.startsWith('-')) continue;
      const tagClass = classifyWritePlanArgument(arg);
      if (tagClass === 'option') continue;
      expect(tagClass, `plan arg ${arg}`).not.toBeNull();
    }

    const otherPlans: string[][] = [
      buildKeywordPatchArgs({ add: ['nowy'], remove: ['stary'] }, {}),
      buildCleanLegacyTokensArgs(
        {
          'XMP-dc:Subject': ['type:artwork', 'worktype:malarstwo'],
          'IPTC:Keywords': ['type:artwork', 'worktype:malarstwo'],
        },
        makeMeta(),
      ),
      buildUndoLegacyCleanupArgs({
        before: { xmpSubject: ['a'], iptcKeywords: ['a'] },
        after: { xmpSubject: [], iptcKeywords: [] },
      }),
    ];
    for (const args of otherPlans) {
      for (const arg of args) {
        if (!arg.startsWith('-')) continue;
        const tagClass = classifyWritePlanArgument(arg);
        if (tagClass === 'option') continue;
        expect(tagClass, `plan arg ${arg}`).not.toBeNull();
      }
    }

    expect(classifyTag('XMP-teka:MetadataSeal')).toBe('identity');
    expect(classifyTag('XMP-teka:ImportSession')).toBe('identity');
    expect(classifyTag('XMP-teka:AssetType')).toBe('restorable');
    expect(classifyTag('XMP-teka:NotAField')).toBeNull();
    expect(classifyTag('XMP-iptcExt:AOSourceInvNo')).toBeNull();
  });

  it('validates optional afterContentSha256 on v2 file records', () => {
    const validHash = 'a'.repeat(64);
    const withHash = fileRecord({ afterContentSha256: validHash });
    const parsedWithHash = parseJournalRecords(`${JSON.stringify(withHash)}\n`);
    expect(parsedWithHash.corruption).toBeNull();
    expect(parsedWithHash.v2Records).toHaveLength(1);
    expect((parsedWithHash.v2Records[0] as MetadataFileRecordV2).afterContentSha256).toBe(validHash);

    const legacyWithoutHash = fileRecord();
    const parsedLegacy = parseJournalRecords(`${JSON.stringify(legacyWithoutHash)}\n`);
    expect(parsedLegacy.corruption).toBeNull();
    expect(parsedLegacy.v2Records).toHaveLength(1);
    expect(
      (parsedLegacy.v2Records[0] as MetadataFileRecordV2).afterContentSha256,
    ).toBeUndefined();

    const invalidHash = fileRecord({ afterContentSha256: 'NOT-A-VALID-SHA256' });
    const parsedInvalid = parseJournalRecords(`${JSON.stringify(invalidHash)}\n`);
    expect(parsedInvalid.corruption).toBeInstanceOf(HistoryCorruptError);
    expect(parsedInvalid.v2Records).toHaveLength(0);

    const wrongLengthHash = fileRecord({ afterContentSha256: 'b'.repeat(63) });
    const parsedWrongLen = parseJournalRecords(`${JSON.stringify(wrongLengthHash)}\n`);
    expect(parsedWrongLen.corruption).toBeInstanceOf(HistoryCorruptError);
    expect(parsedWrongLen.v2Records).toHaveLength(0);
  });

  it('extracts present class-1 tags with raw values and rejects JSON null', () => {
    const raw = {
      'XMP-dc:Title': 'Tytuł',
      'XMP-dc:Subject': ['a', 'b'],
      'XMP-teka:AssetType': 'artwork',
      'XMP-teka:MetadataSeal': 'seal',
      'XMP-xmpMM:InstanceID': 'iid',
    };
    const extracted = extractRestorableSnapshot(raw);
    expect(extracted.tags).toEqual({
      'XMP-dc:Title': 'Tytuł',
      'XMP-dc:Subject': ['a', 'b'],
      'XMP-teka:AssetType': 'artwork',
    });
    expect(extracted.digest).toBe(canonicalSnapshotDigest(extracted));
    expect(Object.keys(extracted.tags).every((tag) => RESTORABLE_TAG_NAMES.includes(tag))).toBe(
      true,
    );
    expect(() =>
      extractRestorableSnapshot({ 'XMP-dc:Title': null as unknown as string }),
    ).toThrow(/null/i);
  });

  it('captures lang-alt members as class-1 state and keeps the snapshot digest consistent', () => {
    const raw = {
      'XMP-dc:Title': 'Tytuł',
      'XMP-dc:Title-de': 'Titel',
      'XMP-iptcExt:Event': 'Wystawa',
      'XMP-iptcExt:Event-de': 'Ausstellung',
      'XMP-dc:Title-x-default': 'Alias',
      'XMP-dc:Creator-de': 'nie jest lang-alt',
      'XMP-teka:MetadataSeal': 'seal',
    };
    const extracted = extractRestorableSnapshot(raw);

    expect(extracted.tags).toEqual({
      'XMP-dc:Title': 'Tytuł',
      'XMP-dc:Title-de': 'Titel',
      'XMP-iptcExt:Event': 'Wystawa',
      'XMP-iptcExt:Event-de': 'Ausstellung',
      'XMP-dc:Title-x-default': 'Alias',
    });
    expect(extracted.digest).toBe(canonicalSnapshotDigest(extracted));

    const withoutMember = extractRestorableSnapshot({
      'XMP-dc:Title': 'Tytuł',
      'XMP-iptcExt:Event': 'Wystawa',
    });
    expect(withoutMember.digest).not.toBe(extracted.digest);
    expect(withoutMember.tags['XMP-dc:Title-de']).toBeUndefined();

    expect(extractRestorableSnapshot({ 'XMP-dc:Title-de': undefined }).tags).toEqual({});
    expect(() =>
      extractRestorableSnapshot({ 'XMP-dc:Title-de': null as unknown as string }),
    ).toThrow(/null/i);
  });
});

describe('P4-JOURNAL ops.sqlite v1/v2 mixed read, digests and corruption', () => {
  const roots: string[] = [];
  const openOps: OpsDb[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    for (const ops of openOps.splice(0)) ops.close();
    for (const root of roots.splice(0)) cleanupTempDir(root);
  });

  function tempOps(options: { maxEntries?: number; maxBytes?: number; maxAgeDays?: number } = {}) {
    const root = createTempDir('teka-history-journal-');
    roots.push(root);
    const ops = new OpsDb(path.join(root, 'ops.sqlite'));
    openOps.push(ops);
    return { root, ops, journal: new MetadataJournal(ops, options) };
  }

  it('parses all four v2 record kinds plus v1 entries while readAll stays v1-only', async () => {
    const { ops, journal } = tempOps();
    const records: JournalRecordV2[] = [
      sessionRecord(),
      fileRecord(),
      commandRecord(),
      retirementRecord(),
    ];
    insertRawRows(ops, [...records, v1Entry('legacy-1')]);

    const result = await journal.readHistoryRecords();
    expect(result.corruption).toBeNull();
    expect(result.hasV2).toBe(true);
    expect(result.v2Records.map((record) => record.recordType)).toEqual([
      'session',
      'file',
      'command',
      'retirement',
    ]);
    expect(result.v1Entries.map((entry) => entry.txId)).toEqual(['legacy-1']);

    const v1Only = await journal.readAll();
    expect(v1Only.map((entry) => entry.txId)).toEqual(['legacy-1']);
  });

  it('returns the mixed v1/v2 union in insertion order', async () => {
    const { ops, journal } = tempOps();
    insertRawRows(ops, [
      v1Entry('legacy-a'),
      sessionRecord(),
      v1Entry('legacy-b'),
      fileRecord(),
    ]);

    const result = await journal.readHistoryRecords();
    expect(result.corruption).toBeNull();
    expect(
      result.records.map((record) => ('recordType' in record ? record.recordType : 'v1')),
    ).toEqual(['v1', 'session', 'v1', 'file']);
    expect(result.v2Records.map((record) => record.recordType)).toEqual(['session', 'file']);
  });

  it('treats a row with a wrong selfDigest as HISTORY_CORRUPT and never modifies it', async () => {
    const { ops, journal } = tempOps();
    const tampered = { ...fileRecord(), selfDigest: '0'.repeat(64) };
    insertRawRows(ops, [tampered]);
    const before = readRawPayloads(ops);

    const result = await journal.readHistoryRecords();
    expect(result.corruption).toBeInstanceOf(HistoryCorruptError);
    expect(result.corruption?.kind).toBe('HISTORY_CORRUPT');
    expect(result.corruption?.message).toMatch(/selfDigest/i);
    expect(readRawPayloads(ops)).toEqual(before);

    await expect(journal.appendSessionRecord(sessionRecord())).rejects.toBeInstanceOf(
      HistoryCorruptError,
    );
    expect(readRawPayloads(ops)).toEqual(before);
  });

  it('folds identical duplicates and treats conflicting duplicates as corruption', async () => {
    const { ops, journal } = tempOps();

    const session = sessionRecord();
    const file = fileRecord();
    const command = commandRecord();
    const retirement = retirementRecord();

    expect((await journal.appendSessionRecord(session)).status).toBe('appended');
    expect((await journal.appendSessionRecord(session)).status).toBe('folded');
    expect((await journal.appendFileRecord(file)).status).toBe('appended');
    expect((await journal.appendFileRecord(file)).status).toBe('folded');
    expect((await journal.appendCommandRecord(command)).status).toBe('appended');
    expect((await journal.appendCommandRecord(command)).status).toBe('folded');
    expect((await journal.appendRetirementRecord(retirement)).status).toBe('appended');
    expect((await journal.appendRetirementRecord(retirement)).status).toBe('folded');
    expect(readRawPayloads(ops)).toHaveLength(4);

    const rolledBack = commandRecord({ outcome: 'rolled_back', txId: 'tx-2' });
    expect((await journal.appendCommandRecord(rolledBack)).status).toBe('appended');

    const before = readRawPayloads(ops);
    await expect(
      journal.appendSessionRecord({ ...session, timestamp: '2026-12-03T11:00:00.000Z' }),
    ).rejects.toBeInstanceOf(HistoryCorruptError);
    expect(readRawPayloads(ops)).toEqual(before);
    const result = await journal.readHistoryRecords();
    expect(result.corruption).toBeNull();
  });

  it('reports a conflicting duplicate already present in ops.sqlite as corruption', async () => {
    const { ops, journal } = tempOps();
    const first = sessionRecord();
    const conflicting = sessionRecord({ timestamp: '2026-12-03T11:00:00.000Z' });
    insertRawRows(ops, [first, conflicting]);

    const result = await journal.readHistoryRecords();
    expect(result.corruption).toBeInstanceOf(HistoryCorruptError);
    expect(result.corruption?.message).toMatch(/Conflicting duplicate/);
  });

  it('refuses to append beside a malformed row in a v2 journal', async () => {
    const { ops, journal } = tempOps();
    insertRawRows(ops, [sessionRecord(), '{"txId":"broken"']);
    const before = readRawPayloads(ops);

    await expect(
      journal.appendSessionRecord(sessionRecord({ activationId: 'a2' })),
    ).rejects.toMatchObject({ kind: 'HISTORY_CORRUPT' });
    expect(readRawPayloads(ops)).toEqual(before);
  });

  it('keeps legacy malformed-row tolerance for a v1-only journal', async () => {
    const { ops, journal } = tempOps();
    ops.db
      .prepare(
        `INSERT INTO journal_entries (
           schema_version, record_type, record_key, history_session_id,
           tx_id, document_id, timestamp, payload_json, self_digest
         ) VALUES (1, 'v1', NULL, NULL, ?, ?, ?, ?, NULL)`,
      )
      .run('v1-a', 'xmp.did:v1-a', NOW, JSON.stringify(v1Entry('v1-a')));
    ops.db
      .prepare(
        `INSERT INTO journal_entries (
           schema_version, record_type, record_key, history_session_id,
           tx_id, document_id, timestamp, payload_json, self_digest
         ) VALUES (1, 'v1', NULL, NULL, NULL, NULL, ?, '{"txId":"half-written', NULL)`,
      )
      .run(NOW);

    await journal.append(v1Entry('v1-b') as never);
    const entries = await journal.readAll();
    expect(entries.map((entry) => entry.txId)).toEqual(['v1-a', 'v1-b']);
  });
});

describe('P4-JOURNAL pruning keeps v2 rows verbatim and blocks atomically', () => {
  const roots: string[] = [];
  const openOps: OpsDb[] = [];

  afterEach(() => {
    for (const ops of openOps.splice(0)) ops.close();
    for (const root of roots.splice(0)) cleanupTempDir(root);
  });

  function tempOps(options: { maxEntries: number; maxBytes: number; maxAgeDays: number }) {
    const root = createTempDir('teka-history-journal-');
    roots.push(root);
    const ops = new OpsDb(path.join(root, 'ops.sqlite'));
    openOps.push(ops);
    return { ops, journal: new MetadataJournal(ops, options) };
  }

  it('retains every v2 row verbatim across age, count and byte triggers while v1 prunes', async () => {
    const { ops, journal } = tempOps({ maxEntries: 2, maxBytes: 1024, maxAgeDays: 30 });

    const v2Records = [
      sessionRecord(),
      fileRecord({ opId: 'tx-a-op-0', txId: 'tx-a', sequence: 1 }),
      commandRecord({ txId: 'tx-a', sequence: 2 }),
      retirementRecord({ retirementId: 'ret-1', targetTxId: 'tx-a' }),
    ];
    const v2Lines = v2Records.map((record) => JSON.stringify(record));

    const old = v1Entry('old-expired', 45);
    const recent = [v1Entry('recent-1'), v1Entry('recent-2'), v1Entry('recent-3')];
    for (const entry of recent) {
      (entry.after as { xmpSubject: string[] }).xmpSubject = ['x'.repeat(400)];
    }

    insertRawRows(ops, [old, ...recent, ...v2Records]);

    const result = await journal.prune(Date.parse(NOW));
    expect(result.blocked).toBe(false);
    expect(result.removed).toBeGreaterThan(0);

    const surviving = readRawPayloads(ops);
    for (const line of v2Lines) {
      expect(surviving).toContain(line);
    }
    const read = await journal.readHistoryRecords();
    expect(read.corruption).toBeNull();
    expect(read.v2Records).toHaveLength(v2Records.length);
    expect(read.v1Entries.some((entry) => entry.txId === 'old-expired')).toBe(false);
    expect(read.v1Entries.length).toBeLessThanOrEqual(2);
  });

  it('blocks prune and leaves a corrupt mixed journal unchanged', async () => {
    const { ops, journal } = tempOps({ maxEntries: 1, maxBytes: 1024, maxAgeDays: 1 });
    insertRawRows(ops, [v1Entry('old', 10), fileRecord(), '{"txId":"malformed"']);
    const before = readRawPayloads(ops);

    const result = await journal.prune(Date.parse(NOW));
    expect(result.blocked).toBe(true);
    expect(result.removed).toBe(0);
    expect(readRawPayloads(ops)).toEqual(before);
  });

  it('blocks prune for a selfDigest-mismatched v2 row and leaves rows unchanged', async () => {
    const { ops, journal } = tempOps({ maxEntries: 1, maxBytes: 1024, maxAgeDays: 1 });
    insertRawRows(ops, [
      v1Entry('old', 10),
      fileRecord(),
      { ...commandRecord(), selfDigest: '0'.repeat(64) },
    ]);
    const before = readRawPayloads(ops);

    const result = await journal.prune(Date.parse(NOW));
    expect(result.blocked).toBe(true);
    expect(result.removed).toBe(0);
    expect(readRawPayloads(ops)).toEqual(before);
  });
});

describe('P4-JOURNAL A4 session compaction in ops.sqlite', () => {
  const roots: string[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    for (const root of roots.splice(0)) cleanupTempDir(root);
  });

  it('folds a superseded session into journal_checkpoints and keeps the active session verbatim', async () => {
    const root = createTempDir('teka-history-journal-');
    roots.push(root);
    const ops = new OpsDb(path.join(root, 'ops.sqlite'));
    try {
      const journal = new MetadataJournal(ops);
      const aid = {
        session: sessionRecord({ activationId: 'act-a', historySessionId: 'hist-a' }),
        files: [
          fileRecord({
            opId: 'a1-op-0',
            txId: 'a1',
            historySessionId: 'hist-a',
            sequence: 1,
            documentId: 'doc-1',
          }),
          fileRecord({
            opId: 'a1-op-1',
            txId: 'a1',
            historySessionId: 'hist-a',
            sequence: 2,
            documentId: 'doc-1',
            after: snapshot({ 'XMP-dc:Title': 'Final after undo' }),
          }),
          fileRecord({
            opId: 'a2-op-0',
            txId: 'a2',
            historySessionId: 'hist-a',
            sequence: 3,
            documentId: 'doc-2',
          }),
        ],
        commands: [
          commandRecord({ txId: 'a1', historySessionId: 'hist-a', sequence: 4 }),
          commandRecord({
            txId: 'a2',
            historySessionId: 'hist-a',
            sequence: 5,
            outcome: 'rolled_back',
          }),
        ],
        retirement: retirementRecord({
          retirementId: 'ret-a',
          historySessionId: 'hist-a',
          sequence: 6,
          targetTxId: 'a1',
        }),
      };

      const bid = {
        session: sessionRecord({ activationId: 'act-b', historySessionId: 'hist-b' }),
        file: fileRecord({
          opId: 'b1-op-0',
          txId: 'b1',
          historySessionId: 'hist-b',
          sequence: 1,
          documentId: 'doc-9',
        }),
        command: commandRecord({
          txId: 'b1',
          historySessionId: 'hist-b',
          sequence: 2,
          kind: 'undo',
          targetTxId: 'a1',
        }),
      };

      insertRawRows(ops, [
        aid.session,
        bid.session,
        ...aid.files,
        ...aid.commands,
        aid.retirement,
        bid.file,
        bid.command,
      ]);
      const activeRawLines = [
        JSON.stringify(bid.session),
        JSON.stringify(bid.file),
        JSON.stringify(bid.command),
      ];

      const result = await journal.compactSupersededSession('hist-a', {
        activeSessionId: 'hist-b',
      });

      expect(result.checkpointPath).toBeNull();
      expect(result.checkpointSeq).toBe(1);
      expect(result.foldedLines).toBe(7);
      expect(result.retainedLines).toBe(6);

      const checkpoints = journal.readCheckpoints();
      expect(checkpoints).toHaveLength(1);
      expect(checkpoints[0].historySessionId).toBe('hist-a');
      expect(checkpoints[0].recordCount).toBe(6);

      const checkpoint = parseJournalRecords(checkpoints[0].payloadJson);
      expect(checkpoint.corruption).toBeNull();
      const checkpointTypes = checkpoint.v2Records.map((record) => record.recordType);
      expect(checkpointTypes.filter((type) => type === 'command')).toHaveLength(2);
      expect(checkpointTypes.filter((type) => type === 'retirement')).toHaveLength(1);
      expect(checkpointTypes.filter((type) => type === 'session')).toHaveLength(1);
      const checkpointFiles = checkpoint.v2Records.filter(
        (record): record is MetadataFileRecordV2 => record.recordType === 'file',
      );
      expect(checkpointFiles.map((record) => record.opId).sort()).toEqual(['a1-op-1', 'a2-op-0']);
      const doc1 = checkpointFiles.find((record) => record.documentId === 'doc-1');
      expect(doc1?.after).toEqual(snapshot({ 'XMP-dc:Title': 'Final after undo' }));

      const live = await journal.readHistoryRecords();
      expect(live.corruption).toBeNull();
      expect(live.v2Records.some((record) => record.historySessionId === 'hist-a')).toBe(false);
      const livePayloads = readRawPayloads(ops);
      for (const line of activeRawLines) {
        expect(livePayloads).toContain(line);
      }
      expect(livePayloads).toHaveLength(3);

      await expect(
        journal.compactSupersededSession('hist-b', { activeSessionId: 'hist-b' }),
      ).rejects.toThrow(/active/i);
    } finally {
      ops.close();
    }
  });
});

// ── U4a: Legacy vault journal migration & ops.sqlite v1 -> v2 upgrade ───────────────────────

describe('U4a: legacy vault journal migration and ops.sqlite v1 -> v2 upgrade', () => {
  const roots: string[] = [];
  const services: ArchiveService[] = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const service of services.splice(0).reverse()) {
      await service.close().catch(() => undefined);
    }
    for (const root of roots.splice(0)) cleanupTempDir(root);
  });

  function makeVault(tag: string) {
    const root = createTempDir(`teka-u4a-mig-${tag}-`);
    roots.push(root);
    const vault = path.join(root, 'vault');
    fs.mkdirSync(vault, { recursive: true });
    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: path.join(root, 'cache'),
      configBaseDirOverride: path.join(root, 'data'),
    });
    return { root, vault, platform };
  }

  it('migrates valid entries once, skips invalid lines with warning, leaves legacy file & conflict copy untouched, and survives deleting the legacy file', async () => {
    const { vault, platform } = makeVault('once');
    const legacyPath = resolveVaultJournalPath(vault);
    const legacyDir = path.dirname(legacyPath);
    const conflictPath = path.join(legacyDir, 'metadata-journal (1).jsonl');

    const s1 = sessionRecord({ historySessionId: 'legacy-session-1', activationId: 'act-leg-1' });
    const f1 = fileRecord({
      historySessionId: 'legacy-session-1',
      opId: 'leg-op-1',
      txId: 'leg-tx-1',
      sequence: 1,
    });
    const c1 = commandRecord({
      historySessionId: 'legacy-session-1',
      txId: 'leg-tx-1',
      sequence: 2,
      opIds: ['leg-op-1'],
    });
    const legacyV1 = v1Entry('leg-v1');
    writeLegacyLines(legacyPath, [legacyV1, s1, '{not-valid-json', f1, c1]);
    fs.writeFileSync(conflictPath, '{"from":"drive-conflict"}\n', 'utf8');
    const originalLegacyBytes = fs.readFileSync(legacyPath);
    const originalConflictBytes = fs.readFileSync(conflictPath);

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const svc1 = new ArchiveService(platform);
    services.push(svc1);
    await svc1.openArchive(vault);

    expect(warnSpy).toHaveBeenCalled();
    expect(svc1.getHistorySessionState()).toEqual({
      historySessionId: 'legacy-session-1',
      nextSequence: 3,
    });
    expect((await svc1.getHistoryHealth()).corrupt).toBe(false);
    const imported = await svc1.getMetadataJournal().readHistoryRecords();
    expect(imported.v1Entries.map((e) => e.txId)).toEqual(['leg-v1']);
    expect(imported.v2Records.map((r) => r.recordType)).toEqual(['session', 'file', 'command']);

    // Old file and conflict sibling remain byte-identical.
    expect(fs.readFileSync(legacyPath).equals(originalLegacyBytes)).toBe(true);
    expect(fs.readFileSync(conflictPath).equals(originalConflictBytes)).toBe(true);
    await svc1.close();

    // Deleting the legacy file before reopening changes nothing.
    fs.rmSync(legacyPath);
    fs.rmSync(conflictPath);
    const svc2 = new ArchiveService(platform);
    services.push(svc2);
    await svc2.openArchive(vault);
    expect(svc2.getHistorySessionState()).toEqual({
      historySessionId: 'legacy-session-1',
      nextSequence: 3,
    });
    const afterDelete = await svc2.getMetadataJournal().readHistoryRecords();
    expect(afterDelete.v1Entries.map((e) => e.txId)).toEqual(['leg-v1']);
    expect(afterDelete.v2Records).toHaveLength(3);
  });

  const legacyHistory = () => [
    v1Entry('leg-v1'),
    sessionRecord({ historySessionId: 'legacy-session', activationId: 'act-legacy' }),
    fileRecord({ historySessionId: 'legacy-session', opId: 'leg-op', txId: 'leg-tx', sequence: 1 }),
    commandRecord({
      historySessionId: 'legacy-session',
      txId: 'leg-tx',
      sequence: 2,
      opIds: ['leg-op'],
    }),
  ];

  it.each(['missing', 'unreadable'] as const)(
    'imports a legacy file that was %s on the first open, and resumes its session',
    async (problem) => {
      const { vault, platform } = makeVault(`retry-${problem}`);
      const legacyPath = resolveVaultJournalPath(vault);
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      // A folder at that path cannot be read as a file, like a cloud-only file while offline.
      if (problem === 'unreadable') fs.mkdirSync(legacyPath, { recursive: true });

      const open = async (): Promise<ArchiveService> => {
        const service = new ArchiveService(platform);
        services.push(service);
        await service.openArchive(vault);
        return service;
      };
      const first = await open();
      expect((await first.getMetadataJournal().readHistoryRecords()).v2Records).toHaveLength(1);
      await first.close();

      fs.rmSync(legacyPath, { recursive: true, force: true });
      writeLegacyLines(legacyPath, legacyHistory());
      const bytes = fs.readFileSync(legacyPath);
      // The third open finds the marker: nothing is imported again.
      for (let round = 0; round < 2; round += 1) {
        const service = await open();
        expect(service.getHistorySessionState()).toEqual({
          historySessionId: 'legacy-session',
          nextSequence: 3,
        });
        expect((await service.getHistoryHealth()).corrupt).toBe(false);
        const read = await service.getMetadataJournal().readHistoryRecords();
        expect(read.v1Entries).toHaveLength(1);
        expect(read.v2Records).toHaveLength(4);
        await service.close();
      }
      expect(fs.readFileSync(legacyPath).equals(bytes)).toBe(true);
    },
  );

  it('puts late legacy records before newer work, and never holds one twice', async () => {
    const { root, vault } = makeVault('late-import');
    const ops = new OpsDb(path.join(root, 'ops.sqlite'));
    try {
      const journal = new MetadataJournal(ops);
      const legacy = legacyHistory();
      insertRawRows(ops, [
        legacy[0],
        sessionRecord({ historySessionId: 'current', activationId: 'act-current' }),
        fileRecord({ historySessionId: 'current', opId: 'cur-op', txId: 'cur-tx' }),
        commandRecord({ historySessionId: 'current', txId: 'cur-tx', opIds: ['cur-op'] }),
      ]);
      writeLegacyLines(resolveVaultJournalPath(vault), legacy);

      expect(migrateLegacyVaultJournalOnce(ops, vault)).toEqual({
        migrated: true,
        importedCount: 3,
        skippedCount: 0,
      });
      const read = await journal.readHistoryRecords();
      expect(read.corruption).toBeNull();
      expect(read.v1Entries.map((entry) => entry.txId)).toEqual(['leg-v1']);
      expect(read.v2Records.map((record) => record.historySessionId)).toEqual([
        ...Array(3).fill('legacy-session'),
        ...Array(3).fill('current'),
      ]);
      expect(migrateLegacyVaultJournalOnce(ops, vault).migrated).toBe(false);
      expect((await journal.readHistoryRecords()).records).toHaveLength(7);
    } finally {
      ops.close();
    }
  });

  it('upgrades an existing ops.sqlite from user_version 1 to 2 while preserving pending transactions', () => {
    const { root } = makeVault('upgrade-v1');
    const dbPath = path.join(root, 'ops.sqlite');
    const legacy = new Database(dbPath);
    legacy.exec(`
      CREATE TABLE batch_tx (
        tx_id TEXT PRIMARY KEY,
        tx_type TEXT NOT NULL,
        state TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        staging_dir TEXT,
        backup_dir TEXT,
        error_message TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE tx_ops (
        op_id TEXT PRIMARY KEY,
        tx_id TEXT NOT NULL,
        op_order INTEGER NOT NULL,
        op_type TEXT NOT NULL,
        source_path TEXT NOT NULL,
        target_path TEXT NOT NULL,
        staging_path TEXT,
        backup_path TEXT,
        expected_instance_id TEXT,
        status TEXT NOT NULL,
        error_message TEXT,
        journal_json TEXT,
        FOREIGN KEY (tx_id) REFERENCES batch_tx(tx_id) ON DELETE CASCADE
      );
      INSERT INTO batch_tx VALUES ('tx-v1', 'metadata_save', 'COMMITTING', '{}', NULL, NULL, NULL, 1, 1);
      PRAGMA user_version = 1;
    `);
    legacy.close();

    const ops = new OpsDb(dbPath);
    try {
      expect(ops.db.pragma('user_version', { simple: true })).toBe(OPS_SCHEMA_VERSION);
      expect(ops.db.prepare('SELECT tx_id, state FROM batch_tx').all()).toEqual([
        { tx_id: 'tx-v1', state: 'COMMITTING' },
      ]);
      const tables = (
        ops.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{
          name: string;
        }>
      ).map((r) => r.name);
      expect(tables).toEqual(
        expect.arrayContaining(['journal_entries', 'journal_checkpoints', 'ops_meta']),
      );
    } finally {
      ops.close();
    }
  });
});

// ── P4 H2c: ArchiveService session lifecycle ────────────────────────────────────────────────

/** Exposes the protected WAL engine so the health path can be tested against its observed flag. */
class EngineExposingArchiveService extends ArchiveService {
  exposedTxEngine(): WalTransactionEngine | null {
    return this.txEngine;
  }
}

describe('P4 H2c: ArchiveService history session lifecycle (ops.sqlite)', () => {
  const roots: string[] = [];
  const services: ArchiveService[] = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const service of services.splice(0).reverse()) {
      await service.close().catch(() => undefined);
    }
    for (const root of roots.splice(0)) cleanupTempDir(root);
  });

  function makeVault(tag: string): {
    vault: string;
    platform: ReturnType<typeof createDefaultPlatformAdapter>;
  } {
    const root = createTempDir(`teka-history-service-${tag}-`);
    roots.push(root);
    const vault = path.join(root, 'vault');
    fs.mkdirSync(vault, { recursive: true });
    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: path.join(root, 'cache'),
      configBaseDirOverride: path.join(root, 'data'),
    });
    return { vault, platform };
  }

  function track(service: ArchiveService): ArchiveService {
    services.push(service);
    return service;
  }

  async function close(service: ArchiveService): Promise<void> {
    await service.close();
    const index = services.indexOf(service);
    if (index >= 0) services.splice(index, 1);
  }

  async function sessionRecords(journal: MetadataJournal): Promise<MetadataSessionRecordV2[]> {
    const read = await journal.readHistoryRecords();
    return read.v2Records.filter(
      (record): record is MetadataSessionRecordV2 => record.recordType === 'session',
    );
  }

  function openVaultOpsFor(vault: string, platform: ReturnType<typeof createDefaultPlatformAdapter>): OpsDb {
    const paths = resolveArchiveCachePaths(platform.getCacheBaseDir(), vault, {
      dataBaseDir: platform.getDataBaseDir(),
      vaultId: readOrCreateVaultId(vault),
    });
    return new OpsDb(paths.opsDbPath);
  }

  it('mints and appends exactly one session record in ops.sqlite on first open and creates no .teka/journal/', async () => {
    const { vault, platform } = makeVault('first-open');
    const service = track(new ArchiveService(platform));
    await service.openArchive(vault);

    expect(fs.existsSync(path.join(vault, '.teka', 'journal'))).toBe(false);
    const state = service.getHistorySessionState();
    expect(state.historySessionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(state.nextSequence).toBe(1);

    const sessions = await sessionRecords(service.getMetadataJournal());
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({
      historySessionId: state.historySessionId,
      previousSessionId: null,
    });
    await expect(service.getHistoryHealth()).resolves.toEqual({
      historySessionId: state.historySessionId,
      corrupt: false,
      message: null,
    });
  });

  it('reopening with a fresh service resumes the same id and appends no session record', async () => {
    const { vault, platform } = makeVault('resume');
    const first = track(new ArchiveService(platform));
    await first.openArchive(vault);
    const id = (await first.getHistoryHealth()).historySessionId;
    expect(id).not.toBeNull();
    await close(first);

    const second = track(new ArchiveService(platform));
    await second.openArchive(vault);
    expect((await second.getHistoryHealth()).historySessionId).toBe(id);

    const sessions = await sessionRecords(second.getMetadataJournal());
    expect(sessions).toHaveLength(1);
    expect(sessions[0].historySessionId).toBe(id);
    expect(fs.existsSync(path.join(vault, '.teka', 'journal'))).toBe(false);
  });

  it('reset mints a chained id and folds the superseded session into journal_checkpoints without writing .teka/journal/', async () => {
    const { vault, platform } = makeVault('reset');
    const service = track(new ArchiveService(platform));
    await service.openArchive(vault);
    const oldId = (await service.getHistoryHealth()).historySessionId!;
    const journal = service.getMetadataJournal();

    await journal.appendFileRecord(
      fileRecord({
        opId: 'old-op',
        txId: 'old-tx',
        historySessionId: oldId,
        sequence: 2,
      }),
    );
    await journal.appendCommandRecord(
      commandRecord({
        txId: 'old-tx',
        historySessionId: oldId,
        sequence: 3,
        opIds: ['old-op'],
      }),
    );

    await service.openArchive(vault, { historyMode: 'reset' });
    const newId = (await service.getHistoryHealth()).historySessionId!;
    expect(newId).not.toBe(oldId);
    expect(fs.existsSync(resolveVaultHistoryStatePath(vault))).toBe(false);
    expect(fs.existsSync(path.join(vault, '.teka', 'journal'))).toBe(false);

    const live = await service.getMetadataJournal().readHistoryRecords();
    const liveSessions = live.v2Records.filter(
      (record): record is MetadataSessionRecordV2 => record.recordType === 'session',
    );
    expect(liveSessions).toHaveLength(1);
    expect(liveSessions[0]).toMatchObject({
      historySessionId: newId,
      previousSessionId: oldId,
    });
    expect(live.v2Records.some((record) => record.historySessionId === oldId)).toBe(false);
    expect(service.getHistorySessionState()).toEqual({
      historySessionId: newId,
      nextSequence: 1,
    });

    const checkpoints = service.getMetadataJournal().readCheckpoints();
    expect(checkpoints).toHaveLength(1);
    const checkpoint = parseJournalRecords(checkpoints[0].payloadJson);
    expect(
      checkpoint.v2Records.some(
        (record) => record.recordType === 'session' && record.historySessionId === oldId,
      ),
    ).toBe(true);
    expect(
      checkpoint.v2Records.filter((record) => record.recordType === 'command'),
    ).toHaveLength(1);
    expect(
      checkpoint.v2Records.some(
        (record) => record.recordType === 'file' && record.historySessionId === oldId,
      ),
    ).toBe(true);
  });

  it('ignores stale or malformed legacy history-state.json completely', async () => {
    const { vault, platform } = makeVault('mirror');
    const first = track(new ArchiveService(platform));
    await first.openArchive(vault);
    const id = (await first.getHistoryHealth()).historySessionId!;
    await close(first);

    const mirrorPath = resolveVaultHistoryStatePath(vault);
    fs.mkdirSync(path.dirname(mirrorPath), { recursive: true });
    fs.writeFileSync(
      mirrorPath,
      JSON.stringify({
        historySessionId: 'stale-json-id',
        previousSessionId: null,
        timestamp: NOW,
      }),
      'utf8',
    );

    const stale = track(new ArchiveService(platform));
    await stale.openArchive(vault);
    expect(await stale.getHistoryHealth()).toEqual({
      historySessionId: id,
      corrupt: false,
      message: null,
    });
    await close(stale);

    fs.writeFileSync(mirrorPath, '{ this is not json', 'utf8');
    const garbage = track(new ArchiveService(platform));
    await garbage.openArchive(vault);
    expect(await garbage.getHistoryHealth()).toEqual({
      historySessionId: id,
      corrupt: false,
      message: null,
    });
  });

  it('resumes the last v2 command session id when no session record exists', async () => {
    const { vault, platform } = makeVault('command-fallback');
    const ops = openVaultOpsFor(vault, platform);
    try {
      insertRawRows(ops, [
        fileRecord({
          opId: 'cmd-op',
          txId: 'cmd-tx',
          historySessionId: 'hist-from-command',
          sequence: 4,
        }),
        commandRecord({
          txId: 'cmd-tx',
          historySessionId: 'hist-from-command',
          sequence: 5,
          opIds: ['cmd-op'],
        }),
      ]);
    } finally {
      ops.close();
    }

    const service = track(new ArchiveService(platform));
    await service.openArchive(vault);

    expect(service.getHistorySessionState()).toEqual({
      historySessionId: 'hist-from-command',
      nextSequence: 6,
    });
    expect(await sessionRecords(service.getMetadataJournal())).toHaveLength(0);

    await service.openArchive(vault, { historyMode: 'reset' });
    const sessions = await sessionRecords(service.getMetadataJournal());
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({ previousSessionId: 'hist-from-command' });
  });

  it('selects the last session record in insertion order even when its timestamp is earlier', async () => {
    const { vault, platform } = makeVault('file-order');
    const ops = openVaultOpsFor(vault, platform);
    try {
      insertRawRows(ops, [
        sessionRecord({
          activationId: 'act-later-timestamp',
          historySessionId: 'hist-later-timestamp',
          timestamp: '2026-12-03T12:00:00.000Z',
        }),
        sessionRecord({
          activationId: 'act-earlier-timestamp',
          historySessionId: 'hist-later-in-file',
          timestamp: '2026-12-03T09:00:00.000Z',
        }),
      ]);
    } finally {
      ops.close();
    }

    const service = track(new ArchiveService(platform));
    await service.openArchive(vault);

    expect((await service.getHistoryHealth()).historySessionId).toBe('hist-later-in-file');
    expect(await sessionRecords(service.getMetadataJournal())).toHaveLength(2);
  });

  it.each([
    ['a malformed row', 'malformed'],
    ['a selfDigest mismatch', 'digest'],
    ['a conflicting duplicate', 'conflict'],
  ])('opens with %s in ops.sqlite and reports the exact refusal', async (_label, kind) => {
    const { vault, platform } = makeVault(`corrupt-${kind}`);
    const ops = openVaultOpsFor(vault, platform);
    try {
      if (kind === 'malformed') {
        insertRawRows(ops, [sessionRecord(), '{"txId":"broken"']);
      } else if (kind === 'digest') {
        insertRawRows(ops, [
          sessionRecord(),
          { ...fileRecord(), selfDigest: '0'.repeat(64) },
        ]);
      } else {
        insertRawRows(ops, [
          sessionRecord(),
          sessionRecord({ timestamp: '2026-12-03T11:00:00.000Z' }),
        ]);
      }
    } finally {
      ops.close();
    }

    const service = track(new ArchiveService(platform));
    await expect(service.openArchive(vault)).resolves.toBeDefined();
    expect(service.listStacks({})).toEqual([]);
    await expect(service.getHistoryHealth()).resolves.toEqual({
      historySessionId: 'hist-1',
      corrupt: true,
      message: HISTORY_CORRUPT_SAVE_MESSAGE,
    });
    await expect(
      service.getMetadataJournal().appendSessionRecord(
        sessionRecord({ activationId: `extra-${kind}`, historySessionId: 'hist-extra' }),
      ),
    ).rejects.toMatchObject({ kind: 'HISTORY_CORRUPT' });
  });

  it('derives the next sequence from the active session, ignoring other sessions', async () => {
    const { vault, platform } = makeVault('sequence');
    const first = track(new ArchiveService(platform));
    await first.openArchive(vault);
    const id = (await first.getHistoryHealth()).historySessionId!;
    const journal = first.getMetadataJournal();

    await journal.appendFileRecord(
      fileRecord({
        opId: 'seq-op',
        txId: 'seq-tx',
        historySessionId: id,
        sequence: 4,
      }),
    );
    await journal.appendCommandRecord(
      commandRecord({
        txId: 'seq-tx',
        historySessionId: id,
        sequence: 5,
        opIds: ['seq-op'],
      }),
    );
    await journal.appendFileRecord(
      fileRecord({
        opId: 'other-op',
        txId: 'other-tx',
        historySessionId: 'hist-other',
        sequence: 99,
      }),
    );
    await close(first);

    const second = track(new ArchiveService(platform));
    await second.openArchive(vault);
    expect(second.getHistorySessionState()).toEqual({
      historySessionId: id,
      nextSequence: 6,
    });
  });

  it('stops reporting HISTORY_CORRUPT once the corrupt row in ops.sqlite is removed', async () => {
    const { vault, platform } = makeVault('repaired-corrupt');
    const media = path.join(vault, '26_repaired_master.jpg');
    fs.writeFileSync(media, await makeJpegBuffer(160, 120, { r: 5, g: 15, b: 25 }));

    const service = new EngineExposingArchiveService(platform);
    services.push(service);
    await service.openArchive(vault);

    const ops = openVaultOpsFor(vault, platform);
    let corruptSeq: number;
    try {
      const info = ops.db
        .prepare(
          `INSERT INTO journal_entries (
             schema_version, record_type, record_key, history_session_id,
             tx_id, document_id, timestamp, payload_json, self_digest
           ) VALUES (2, 'file', 'bad-key', NULL, NULL, NULL, ?, '{bad', NULL)`,
        )
        .run(NOW);
      corruptSeq = Number(info.lastInsertRowid);
    } finally {
      ops.close();
    }

    const engine = service.exposedTxEngine()!;
    await expect(
      engine.execute(
        'metadata_save',
        [{ opType: 'metadata_write', sourcePath: media, targetPath: media, metadata: makeMeta() }],
        {
          historyContext: {
            historySessionId: service.getHistorySessionState().historySessionId!,
            kind: 'save',
            targetTxId: null,
            label: 'Refused corrupt save',
            sequence: 1,
          },
        },
      ),
    ).rejects.toBeInstanceOf(HistoryCorruptError);
    expect(engine.getHistoryJournalStatus().corrupt).toBe(true);
    expect((await service.getHistoryHealth()).corrupt).toBe(true);

    const opsClean = openVaultOpsFor(vault, platform);
    try {
      opsClean.db.prepare('DELETE FROM journal_entries WHERE seq = ?').run(corruptSeq);
    } finally {
      opsClean.close();
    }
    expect(await service.getHistoryHealth()).toEqual({
      historySessionId: service.getHistorySessionState().historySessionId,
      corrupt: false,
      message: null,
    });
    expect(engine.getHistoryJournalStatus().corrupt).toBe(true);
  });

  it('a completed command and its cursor survive closing, deleting and rebuilding index.sqlite', async () => {
    const { vault, platform } = makeVault('index-rebuild');
    const media = path.join(vault, '26_rebuild_master.jpg');
    fs.writeFileSync(media, await makeJpegBuffer(160, 120, { r: 20, g: 40, b: 60 }));

    const first = track(new ArchiveService(platform));
    await first.openArchive(vault);
    const id = (await first.getHistoryHealth()).historySessionId!;
    await close(first);

    const vaultId = readOrCreateVaultId(vault);
    const cachePaths = resolveArchiveCachePaths(platform.getCacheBaseDir(), vault, {
      dataBaseDir: platform.getDataBaseDir(),
      vaultId,
    });
    const ops = new OpsDb(cachePaths.opsDbPath);
    const journal = new MetadataJournal(ops);
    const exiftool = new PersistentExifToolEngine({ maxWorkers: 1 });
    try {
      const engine = new WalTransactionEngine({
        ops,
        platform,
        exiftool,
        stagingRootDir: cachePaths.stagingRootDir,
        backupRootDir: cachePaths.backupRootDir,
        journal,
      });
      const result = await engine.execute(
        'metadata_save',
        [
          {
            opType: 'metadata_write',
            sourcePath: media,
            targetPath: media,
            metadata: makeMeta(),
            keywordPatch: { add: ['rebuild'] },
          },
        ],
        {
          historyContext: {
            historySessionId: id,
            kind: 'save',
            targetTxId: null,
            label: 'Rebuild save',
            sequence: 1,
          },
        },
      );
      expect(result.opsCompleted).toBe(1);
    } finally {
      ops.close();
      await exiftool.close();
    }

    const reopened = track(new ArchiveService(platform));
    await reopened.openArchive(vault);
    expect(reopened.getHistorySessionState()).toEqual({ historySessionId: id, nextSequence: 3 });
    await close(reopened);

    // Delete disposable cache and index.sqlite*; keep local ops.sqlite.
    fs.rmSync(platform.getCacheBaseDir(), { recursive: true, force: true });
    for (const suffix of ['', '-wal', '-shm']) {
      fs.rmSync(`${cachePaths.dbPath}${suffix}`, { force: true });
    }
    expect(fs.existsSync(cachePaths.opsDbPath)).toBe(true);

    const rebuilt = track(new ArchiveService(platform));
    await rebuilt.openArchive(vault);
    expect(rebuilt.getHistorySessionState()).toEqual({ historySessionId: id, nextSequence: 3 });
    expect((await rebuilt.getHistoryHealth()).corrupt).toBe(false);
    expect(fs.existsSync(path.join(vault, '.teka', 'journal'))).toBe(false);
  });

  it('refuses a vault switch while a transaction is pending recovery', async () => {
    const root = createTempDir('teka-history-service-recovery-');
    roots.push(root);
    const vaultA = path.join(root, 'vault-a');
    const vaultB = path.join(root, 'vault-b');
    fs.mkdirSync(vaultA, { recursive: true });
    fs.mkdirSync(vaultB, { recursive: true });
    const media = path.join(vaultA, '26_crash_master.jpg');
    fs.writeFileSync(media, await makeJpegBuffer(160, 120, { r: 10, g: 20, b: 30 }));

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: path.join(root, 'cache'),
      configBaseDirOverride: path.join(root, 'data'),
    });
    const vaultId = readOrCreateVaultId(vaultA);
    const cachePaths = resolveArchiveCachePaths(platform.getCacheBaseDir(), vaultA, {
      dataBaseDir: platform.getDataBaseDir(),
      vaultId,
    });
    const ops = new OpsDb(cachePaths.opsDbPath);
    const journal = new MetadataJournal(ops);
    const exiftool = new PersistentExifToolEngine({ maxWorkers: 1 });
    try {
      const engine = new WalTransactionEngine({
        ops,
        platform,
        exiftool,
        stagingRootDir: cachePaths.stagingRootDir,
        backupRootDir: cachePaths.backupRootDir,
        journal,
      });
      const historyContext: TxHistoryContext = {
        historySessionId: 'hist-crash',
        kind: 'save',
        targetTxId: null,
        label: 'Crash before recovery',
        sequence: 1,
      };
      await expect(
        engine.execute(
          'metadata_save',
          [
            {
              opType: 'metadata_write',
              sourcePath: media,
              targetPath: media,
              metadata: makeMeta(),
            },
          ],
          {
            historyContext,
            simulateHistoryCrashAt: 'after_replace_before_after_stat',
          },
        ),
      ).rejects.toThrow(/SIMULATED_CRASH/);
      expect(engine.listPendingRecoveryTransactions()).toHaveLength(1);
    } finally {
      ops.close();
      await exiftool.close();
    }

    const service = track(new ArchiveService(platform));
    await service.openArchive(vaultA);
    expect(service.listPendingRecoveryTransactions()).toHaveLength(1);

    await expect(service.openArchive(vaultB)).rejects.toThrow(/last save in this vault was interrupted/);
    expect(service.getSummary()?.archiveRootNfc).toBe(vaultA.normalize('NFC'));
    expect(service.listStacks({})).toHaveLength(1);
  });
});
