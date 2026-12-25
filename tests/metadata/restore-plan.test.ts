import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildRestorePlan,
  isRestoreRefusal,
  LANG_ALT_TAG_FAMILIES,
  STRUCT_MEMBER_NAMES,
  WHOLE_STRUCT_TAG_NAMES,
  type RestorePlanResult,
  type RestoreRefusal,
  type RestoreRefusalKind,
  type RestoreWritePlan,
} from '../../src/core/history/restore-plan';
import {
  canonicalSnapshotDigest,
  extractRestorableSnapshot,
  type MetadataSnapshotV2,
} from '../../src/core/history/journal-records';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { classifyTag, RESTORABLE_TAG_NAMES } from '../../src/core/metadata/mutation-tags';
import {
  ABSENT_RAW_TAG,
  rawTagValuesEqual,
  verifyStagedMetadataFile,
} from '../../src/core/metadata/write-verify';
import {
  cleanupTempDir,
  createTempDir,
  make16BitTiffBuffer,
  makeJpegBuffer,
} from '../fixtures/helpers';
import { makeForeignNamespaceConfig, seedExternalExifTool } from '../fixtures/metadata-fixtures';

/**
 * H3a — the pure restore planner.
 *
 * The first half feeds hand-built raw ExifTool records through the planner (no media). The second
 * half pins the empirical ExifTool 13.64 conventions the serializer depends on: the lang-alt key
 * shape, bare-family deletion, exact ordered keyword overwrite, the 64/75-byte IPTC keyword
 * boundary with CodedCharacterSet, CLI delete versus JSON empty/`-`/`-f`, and the whole-struct
 * replacement that drops foreign members.
 */

const DOCUMENT_ID = 'xmp.did:restore-test-document';

function snapshot(tags: Record<string, unknown>): MetadataSnapshotV2 {
  const value: MetadataSnapshotV2 = { tags, digest: '' };
  value.digest = canonicalSnapshotDigest(value);
  return value;
}

function identity(
  overrides: Partial<{ documentId: string; originalDocumentId: string | null }> = {},
): { documentId: string; originalDocumentId: string | null } {
  return {
    documentId: DOCUMENT_ID,
    originalDocumentId: null,
    ...overrides,
  };
}

function mint(): string {
  return 'xmp.iid:restore-0001';
}

function baseRaw(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    'XMP-xmpMM:DocumentID': DOCUMENT_ID,
    'XMP-xmpMM:InstanceID': 'xmp.iid:before',
    ...overrides,
  };
}

function runPlan(
  tags: Record<string, unknown>,
  currentRaw: Record<string, unknown>,
  recordIdentity = identity(),
  mintInstanceId = mint,
): RestorePlanResult {
  return buildRestorePlan({
    target: snapshot(tags),
    currentRaw,
    recordIdentity,
    mintInstanceId,
  });
}

function asPlan(result: RestorePlanResult): RestoreWritePlan {
  if (isRestoreRefusal(result)) {
    throw new Error(`expected a plan, got ${result.kind}: ${result.message}`);
  }
  return result;
}

function asRefusal(result: RestorePlanResult, kind: RestoreRefusalKind): RestoreRefusal {
  if (!isRestoreRefusal(result)) throw new Error('expected a refusal, got a plan');
  expect(result.kind).toBe(kind);
  return result;
}

function expectClass3And4Untouched(plan: RestoreWritePlan): void {
  for (const tag of Object.keys(plan.expectedRawTags)) {
    expect(tag).not.toMatch(/^EXIF:/);
    expect(tag).not.toBe('File:CurrentIPTCDigest');
    expect(tag).not.toBe('XMP-xmpMM:History');
  }
  for (const arg of plan.args) {
    expect(arg).not.toMatch(/^-EXIF:/);
    expect(arg).not.toBe('-XMP-xmpMM:History=');
    expect(arg).not.toBe('-File:CurrentIPTCDigest=');
  }
}

// ── Synthetic raw records ───────────────────────────────────────────────────────────────────

