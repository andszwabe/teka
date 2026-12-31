import type {
  ArtworkSummary,
  CanonicalShotVariant,
  DualLayerMetadata,
  EventBrief,
  EventSummary,
  FileRecord,
  ImageRole,
  ImageStack,
  RoutingDestination,
} from '../../../src/shared/types';
import type { VaultProfile } from '../../../src/shared/profile';
import type { ArtworkEventRow, FileArtworkRow } from '../../../src/core/db/database';
import { createDefaultMaster, createDefaultVersion } from '../../../src/core/portfolio/schema';
import { recordShotRef, resolveShotId } from '../../../src/core/portfolio/ids';
import {
  buildPortfolioSnapshot,
  type BuildPortfolioSnapshotInput,
  type SnapshotShotTextInput,
} from '../../../src/core/portfolio/snapshot';
import type {
  Master,
  ProjectId,
  ShotId,
  ShotIdentityRef,
  Snapshot,
  Version,
  WorkId,
} from '../../../src/core/portfolio/types';

export const PORTFOLIO_FIXTURE_EXHIBITION_ID: ProjectId = 'ev_fixture-exhibition-01';

export const PORTFOLIO_FIXTURE_POLISH_PANGRAM_CHARS = 'ą ć ę ł ń ó ś ź ż Ą Ć Ę Ł Ń Ó Ś Ź Ż';

export const PORTFOLIO_FIXTURE_CANARIES = {
  unixVaultPath: '/srv/canary-vault-private-9f3a',
  macCloudPath: '/Users/canary/Library/CloudStorage/GoogleDrive-private@example.invalid/My Drive/Teka',
  gpsLat: '51.759248',
  gpsLon: '19.455983',
  shotNote: 'CANARY_PRIVATE_SHOT_NOTE_NEVER_EXPORT',
  representedGallery: 'CANARY_PRIVATE_REPRESENTED_GALLERY_42',
  birthDate: '1912-09-21',
  privateNotes: 'CANARY_INTERNAL_PRIVATE_NOTES_DO_NOT_LEAK',
  whereabouts: 'CANARY_WHEREABOUTS_CONSIGNMENT_STORAGE_B7',
  sourceRawName: 'CANARY_SOURCE_RAW_DSC_9981.CR3',
  importSession: 'CANARY_IMPORT_SESSION_20250114_XYZ',
  photographer: 'CANARY_PRIVATE_PHOTOGRAPHER_NAME',
  credit: 'CANARY_PRIVATE_CREDIT_LINE_88',
  copyright: 'CANARY_PRIVATE_COPYRIGHT_NOTICE_77',
  internalFileId: 'CANARY_INTERNAL_FILE_ID_PREFIX_',
  internalShotKey: 'CANARY_INTERNAL_SHOT_KEY_PREFIX_',
  keyword: 'CANARY_INTERNAL_KEYWORD_HIDDEN',
  extraSpreadField: 'CANARY_ACCIDENTAL_SPREAD_SENTINEL',
} as const;

export const PORTFOLIO_FIXTURE_CANARY_VALUES: readonly string[] = Object.values(
  PORTFOLIO_FIXTURE_CANARIES,
);

const M_TIER_POLISH_DESCRIPTION = [
  'Seria obrazów i reliefów przygotowanych w latach 2024–2025 w pracowni w Łodzi. Prace badają relację między prostą geometrią płaszczyzny a miękkim światłem dziennym padającym przez wysokie okna.',
  'Każda kompozycja powstawała powoli: od cienkich szkiców ołówkiem po gęste warstwy oleju i wosku. Widać ślady poprawki, drobne pęknięcia faktury oraz miejsca świadomie pozostawione surowe. Pełny zestaw polskich znaków: ą ć ę ł ń ó ś ź ż Ą Ć Ę Ł Ń Ó Ś Ź Ż.',
].join('\n\n');

const L_TIER_DESCRIPTION = [
  'Developed over eighteen months as a sequence of interlocking wall pieces and studio studies, this work traces how architectural boundaries soften when recorded across different hours of the day.',
  'The first sheets began as measured graphite grids pinned directly to the lime plaster wall. As the natural light shifted from cool morning grey to warm afternoon reflection, secondary tonal bands were layered in dilute pigment and raw linseed oil, allowing the linen weave to remain visible beneath translucent passages.',
  'During installation at Example Gallery, the five panels were spaced asymmetrically to echo the rhythm of the room’s columns and recessed doorways. Visitors moving along the perimeter encounter gradual shifts in colour temperature and surface sheen, moving from dense matte charcoal edges toward bright chalky centres.',
  'Together the work balances structural discipline with minor material irregularities—visible brush stops, staple impressions along the stretcher margin, and slight tonal drift between adjoining canvases—emphasizing physical presence over photographic uniformity.',
].join('\n\n');

