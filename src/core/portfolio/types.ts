/**
 * Shared contracts for TEKA's Portfolio builder (Master, Version, Settings, Snapshot, Deck, Layout).
 *
 * Identity contract:
 * - `WorkId`: the artwork's permanent `artworkInvNo` (`Iptc4xmpExt:AOSourceInvNo`). Survives renames/moves.
 * - `ProjectId`: the event/exhibition's permanent `eventId` (`XMP-teka:EventID`, e.g. `ev_<uuid>`).
 * - `ShotId`: content-derived stable ID (`sh_<16hex>`), never path-based `buildShotKey`. Derived from
 *   metadata-invariant `imageDataHash` (or RAW `headTailHash`, `xmpDocId`, `originalDocumentId`), and
 *   optionally anchored in `Master.shotRefs` so adjustments survive in-place pixel retouching and
 *   adding master/web siblings. See `ids.ts`.
 * - `SlideId`: deterministic hash (`sl_<16hex>`) of `(kind, sourceId, leadShotId, pageIndex?)`.
 *   Retained once pinned in `Version.slides`.
 * - `VersionId`: filename-safe lowercase slug matching `/^[a-z0-9][a-z0-9_-]{0,63}$/`.
 * - `LayoutId`: filename-safe lowercase slug matching `/^[a-z0-9][a-z0-9_-]{0,63}$/`.
 */

import type { IntroLink, IntroLinkSelection } from '../../shared/portfolio-intro';
import type { PortfolioFontId } from '../../shared/portfolio-themes';

export const PORTFOLIO_SCHEMA_VERSION = 1;

export const DEFAULT_VERSION_ID: VersionId = 'full-portfolio';
export const DEFAULT_VERSION_NAME = 'Full portfolio';

/** Permanent artwork inventory identifier (`Iptc4xmpExt:AOSourceInvNo`). */
export type WorkId = string;

/** Permanent event/exhibition identifier (`XMP-teka:EventID`). */
export type ProjectId = string;

/** Durable content-derived shot identifier (`sh_<16hex>` or validated custom stable ID). */
export type ShotId = string;

/** Deterministic slide identifier (`sl_<16hex>`), retained once pinned. */
export type SlideId = string;

/** Filename-safe portfolio version slug (`/^[a-z0-9][a-z0-9_-]{0,63}$/`). */
export type VersionId = string;

/** Filename-safe layout identifier (`/^[a-z0-9][a-z0-9_-]{0,63}$/`). */
export type LayoutId = string;

export type PageFormat = '16:9' | 'a4-landscape';
export type LayoutRole = 'opener' | 'pair' | 'wide';
export type PairPhotosMode = 'auto' | 'never';
export type TextSource = 'auto' | 'photo' | 'artwork';
export type ImageFit = 'contain' | 'cover';
export type Orientation = 'vertical' | 'square' | 'horizontal';
export type TextTier = 'none' | 'S' | 'M' | 'L' | 'XL';
export type SlideKind = 'intro' | 'project-opener' | 'work' | 'work-text' | 'continuation';
export type SelectionMode = 'follow' | 'chosen';
export type SettingSource = 'default' | 'master' | 'version' | 'slide' | 'shot';

export type RoleLayouts = Record<LayoutRole, LayoutId>;

/** Settings configurable down to the Shot level. */
export interface ShotSettings {
  showTitle: boolean;
  showDescription: boolean;
  showCaption: boolean;
  textSource: TextSource;
  imageFit: ImageFit;
}

/** Settings configurable at the Slide level (adds background, layout, and variant). */
export interface SlideSettings extends ShotSettings {
  background: string;
  layout: 'auto' | LayoutId;
  variant: 'auto' | string;
}