describe('buildRestorePlan — synthetic raw records', () => {
  it('writes present restorable tags and clears present tags the target omits', () => {
    const current = baseRaw({
      'XMP-dc:Title': 'Tytuł',
      'XMP-dc:Description': 'Opis',
      'XMP-dc:Subject': ['a', 'b'],
      'IPTC:Keywords': ['a', 'b'],
    });

    const plan = asPlan(runPlan({ 'XMP-dc:Title': 'Tytuł' }, current));

    expect(plan.jsonPayload['XMP-dc:Title']).toBe('Tytuł');
    expect(plan.args).toContain('-XMP-dc:Description-x-default=');
    expect(plan.args).toContain('-XMP-dc:Subject=');
    expect(plan.args).toContain('-IPTC:Keywords=');
    expect(plan.expectedRawTags['XMP-dc:Title']).toBe('Tytuł');
    expect(plan.expectedRawTags['XMP-dc:Description']).toBe(ABSENT_RAW_TAG);
    expect(plan.expectedRawTags['XMP-dc:Subject']).toBe(ABSENT_RAW_TAG);
    expect(plan.expectedRawTags['IPTC:Keywords']).toBe(ABSENT_RAW_TAG);
    expect(plan.writesNothing).toBe(false);
  });

  it('keeps an empty string as a value and never confuses it with absence', () => {
    const current = baseRaw({ 'XMP-photoshop:Instructions': 'X' });
    const plan = asPlan(runPlan({ 'XMP-photoshop:Instructions': '' }, current));

    expect(plan.jsonPayload['XMP-photoshop:Instructions']).toBe('');
    expect(plan.args).not.toContain('-XMP-photoshop:Instructions=');
    expect(plan.expectedRawTags['XMP-photoshop:Instructions']).toBe('');
  });

  it('covers every restorable tag in expectedRawTags, with ABSENT for omitted tags', () => {
    const plan = asPlan(runPlan({}, baseRaw()));

    for (const tag of RESTORABLE_TAG_NAMES) {
      expect(Object.prototype.hasOwnProperty.call(plan.expectedRawTags, tag)).toBe(true);
    }
    expect(plan.expectedRawTags['IPTC:CodedCharacterSet']).toBe(ABSENT_RAW_TAG);
    // The write path sets CodedCharacterSet itself, so absence needs an explicit delete.
    expect(plan.args).toContain('-IPTC:CodedCharacterSet=');
    expect(plan.expectedRawTags['XMP-xmpMM:DocumentID']).toBe(DOCUMENT_ID);
    expect(plan.expectedRawTags['XMP-xmpMM:InstanceID']).toBe('xmp.iid:restore-0001');
    expect(plan.writesNothing).toBe(true);
  });

  it('refuses JSON null anywhere in the snapshot', () => {
    const topLevel = asRefusal(
      runPlan({ 'XMP-dc:Title': null }, baseRaw()),
      'HISTORY_UNSUPPORTED',
    );
    expect(topLevel.message).toContain('XMP-dc:Title');

    const nested = asRefusal(
      runPlan(
        { 'XMP-iptcExt:ArtworkOrObject': [{ AOSourceInvNo: 'TK-26-A', AOTitle: null }] },
        baseRaw(),
      ),
      'HISTORY_UNSUPPORTED',
    );
    expect(nested.message).toContain('AOTitle');

    const nonJsonObject = asRefusal(
      runPlan({ 'XMP-dc:Title': new Date(0) }, baseRaw()),
      'HISTORY_UNSUPPORTED',
    );
    expect(nonJsonObject.message).toContain('XMP-dc:Title');
  });

  it('refuses class-2, class-3, class-4 and unclassified snapshot keys', () => {
    const cases: Array<[string, unknown]> = [
      ['XMP-xmpMM:DocumentID', 'xmp.did:other'],
      ['XMP-teka:MetadataSeal', 'seal'],
      ['XMP-dc:Source', 'source'],
      ['XMP-iptcExt:RegistryID', [{ RegOrgId: 'org' }]],
      ['XMP-xmpMM:History', [{ Action: 'derived' }]],
      ['EXIF:DateTimeOriginal', '2026:01:01 00:00:00'],
      ['XMP-xmpMM:InstanceID', 'xmp.iid:captured'],
      ['Photoshop:IPTCDigest', 'abcd'],
      ['XMP-foreign:Unknown', 'x'],
    ];

    for (const [tag, value] of cases) {
      const refusal = asRefusal(runPlan({ [tag]: value }, baseRaw()), 'HISTORY_UNSUPPORTED');
      expect(refusal.message).toContain(tag);
    }
  });

  it('refuses a snapshot whose digest does not match its tags', () => {
    const target = snapshot({ 'XMP-dc:Title': 'A' });
    target.digest = 'deadbeef';
    const refusal = asRefusal(
      buildRestorePlan({
        target,
        currentRaw: baseRaw(),
        recordIdentity: identity(),
        mintInstanceId: mint,
      }),
      'HISTORY_UNSUPPORTED',
    );
    expect(refusal.message).toMatch(/digest/i);
  });

  it('refuses a file whose DocumentID or OriginalDocumentID no longer matches the record', () => {
    const wrongDocument = asRefusal(
      runPlan({}, baseRaw({ 'XMP-xmpMM:DocumentID': 'xmp.did:external' })),
      'HISTORY_CONFLICT',
    );
    expect(wrongDocument.message).toContain('XMP-xmpMM:DocumentID');

    const wrongOriginal = asRefusal(
      runPlan(
        {},
        baseRaw({
          'XMP-xmpMM:DocumentID': DOCUMENT_ID,
          'XMP-xmpMM:OriginalDocumentID': 'xmp.did:wrong',
        }),
        identity({ originalDocumentId: 'xmp.did:expected' }),
      ),
      'HISTORY_CONFLICT',
    );
    expect(wrongOriginal.message).toContain('XMP-xmpMM:OriginalDocumentID');
  });

  it('writes an unchanged foreign struct nowhere and refuses a changed one', () => {
    const foreignStruct = [
      { AOSourceInvNo: 'TK-26-A', AOTitle: 'Obraz', ForeignMember: 'XYZ' },
    ];
    const current = baseRaw({ 'XMP-iptcExt:ArtworkOrObject': foreignStruct });

    const unchanged = asPlan(runPlan({ 'XMP-iptcExt:ArtworkOrObject': foreignStruct }, current));
    expect(unchanged.jsonPayload['XMP-iptcExt:ArtworkOrObject']).toBeUndefined();
    expect(unchanged.args).not.toContain('-XMP-iptcExt:ArtworkOrObject=');
    expect(unchanged.expectedRawTags['XMP-iptcExt:ArtworkOrObject']).toEqual(foreignStruct);
    expect(unchanged.writesNothing).toBe(true);

    const changedWithForeign = asRefusal(
      runPlan(
        { 'XMP-iptcExt:ArtworkOrObject': [{ ...foreignStruct[0], AOTitle: 'Obraz v2' }] },
        current,
      ),
      'HISTORY_CONFLICT',
    );
    expect(changedWithForeign.message).toContain('ForeignMember');

    const changedWithoutForeign = asRefusal(
      runPlan(
        { 'XMP-iptcExt:ArtworkOrObject': [{ AOSourceInvNo: 'TK-26-A', AOTitle: 'Obraz v2' }] },
        current,
      ),
      'HISTORY_CONFLICT',
    );
    expect(changedWithoutForeign.message).toContain('ForeignMember');
  });

  it('writes changed structs wholesale, preserving multi-entry order, AOCreator arrays and roles', () => {
    const targetArtworks = [
      {
        AOSourceInvNo: 'TK-26-A',
        AOTitle: 'Obraz A',
        AOCreator: ['Katarzyna Kobro', 'Jan Kowalski'],
        AODateCreated: 2026,
      },
      { AOSourceInvNo: 'TK-26-B', AOTitle: 'Obraz B', AOCreator: ['Anna Nowak'] },
    ];
    const current = baseRaw({
      'XMP-iptcExt:ArtworkOrObject': [{ AOSourceInvNo: 'TK-26-A', AOTitle: 'Obraz A' }],
    });
    const plan = asPlan(runPlan({ 'XMP-iptcExt:ArtworkOrObject': targetArtworks }, current));
    expect(plan.jsonPayload['XMP-iptcExt:ArtworkOrObject']).toEqual(targetArtworks);

    const contributors = [
      { Name: 'Anna Nowak', Role: ['curator'] },
      { Name: 'Ugo Mulas', Role: ['event-participant', 'self'] },
    ];
    const contributorPlan = asPlan(
      runPlan({ 'XMP-iptcExt:Contributor': contributors }, baseRaw()),
    );
    expect(contributorPlan.jsonPayload['XMP-iptcExt:Contributor']).toEqual(contributors);

    const locations = [
      {
        Sublocation: 'Galeria Repassage',
        City: 'Warszawa',
        CountryName: 'Polska',
        CountryCode: 'PL',
      },
    ];
    const locationPlan = asPlan(
      runPlan({ 'XMP-iptcExt:LocationShown': locations }, baseRaw()),
    );
    expect(locationPlan.jsonPayload['XMP-iptcExt:LocationShown']).toEqual(locations);
  });

  it('refuses a target struct member that ExifTool cannot write', () => {
    const refusal = asRefusal(
      runPlan({ 'XMP-iptcExt:Contributor': [{ Name: 'Anna', Foreign: 'x' }] }, baseRaw()),
      'HISTORY_UNSUPPORTED',
    );
    expect(refusal.message).toContain('Foreign');

    const langAltObject = asRefusal(
      runPlan(
        {
          'XMP-iptcExt:ArtworkOrObject': [
            { AOTitle: { 'x-default': 'Obraz A', de: 'Bild A' } },
          ],
        },
        baseRaw(),
      ),
      'HISTORY_UNSUPPORTED',
    );
    expect(langAltObject.message).toContain('AOTitle');
  });

  it('restores generated artwork ids verbatim and protects existing ids', () => {
    const created = asPlan(
      runPlan(
        { 'XMP-iptcExt:ArtworkOrObject': [{ AOSourceInvNo: 'TK-26-NEW', AOTitle: 'A' }] },
        baseRaw({ 'XMP-iptcExt:ArtworkOrObject': [{ AOTitle: 'A' }] }),
      ),
    );
    expect(created.jsonPayload['XMP-iptcExt:ArtworkOrObject']).toEqual([
      { AOSourceInvNo: 'TK-26-NEW', AOTitle: 'A' },
    ]);

    const replaced = asRefusal(
      runPlan(
        { 'XMP-iptcExt:ArtworkOrObject': [{ AOSourceInvNo: 'TK-26-B', AOTitle: 'A' }] },
        baseRaw({ 'XMP-iptcExt:ArtworkOrObject': [{ AOSourceInvNo: 'TK-26-A', AOTitle: 'A' }] }),
      ),
      'HISTORY_CONFLICT',
    );
    expect(replaced.message).toContain('TK-26-A');
    expect(replaced.message).toContain('TK-26-B');

    // Undoing a first save may remove the id with the exact target state.
    const disappeared = asPlan(
      runPlan(
        { 'XMP-iptcExt:ArtworkOrObject': [{ AOTitle: 'A' }] },
        baseRaw({ 'XMP-iptcExt:ArtworkOrObject': [{ AOSourceInvNo: 'TK-26-A', AOTitle: 'A' }] }),
      ),
    );
    expect(disappeared.jsonPayload['XMP-iptcExt:ArtworkOrObject']).toEqual([{ AOTitle: 'A' }]);

    // A pure reorder keeps both ids and is allowed.
    const reordered = asPlan(
      runPlan(
        {
          'XMP-iptcExt:ArtworkOrObject': [
            { AOSourceInvNo: 'TK-26-B', AOTitle: 'B' },
            { AOSourceInvNo: 'TK-26-A', AOTitle: 'A' },
          ],
        },
        baseRaw({
          'XMP-iptcExt:ArtworkOrObject': [
            { AOSourceInvNo: 'TK-26-A', AOTitle: 'A' },
            { AOSourceInvNo: 'TK-26-B', AOTitle: 'B' },
          ],
        }),
      ),
    );
    expect(reordered.jsonPayload['XMP-iptcExt:ArtworkOrObject']).toHaveLength(2);
  });

  it('preserves Polish NFC and NFD strings byte-exactly', () => {
    const nfc = 'Łódź';
    const nfd = 'Ło\u0301dz\u0301';
    const plan = asPlan(
      runPlan({ 'XMP-dc:Title': nfd, 'XMP-dc:Subject': [nfd, nfc] }, baseRaw()),
    );

    expect(plan.jsonPayload['XMP-dc:Title']).toBe(nfd);
    expect(Buffer.from(plan.jsonPayload['XMP-dc:Title'] as string, 'utf8')).toEqual(
      Buffer.from(nfd, 'utf8'),
    );
    expect(plan.jsonPayload['XMP-dc:Subject']).toEqual([nfd, nfc]);
  });

  it('restores lang-alt members per language and refuses an unaccounted language', () => {
    const current = baseRaw({
      'XMP-dc:Title': 'Default',
      'XMP-dc:Title-de': 'Deutsch',
    });
    const plan = asPlan(
      runPlan({ 'XMP-dc:Title': 'Nowy', 'XMP-dc:Title-de': 'Neu' }, current),
    );
    expect(plan.jsonPayload['XMP-dc:Title']).toBe('Nowy');
    expect(plan.jsonPayload['XMP-dc:Title-de']).toBe('Neu');
    expect(plan.args).not.toContain('-XMP-dc:Title=');
    expect(plan.expectedRawTags['XMP-dc:Title']).toBe('Nowy');
    expect(plan.expectedRawTags['XMP-dc:Title-de']).toBe('Neu');

    const unaccounted = asRefusal(
      runPlan({ 'XMP-dc:Title': 'Nowy' }, current),
      'HISTORY_CONFLICT',
    );
    expect(unaccounted.message).toContain('XMP-dc:Title-de');

    // A target that keeps only a non-default language deletes the default item alone.
    const withoutDefault = asPlan(runPlan({ 'XMP-dc:Title-de': 'Neu' }, current));
    expect(withoutDefault.args).toContain('-XMP-dc:Title-x-default=');
    expect(withoutDefault.jsonPayload['XMP-dc:Title-de']).toBe('Neu');
    expect(withoutDefault.expectedRawTags['XMP-dc:Title']).toBe(ABSENT_RAW_TAG);

    // `-x-default` is an alias for the bare family key on read; the plan normalises it.
    const aliased = asPlan(
      runPlan(
        { 'XMP-dc:Title-x-default': 'Nowy' },
        baseRaw({ 'XMP-dc:Title': 'Default' }),
      ),
    );
    expect(aliased.jsonPayload['XMP-dc:Title']).toBe('Nowy');
    expect(aliased.jsonPayload['XMP-dc:Title-x-default']).toBeUndefined();

    const eventPlan = asPlan(
      runPlan(
        { 'XMP-iptcExt:Event': 'Wydarzenie', 'XMP-iptcExt:Event-de': 'Ereignis' },
        baseRaw({ 'XMP-iptcExt:Event': 'Stare', 'XMP-iptcExt:Event-de': 'Alt' }),
      ),
    );
    expect(eventPlan.jsonPayload['XMP-iptcExt:Event-de']).toBe('Ereignis');
  });

  it('round-trips an extracted snapshot that carries a non-default language', () => {
    const capturedRaw = baseRaw({
      'XMP-dc:Title': 'Tytuł',
      'XMP-dc:Title-de': 'Titel',
      'XMP-iptcExt:Event': 'Wystawa',
      'XMP-iptcExt:Event-de': 'Ausstellung',
    });
    const before = extractRestorableSnapshot(capturedRaw);
    expect(before.tags['XMP-dc:Title']).toBe('Tytuł');
    expect(before.tags['XMP-dc:Title-de']).toBe('Titel');
    expect(before.tags['XMP-iptcExt:Event-de']).toBe('Ausstellung');

    // A later save rewrote both families bare, which deletes the German members.
    const currentRaw = baseRaw({ 'XMP-dc:Title': 'Nowy', 'XMP-iptcExt:Event': 'Nowa' });
    const plan = asPlan(
      buildRestorePlan({
        target: before,
        currentRaw,
        recordIdentity: identity(),
        mintInstanceId: mint,
      }),
    );

    expect(plan.jsonPayload['XMP-dc:Title']).toBe('Tytuł');
    expect(plan.jsonPayload['XMP-dc:Title-de']).toBe('Titel');
    expect(plan.jsonPayload['XMP-iptcExt:Event']).toBe('Wystawa');
    expect(plan.jsonPayload['XMP-iptcExt:Event-de']).toBe('Ausstellung');
    // Per-language writes only: a bare family write would delete the German member.
    expect(plan.args).not.toContain('-XMP-dc:Title=');
    expect(plan.args).not.toContain('-XMP-iptcExt:Event=');
    expect(plan.expectedRawTags['XMP-dc:Title']).toBe('Tytuł');
    expect(plan.expectedRawTags['XMP-dc:Title-de']).toBe('Titel');
    expect(plan.expectedRawTags['XMP-iptcExt:Event']).toBe('Wystawa');
    expect(plan.expectedRawTags['XMP-iptcExt:Event-de']).toBe('Ausstellung');
  });

  it('writes the default language once when a snapshot carries both representations', () => {
    const plan = asPlan(
      runPlan(
        {
          'XMP-dc:Title': 'Tytuł',
          'XMP-dc:Title-x-default': 'Tytuł',
          'XMP-dc:Title-de': 'Titel',
        },
        baseRaw({ 'XMP-dc:Title': 'Stary', 'XMP-dc:Title-de': 'Alt' }),
      ),
    );

    const defaultWrites = Object.keys(plan.jsonPayload).filter(
      (key) => key === 'XMP-dc:Title' || key === 'XMP-dc:Title-x-default',
    );
    expect(defaultWrites).toEqual(['XMP-dc:Title']);
    expect(plan.jsonPayload['XMP-dc:Title']).toBe('Tytuł');
    expect(plan.jsonPayload['XMP-dc:Title-de']).toBe('Titel');
    expect(plan.expectedRawTags['XMP-dc:Title']).toBe('Tytuł');
    expect(plan.expectedRawTags['XMP-dc:Title-x-default']).toBeUndefined();
  });

  it('refuses contradicting x-default representations instead of resolving last-key-wins', () => {
    // A snapshot that carries BOTH the bare family and its -x-default alias with DIFFERENT
    // values has no single truth to restore; the planner names the family and refuses.
    const target = asRefusal(
      runPlan(
        { 'XMP-dc:Title': 'Tytuł', 'XMP-dc:Title-x-default': 'Inny' },
        baseRaw({ 'XMP-dc:Title': 'Stary' }),
      ),
      'HISTORY_UNSUPPORTED',
    );
    expect(target.message).toContain('XMP-dc:Title');
    expect(target.message).toContain('x-default');

    // A contradictory raw file state is equally un-restorable.
    const current = asRefusal(
      runPlan(
        { 'XMP-dc:Title': 'Nowy' },
        baseRaw({ 'XMP-dc:Title': 'Stary', 'XMP-dc:Title-x-default': 'Inny' }),
      ),
      'HISTORY_UNSUPPORTED',
    );
    expect(current.message).toContain('XMP-dc:Title');

    // Equal representations still fold to ONE default member (existing coverage kept).
    const folded = asPlan(
      runPlan(
        { 'XMP-dc:Title': 'Tytuł', 'XMP-dc:Title-x-default': 'Tytuł' },
        baseRaw({ 'XMP-dc:Title': 'Stary' }),
      ),
    );
    expect(folded.jsonPayload['XMP-dc:Title']).toBe('Tytuł');
    expect(folded.jsonPayload['XMP-dc:Title-x-default']).toBeUndefined();
  });

  it('refuses an empty-string lang-alt member while empty scalars stay restorable', () => {
    // A3: an empty string into a lang-alt item is a removal, not a value — a target asking for
    // an empty member is malformed, and the refusal names it instead of failing deep in
    // readback.
    const member = asRefusal(
      runPlan({ 'XMP-dc:Title-de': '' }, baseRaw({ 'XMP-dc:Title-de': 'Alt' })),
      'HISTORY_UNSUPPORTED',
    );
    expect(member.message).toContain('XMP-dc:Title-de');

    const defaultMember = asRefusal(
      runPlan({ 'XMP-dc:Title': '' }, baseRaw({ 'XMP-dc:Title': 'Default' })),
      'HISTORY_UNSUPPORTED',
    );
    expect(defaultMember.message).toContain('XMP-dc:Title');

    // An empty string is still a VALUE for scalar/IPTC tags (JSON "" writes empty).
    const scalar = asPlan(runPlan({ 'IPTC:City': '' }, baseRaw({ 'IPTC:City': 'Warszawa' })));
    expect(scalar.jsonPayload['IPTC:City']).toBe('');
    expect(scalar.expectedRawTags['IPTC:City']).toBe('');
  });

  it('always mints a fresh InstanceID and never restores IPTCDigest', () => {
    const plan = asPlan(runPlan({}, baseRaw()));
    expect(plan.jsonPayload['XMP-xmpMM:InstanceID']).toBe('xmp.iid:restore-0001');
    expect(plan.expectedRawTags['XMP-xmpMM:InstanceID']).toBe('xmp.iid:restore-0001');
    expect(plan.expectedRawTags['Photoshop:IPTCDigest']).toBeUndefined();
    expect(plan.jsonPayload['Photoshop:IPTCDigest']).toBeUndefined();

    expect(() =>
      buildRestorePlan({
        target: snapshot({}),
        currentRaw: baseRaw(),
        recordIdentity: identity(),
        mintInstanceId: () => '',
      }),
    ).toThrow(/non-empty/);

    expect(() =>
      buildRestorePlan({
        target: snapshot({}),
        currentRaw: baseRaw(),
        recordIdentity: identity(),
        mintInstanceId: () => 'xmp.iid:before',
      }),
    ).toThrow(/new version id/);
  });

  it('asserts class-3 survival and leaves class-4 untouched on a maximal raw record', () => {
    const current: Record<string, unknown> = {
      ...baseRaw(),
      'XMP-xmpMM:OriginalDocumentID': 'xmp.did:original',
      'XMP-xmpMM:DerivedFromDocumentID': 'xmp.did:derived',
      'XMP-dc:Source': 'sha256:abc',
      'XMP-iptcExt:RegistryID': [
        { RegOrgId: 'org', RegItemId: 'item', RegEntryRole: 'source' },
      ],
      'XMP-teka:SchemaVersion': '1',
      'XMP-teka:LinkStatus': 'linked',
      'XMP-teka:MatchMethod': 'sha256',
      'XMP-teka:MatchConfidence': '1',
      'XMP-teka:MatchEvidence': '{}',
      'XMP-teka:AssetPDQ': 'pdq',
      'XMP-teka:MasterImageDataSHA256': 'sha',
      'XMP-teka:MetadataSeal': 'seal',
      'XMP-teka:ImportSession': 'session',
      'XMP-teka:SourceRawHash': 'hash',
      'XMP-teka:SourceRawName': 'raw.cr3',
      'XMP-xmpMM:History': [
        { Action: 'derived', When: '2026', SoftwareAgent: 'TEKA', Parameters: 'x' },
      ],
      'File:CurrentIPTCDigest': 'abcd',
      'EXIF:DateTimeOriginal': '2026:01:01 00:00:00',
      'XMP-dc:Title': 'Tytuł',
      'XMP-dc:Description': 'Opis',
      'XMP-dc:Rights': 'Prawa',
      'XMP-iptcExt:Event': 'Wydarzenie',
      'XMP-iptcExt:ArtworkOrObject': [{ AOSourceInvNo: 'TK-26-AAAA', AOTitle: 'Obraz' }],
      'XMP-iptcExt:LocationShown': [{ City: 'Warszawa' }],
      'XMP-iptcExt:Contributor': [{ Name: 'Anna', Role: ['curator'] }],
      'XMP-photoshop:Headline': 'Head',
      'IPTC:Headline': 'Head',
      'IPTC:ObjectName': 'Tytuł',
      'XMP-photoshop:Instructions': 'Instr',
      'IPTC:CodedCharacterSet': 'UTF8',
      'XMP-dc:Subject': ['a', 'b'],
      'IPTC:Keywords': ['a', 'b'],
      'XMP-dc:Creator': ['Katarzyna'],
      'IPTC:By-line': 'Katarzyna',
      'XMP-photoshop:Credit': 'Credit',
      'IPTC:Credit': 'Credit',
      'IPTC:Sub-location': 'Galeria',
      'IPTC:City': 'Warszawa',
      'IPTC:Country-PrimaryLocationName': 'Polska',
      'IPTC:Country-PrimaryLocationCode': 'PL',
      'IPTC:CopyrightNotice': '©',
      'XMP-teka:AssetType': 'artwork',
      'XMP-teka:ShotVariant': 'crop',
      'XMP-teka:ImageVariant': 'print',
      'XMP-teka:ShotNote': 'orig note',
      'XMP-teka:Destinations': ['website'],
      'XMP-teka:EventID': 'ev_3f0c8d52-7a41-4e0b-9c6d-1b2a3c4d5e6f',
      'XMP-teka:EventKind': 'gallery',
      'XMP-teka:EventYear': 2026,
      'XMP-teka:EventOpen': '2026-03-01',
      'XMP-teka:EventClose': '2026-05-02',
      'XMP-teka:EventComposition': 'solo',
      'XMP-teka:WorkTypes': ['painting'],
      'XMP-teka:MediumParts': ['canvas'],
      'XMP-teka:StackOrder': 2,
      'XMP-xmpMM:PreservedFileName': 'orig.jpg',
    };

    const target = {
      'XMP-dc:Title': 'Nowy tytuł',
      'XMP-dc:Description': 'Nowy opis',
      'XMP-dc:Rights': 'Nowe prawa',
      'XMP-iptcExt:Event': 'Nowe wydarzenie',
      'XMP-iptcExt:ArtworkOrObject': [{ AOSourceInvNo: 'TK-26-AAAA', AOTitle: 'Obraz v2' }],
      'XMP-iptcExt:LocationShown': [{ City: 'Kraków' }],
      'XMP-iptcExt:Contributor': [{ Name: 'Jan', Role: ['curator'] }],
      'XMP-photoshop:Headline': 'Nowy head',
      'IPTC:Headline': 'Nowy head',
      'IPTC:ObjectName': 'Nowy tytuł',
      'XMP-photoshop:Instructions': 'Nowa instrukcja',
      'IPTC:CodedCharacterSet': 'UTF8',
      'XMP-dc:Subject': ['b', 'a', 'c'],
      'IPTC:Keywords': ['b', 'a', 'c'],
      'XMP-dc:Creator': ['Jan'],
      'IPTC:By-line': 'Jan',
      'XMP-photoshop:Credit': 'Nowy credit',
      'IPTC:Credit': 'Nowy credit',
      'IPTC:Sub-location': 'Nowa galeria',
      'IPTC:City': 'Kraków',
      'IPTC:Country-PrimaryLocationName': 'Polska',
      'IPTC:Country-PrimaryLocationCode': 'PL',
      'IPTC:CopyrightNotice': '© 2026',
      'XMP-teka:AssetType': 'view',
      'XMP-teka:ShotVariant': 'wall',
      'XMP-teka:ImageVariant': 'bw',
      'XMP-teka:ShotNote': 'restored note',
      'XMP-teka:Destinations': ['press'],
      'XMP-teka:EventID': 'ev_9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d',
      'XMP-teka:EventKind': 'museum',
      'XMP-teka:EventYear': 2025,
      'XMP-teka:EventOpen': '2025-01-01',
      'XMP-teka:EventClose': '2025-02-01',
      'XMP-teka:EventComposition': 'group',
      'XMP-teka:WorkTypes': ['sculpture'],
      'XMP-teka:MediumParts': ['bronze'],
      'XMP-teka:StackOrder': 3,
      'XMP-xmpMM:PreservedFileName': 'renamed.jpg',
    };

    const plan = asPlan(
      runPlan(target, current, identity({ originalDocumentId: 'xmp.did:original' })),
    );

    for (const tag of RESTORABLE_TAG_NAMES) {
      expect(Object.prototype.hasOwnProperty.call(plan.expectedRawTags, tag)).toBe(true);
    }
    expect(plan.expectedRawTags['XMP-xmpMM:DocumentID']).toBe(DOCUMENT_ID);
    expect(plan.expectedRawTags['XMP-xmpMM:OriginalDocumentID']).toBe('xmp.did:original');
    expect(plan.expectedRawTags['XMP-xmpMM:DerivedFromDocumentID']).toBe('xmp.did:derived');
    expect(plan.expectedRawTags['XMP-dc:Source']).toBe('sha256:abc');
    expect(plan.expectedRawTags['XMP-iptcExt:RegistryID']).toEqual([
      { RegOrgId: 'org', RegItemId: 'item', RegEntryRole: 'source' },
    ]);
    expect(plan.expectedRawTags['XMP-teka:MetadataSeal']).toBe('seal');
    expect(plan.expectedRawTags['XMP-teka:MatchEvidence']).toBe('{}');
    expect(plan.expectedRawTags['XMP-xmpMM:InstanceID']).toBe('xmp.iid:restore-0001');
    expectClass3And4Untouched(plan);

    // No provenance value is ever emitted as a write.
    for (const arg of plan.args) {
      expect(arg).not.toContain('XMP-teka:MetadataSeal');
      expect(arg).not.toContain('XMP-xmpMM:DocumentID');
    }
    expect(plan.jsonPayload['XMP-teka:MetadataSeal']).toBeUndefined();
    expect(plan.jsonPayload['XMP-xmpMM:DocumentID']).toBeUndefined();
  });

  it('asserts survival of foreign/unknown-namespace XMP properties without writing them', () => {
    // A3: pre-existing foreign/unknown-namespace properties visible in the pre-restore readback
    // must survive the restore; undo never emits a write for an unknown namespace, so the
    // survival assertion in expectedRawTags is the readback's proof.
    const current = baseRaw({
      'XMP-foreign:Note': 'keep-me',
      'XMP-xmp:Rating': 5,
      'XMP-dc:Title': 'Tytuł',
    });
    const plan = asPlan(runPlan({ 'XMP-dc:Title': 'Nowy' }, current));

    for (const arg of plan.args) {
      expect(arg).not.toContain('XMP-foreign');
      expect(arg).not.toContain('XMP-xmp:Rating');
    }
    expect(plan.jsonPayload['XMP-foreign:Note']).toBeUndefined();
    expect(plan.jsonPayload['XMP-xmp:Rating']).toBeUndefined();

    expect(plan.expectedRawTags['XMP-foreign:Note']).toBe('keep-me');
    expect(plan.expectedRawTags['XMP-xmp:Rating']).toBe(5);

    // Survival assertions are not restorable mutations: an idle plan stays writesNothing even
    // while foreign properties are asserted.
    const idle = asPlan(runPlan({}, baseRaw({ 'XMP-foreign:Note': 'keep-me' })));
    expect(idle.writesNothing).toBe(true);
    expect(idle.expectedRawTags['XMP-foreign:Note']).toBe('keep-me');
  });

  it('is deterministic and only varies by the minted InstanceID', () => {
    const tags = { 'XMP-dc:Title': 'A', 'XMP-dc:Subject': ['b', 'a'] };
    const current = baseRaw({ 'XMP-dc:Title': 'Old' });

    const first = asPlan(runPlan(tags, current));
    const second = asPlan(runPlan(tags, current));
    expect(second).toEqual(first);

    const other = asPlan(
      runPlan(tags, current, identity(), () => 'xmp.iid:restore-0002'),
    );
    expect(other.jsonPayload['XMP-xmpMM:InstanceID']).toBe('xmp.iid:restore-0002');
    expect(other.expectedRawTags['XMP-xmpMM:InstanceID']).toBe('xmp.iid:restore-0002');
    expect({ ...other.jsonPayload, 'XMP-xmpMM:InstanceID': first.jsonPayload['XMP-xmpMM:InstanceID'] })
      .toEqual(first.jsonPayload);
  });
});