/** Synthetic ~1,600-character description (Marcel Broodthaers / Example Gallery) for W2 opener-fit tests. */
export const PORTFOLIO_FIXTURE_1600_CHAR_DESCRIPTION = [
  'Marcel Broodthaers developed this suite of painted linen panels and quiet wall studies over two consecutive winters in a north-facing studio. Rather than isolating a single motif, the work tracks how flat fields of pigment register subtle changes in humidity, brush pressure, and daylight across the gallery wall at Example Gallery.',
  'Each panel begins with thin chalk ground brushed in opposing directions, followed by slow glazes of bone black, raw umber, and muted mineral grey. Edges remain visibly unvarnished so the woven support stays legible against the lime plaster surface. Small graphite register marks survive along the lower margins as quiet traces of how the spacing was measured before hanging.',
  'In exhibition, the hanging interval is treated as part of the drawing itself. Viewers moving slowly from left to right encounter shifts between dense matte passages and pale translucent grounds that echo the calm proportions of the room. No heavy frames separate the panels from the wall; instead, narrow shadow gaps allow the canvases to breathe as a single measured rhythm.',
  'Prepared for documentation at Example Gallery, the photographs record both the frontal balance of the composition and closer details of the layered surface, brush stops, and stretcher edge. Taken together, the sequence emphasises material restraint, attentive looking, and the quiet continuity between studio process and public presentation.',
].join('\n\n');

const XL_TIER_POLISH_DESCRIPTION = [
  'Rozbudowany cykl szkiców i obiektów ściennych poświęcony pamięci przestrzeni przemysłowych w Łodzi oraz sposobowi, w jaki światło ujawnia strukturę materiału. W ciągu dwóch lat pracy powstawały równolegle drobne rysunki na papierze bawełnianym oraz duże formaty olejne na lnie.',
  'Pierwszy etap polegał na uważnej obserwacji proporcji okien, słupów i ceglanej faktury hal. Zamiast dosłownej dokumentacji architektonicznej zapisy ograniczono do układu pionów, poziomów i wąskich pasm szarości. W kolejnych warstwach farby pojawiają się delikatne przejścia między chłodnym błękitem, ochrą i matową czernią.',
  'Współpraca pomiędzy twórcami nadała całości wyraźny rytm montażowy. Zestawienie surowego drewna z gładkim, kredowym gruntem podkreśla różnicę między ciężarem konstrukcji a lekkością śladu pędzla. Każdy element może funkcjonować samodzielnie, jednak pełny sens ujawnia się dopiero w bezpośrednim sąsiedztwie pozostałych części.',
  'Podczas dokumentacji fotograficznej szczególny nacisk położono na wierne oddanie barw oraz naturalny spadek światła od góry ku dołowi płaszczyzny. Dzięki temu reprodukcje nie spłaszczają grubości impastu i pozwalają dostrzec drobne spękania gruntu widoczne dopiero z bardzo bliskiej odległości.',
  'Ten tekst służy również jako przypadek testowy dla podziału bardzo długiego opisu na strony kontynuacyjne z pełnym pokryciem polskich znaków diakrytycznych: ą ć ę ł ń ó ś ź ż Ą Ć Ę Ł Ń Ó Ś Ź Ż. Każda część powinna zachować czytelny podział na akapity i naturalne zakończenia zdań bez obcinania treści.',
].join('\n\n');

const EXHIBITION_DESCRIPTION = [
  'Wystawa „Szkice z pracowni / Studio Notes” w Example Gallery w Łodzi zestawia wybrane obrazy i obiekty z lat 2024–2025.',
  'Pokaz koncentruje się na procesie powstawania pracy: od pierwszego szkicu i prób barwnych po ostateczny układ w przestrzeni ekspozycyjnej. Pełny zestaw polskich liter: ą ć ę ł ń ó ś ź ż Ą Ć Ę Ł Ń Ó Ś Ź Ż.',
].join('\n\n');

const WORK_IDS = {
  w1: 'INV-2025-001',
  w2: 'INV-2025-002',
  w3: 'INV-2025-003',
  w4: 'INV-2024-004',
  w5: 'INV-2024-005',
  w6: 'INV-2023-006',
  w7: 'INV-2022-007',
  w8: 'INV-UNDATED-008',
  w9: 'INV-2025-009',
  w10: 'INV-2024-010',
  w11: 'INV-2023-011',
  w12: 'INV-2021-012',
} as const;

interface ShotSpec {
  key: string;
  workId: WorkId;
  variant: CanonicalShotVariant | null;
  width: number;
  height: number;
  order?: number | null;
  exifOrientation?: number;
  destinations: RoutingDestination[];
  includeMaster?: boolean;
  datalessOnly?: boolean;
  captionExtra?: string | null;
  shotText?: SnapshotShotTextInput;
  eventId?: string | null;
  originalDocumentId?: string | null;
}

function attachCanaries<T extends object>(target: T): T {
  return Object.assign(target, {
    gps: { lat: PORTFOLIO_FIXTURE_CANARIES.gpsLat, lon: PORTFOLIO_FIXTURE_CANARIES.gpsLon },
    privateNotes: PORTFOLIO_FIXTURE_CANARIES.privateNotes,
    whereabouts: PORTFOLIO_FIXTURE_CANARIES.whereabouts,
    extraSecret: PORTFOLIO_FIXTURE_CANARIES.extraSpreadField,
  });
}