/** Full resolved portfolio settings inherited across Master -> Version. */
export interface Settings extends ShotSettings {
  pageFormat: PageFormat;
  layouts: RoleLayouts;
  pairPhotos: PairPhotosMode;
  maxPhotosPerWork: number;
  background: string;
  /** Theme id. Text rather than a fixed list, so an unknown one falls back instead of failing. */
  theme: string;
  /**
   * Colour of the first slide's title: `teka` follows TEKA's accent colour, `none` is no colour,
   * or `#rrggbb`. Portfolios saved before this choice existed have none stored and stay uncoloured.
   */
  accent: string;
  /** Own font choices on top of the Theme. */
  titleFont?: string;
  bodyFont?: string;
}

export type VersionSettingsOverride = Partial<Omit<Settings, 'layouts'>> & {
  layouts?: Partial<RoleLayouts>;
};
export type MasterSettingsOverride = VersionSettingsOverride;
export type SlideSettingsOverride = Partial<SlideSettings>;
export type ShotSettingsOverride = Partial<ShotSettings>;

export interface ResolvedValue<T> {
  value: T;
  source: SettingSource;
}

export const DEFAULT_LAYOUTS: Readonly<RoleLayouts> = {
  opener: 'opener',
  pair: 'pair',
  wide: 'wide',
};

export const DEFAULT_SETTINGS: Readonly<Settings> = {
  pageFormat: '16:9',
  layouts: DEFAULT_LAYOUTS,
  pairPhotos: 'auto',
  maxPhotosPerWork: 8,
  background: '#FFFFFF',
  theme: 'classic',
  accent: 'none',
  showTitle: true,
  showDescription: true,
  showCaption: true,
  textSource: 'auto',
  imageFit: 'contain',
};

/**
 * Minimal structural subset of `FileRecord` used to compute or match durable `ShotId`s
 * without depending on paths or database schema changes.
 */
export interface ShotIdentityFile {
  imageRole?: string;
  imageDataHash?: string | null;
  headTailHash?: string | null;
  xmpDocId?: string | null;
  originalDocumentId?: string | null;
  pdq?: string | Uint8Array | null;
}

/**
 * Durable identity anchors stored in `Master.shotRefs` (never paths).
 * Matches retouched or expanded shots back to their original `ShotId`.
 */
export interface ShotIdentityRef {
  documentIds?: string[];
  contentHashes?: string[];
  originalDocumentIds?: string[];
  pdqHashes?: string[];
}

export interface Intro {
  heading: string;
  body: string;
  /** The artist's own contact text. When not blank it is shown instead of the links. */
  contact: string;
  shotId?: ShotId;
  /** Which links from Me to show. Absent means the suggested ones. */
  links?: IntroLinkSelection;
}

/** Version intro override; `shotId: null` explicitly clears an inherited Master intro photo. */
export interface IntroOverride {
  heading?: string;
  body?: string;
  contact?: string;
  shotId?: ShotId | null;
}

export interface Master {
  schema: number;
  order: WorkId[];
  excludedShots: ShotId[];
  /**
   * Works left out of every version, with all their photos, including ones added later.
   * Absent means the file was saved before works could be left out; `[]` means nothing is left out.
   */
  excludedWorks?: WorkId[];
  intro: Intro;
  settings: MasterSettingsOverride;
  shotRefs?: Record<ShotId, ShotIdentityRef>;
}

export interface VersionSelection {
  mode: SelectionMode;
  ids: WorkId[];
}

export interface SlideAnchor {
  kind: SlideKind;
  sourceId: string;
  pageIndex?: number;
  leadShotId?: ShotId | null;
}

export interface SlideAdjustment {
  shots: ShotId[];
  settings: SlideSettingsOverride;
  anchor?: SlideAnchor;
}

export interface Version {
  schema: number;
  id: VersionId;
  name: string;
  selection: VersionSelection;
  order?: WorkId[];
  hiddenShots: ShotId[];
  intro?: IntroOverride;
  settings: VersionSettingsOverride;
  slides: Record<SlideId, SlideAdjustment>;
  shots: Record<ShotId, ShotSettingsOverride>;
}