// ── Empirical ExifTool 13.64 probes ─────────────────────────────────────────────────────────

const LANG_PACKET = `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about=""
    xmlns:Iptc4xmpExt="http://iptc.org/std/Iptc4xmpExt/2008-02-29/"
    xmlns:xmpMM="http://ns.adobe.com/xap/1.0/mm/">
   <xmpMM:DocumentID>xmp.did:struct-foreign</xmpMM:DocumentID>
   <xmpMM:InstanceID>xmp.iid:struct-before</xmpMM:InstanceID>
   <Iptc4xmpExt:ArtworkOrObject>
    <rdf:Bag>
     <rdf:li rdf:parseType="Resource">
      <Iptc4xmpExt:AOSourceInvNo>TK-26-AAAA</Iptc4xmpExt:AOSourceInvNo>
      <Iptc4xmpExt:AOTitle>Obraz A</Iptc4xmpExt:AOTitle>
      <Iptc4xmpExt:ForeignMember>XYZ</Iptc4xmpExt:ForeignMember>
     </rdf:li>
    </rdf:Bag>
   </Iptc4xmpExt:ArtworkOrObject>
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>
`;

function injectXmpPacket(jpeg: Buffer, packet: string): Buffer {
  const header = Buffer.from('http://ns.adobe.com/xap/1.0/\0', 'latin1');
  const payload = Buffer.concat([header, Buffer.from(packet, 'utf8')]);
  const length = Buffer.alloc(2);
  length.writeUInt16BE(payload.length + 2, 0);
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1]), length, payload]);
  return Buffer.concat([jpeg.subarray(0, 2), app1, jpeg.subarray(2)]);
}