function makeMetadata(spec: ShotSpec, title: string, year: string | null): DualLayerMetadata {
  const meta: DualLayerMetadata = {
    assetType: 'artwork',
    shotVariant: spec.variant,
    shotNote: PORTFOLIO_FIXTURE_CANARIES.shotNote,
    artworks: [
      {
        invNo: spec.workId,
        title,
        creators: ['Marcel Broodthaers'],
        creator: 'Marcel Broodthaers',
        year,
        medium: 'oil on linen',
        media: ['oil on linen'],
        heightCm: 100,
        widthCm: 80,
        depthCm: null,
        dimensionsRaw: '100 × 80 cm',
        copyright: PORTFOLIO_FIXTURE_CANARIES.copyright,
      },
    ],
    eventTitle: spec.eventId ? 'Szkice z pracowni' : null,
    eventId: spec.eventId ?? null,
    eventYear: spec.eventId ? '2025' : null,
    venue: spec.eventId ? 'Example Gallery' : null,
    city: spec.eventId ? 'Łódź' : null,
    country: spec.eventId ? 'Poland' : null,
    curator: spec.eventId ? ['Ryszard Stanisławski'] : null,
    photographer: PORTFOLIO_FIXTURE_CANARIES.photographer,
    credit: PORTFOLIO_FIXTURE_CANARIES.credit,
    copyright: PORTFOLIO_FIXTURE_CANARIES.copyright,
    destinations: spec.destinations,
    autoGeneratedJpeg: false,
    captionExtra: spec.captionExtra ?? null,
    documentId: `xmp.did:fixture-${spec.key}`,
    instanceId: `xmp.iid:fixture-${spec.key}`,
    preservedFileName: `ORIG_${spec.key}.jpg`,
    keywords: [PORTFOLIO_FIXTURE_CANARIES.keyword],
    stackOrder: spec.order ?? null,
    importSession: PORTFOLIO_FIXTURE_CANARIES.importSession,
    sourceRawHash: `sha256:raw-${spec.key}`,
    sourceRawName: PORTFOLIO_FIXTURE_CANARIES.sourceRawName,
    derivedFrom: spec.originalDocumentId
      ? {
          documentId: `xmp.did:parent-${spec.key}`,
          instanceId: `xmp.iid:parent-${spec.key}`,
          originalDocumentId: spec.originalDocumentId,
          filePath: `${PORTFOLIO_FIXTURE_CANARIES.macCloudPath}/${spec.key}.dng`,
        }
      : null,
  };
  return attachCanaries(meta);
}

function makeFileRecord(params: {
  key: string;
  role: ImageRole;
  ext: string;
  width: number;
  height: number;
  isDataless: boolean;
  meta: DualLayerMetadata;
  order?: number | null;
  hashSuffix: string;
}): FileRecord {
  const fileName = `${params.key}_${params.role}${params.ext}`;
  const relPath = `2025/${params.key}/${fileName}`;
  const absPath = `${PORTFOLIO_FIXTURE_CANARIES.unixVaultPath}/${relPath}`;
  const file: FileRecord = {
    fileId: `${PORTFOLIO_FIXTURE_CANARIES.internalFileId}${params.key}_${params.role}`,
    rawFsPath: absPath,
    canonicalNfcPath: absPath,
    relativeNfcPath: relPath,
    parentDirNfc: `${PORTFOLIO_FIXTURE_CANARIES.unixVaultPath}/2025/${params.key}`,
    logicalParentDirNfc: `${PORTFOLIO_FIXTURE_CANARIES.unixVaultPath}/2025/${params.key}`,
    fileNameNfc: fileName,
    extension: params.ext,
    shotKey: `${PORTFOLIO_FIXTURE_CANARIES.internalShotKey}${params.key}`,
    assetRole: 'work_stack',
    imageRole: params.role,
    mediaFamily: 'raster',
    pixelWidth: params.width,
    pixelHeight: params.height,
    stDev: 1,
    stIno: 100,
    stSize: params.role === 'master' ? 24_000_000 : 1_800_000,
    stMtimeMs: 1_735_689_600_000,
    isDataless: params.isDataless,
    imageDataHash: `fixture-hash-${params.hashSuffix}`,
    pdq: null,
    headTailHash: null,
    xmpDocId: `xmp.did:fixture-${params.key}-${params.role}`,
    xmpInstanceId: `xmp.iid:fixture-${params.key}-${params.role}`,
    stackOrder: params.order ?? null,
    metadataJson: JSON.stringify(params.meta),
    indexedAt: 1_735_689_600_000,
  };
  return attachCanaries(file);
}