/* -------------------------------------------------------------------------- */
/* Pipeline contracts (consumed by P2 Snapshot, P4 Composer, P5 Layouts, P6)  */
/* -------------------------------------------------------------------------- */

export interface SnapshotShot {
  id: ShotId;
  order: number | null;
  isCover: boolean;
  width: number;
  height: number;
  ratio: number;
  orientation: Orientation;
  variant: string | null;
  title: string | null;
  description: string | null;
  caption: string | null;
  /** Content-keyed web file lookup handle (never an absolute filesystem path). */
  imageKey: string;
}

export interface SnapshotWork {
  id: WorkId;
  projectIds: ProjectId[];
  title: string;
  titleSecondary?: string | null;
  creators: string[];
  year: string | null;
  medium: string | null;
  dimensions: string | null;
  caption: string | null;
  description: string | null;
  shots: SnapshotShot[];
}

export interface SnapshotProject {
  id: ProjectId;
  title: string;
  year: string | null;
  openingDate: string | null;
  closingDate: string | null;
  venue: string | null;
  city: string | null;
  country: string | null;
  description: string | null;
  workIds: WorkId[];
}

export interface SnapshotArtist {
  name: string;
  bio: string | null;
  contact: string | null;
  /** Only the links this Master shows; unchosen ones never reach a snapshot. */
  links?: IntroLink[];
  /** Set when the artist profile was there but could not be read. */
  profileUnreadable?: boolean;
}

/** Renderer-safe, allowlisted catalogue snapshot (no private fields, GPS, or absolute paths). */
export interface Snapshot {
  schema: number;
  artist: SnapshotArtist;
  projects: SnapshotProject[];
  works: SnapshotWork[];
}

export interface DeckText {
  title?: string;
  description?: string;
  contact?: string;
  year?: string | null;
  meta?: string | null;
}

export interface DeckImage {
  shotId: ShotId;
  workId?: WorkId;
  src: string;
  alt: string;
  ratio: number;
  orientation: Orientation;
  fit: ImageFit;
  title?: string;
  description?: string;
  caption?: string;
  showTitle: boolean;
  showDescription: boolean;
  showCaption: boolean;
}

export interface DeckTheme {
  background: string;
  foreground: string;
  format: PageFormat;
  /** The chosen title colour before it is made readable; only the first slide has one. */
  titleAccent?: string;
}

export interface DeckSlide {
  id: SlideId;
  kind: SlideKind;
  sourceId: string;
  role: LayoutRole;
  layoutId: LayoutId;
  variant: string;
  tier: TextTier;
  pinned: boolean;
  pageIndex: number;
  text: DeckText;
  images: DeckImage[];
  theme: DeckTheme;
}

export type DeckWarningKind =
  | 'work-without-photos'
  | 'work-omitted'
  | 'photos-capped'
  | 'missing-intro-photo'
  | 'artist-profile-unreadable'
  | 'orphaned-pin'
  | 'missing-shot-in-pin'
  | 'layout-fallback'
  | 'theme-fallback'
  | 'text-overflow';

export interface DeckWarning {
  kind: DeckWarningKind;
  message: string;
  slideId?: SlideId;
  workId?: WorkId;
  shotId?: ShotId;
}

export interface FitCheckHint {
  slideId: SlideId;
  fontSizeStep?: number;
  forceSplit?: boolean;
  overflows?: boolean;
}

export interface Deck {
  schema: number;
  versionId: VersionId;
  versionName: string;
  format: PageFormat;
  slides: DeckSlide[];
  warnings: DeckWarning[];
  /** Fonts of the portfolio's Theme. Absent means Inter throughout. */
  fonts?: { title: PortfolioFontId; body: PortfolioFontId };
}

export interface LayoutManifest {
  schema: number;
  id: LayoutId;
  name: string;
  role: LayoutRole;
  variants: string[];
  images: { min: number; max: number };
  textTiers: TextTier[];
}