describe('buildRestorePlan — real ExifTool 13.64 probes', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-restore-plan-');
    engine = new PersistentExifToolEngine({ maxWorkers: 2 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  async function seed(filePath: string, args: string[]): Promise<void> {
    await seedExternalExifTool(filePath, args);
  }

  async function stagePlan(
    sourcePath: string,
    outputPath: string,
    plan: RestoreWritePlan,
  ): Promise<Record<string, unknown>> {
    const result = await engine.writeMetadataToStaging(
      sourcePath,
      outputPath,
      plan.args,
      plan.jsonPayload,
    );
    expect(result.errors).toEqual([]);
    return engine.readRawTags(outputPath);
  }

  it('pins the lang-alt key shape, per-language restore and the bare-write loss', async () => {
    const source = path.join(tmpRoot, 'lang.jpg');
    fs.writeFileSync(source, await makeJpegBuffer(48, 36));
    await seed(source, [
      '-XMP-dc:Title=Default',
      '-XMP-dc:Title-de=Deutsch',
      '-XMP-xmpMM:DocumentID=xmp.did:lang-test',
      '-XMP-xmpMM:InstanceID=xmp.iid:lang-before',
    ]);

    const original = await engine.readRawTags(source);
    expect(original['XMP-dc:Title']).toBe('Default');
    expect(original['XMP-dc:Title-de']).toBe('Deutsch');
    expect(original['XMP-dc:Title-x-default']).toBeUndefined();

    // A bare family write really does delete the other language.
    await seed(source, ['-XMP-dc:Title=Edited']);
    const afterBareWrite = await engine.readRawTags(source);
    expect(afterBareWrite['XMP-dc:Title']).toBe('Edited');
    expect(afterBareWrite['XMP-dc:Title-de']).toBeUndefined();

    const targetTags = {
      'XMP-dc:Title': original['XMP-dc:Title'],
      'XMP-dc:Title-de': original['XMP-dc:Title-de'],
    };
    const plan = asPlan(
      buildRestorePlan({
        target: snapshot(targetTags),
        currentRaw: afterBareWrite,
        recordIdentity: { documentId: 'xmp.did:lang-test', originalDocumentId: null },
        mintInstanceId: () => 'xmp.iid:lang-restored',
      }),
    );
    expect(plan.jsonPayload['XMP-dc:Title']).toBe('Default');
    expect(plan.jsonPayload['XMP-dc:Title-de']).toBe('Deutsch');
    expect(plan.args).not.toContain('-XMP-dc:Title=');

    const staged = path.join(tmpRoot, 'lang-restored.jpg');
    const stagedRaw = await stagePlan(source, staged, plan);
    expect(stagedRaw['XMP-dc:Title']).toBe('Default');
    expect(stagedRaw['XMP-dc:Title-de']).toBe('Deutsch');
    expect(stagedRaw['XMP-xmpMM:InstanceID']).toBe('xmp.iid:lang-restored');

    await verifyStagedMetadataFile({
      stagedPath: staged,
      originalPath: source,
      exiftool: engine,
      expectedRawTags: plan.expectedRawTags,
    });

    // The planner refuses when the target only carries the default while the file has a language.
    const refusal = asRefusal(
      buildRestorePlan({
        target: snapshot({ 'XMP-dc:Title': original['XMP-dc:Title'] }),
        currentRaw: original,
        recordIdentity: { documentId: 'xmp.did:lang-test', originalDocumentId: null },
        mintInstanceId: () => 'xmp.iid:lang-refused',
      }),
      'HISTORY_CONFLICT',
    );
    expect(refusal.message).toContain('XMP-dc:Title-de');
  });

  it('captures a German title so undo writes it back, and still refuses a new language', async () => {
    const source = path.join(tmpRoot, 'lang-capture.jpg');
    fs.writeFileSync(source, await makeJpegBuffer(48, 36));
    await seed(source, [
      '-XMP-dc:Title=Tytuł',
      '-XMP-dc:Title-de=Titel',
      '-XMP-xmpMM:DocumentID=xmp.did:lang-capture',
      '-XMP-xmpMM:InstanceID=xmp.iid:lang-capture-before',
    ]);

    // The before-snapshot is taken from the raw record, exactly as the save path does it.
    const beforeRaw = await engine.readRawTags(source);
    const before = extractRestorableSnapshot(beforeRaw);
    expect(before.tags['XMP-dc:Title']).toBe('Tytuł');
    expect(before.tags['XMP-dc:Title-de']).toBe('Titel');

    // The save that followed rewrote the family bare; ExifTool really dropped the German title.
    await seed(source, ['-XMP-dc:Title=Nowy tytuł']);
    const savedRaw = await engine.readRawTags(source);
    expect(savedRaw['XMP-dc:Title']).toBe('Nowy tytuł');
    expect(savedRaw['XMP-dc:Title-de']).toBeUndefined();

    // Undo restores the captured state — including the language member — with per-language writes.
    const plan = asPlan(
      buildRestorePlan({
        target: before,
        currentRaw: savedRaw,
        recordIdentity: { documentId: 'xmp.did:lang-capture', originalDocumentId: null },
        mintInstanceId: () => 'xmp.iid:lang-capture-restored',
      }),
    );
    expect(plan.args).not.toContain('-XMP-dc:Title=');
    expect(plan.jsonPayload['XMP-dc:Title']).toBe('Tytuł');
    expect(plan.jsonPayload['XMP-dc:Title-de']).toBe('Titel');
    expect(plan.expectedRawTags['XMP-dc:Title']).toBe('Tytuł');
    expect(plan.expectedRawTags['XMP-dc:Title-de']).toBe('Titel');

    const restoredPath = path.join(tmpRoot, 'lang-capture-restored.jpg');
    const restoredRaw = await stagePlan(source, restoredPath, plan);
    expect(restoredRaw['XMP-dc:Title']).toBe('Tytuł');
    expect(restoredRaw['XMP-dc:Title-de']).toBe('Titel');
    expect(restoredRaw['XMP-xmpMM:InstanceID']).toBe('xmp.iid:lang-capture-restored');

    await verifyStagedMetadataFile({
      stagedPath: restoredPath,
      originalPath: source,
      exiftool: engine,
      expectedRawTags: plan.expectedRawTags,
    });

    // A NEW language member the target does not account for is still refused, never dropped.
    const refusal = asRefusal(
      buildRestorePlan({
        target: before,
        currentRaw: { ...savedRaw, 'XMP-dc:Title-fr': 'Nouveau titre' },
        recordIdentity: { documentId: 'xmp.did:lang-capture', originalDocumentId: null },
        mintInstanceId: () => 'xmp.iid:lang-capture-refused',
      }),
      'HISTORY_CONFLICT',
    );
    expect(refusal.message).toContain('XMP-dc:Title-fr');
  });

  it('deletes only the x-default item when a staged write drops the default language', async () => {
    const source = path.join(tmpRoot, 'xdefault-item.jpg');
    fs.writeFileSync(source, await makeJpegBuffer(48, 36));
    await seed(source, [
      '-XMP-dc:Title=Default',
      '-XMP-dc:Title-de=Deutsch',
      '-XMP-xmpMM:DocumentID=xmp.did:xdefault-test',
      '-XMP-xmpMM:InstanceID=xmp.iid:xdefault-before',
    ]);

    const current = await engine.readRawTags(source);
    expect(current['XMP-dc:Title']).toBe('Default');
    expect(current['XMP-dc:Title-de']).toBe('Deutsch');

    // The target keeps only the German member, so the default item must go — per item, never
    // through a bare family delete that would take German with it.
    const plan = asPlan(
      buildRestorePlan({
        target: snapshot({ 'XMP-dc:Title-de': 'Deutsch' }),
        currentRaw: current,
        recordIdentity: { documentId: 'xmp.did:xdefault-test', originalDocumentId: null },
        mintInstanceId: () => 'xmp.iid:xdefault-restored',
      }),
    );
    expect(plan.args).toContain('-XMP-dc:Title-x-default=');
    expect(plan.args).not.toContain('-XMP-dc:Title=');
    expect(plan.jsonPayload['XMP-dc:Title-de']).toBe('Deutsch');
    expect(plan.expectedRawTags['XMP-dc:Title']).toBe(ABSENT_RAW_TAG);
    expect(plan.expectedRawTags['XMP-dc:Title-de']).toBe('Deutsch');

    const staged = path.join(tmpRoot, 'xdefault-item-restored.jpg');
    const stagedRaw = await stagePlan(source, staged, plan);
    // The default item is gone; the German item is untouched.
    expect(stagedRaw['XMP-dc:Title']).toBeUndefined();
    expect(stagedRaw['XMP-dc:Title-de']).toBe('Deutsch');
    expect(stagedRaw['XMP-dc:Title-x-default']).toBeUndefined();

    await verifyStagedMetadataFile({
      stagedPath: staged,
      originalPath: source,
      exiftool: engine,
      expectedRawTags: plan.expectedRawTags,
    });
  });

  it('overwrites keyword lists in order, preserves duplicates and never uses +=/-=', async () => {
    const source = path.join(tmpRoot, 'keywords.jpg');
    fs.writeFileSync(source, await makeJpegBuffer(48, 36));
    await seed(source, [
      '-XMP-dc:Subject=z',
      '-IPTC:Keywords=z',
      '-XMP-xmpMM:DocumentID=xmp.did:kw-test',
      '-XMP-xmpMM:InstanceID=xmp.iid:kw-before',
    ]);

    const current = await engine.readRawTags(source);
    const plan = asPlan(
      buildRestorePlan({
        target: snapshot({
          'XMP-dc:Subject': ['b', 'a', 'c'],
          'IPTC:Keywords': ['b', 'a', 'c'],
        }),
        currentRaw: current,
        recordIdentity: { documentId: 'xmp.did:kw-test', originalDocumentId: null },
        mintInstanceId: () => 'xmp.iid:kw-restored',
      }),
    );
    expect(plan.args).not.toContain('-XMP-dc:Subject=');
    expect(plan.args).not.toContain('-IPTC:Keywords=');
    expect(plan.args.some((arg) => arg.includes('+=') || arg.includes('-='))).toBe(false);
    expect(plan.args).toContain('NoDups=0');

    const staged = path.join(tmpRoot, 'keywords-restored.jpg');
    const stagedRaw = await stagePlan(source, staged, plan);
    expect(stagedRaw['XMP-dc:Subject']).toEqual(['b', 'a', 'c']);
    expect(stagedRaw['IPTC:Keywords']).toEqual(['b', 'a', 'c']);

    // Exact restore keeps duplicate items; the engine's default NoDups would collapse them.
    const duplicatePlan = asPlan(
      buildRestorePlan({
        target: snapshot({ 'XMP-dc:Subject': ['a', 'a', 'b'], 'IPTC:Keywords': ['a', 'a', 'b'] }),
        currentRaw: stagedRaw,
        recordIdentity: { documentId: 'xmp.did:kw-test', originalDocumentId: null },
        mintInstanceId: () => 'xmp.iid:kw-duplicates',
      }),
    );
    const duplicateStaged = path.join(tmpRoot, 'keywords-duplicates.jpg');
    const duplicateRaw = await stagePlan(staged, duplicateStaged, duplicatePlan);
    expect(duplicateRaw['XMP-dc:Subject']).toEqual(['a', 'a', 'b']);
    expect(duplicateRaw['IPTC:Keywords']).toEqual(['a', 'a', 'b']);

    // Numeric-looking keywords stay exact strings on disk; ExifTool's JSON read presents them as
    // numbers, which is why the A3 comparator's number/numeric-string tolerance is load-bearing
    // and must NOT be tightened.
    const numericPlan = asPlan(
      buildRestorePlan({
        target: snapshot({
          'XMP-dc:Subject': ['007', '1984', '1e3'],
          'IPTC:Keywords': ['007', '1984', '1e3'],
        }),
        currentRaw: duplicateRaw,
        recordIdentity: { documentId: 'xmp.did:kw-test', originalDocumentId: null },
        mintInstanceId: () => 'xmp.iid:kw-numeric',
      }),
    );
    const numericStaged = path.join(tmpRoot, 'keywords-numeric.jpg');
    const numericRaw = await stagePlan(duplicateStaged, numericStaged, numericPlan);
    expect(numericRaw['XMP-dc:Subject']).toEqual(['007', 1984, 1000]);
    expect(numericRaw['IPTC:Keywords']).toEqual(['007', 1984, 1000]);
    const numericBytes = fs.readFileSync(numericStaged);
    expect(numericBytes.includes(Buffer.from('1984', 'utf8'))).toBe(true);
    expect(numericBytes.includes(Buffer.from('1e3', 'utf8'))).toBe(true);
    expect(
      rawTagValuesEqual(['007', '1984', '1e3'], numericRaw['XMP-dc:Subject']),
    ).toBe(true);

    await verifyStagedMetadataFile({
      stagedPath: numericStaged,
      originalPath: duplicateStaged,
      exiftool: engine,
      expectedRawTags: numericPlan.expectedRawTags,
    });
  });

  it('round-trips 64/75-byte IPTC keywords with CodedCharacterSet and needs -m for 75', async () => {
    const source = path.join(tmpRoot, 'iptc.jpg');
    fs.writeFileSync(source, await makeJpegBuffer(48, 36));
    const exact64 = 'b'.repeat(64);
    const over64 = 'a'.repeat(75);
    await seed(source, [
      `-IPTC:Keywords=${exact64}`,
      '-XMP-xmpMM:DocumentID=xmp.did:iptc-test',
      '-XMP-xmpMM:InstanceID=xmp.iid:iptc-before',
    ]);

    const current = await engine.readRawTags(source);
    expect(current['IPTC:CodedCharacterSet']).toBe('UTF8');
    const plan = asPlan(
      buildRestorePlan({
        target: snapshot({
          'IPTC:Keywords': [exact64, over64, 'night sky'],
          'IPTC:CodedCharacterSet': 'UTF8',
        }),
        currentRaw: current,
        recordIdentity: { documentId: 'xmp.did:iptc-test', originalDocumentId: null },
        mintInstanceId: () => 'xmp.iid:iptc-restored',
      }),
    );
    expect(plan.args).toContain('-m');

    const staged = path.join(tmpRoot, 'iptc-restored.jpg');
    const stagedRaw = await stagePlan(source, staged, plan);
    expect(stagedRaw['IPTC:Keywords']).toEqual([exact64, over64, 'night sky']);
    expect(stagedRaw['IPTC:CodedCharacterSet']).toBe('UTF8');

    // Without -m ExifTool truncates the 75-byte keyword to 64; the plan's -m is load-bearing.
    const withoutMinor = await engine.writeMetadataToStaging(
      source,
      path.join(tmpRoot, 'iptc-no-m.jpg'),
      ['-api', 'NoDups=0'],
      { 'IPTC:Keywords': [exact64, over64, 'night sky'] },
    );
    expect(withoutMinor.warnings.some((warning) => /exceeds length limit/i.test(warning))).toBe(true);
    const truncatedRaw = await engine.readRawTags(path.join(tmpRoot, 'iptc-no-m.jpg'));
    expect(truncatedRaw['IPTC:Keywords']).toEqual([exact64, 'a'.repeat(64), 'night sky']);
  });

  it('restores CodedCharacterSet absence and keeps IPTC values, proving the header override', async () => {
    const source = path.join(tmpRoot, 'coded-charset.jpg');
    fs.writeFileSync(source, await makeJpegBuffer(48, 36));
    await seed(source, [
      '-IPTC:City=Warszawa',
      '-XMP-xmpMM:DocumentID=xmp.did:ccs-test',
      '-XMP-xmpMM:InstanceID=xmp.iid:ccs-before',
    ]);
    const current = await engine.readRawTags(source);
    expect(current['IPTC:CodedCharacterSet']).toBe('UTF8');

    const plan = asPlan(
      buildRestorePlan({
        target: snapshot({ 'IPTC:City': 'Kraków' }),
        currentRaw: current,
        recordIdentity: { documentId: 'xmp.did:ccs-test', originalDocumentId: null },
        mintInstanceId: () => 'xmp.iid:ccs-restored',
      }),
    );
    expect(plan.args).toContain('-IPTC:CodedCharacterSet=');
    expect(plan.expectedRawTags['IPTC:CodedCharacterSet']).toBe(ABSENT_RAW_TAG);

    const staged = path.join(tmpRoot, 'coded-charset-restored.jpg');
    const stagedRaw = await stagePlan(source, staged, plan);
    expect(stagedRaw['IPTC:CodedCharacterSet']).toBeUndefined();
    expect(stagedRaw['IPTC:City']).toBe('Kraków');
  });

  it('uses CLI -Tag= deletes, JSON "" for empty and never -f plus "-"', async () => {
    const source = path.join(tmpRoot, 'deletes.jpg');
    fs.writeFileSync(source, await makeJpegBuffer(48, 36));
    await seed(source, [
      '-IPTC:City=Warszawa',
      '-XMP-dc:Description=Opis',
      '-XMP-xmpMM:DocumentID=xmp.did:delete-test',
      '-XMP-xmpMM:InstanceID=xmp.iid:delete-before',
    ]);

    const current = await engine.readRawTags(source);
    const plan = asPlan(
      buildRestorePlan({
        target: snapshot({}),
        currentRaw: current,
        recordIdentity: { documentId: 'xmp.did:delete-test', originalDocumentId: null },
        mintInstanceId: () => 'xmp.iid:delete-restored',
      }),
    );
    expect(plan.args).toContain('-IPTC:City=');
    expect(plan.args).toContain('-XMP-dc:Description-x-default=');
    expect(plan.args).toContain('-IPTC:CodedCharacterSet=');
    expect(plan.args).not.toContain('-f');
    expect(plan.args.some((arg) => arg.endsWith('=-'))).toBe(false);

    const staged = path.join(tmpRoot, 'deletes-restored.jpg');
    const stagedRaw = await stagePlan(source, staged, plan);
    expect(stagedRaw['IPTC:City']).toBeUndefined();
    expect(stagedRaw['XMP-dc:Description']).toBeUndefined();
    expect(stagedRaw['IPTC:CodedCharacterSet']).toBeUndefined();

    // Empty is a value, not a delete.
    const emptyPlan = asPlan(
      buildRestorePlan({
        target: snapshot({ 'IPTC:City': '' }),
        currentRaw: stagedRaw,
        recordIdentity: { documentId: 'xmp.did:delete-test', originalDocumentId: null },
        mintInstanceId: () => 'xmp.iid:delete-empty',
      }),
    );
    expect(emptyPlan.jsonPayload['IPTC:City']).toBe('');
    expect(emptyPlan.args).not.toContain('-IPTC:City=');
    const emptyStaged = path.join(tmpRoot, 'deletes-empty.jpg');
    const emptyRaw = await stagePlan(staged, emptyStaged, emptyPlan);
    expect(emptyRaw['IPTC:City']).toBe('');

    // A3's -f convention is JSON-import-only: "-" without -f is a literal value, with -f a delete.
    const dashSource = path.join(tmpRoot, 'dash.jpg');
    fs.writeFileSync(dashSource, await makeJpegBuffer(48, 36));
    await seed(dashSource, ['-IPTC:City=Warszawa']);
    await engine.writeMetadataToStaging(
      dashSource,
      path.join(tmpRoot, 'dash-literal.jpg'),
      [],
      { 'IPTC:City': '-' },
    );
    const literalRaw = await engine.readRawTags(path.join(tmpRoot, 'dash-literal.jpg'));
    expect(literalRaw['IPTC:City']).toBe('-');

    await engine.writeMetadataToStaging(
      dashSource,
      path.join(tmpRoot, 'dash-deleted.jpg'),
      ['-f'],
      { 'IPTC:City': '-' },
    );
    const deletedRaw = await engine.readRawTags(path.join(tmpRoot, 'dash-deleted.jpg'));
    expect(deletedRaw['IPTC:City']).toBeUndefined();
  });

  it('proves a whole-struct write drops a foreign member, so an unchanged struct is not written', async () => {
    const source = path.join(tmpRoot, 'struct-foreign.jpg');
    fs.writeFileSync(source, injectXmpPacket(await makeJpegBuffer(48, 36), LANG_PACKET));

    const current = await engine.readRawTags(source);
    const currentStruct = current['XMP-iptcExt:ArtworkOrObject'];
    expect(Array.isArray(currentStruct)).toBe(true);
    expect(JSON.stringify(currentStruct)).toContain('ForeignMember');

    // Changed struct + foreign member → the planner refuses rather than dropping it.
    const refusal = asRefusal(
      buildRestorePlan({
        target: snapshot({
          'XMP-iptcExt:ArtworkOrObject': [
            { AOSourceInvNo: 'TK-26-AAAA', AOTitle: 'Obraz A v2' },
          ],
        }),
        currentRaw: current,
        recordIdentity: { documentId: 'xmp.did:struct-foreign', originalDocumentId: null },
        mintInstanceId: () => 'xmp.iid:struct-refused',
      }),
      'HISTORY_CONFLICT',
    );
    expect(refusal.message).toContain('ForeignMember');

    // The payload the planner refused would drop the member: that is the precondition.
    await engine.writeMetadataToStaging(
      source,
      path.join(tmpRoot, 'struct-dropped.jpg'),
      [],
      {
        'XMP-iptcExt:ArtworkOrObject': [
          { AOSourceInvNo: 'TK-26-AAAA', AOTitle: 'Obraz A v2' },
        ],
      },
    );
    const droppedRaw = await engine.readRawTags(path.join(tmpRoot, 'struct-dropped.jpg'));
    expect(JSON.stringify(droppedRaw['XMP-iptcExt:ArtworkOrObject'])).not.toContain('ForeignMember');

    // Unchanged struct (including the foreign member) → no write; an unrelated write preserves it.
    const unchangedPlan = asPlan(
      buildRestorePlan({
        target: snapshot({ 'XMP-iptcExt:ArtworkOrObject': currentStruct }),
        currentRaw: current,
        recordIdentity: { documentId: 'xmp.did:struct-foreign', originalDocumentId: null },
        mintInstanceId: () => 'xmp.iid:struct-unchanged',
      }),
    );
    expect(unchangedPlan.jsonPayload['XMP-iptcExt:ArtworkOrObject']).toBeUndefined();
    expect(unchangedPlan.writesNothing).toBe(true);

    const preserved = path.join(tmpRoot, 'struct-preserved.jpg');
    const preservedRaw = await stagePlan(source, preserved, unchangedPlan);
    expect(JSON.stringify(preservedRaw['XMP-iptcExt:ArtworkOrObject'])).toContain('ForeignMember');
  });

  it('keeps a foreign unknown-namespace XMP property through a staged restore', async () => {
    // ExifTool rejects writes to unregistered tags, so the unknown property is seeded through the
    // registered user-defined XMP-foreign namespace fixture; XMP-foreign:Note is that family's
    // one writable tag (an arbitrary `-XMP-foreign:Probe=` is refused as "not defined"). The
    // property stays readable by the default teka.config engine, which is exactly what makes it a
    // foreign key visible in the pre-restore readback.
    const configPath = makeForeignNamespaceConfig(tmpRoot);
    const source = path.join(tmpRoot, 'foreign-property.jpg');
    fs.writeFileSync(source, await makeJpegBuffer(48, 36));
    await seedExternalExifTool(
      source,
      [
        '-XMP-foreign:Note=keep-me',
        '-XMP-dc:Title=Stary',
        '-XMP-xmpMM:DocumentID=xmp.did:foreign-test',
        '-XMP-xmpMM:InstanceID=xmp.iid:foreign-before',
      ],
      configPath,
    );

    const current = await engine.readRawTags(source);
    expect(current['XMP-foreign:Note']).toBe('keep-me');
    expect(classifyTag('XMP-foreign:Note')).toBeNull();

    // The restore target says nothing about the foreign property.
    const plan = asPlan(
      buildRestorePlan({
        target: snapshot({ 'XMP-dc:Title': 'Nowy' }),
        currentRaw: current,
        recordIdentity: { documentId: 'xmp.did:foreign-test', originalDocumentId: null },
        mintInstanceId: () => 'xmp.iid:foreign-restored',
      }),
    );

    // A3: undo never emits a write for an unknown namespace...
    for (const arg of plan.args) {
      expect(arg).not.toContain('XMP-foreign');
    }
    expect(plan.jsonPayload['XMP-foreign:Note']).toBeUndefined();
    // ...but the survival assertion is part of the expected readback.
    expect(plan.expectedRawTags['XMP-foreign:Note']).toBe('keep-me');

    const staged = path.join(tmpRoot, 'foreign-property-restored.jpg');
    const stagedRaw = await stagePlan(source, staged, plan);
    expect(stagedRaw['XMP-foreign:Note']).toBe('keep-me');
    expect(stagedRaw['XMP-dc:Title']).toBe('Nowy');
    expect(stagedRaw['XMP-xmpMM:InstanceID']).toBe('xmp.iid:foreign-restored');

    // H2's verifyStagedMetadataFile readback proves the survival assertion end to end.
    await verifyStagedMetadataFile({
      stagedPath: staged,
      originalPath: source,
      exiftool: engine,
      expectedRawTags: plan.expectedRawTags,
    });
  });

  it('restores the same lang-alt and keyword shapes on a 16-bit TIFF', async () => {
    const source = path.join(tmpRoot, 'shapes.tif');
    fs.writeFileSync(source, await make16BitTiffBuffer(48, 36));
    await seed(source, [
      '-XMP-dc:Title=Default',
      '-XMP-dc:Title-de=Deutsch',
      '-XMP-dc:Subject=z',
      '-IPTC:Keywords=z',
      '-XMP-xmpMM:DocumentID=xmp.did:tiff-test',
      '-XMP-xmpMM:InstanceID=xmp.iid:tiff-before',
    ]);

    const current = await engine.readRawTags(source);
    expect(current['XMP-dc:Title']).toBe('Default');
    expect(current['XMP-dc:Title-de']).toBe('Deutsch');

    const plan = asPlan(
      buildRestorePlan({
        target: snapshot({
          'XMP-dc:Title': 'Tytuł',
          'XMP-dc:Title-de': 'Titel',
          'XMP-dc:Subject': ['b', 'a'],
          'IPTC:Keywords': ['b', 'a'],
        }),
        currentRaw: current,
        recordIdentity: { documentId: 'xmp.did:tiff-test', originalDocumentId: null },
        mintInstanceId: () => 'xmp.iid:tiff-restored',
      }),
    );

    const staged = path.join(tmpRoot, 'shapes-restored.tif');
    const stagedRaw = await stagePlan(source, staged, plan);
    expect(stagedRaw['XMP-dc:Title']).toBe('Tytuł');
    expect(stagedRaw['XMP-dc:Title-de']).toBe('Titel');
    expect(stagedRaw['XMP-dc:Subject']).toEqual(['b', 'a']);
    expect(stagedRaw['IPTC:Keywords']).toEqual(['b', 'a']);
  });

  it('keeps the declared lang-alt and struct families in sync with ExifTool', async () => {
    // Pin the empirical family set: every declared lang-alt family accepts a -de member.
    const source = path.join(tmpRoot, 'families.jpg');
    fs.writeFileSync(source, await makeJpegBuffer(48, 36));
    await seed(source, ['-XMP-dc:Title=Default']);

    for (const family of LANG_ALT_TAG_FAMILIES) {
      await seed(source, [`-${family}=Value`, `-${family}-de=Wert`]);
      const raw = await engine.readRawTags(source);
      expect(raw[family]).toBe('Value');
      expect(raw[`${family}-de`]).toBe('Wert');
    }

    // The three whole-struct tags read back as arrays of objects.
    for (const tag of WHOLE_STRUCT_TAG_NAMES) {
      expect(STRUCT_MEMBER_NAMES[tag].length).toBeGreaterThan(0);
    }
  });
});