function makeStackFromSpec(
  spec: ShotSpec,
  title: string,
  year: string | null,
): { stack: ImageStack; files: FileRecord[]; shotId: ShotId } {
  const meta = makeMetadata(spec, title, year);
  const files: FileRecord[] = [];
  if (spec.includeMaster) {
    files.push(
      makeFileRecord({
        key: spec.key,
        role: 'master',
        ext: '.tif',
        width: spec.width * 2,
        height: spec.height * 2,
        isDataless: Boolean(spec.datalessOnly),
        meta,
        order: spec.order,
        hashSuffix: `${spec.key}-master`,
      }),
    );
  }
  const webFile = makeFileRecord({
    key: spec.key,
    role: 'web',
    ext: '.jpg',
    width: spec.width,
    height: spec.height,
    isDataless: Boolean(spec.datalessOnly),
    meta,
    order: spec.order,
    hashSuffix: `${spec.key}-web`,
  });
  files.push(webFile);

  const shotId = resolveShotId(
    files.map((f) => ({
      imageRole: f.imageRole,
      imageDataHash: f.imageDataHash,
      headTailHash: f.headTailHash,
      xmpDocId: f.xmpDocId,
      originalDocumentId: spec.originalDocumentId ?? null,
    })),
  );
  if (!shotId) {
    throw new Error(`Fixture shot ${spec.key} failed to resolve a durable ShotId.`);
  }

  const stack: ImageStack = {
    shotKey: `${PORTFOLIO_FIXTURE_CANARIES.internalShotKey}${spec.key}`,
    baseName: spec.key,
    displayTitle: title,
    logicalParentDirNfc: `${PORTFOLIO_FIXTURE_CANARIES.unixVaultPath}/2025/${spec.key}`,
    relativeFolderNfc: `2025/${spec.key}`,
    year,
    assetRole: 'work_stack',
    files,
    previewFile: spec.datalessOnly ? null : webFile,
    hasJpeg: !spec.datalessOnly,
    hasMaster: Boolean(spec.includeMaster),
    hasRaw: false,
    hasCloudOnlyFiles: Boolean(spec.datalessOnly),
    totalSizeBytes: files.reduce((sum, f) => sum + f.stSize, 0),
    latestMtimeMs: 1_735_689_600_000,
    parsed: {
      year,
      title,
      dimensionsRaw: '100 × 80 cm',
      shotVariant: spec.variant,
      venue: spec.eventId ? 'Example Gallery' : null,
    },
    metadata: meta,
    stackOrder: spec.order ?? null,
    filenameSequenceOrder: null,
  };
  return { stack: attachCanaries(stack), files, shotId };
}

function makeArtworkSummary(params: {
  id: WorkId;
  title: string;
  titleSecondary?: string | null;
  creators: string[];
  year: string | null;
  medium: string | null;
  dimensionsRaw: string | null;
  heightCm?: number | null;
  widthCm?: number | null;
  stackCount: number;
  thumbnailFile?: FileRecord | null;
  events?: EventBrief[];
}): ArtworkSummary {
  const summary: ArtworkSummary = {
    artworkInvNo: params.id,
    title: params.title,
    ...(params.titleSecondary
      ? { titleSecondary: params.titleSecondary, titleSecondaryLang: 'en' }
      : {}),
    creators: params.creators,
    creator: params.creators[0] ?? null,
    year: params.year,
    dimensionsRaw: params.dimensionsRaw,
    heightCm: params.heightCm ?? null,
    widthCm: params.widthCm ?? null,
    depthCm: null,
    medium: params.medium,
    media: params.medium ? [params.medium] : [],
    artworkType: 'painting',
    artworkTypes: ['painting'],
    copyright: PORTFOLIO_FIXTURE_CANARIES.copyright,
    stackCount: params.stackCount,
    folderPathNfc: `${PORTFOLIO_FIXTURE_CANARIES.unixVaultPath}/${params.year ?? 'undated'}/${params.id}`,
    thumbnailFile: params.thumbnailFile ?? null,
    thumbnailVariant: params.thumbnailFile ? 'crop' : null,
    missingDisplayShot: !params.thumbnailFile,
    events: params.events ?? [],
  };
  return attachCanaries(summary);
}

/**
 * Lightweight, reusable catalogue fixture for Portfolio slices P2/P3/P4/P5/P6:
 * - 12 works total, 8 flagged `dest:portfolio`, 1 exhibition (`ev_fixture-exhibition-01`)
 * - Photo counts 0–5, mixed orientations (vertical, square, horizontal, EXIF orientation 6)
 * - All text tiers (`none`, `S`, `M`, `L`, `XL`) with Polish diacritics
 * - Private/GPS/absolute-path canaries attached directly to raw input objects
 */
export function createPortfolioFixtureCatalogue(): BuildPortfolioSnapshotInput {
  const exhibitionBrief: EventBrief = {
    eventId: PORTFOLIO_FIXTURE_EXHIBITION_ID,
    title: 'Szkice z pracowni / Studio Notes',
    kind: 'gallery',
    composition: 'solo',
    year: '2025',
    openingDate: '2025-03-14',
    closingDate: '2025-05-10',
    venue: 'Example Gallery',
    city: 'Łódź',
    country: 'Poland',
  };

  const exhibition: EventSummary = attachCanaries({
    ...exhibitionBrief,
    curators: ['Ryszard Stanisławski'],
    defaultFolderPath: `${PORTFOLIO_FIXTURE_CANARIES.unixVaultPath}/exhibitions/2025_studio-notes`,
    artworkCount: 5,
    viewCount: 0,
    fileCount: 12,
    stackCount: 12,
    previewFile: null,
    thumbnailFileId: null,
  });

  const shotSpecs: ShotSpec[] = [
    // w1: 3 shots (flagged, exhibition, 2025, M-tier Polish)
    {
      key: 'w1-s1',
      workId: WORK_IDS.w1,
      variant: 'crop',
      width: 1600,
      height: 2200,
      order: 1,
      destinations: ['portfolio'],
      includeMaster: true,
      eventId: PORTFOLIO_FIXTURE_EXHIBITION_ID,
      originalDocumentId: 'xmp.did:raw-lineage-w1-s1',
    },
    {
      key: 'w1-s2',
      workId: WORK_IDS.w1,
      variant: 'wall',
      width: 1800,
      height: 2400,
      order: 2,
      destinations: ['portfolio'],
      eventId: PORTFOLIO_FIXTURE_EXHIBITION_ID,
    },
    {
      key: 'w1-s3',
      workId: WORK_IDS.w1,
      variant: 'detail',
      width: 2400,
      height: 1600,
      order: 3,
      destinations: ['portfolio'],
      eventId: PORTFOLIO_FIXTURE_EXHIBITION_ID,
    },
    // w2: 1 shot (flagged, exhibition, 2025, S-tier Polish)
    {
      key: 'w2-s1',
      workId: WORK_IDS.w2,
      variant: 'crop',
      width: 1400,
      height: 2000,
      destinations: ['portfolio'],
      eventId: PORTFOLIO_FIXTURE_EXHIBITION_ID,
    },
    // w3: 1 shot (flagged, exhibition, 2025, EXIF orientation 6 -> vertical 1600x2400)
    {
      key: 'w3-s1',
      workId: WORK_IDS.w3,
      variant: 'wall',
      width: 2400,
      height: 1600,
      exifOrientation: 6,
      destinations: ['portfolio'],
      eventId: PORTFOLIO_FIXTURE_EXHIBITION_ID,
    },
    // w4: 5 shots (flagged, exhibition, 2024, L-tier, shot texts)
    {
      key: 'w4-s1',
      workId: WORK_IDS.w4,
      variant: 'crop',
      width: 2400,
      height: 1500,
      destinations: ['portfolio'],
      eventId: PORTFOLIO_FIXTURE_EXHIBITION_ID,
      captionExtra: 'Widok główny na ścianie północnej',
      shotText: {
        title: 'Ujęcie główne — światło poranne',
        description: 'Pierwszy widok całej kompozycji pięciu paneli.',
      },
    },
    {
      key: 'w4-s2',
      workId: WORK_IDS.w4,
      variant: 'wall',
      width: 1500,
      height: 2100,
      destinations: ['portfolio'],
      eventId: PORTFOLIO_FIXTURE_EXHIBITION_ID,
    },
    {
      key: 'w4-s3',
      workId: WORK_IDS.w4,
      variant: 'view',
      width: 2000,
      height: 2000,
      destinations: ['portfolio'],
      eventId: PORTFOLIO_FIXTURE_EXHIBITION_ID,
    },
    {
      key: 'w4-s4',
      workId: WORK_IDS.w4,
      variant: 'detail',
      width: 1600,
      height: 2200,
      destinations: ['portfolio'],
      eventId: PORTFOLIO_FIXTURE_EXHIBITION_ID,
    },
    {
      key: 'w4-s5',
      workId: WORK_IDS.w4,
      variant: 'angle',
      width: 2200,
      height: 1400,
      destinations: ['portfolio'],
      eventId: PORTFOLIO_FIXTURE_EXHIBITION_ID,
    },
    // w5: 2 shots (flagged, standalone, 2024, XL-tier Polish, multi-creator)
    {
      key: 'w5-s1',
      workId: WORK_IDS.w5,
      variant: 'crop',
      width: 2500,
      height: 1600,
      destinations: ['portfolio'],
    },
    {
      key: 'w5-s2',
      workId: WORK_IDS.w5,
      variant: 'wall',
      width: 1800,
      height: 1800,
      destinations: ['portfolio'],
    },
    // w6: 4 shots (flagged, standalone, 2023, S-tier, missing dimensions)
    {
      key: 'w6-s1',
      workId: WORK_IDS.w6,
      variant: 'crop',
      width: 1900,
      height: 1900,
      destinations: ['portfolio'],
    },
    {
      key: 'w6-s2',
      workId: WORK_IDS.w6,
      variant: 'wall',
      width: 1300,
      height: 2000,
      destinations: ['portfolio'],
    },
    {
      key: 'w6-s3',
      workId: WORK_IDS.w6,
      variant: 'wall',
      width: 2200,
      height: 1400,
      destinations: ['portfolio'],
    },
    {
      key: 'w6-s4',
      workId: WORK_IDS.w6,
      variant: 'detail',
      width: 1500,
      height: 2100,
      destinations: ['portfolio'],
    },
    // w7: dataless-only file flagged portfolio -> 0 renderable shots
    {
      key: 'w7-s1',
      workId: WORK_IDS.w7,
      variant: 'crop',
      width: 1800,
      height: 1800,
      datalessOnly: true,
      destinations: ['portfolio'],
    },
    // w8: flagged, but no downloaded photo, so it is included with 0 renderable shots
    {
      key: 'w8-s1',
      workId: WORK_IDS.w8,
      variant: 'crop',
      width: 1800,
      height: 1800,
      datalessOnly: true,
      destinations: ['portfolio'],
    },
    // w9: UNFLAGGED website-only in exhibition (must stay out of portfolio snapshot)
    {
      key: 'w9-s1',
      workId: WORK_IDS.w9,
      variant: 'crop',
      width: 1600,
      height: 2000,
      destinations: ['website'],
      eventId: PORTFOLIO_FIXTURE_EXHIBITION_ID,
    },
    {
      key: 'w9-s2',
      workId: WORK_IDS.w9,
      variant: 'wall',
      width: 2000,
      height: 1600,
      destinations: ['website'],
      eventId: PORTFOLIO_FIXTURE_EXHIBITION_ID,
    },
    // w10: UNFLAGGED instagram/press
    {
      key: 'w10-s1',
      workId: WORK_IDS.w10,
      variant: 'crop',
      width: 1800,
      height: 1200,
      destinations: ['instagram', 'press'],
    },
    // w11: UNFLAGGED empty destinations
    {
      key: 'w11-s1',
      workId: WORK_IDS.w11,
      variant: 'crop',
      width: 1400,
      height: 1800,
      destinations: [],
    },
  ];

  const workTitles: Record<WorkId, { title: string; year: string | null }> = {
    [WORK_IDS.w1]: { title: 'Łódź — światło poranne', year: '2025' },
    [WORK_IDS.w2]: { title: 'Żółty horyzont', year: '2025' },
    [WORK_IDS.w3]: { title: 'Kształt cienia', year: '2025' },
    [WORK_IDS.w4]: { title: 'Five Panels for a Quiet Room', year: '2024' },
    [WORK_IDS.w5]: { title: 'Konstrukcja przestrzenna IV', year: '2024' },
    [WORK_IDS.w6]: { title: 'Małe studium węglem', year: '2023' },
    [WORK_IDS.w7]: { title: 'Archiwum w chmurze', year: '2022' },
    [WORK_IDS.w8]: { title: 'Bez tytułu (szkic)', year: null },
    [WORK_IDS.w9]: { title: 'Website-Only Work', year: '2025' },
    [WORK_IDS.w10]: { title: 'Press-Only Work', year: '2024' },
    [WORK_IDS.w11]: { title: 'Unflagged Studio Study', year: '2023' },
    [WORK_IDS.w12]: { title: 'Archived Work Without Photos', year: '2021' },
  };

  const stacks: ImageStack[] = [];
  const files: FileRecord[] = [];
  const fileArtworks: FileArtworkRow[] = [];
  const shotTexts: Record<ShotId, SnapshotShotTextInput> = {};
  const shotRefs: Record<ShotId, ShotIdentityRef> = {};
  const orderByFileId: Record<string, number | null> = {};
  const exifOrientations: Record<string, number> = {};
  const thumbByWork = new Map<WorkId, FileRecord>();

  for (const spec of shotSpecs) {
    const info = workTitles[spec.workId];
    const built = makeStackFromSpec(spec, info.title, info.year);
    stacks.push(built.stack);
    files.push(...built.files);

    if (spec.includeMaster) {
      recordShotRef(
        shotRefs,
        built.shotId,
        built.files.map((f) => ({
          imageRole: f.imageRole,
          imageDataHash: f.imageDataHash,
          headTailHash: f.headTailHash,
          xmpDocId: f.xmpDocId,
          originalDocumentId: spec.originalDocumentId ?? null,
        })),
      );
    }

    for (const file of built.files) {
      fileArtworks.push({
        file_id: file.fileId,
        artwork_inv_no: spec.workId,
        shot_variant: spec.variant,
        is_primary: 1,
      });
      if (spec.order !== undefined) {
        orderByFileId[file.fileId] = spec.order;
      }
      if (spec.exifOrientation !== undefined) {
        exifOrientations[file.fileId] = spec.exifOrientation;
      }
    }

    if (spec.shotText) {
      shotTexts[built.shotId] = spec.shotText;
    }

    if (!spec.datalessOnly && !thumbByWork.has(spec.workId)) {
      const web = built.files.find((f) => f.imageRole === 'web') ?? built.files[0];
      if (web) thumbByWork.set(spec.workId, web);
    }
  }

  const artworks: ArtworkSummary[] = [
    makeArtworkSummary({
      id: WORK_IDS.w1,
      title: 'Łódź — światło poranne',
      titleSecondary: 'Morning Light in Łódź',
      creators: ['Marcel Broodthaers'],
      year: '2025',
      medium: 'oil on linen',
      dimensionsRaw: '120 × 90 cm',
      heightCm: 120,
      widthCm: 90,
      stackCount: 3,
      thumbnailFile: thumbByWork.get(WORK_IDS.w1) ?? null,
      events: [exhibitionBrief],
    }),
    makeArtworkSummary({
      id: WORK_IDS.w2,
      title: 'Żółty horyzont',
      creators: ['Marcel Broodthaers'],
      year: '2025',
      medium: 'acrylic on panel',
      dimensionsRaw: '60 × 45 cm',
      heightCm: 60,
      widthCm: 45,
      stackCount: 1,
      thumbnailFile: thumbByWork.get(WORK_IDS.w2) ?? null,
      events: [exhibitionBrief],
    }),
    makeArtworkSummary({
      id: WORK_IDS.w3,
      title: 'Kształt cienia',
      creators: ['Władysław Strzemiński'],
      year: '2025',
      medium: 'graphite on paper',
      dimensionsRaw: '50 × 35 cm',
      heightCm: 50,
      widthCm: 35,
      stackCount: 1,
      thumbnailFile: thumbByWork.get(WORK_IDS.w3) ?? null,
      events: [exhibitionBrief],
    }),
    makeArtworkSummary({
      id: WORK_IDS.w4,
      title: 'Five Panels for a Quiet Room',
      creators: ['Marcel Broodthaers'],
      year: '2024',
      medium: 'oil and pigment on canvas',
      dimensionsRaw: '180 × 320 cm',
      heightCm: 180,
      widthCm: 320,
      stackCount: 5,
      thumbnailFile: thumbByWork.get(WORK_IDS.w4) ?? null,
      events: [exhibitionBrief],
    }),
    makeArtworkSummary({
      id: WORK_IDS.w5,
      title: 'Konstrukcja przestrzenna IV',
      creators: ['Marcel Broodthaers', 'Katarzyna Kobro'],
      year: '2024',
      medium: 'painted wood and oil',
      dimensionsRaw: '140 × 210 cm',
      heightCm: 140,
      widthCm: 210,
      stackCount: 2,
      thumbnailFile: thumbByWork.get(WORK_IDS.w5) ?? null,
    }),
    makeArtworkSummary({
      id: WORK_IDS.w6,
      title: 'Małe studium węglem',
      creators: ['Marcel Broodthaers'],
      year: '2023',
      medium: 'charcoal on paper',
      dimensionsRaw: null,
      stackCount: 4,
      thumbnailFile: thumbByWork.get(WORK_IDS.w6) ?? null,
    }),
    makeArtworkSummary({
      id: WORK_IDS.w7,
      title: 'Archiwum w chmurze',
      creators: ['Marcel Broodthaers'],
      year: '2022',
      medium: 'ink on paper',
      dimensionsRaw: '40 × 40 cm',
      heightCm: 40,
      widthCm: 40,
      stackCount: 1,
      thumbnailFile: null,
    }),
    makeArtworkSummary({
      id: WORK_IDS.w8,
      title: 'Bez tytułu (szkic)',
      creators: ['Marcel Broodthaers'],
      year: null,
      medium: null,
      dimensionsRaw: null,
      stackCount: 0,
      thumbnailFile: null,
    }),
    makeArtworkSummary({
      id: WORK_IDS.w9,
      title: 'Website-Only Work',
      creators: ['Marcel Broodthaers'],
      year: '2025',
      medium: 'oil on canvas',
      dimensionsRaw: '100 × 80 cm',
      stackCount: 2,
      thumbnailFile: thumbByWork.get(WORK_IDS.w9) ?? null,
      events: [exhibitionBrief],
    }),
    makeArtworkSummary({
      id: WORK_IDS.w10,
      title: 'Press-Only Work',
      creators: ['Marcel Broodthaers'],
      year: '2024',
      medium: 'gelatin silver print',
      dimensionsRaw: '40 × 60 cm',
      stackCount: 1,
      thumbnailFile: thumbByWork.get(WORK_IDS.w10) ?? null,
    }),
    makeArtworkSummary({
      id: WORK_IDS.w11,
      title: 'Unflagged Studio Study',
      creators: ['Marcel Broodthaers'],
      year: '2023',
      medium: 'pencil on paper',
      dimensionsRaw: '30 × 21 cm',
      stackCount: 1,
      thumbnailFile: thumbByWork.get(WORK_IDS.w11) ?? null,
    }),
    makeArtworkSummary({
      id: WORK_IDS.w12,
      title: 'Archived Work Without Photos',
      creators: ['Marcel Broodthaers'],
      year: '2021',
      medium: 'bronze',
      dimensionsRaw: '30 × 20 × 15 cm',
      stackCount: 0,
      thumbnailFile: null,
    }),
  ];

  const artworkEvents: ArtworkEventRow[] = [
    { artwork_inv_no: WORK_IDS.w1, event_id: PORTFOLIO_FIXTURE_EXHIBITION_ID },
    { artwork_inv_no: WORK_IDS.w2, event_id: PORTFOLIO_FIXTURE_EXHIBITION_ID },
    { artwork_inv_no: WORK_IDS.w3, event_id: PORTFOLIO_FIXTURE_EXHIBITION_ID },
    { artwork_inv_no: WORK_IDS.w4, event_id: PORTFOLIO_FIXTURE_EXHIBITION_ID },
    { artwork_inv_no: WORK_IDS.w9, event_id: PORTFOLIO_FIXTURE_EXHIBITION_ID },
  ];

  const vaultProfile: Pick<VaultProfile, 'displayName' | 'artistProfile'> &
    Record<string, unknown> = {
    displayName: 'Marcel Broodthaers',
    birthDate: PORTFOLIO_FIXTURE_CANARIES.birthDate,
    nameParts: {
      firstName: 'Marcel',
      secondName: '',
      surname: 'Broodthaers',
      pseudonym: '',
    },
    artistProfile: {
      artistName: 'Marcel Broodthaers',
      defaultMedium: 'oil on linen',
      defaultCopyright: PORTFOLIO_FIXTURE_CANARIES.copyright,
      defaultCreditLine: PORTFOLIO_FIXTURE_CANARIES.credit,
      defaultPhotographer: PORTFOLIO_FIXTURE_CANARIES.photographer,
      defaultCity: 'Łódź',
      defaultCountry: 'Poland',
      representedGalleries: [PORTFOLIO_FIXTURE_CANARIES.representedGallery],
    },
  };

  return {
    artworks,
    events: [exhibition],
    stacks,
    files,
    fileArtworks,
    artworkEvents,
    vaultProfile,
    artist: {
      bio: 'Malarz i twórca obiektów przestrzennych. Prace prezentowane m.in. w Example Gallery (Łódź).',
      contact: 'studio@example.invalid\nŁódź, Poland',
    },
    projectDescriptions: {
      [PORTFOLIO_FIXTURE_EXHIBITION_ID]: EXHIBITION_DESCRIPTION,
    },
    workDescriptions: {
      [WORK_IDS.w1]: M_TIER_POLISH_DESCRIPTION,
      [WORK_IDS.w2]: 'Krótki opis obrazu z wyraźną fakturą farby i chłodnym światłem znad Łodzi.',
      [WORK_IDS.w3]: '   \n\t  ',
      [WORK_IDS.w4]: L_TIER_DESCRIPTION,
      [WORK_IDS.w5]: XL_TIER_POLISH_DESCRIPTION,
      [WORK_IDS.w6]: 'Szybkie studium węglem na cienkim papierze bawełnianym bez ramy.',
      [WORK_IDS.w7]: '',
      [WORK_IDS.w8]: 'Niewielki szkic przygotowawczy wykonany ołówkiem.',
    },
    shotTexts,
    shotRefs,
    orderByFileId,
    exifOrientations,
  };
}

export function createPortfolioFixtureSnapshot(): Snapshot {
  return buildPortfolioSnapshot(createPortfolioFixtureCatalogue());
}

export function createPortfolioFixtureState(): { master: Master; versions: Version[] } {
  const catalogue = createPortfolioFixtureCatalogue();
  const snapshot = buildPortfolioSnapshot(catalogue);
  const leadShotId = snapshot.works[0]?.shots[0]?.id;

  const master: Master = {
    ...createDefaultMaster(snapshot.works.map((w) => w.id)),
    intro: {
      heading: 'Marcel Broodthaers — Portfolio',
      body: 'Wybrane prace z lat 2022–2025.',
      contact: 'studio@example.invalid',
      ...(leadShotId ? { shotId: leadShotId } : {}),
    },
    ...(catalogue.shotRefs ? { shotRefs: structuredClone(catalogue.shotRefs) } : {}),
  };

  const fullVersion = createDefaultVersion('full-portfolio', 'Full portfolio');
  const galleryVersion: Version = {
    ...createDefaultVersion('example-gallery-2025', 'Example Gallery 2025'),
    selection: {
      mode: 'chosen',
      ids: snapshot.works.slice(0, 4).map((w) => w.id),
    },
    settings: {
      background: '#F7F6F3',
    },
  };

  return { master, versions: [fullVersion, galleryVersion] };
}

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

function shuffleArray<T>(items: readonly T[], rng: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * Returns a copy of the fixture catalogue with every input array shuffled deterministically by `seed`.
 */
export function shufflePortfolioFixtureCatalogue(
  input: BuildPortfolioSnapshotInput,
  seed: number,
): BuildPortfolioSnapshotInput {
  const rng = seededRandom(seed);
  return {
    ...input,
    artworks: shuffleArray(input.artworks, rng),
    events: input.events ? shuffleArray(input.events, rng) : undefined,
    stacks: shuffleArray(input.stacks, rng).map((stack) => ({
      ...stack,
      files: shuffleArray(stack.files, rng),
    })),
    files: input.files ? shuffleArray(input.files, rng) : undefined,
    fileArtworks: input.fileArtworks ? shuffleArray(input.fileArtworks, rng) : undefined,
    artworkEvents: input.artworkEvents ? shuffleArray(input.artworkEvents, rng) : undefined,
  };
}
