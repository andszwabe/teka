import {
  isValidLayoutId,
  isValidShotId,
  isValidSlideId,
  isValidVersionId,
  isValidWorkId,
} from './ids';
import {
  normalizeAccent,
  PORTFOLIO_ACCENT_NONE,
  PORTFOLIO_ACCENT_TEKA,
} from '../../shared/accent';
import { NEW_PORTFOLIO_THEME_ID } from '../../shared/portfolio-themes';
import {
  DEFAULT_VERSION_ID,
  DEFAULT_VERSION_NAME,
  PORTFOLIO_SCHEMA_VERSION,
  type ImageFit,
  type Intro,
  type IntroOverride,
  type LayoutRole,
  type Master,
  type MasterSettingsOverride,
  type PageFormat,
  type PairPhotosMode,
  type RoleLayouts,
  type SelectionMode,
  type ShotId,
  type ShotIdentityRef,
  type ShotSettingsOverride,
  type SlideAdjustment,
  type SlideAnchor,
  type SlideId,
  type SlideKind,
  type SlideSettingsOverride,
  type TextSource,
  type Version,
  type VersionId,
  type VersionSelection,
  type WorkId,
} from './types';

export interface ValidationIssue {
  path: string;
  message: string;
}

export class PortfolioSchemaError extends Error {
  readonly issues: ValidationIssue[];

  constructor(message: string, issues: ValidationIssue[]) {
    super(message);
    this.name = 'PortfolioSchemaError';
    this.issues = issues;
  }
}

export class PortfolioNewerSchemaError extends Error {
  readonly filePath: string;
  readonly foundSchema: number;
  readonly supportedSchema: number;

  constructor(filePath: string, foundSchema: number, supportedSchema = PORTFOLIO_SCHEMA_VERSION) {
    super(
      `${filePath} was created by a newer version of TEKA (schema ${foundSchema}; this version supports up to ${supportedSchema}) and was opened read-only. Nothing was changed.`,
    );
    this.name = 'PortfolioNewerSchemaError';
    this.filePath = filePath;
    this.foundSchema = foundSchema;
    this.supportedSchema = supportedSchema;
  }
}

export class PortfolioCorruptFileError extends Error {
  readonly filePath: string;
  readonly backupPath: string | null;
  readonly issues: ValidationIssue[];

  constructor(
    filePath: string,
    backupPath: string | null,
    message: string,
    issues: ValidationIssue[] = [],
    cause?: unknown,
  ) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'PortfolioCorruptFileError';
    this.filePath = filePath;
    this.backupPath = backupPath;
    this.issues = issues;
  }
}

export class PortfolioConflictError extends Error {
  readonly filePath: string;

  constructor(filePath: string) {
    super(
      `${filePath} changed outside this view before saving. Reload the portfolio and try again; nothing was overwritten.`,
    );
    this.name = 'PortfolioConflictError';
    this.filePath = filePath;
  }
}

export type ParseResult<T> =
  | { ok: true; value: T; schema: number; readOnly: boolean; raw: Record<string, unknown> }
  | { ok: false; issues: ValidationIssue[] };

const PAGE_FORMATS = new Set<PageFormat>(['16:9', 'a4-landscape']);
const PAIR_MODES = new Set<PairPhotosMode>(['auto', 'never']);
const TEXT_SOURCES = new Set<TextSource>(['auto', 'photo', 'artwork']);
const IMAGE_FITS = new Set<ImageFit>(['contain', 'cover']);
const SELECTION_MODES = new Set<SelectionMode>(['follow', 'chosen']);
const LAYOUT_ROLES = new Set<LayoutRole>(['opener', 'pair', 'wide']);
const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const MAX_PHOTOS_PER_WORK_LIMIT = 50;

const MASTER_KEYS = new Set([
  'schema',
  'order',
  'excludedShots',
  'excludedWorks',
  'intro',
  'settings',
  'shotRefs',
]);
const INTRO_KEYS = new Set(['heading', 'body', 'contact', 'shotId', 'links']);
const SHOT_REF_KEYS = new Set(['documentIds', 'contentHashes', 'originalDocumentIds', 'pdqHashes']);
const VERSION_KEYS = new Set([
  'schema',
  'id',
  'name',
  'selection',
  'order',
  'hiddenShots',
  'intro',
  'settings',
  'slides',
  'shots',
]);
const SELECTION_KEYS = new Set(['mode', 'ids']);
const SLIDE_ADJUSTMENT_KEYS = new Set(['shots', 'settings', 'anchor']);
const SLIDE_ANCHOR_KEYS = new Set(['kind', 'sourceId', 'pageIndex', 'leadShotId']);
const SLIDE_KINDS = new Set<SlideKind>(['intro', 'project-opener', 'work', 'work-text', 'continuation']);
const LAYOUT_ROLE_KEYS = new Set<string>(LAYOUT_ROLES);

const SHOT_SETTING_KEYS = new Set([
  'showTitle',
  'showDescription',
  'showCaption',
  'textSource',
  'imageFit',
]);
const SLIDE_ONLY_KEYS = new Set(['background', 'layout', 'variant']);
const THEME_KEYS = ['theme', 'titleFont', 'bodyFont'] as const;
const PORTFOLIO_ONLY_KEYS = new Set([
  'pageFormat',
  'layouts',
  'pairPhotos',
  'maxPhotosPerWork',
  ...THEME_KEYS,
  'accent',
]);
const ALL_KNOWN_SETTING_KEYS = new Set([
  ...SHOT_SETTING_KEYS,
  ...SLIDE_ONLY_KEYS,
  ...PORTFOLIO_ONLY_KEYS,
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isSafeKey(key: string): boolean {
  return key !== '__proto__' && key !== 'constructor' && key !== 'prototype';
}

export function isValidHexColor(value: unknown): value is string {
  return typeof value === 'string' && HEX_COLOR_RE.test(value);
}

export function createDefaultMaster(initialOrder: readonly WorkId[] = []): Master {
  return {
    schema: PORTFOLIO_SCHEMA_VERSION,
    order: [...initialOrder],
    excludedShots: [],
    excludedWorks: [],
    intro: { heading: '', body: '', contact: '' },
    settings: { theme: NEW_PORTFOLIO_THEME_ID, accent: PORTFOLIO_ACCENT_TEKA },
  };
}

export function createDefaultVersion(
  id: VersionId = DEFAULT_VERSION_ID,
  name: string = DEFAULT_VERSION_NAME,
): Version {
  return {
    schema: PORTFOLIO_SCHEMA_VERSION,
    id,
    name,
    selection: { mode: 'follow', ids: [] },
    hiddenShots: [],
    settings: {},
    slides: {},
    shots: {},
  };
}

function formatIssueSummary(label: string, issues: readonly ValidationIssue[]): string {
  const detail = issues
    .slice(0, 5)
    .map((issue) => `${issue.path}: ${issue.message}`)
    .join('; ');
  const extra = issues.length > 5 ? ` (+${issues.length - 5} more)` : '';
  return `Invalid ${label}: ${detail}${extra}`;
}

export function assertNoIssues(label: string, issues: ValidationIssue[]): void {
  if (issues.length > 0) {
    throw new PortfolioSchemaError(formatIssueSummary(label, issues), issues);
  }
}

function copyUnknownKeys(
  target: Record<string, unknown>,
  source: Record<string, unknown> | undefined,
  knownKeys: ReadonlySet<string>,
): void {
  if (!source) return;
  for (const key of Object.keys(source)) {
    if (!isSafeKey(key) || knownKeys.has(key)) continue;
    target[key] = source[key];
  }
}

function validateStringArray(
  raw: unknown,
  fieldPath: string,
  check: (value: unknown) => value is string,
  itemLabel: string,
  issues: ValidationIssue[],
): string[] {
  if (!Array.isArray(raw)) {
    issues.push({ path: fieldPath, message: `Expected a list of ${itemLabel}.` });
    return [];
  }
  const out: string[] = [];
  raw.forEach((item, index) => {
    if (!check(item)) {
      issues.push({ path: `${fieldPath}[${index}]`, message: `Invalid ${itemLabel}.` });
    } else {
      out.push(item);
    }
  });
  return out;
}

function validateNonEmptyStringArray(
  raw: unknown,
  fieldPath: string,
  issues: ValidationIssue[],
): string[] {
  if (!Array.isArray(raw)) {
    issues.push({ path: fieldPath, message: 'Expected a list of text identifiers.' });
    return [];
  }
  const out: string[] = [];
  raw.forEach((item, index) => {
    if (typeof item !== 'string' || item.trim().length === 0) {
      issues.push({ path: `${fieldPath}[${index}]`, message: 'Expected a non-empty string.' });
    } else {
      out.push(item);
    }
  });
  return out;
}

function parseShotSettingsFields(
  raw: Record<string, unknown>,
  basePath: string,
  issues: ValidationIssue[],
): ShotSettingsOverride {
  const out: ShotSettingsOverride = {};
  if ('showTitle' in raw && raw.showTitle !== undefined) {
    if (typeof raw.showTitle !== 'boolean') {
      issues.push({ path: `${basePath}.showTitle`, message: 'Expected true or false.' });
    } else {
      out.showTitle = raw.showTitle;
    }
  }
  if ('showDescription' in raw && raw.showDescription !== undefined) {
    if (typeof raw.showDescription !== 'boolean') {
      issues.push({ path: `${basePath}.showDescription`, message: 'Expected true or false.' });
    } else {
      out.showDescription = raw.showDescription;
    }
  }
  if ('showCaption' in raw && raw.showCaption !== undefined) {
    if (typeof raw.showCaption !== 'boolean') {
      issues.push({ path: `${basePath}.showCaption`, message: 'Expected true or false.' });
    } else {
      out.showCaption = raw.showCaption;
    }
  }
  if ('textSource' in raw && raw.textSource !== undefined) {
    if (typeof raw.textSource !== 'string' || !TEXT_SOURCES.has(raw.textSource as TextSource)) {
      issues.push({
        path: `${basePath}.textSource`,
        message: 'Expected "auto", "photo", or "artwork".',
      });
    } else {
      out.textSource = raw.textSource as TextSource;
    }
  }
  if ('imageFit' in raw && raw.imageFit !== undefined) {
    if (typeof raw.imageFit !== 'string' || !IMAGE_FITS.has(raw.imageFit as ImageFit)) {
      issues.push({ path: `${basePath}.imageFit`, message: 'Expected "contain" or "cover".' });
    } else {
      out.imageFit = raw.imageFit as ImageFit;
    }
  }
  return out;
}

function parsePortfolioSettings(
  raw: unknown,
  basePath: string,
  levelLabel: string,
  issues: ValidationIssue[],
): MasterSettingsOverride {
  if (!isPlainObject(raw)) {
    issues.push({ path: basePath, message: 'Expected a settings object.' });
    return {};
  }

  for (const forbidden of ['layout', 'variant']) {
    if (forbidden in raw && raw[forbidden] !== undefined) {
      issues.push({
        path: `${basePath}.${forbidden}`,
        message: `"${forbidden}" can only be set on an individual slide, not on ${levelLabel}.`,
      });
    }
  }

  const out: MasterSettingsOverride = { ...parseShotSettingsFields(raw, basePath, issues) };

  if ('pageFormat' in raw && raw.pageFormat !== undefined) {
    if (typeof raw.pageFormat !== 'string' || !PAGE_FORMATS.has(raw.pageFormat as PageFormat)) {
      issues.push({
        path: `${basePath}.pageFormat`,
        message: 'Expected "16:9" or "a4-landscape".',
      });
    } else {
      out.pageFormat = raw.pageFormat as PageFormat;
    }
  }
  if ('pairPhotos' in raw && raw.pairPhotos !== undefined) {
    if (typeof raw.pairPhotos !== 'string' || !PAIR_MODES.has(raw.pairPhotos as PairPhotosMode)) {
      issues.push({ path: `${basePath}.pairPhotos`, message: 'Expected "auto" or "never".' });
    } else {
      out.pairPhotos = raw.pairPhotos as PairPhotosMode;
    }
  }
  if ('maxPhotosPerWork' in raw && raw.maxPhotosPerWork !== undefined) {
    const val = raw.maxPhotosPerWork;
    if (
      typeof val !== 'number' ||
      !Number.isInteger(val) ||
      val < 1 ||
      val > MAX_PHOTOS_PER_WORK_LIMIT
    ) {
      issues.push({
        path: `${basePath}.maxPhotosPerWork`,
        message: `Expected a whole number from 1 to ${MAX_PHOTOS_PER_WORK_LIMIT}.`,
      });
    } else {
      out.maxPhotosPerWork = val;
    }
  }
  if ('background' in raw && raw.background !== undefined) {
    if (!isValidHexColor(raw.background)) {
      issues.push({
        path: `${basePath}.background`,
        message: 'Expected a hex colour like "#FFFFFF" or "#111".',
      });
    } else {
      out.background = raw.background;
    }
  }
  if (raw.accent !== undefined) {
    const color = normalizeAccent(raw.accent);
    if (raw.accent === PORTFOLIO_ACCENT_TEKA || raw.accent === PORTFOLIO_ACCENT_NONE) {
      out.accent = raw.accent;
    } else if (color) {
      out.accent = color;
    } else {
      issues.push({
        path: `${basePath}.accent`,
        message: 'Expected "teka", "none" or a colour like "#2456c8".',
      });
    }
  }
  for (const key of THEME_KEYS) {
    const value = raw[key];
    if (value === undefined) continue;
    if (!isValidLayoutId(value)) {
      issues.push({
        path: `${basePath}.${key}`,
        message: 'Expected a lowercase name (letters, digits, "-" or "_").',
      });
    } else {
      out[key] = value;
    }
  }
  if ('layouts' in raw && raw.layouts !== undefined) {
    if (!isPlainObject(raw.layouts)) {
      issues.push({ path: `${basePath}.layouts`, message: 'Expected a role-to-layout object.' });
    } else {
      const layouts: Partial<RoleLayouts> = {};
      for (const role of Object.keys(raw.layouts)) {
        if (!LAYOUT_ROLES.has(role as LayoutRole)) continue;
        const layoutId = raw.layouts[role];
        if (layoutId === undefined) continue;
        if (!isValidLayoutId(layoutId)) {
          issues.push({
            path: `${basePath}.layouts.${role}`,
            message: 'Expected a lowercase layout slug (letters, digits, "-" or "_").',
          });
        } else {
          layouts[role as LayoutRole] = layoutId;
        }
      }
      if (Object.keys(layouts).length > 0) out.layouts = layouts;
    }
  }
  return out;
}

function parseSlideSettings(
  raw: unknown,
  basePath: string,
  issues: ValidationIssue[],
): SlideSettingsOverride {
  if (!isPlainObject(raw)) {
    issues.push({ path: basePath, message: 'Expected a slide settings object.' });
    return {};
  }

  for (const forbidden of PORTFOLIO_ONLY_KEYS) {
    if (forbidden in raw && raw[forbidden] !== undefined) {
      issues.push({
        path: `${basePath}.${forbidden}`,
        message: `"${forbidden}" can only be set on Master or Version, not on a slide.`,
      });
    }
  }

  const out: SlideSettingsOverride = { ...parseShotSettingsFields(raw, basePath, issues) };

  if ('background' in raw && raw.background !== undefined) {
    if (!isValidHexColor(raw.background)) {
      issues.push({
        path: `${basePath}.background`,
        message: 'Expected a hex colour like "#FFFFFF" or "#111".',
      });
    } else {
      out.background = raw.background;
    }
  }
  if ('layout' in raw && raw.layout !== undefined) {
    if (raw.layout !== 'auto' && !isValidLayoutId(raw.layout)) {
      issues.push({
        path: `${basePath}.layout`,
        message: 'Expected "auto" or a valid layout slug.',
      });
    } else {
      out.layout = raw.layout;
    }
  }
  if ('variant' in raw && raw.variant !== undefined) {
    if (typeof raw.variant !== 'string' || raw.variant.trim().length === 0) {
      issues.push({
        path: `${basePath}.variant`,
        message: 'Expected "auto" or a non-empty variant name.',
      });
    } else {
      out.variant = raw.variant;
    }
  }
  return out;
}

function parseShotSettings(
  raw: unknown,
  basePath: string,
  issues: ValidationIssue[],
): ShotSettingsOverride {
  if (!isPlainObject(raw)) {
    issues.push({ path: basePath, message: 'Expected a shot settings object.' });
    return {};
  }

  for (const forbidden of [...PORTFOLIO_ONLY_KEYS, ...SLIDE_ONLY_KEYS]) {
    if (forbidden in raw && raw[forbidden] !== undefined) {
      issues.push({
        path: `${basePath}.${forbidden}`,
        message: `"${forbidden}" cannot be set on an individual photo.`,
      });
    }
  }

  return parseShotSettingsFields(raw, basePath, issues);
}

function parseIntro(raw: unknown, issues: ValidationIssue[]): Intro {
  if (!isPlainObject(raw)) {
    issues.push({ path: 'intro', message: 'Expected an intro object.' });
    return { heading: '', body: '', contact: '' };
  }
  const heading = typeof raw.heading === 'string' ? raw.heading : '';
  const body = typeof raw.body === 'string' ? raw.body : '';
  const contact = typeof raw.contact === 'string' ? raw.contact : '';
  if (typeof raw.heading !== 'string') {
    issues.push({ path: 'intro.heading', message: 'Expected text.' });
  }
  if (typeof raw.body !== 'string') {
    issues.push({ path: 'intro.body', message: 'Expected text.' });
  }
  if (typeof raw.contact !== 'string') {
    issues.push({ path: 'intro.contact', message: 'Expected text.' });
  }
  const out: Intro = { heading, body, contact };
  if ('shotId' in raw && raw.shotId !== undefined) {
    if (!isValidShotId(raw.shotId)) {
      issues.push({ path: 'intro.shotId', message: 'Invalid shot id.' });
    } else {
      out.shotId = raw.shotId;
    }
  }
  const links = raw.links;
  if (links !== undefined) {
    if (isPlainObject(links) && links.mode === 'auto') {
      out.links = { mode: 'auto' };
    } else if (
      isPlainObject(links) &&
      links.mode === 'custom' &&
      Array.isArray(links.ids) &&
      links.ids.every((id): id is string => typeof id === 'string' && id.length > 0)
    ) {
      out.links = { mode: 'custom', ids: [...links.ids] };
    } else {
      issues.push({ path: 'intro.links', message: 'Expected a choice of links.' });
    }
  }
  return out;
}

function parseIntroOverride(raw: unknown, issues: ValidationIssue[]): IntroOverride {
  if (!isPlainObject(raw)) {
    issues.push({ path: 'intro', message: 'Expected an intro override object.' });
    return {};
  }
  const out: IntroOverride = {};
  for (const key of ['heading', 'body', 'contact'] as const) {
    if (key in raw && raw[key] !== undefined) {
      if (typeof raw[key] !== 'string') {
        issues.push({ path: `intro.${key}`, message: 'Expected text.' });
      } else {
        out[key] = raw[key];
      }
    }
  }
  if ('shotId' in raw && raw.shotId !== undefined) {
    if (raw.shotId === null) {
      out.shotId = null;
    } else if (!isValidShotId(raw.shotId)) {
      issues.push({ path: 'intro.shotId', message: 'Expected a valid shot id or null.' });
    } else {
      out.shotId = raw.shotId;
    }
  }
  return out;
}

function parseShotRefs(
  raw: unknown,
  issues: ValidationIssue[],
): Record<ShotId, ShotIdentityRef> {
  if (!isPlainObject(raw)) {
    issues.push({ path: 'shotRefs', message: 'Expected a shotRefs object.' });
    return {};
  }
  const out: Record<ShotId, ShotIdentityRef> = {};
  for (const shotId of Object.keys(raw)) {
    if (!isSafeKey(shotId)) continue;
    if (!isValidShotId(shotId)) {
      issues.push({ path: `shotRefs.${shotId}`, message: 'Invalid shot id key.' });
      continue;
    }
    const entry = raw[shotId];
    if (!isPlainObject(entry)) {
      issues.push({ path: `shotRefs.${shotId}`, message: 'Expected a shot identity ref object.' });
      continue;
    }
    const ref: ShotIdentityRef = {};
    if ('documentIds' in entry && entry.documentIds !== undefined) {
      ref.documentIds = validateNonEmptyStringArray(
        entry.documentIds,
        `shotRefs.${shotId}.documentIds`,
        issues,
      );
    }
    if ('contentHashes' in entry && entry.contentHashes !== undefined) {
      ref.contentHashes = validateNonEmptyStringArray(
        entry.contentHashes,
        `shotRefs.${shotId}.contentHashes`,
        issues,
      );
    }
    if ('originalDocumentIds' in entry && entry.originalDocumentIds !== undefined) {
      ref.originalDocumentIds = validateNonEmptyStringArray(
        entry.originalDocumentIds,
        `shotRefs.${shotId}.originalDocumentIds`,
        issues,
      );
    }
    if ('pdqHashes' in entry && entry.pdqHashes !== undefined) {
      ref.pdqHashes = validateNonEmptyStringArray(
        entry.pdqHashes,
        `shotRefs.${shotId}.pdqHashes`,
        issues,
      );
    }
    out[shotId] = ref;
  }
  return out;
}

function checkSchemaNumber(raw: Record<string, unknown>, issues: ValidationIssue[]): number | null {
  const schema = raw.schema;
  if (typeof schema !== 'number' || !Number.isInteger(schema) || schema < 1) {
    issues.push({ path: 'schema', message: 'Expected a positive whole schema version number.' });
    return null;
  }
  return schema;
}

function parseMasterInternal(raw: unknown): ParseResult<Master> {
  if (!isPlainObject(raw)) {
    return {
      ok: false,
      issues: [{ path: '$', message: 'Portfolio master must be a JSON object.' }],
    };
  }

  const issues: ValidationIssue[] = [];
  const schema = checkSchemaNumber(raw, issues);
  if (schema === null) {
    return { ok: false, issues };
  }

  if (schema > PORTFOLIO_SCHEMA_VERSION) {
    const discarded: ValidationIssue[] = [];
    const order =
      'order' in raw ? validateStringArray(raw.order, 'order', isValidWorkId, 'work id', discarded) : [];
    const excludedShots =
      'excludedShots' in raw
        ? validateStringArray(raw.excludedShots, 'excludedShots', isValidShotId, 'shot id', discarded)
        : [];
    const excludedWorks =
      raw.excludedWorks !== undefined
        ? validateStringArray(raw.excludedWorks, 'excludedWorks', isValidWorkId, 'work id', discarded)
        : undefined;
    const intro = 'intro' in raw ? parseIntro(raw.intro, discarded) : { heading: '', body: '', contact: '' };
    const settings =
      'settings' in raw ? parsePortfolioSettings(raw.settings, 'settings', 'Master', discarded) : {};
    const shotRefs = 'shotRefs' in raw ? parseShotRefs(raw.shotRefs, discarded) : undefined;
    const value: Master = {
      schema,
      order,
      excludedShots,
      ...(excludedWorks !== undefined ? { excludedWorks } : {}),
      intro,
      settings,
      ...(shotRefs ? { shotRefs } : {}),
    };
    return { ok: true, value, schema, readOnly: true, raw };
  }

  const order = validateStringArray(raw.order, 'order', isValidWorkId, 'work id', issues);
  const excludedShots = validateStringArray(
    raw.excludedShots,
    'excludedShots',
    isValidShotId,
    'shot id',
    issues,
  );
  const excludedWorks =
    raw.excludedWorks !== undefined
      ? validateStringArray(raw.excludedWorks, 'excludedWorks', isValidWorkId, 'work id', issues)
      : undefined;
  const intro = parseIntro(raw.intro, issues);
  const settings = parsePortfolioSettings(raw.settings, 'settings', 'Master', issues);
  const shotRefs =
    'shotRefs' in raw && raw.shotRefs !== undefined
      ? parseShotRefs(raw.shotRefs, issues)
      : undefined;

  if (issues.length > 0) return { ok: false, issues };
  const value: Master = {
    schema,
    order,
    excludedShots,
    ...(excludedWorks !== undefined ? { excludedWorks } : {}),
    intro,
    settings,
    ...(shotRefs !== undefined ? { shotRefs } : {}),
  };
  return { ok: true, value, schema, readOnly: false, raw };
}

function parseVersionInternal(raw: unknown, expectedId?: VersionId): ParseResult<Version> {
  if (!isPlainObject(raw)) {
    return {
      ok: false,
      issues: [{ path: '$', message: 'Portfolio version must be a JSON object.' }],
    };
  }

  const issues: ValidationIssue[] = [];
  const schema = checkSchemaNumber(raw, issues);
  if (schema === null) {
    return { ok: false, issues };
  }

  if (schema > PORTFOLIO_SCHEMA_VERSION) {
    const discarded: ValidationIssue[] = [];
    const id = isValidVersionId(raw.id) ? raw.id : (expectedId ?? DEFAULT_VERSION_ID);
    const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name : id;
    const selection: VersionSelection = isPlainObject(raw.selection)
      ? {
          mode:
            typeof raw.selection.mode === 'string' &&
            SELECTION_MODES.has(raw.selection.mode as SelectionMode)
              ? (raw.selection.mode as SelectionMode)
              : 'follow',
          ids: validateStringArray(
            raw.selection.ids ?? [],
            'selection.ids',
            isValidWorkId,
            'work id',
            discarded,
          ),
        }
      : { mode: 'follow', ids: [] };
    const order =
      'order' in raw && raw.order !== undefined
        ? validateStringArray(raw.order, 'order', isValidWorkId, 'work id', discarded)
        : undefined;
    const hiddenShots =
      'hiddenShots' in raw
        ? validateStringArray(raw.hiddenShots, 'hiddenShots', isValidShotId, 'shot id', discarded)
        : [];
    const intro =
      'intro' in raw && raw.intro !== undefined ? parseIntroOverride(raw.intro, discarded) : undefined;
    const settings =
      'settings' in raw ? parsePortfolioSettings(raw.settings, 'settings', 'Version', discarded) : {};
    const slides = isPlainObject(raw.slides) ? parseSlidesMap(raw.slides, discarded) : {};
    const shots = isPlainObject(raw.shots) ? parseShotsMap(raw.shots, discarded) : {};
    const value: Version = {
      schema,
      id,
      name,
      selection,
      ...(order !== undefined ? { order } : {}),
      hiddenShots,
      ...(intro !== undefined ? { intro } : {}),
      settings,
      slides,
      shots,
    };
    return { ok: true, value, schema, readOnly: true, raw };
  }

  let id = DEFAULT_VERSION_ID;
  if (!isValidVersionId(raw.id)) {
    issues.push({
      path: 'id',
      message: 'Expected a lowercase version slug (letters, digits, "-" or "_").',
    });
  } else {
    id = raw.id;
    if (expectedId !== undefined && id !== expectedId) {
      issues.push({
        path: 'id',
        message: `Version id "${id}" does not match filename "${expectedId}".`,
      });
    }
  }

  let name = '';
  if (typeof raw.name !== 'string' || raw.name.trim().length === 0) {
    issues.push({ path: 'name', message: 'Expected a non-empty version name.' });
  } else {
    name = raw.name;
  }

  let selection: VersionSelection = { mode: 'follow', ids: [] };
  if (!isPlainObject(raw.selection)) {
    issues.push({ path: 'selection', message: 'Expected a selection object.' });
  } else {
    const mode = raw.selection.mode;
    if (typeof mode !== 'string' || !SELECTION_MODES.has(mode as SelectionMode)) {
      issues.push({ path: 'selection.mode', message: 'Expected "follow" or "chosen".' });
    }
    const ids = validateStringArray(
      raw.selection.ids,
      'selection.ids',
      isValidWorkId,
      'work id',
      issues,
    );
    selection = {
      mode: SELECTION_MODES.has(mode as SelectionMode) ? (mode as SelectionMode) : 'follow',
      ids,
    };
  }

  const order =
    'order' in raw && raw.order !== undefined
      ? validateStringArray(raw.order, 'order', isValidWorkId, 'work id', issues)
      : undefined;

  const hiddenShots = validateStringArray(
    raw.hiddenShots,
    'hiddenShots',
    isValidShotId,
    'shot id',
    issues,
  );

  const intro =
    'intro' in raw && raw.intro !== undefined ? parseIntroOverride(raw.intro, issues) : undefined;

  const settings = parsePortfolioSettings(raw.settings, 'settings', 'Version', issues);

  const slides = isPlainObject(raw.slides)
    ? parseSlidesMap(raw.slides, issues)
    : (issues.push({ path: 'slides', message: 'Expected a slides object.' }), {});

  const shots = isPlainObject(raw.shots)
    ? parseShotsMap(raw.shots, issues)
    : (issues.push({ path: 'shots', message: 'Expected a shots object.' }), {});

  if (issues.length > 0) return { ok: false, issues };

  const value: Version = {
    schema,
    id,
    name,
    selection,
    ...(order !== undefined ? { order } : {}),
    hiddenShots,
    ...(intro !== undefined ? { intro } : {}),
    settings,
    slides,
    shots,
  };
  return { ok: true, value, schema, readOnly: false, raw };
}

function parseSlideAnchor(
  raw: unknown,
  basePath: string,
  issues: ValidationIssue[],
): SlideAnchor | undefined {
  if (!isPlainObject(raw)) {
    issues.push({ path: basePath, message: 'Expected a slide anchor object.' });
    return undefined;
  }

  let kind: SlideKind = 'work';
  if (typeof raw.kind !== 'string' || !SLIDE_KINDS.has(raw.kind as SlideKind)) {
    issues.push({
      path: `${basePath}.kind`,
      message: 'Expected "intro", "project-opener", "work", "work-text", or "continuation".',
    });
  } else {
    kind = raw.kind as SlideKind;
  }

  let sourceId = '';
  if (!isValidWorkId(raw.sourceId)) {
    issues.push({ path: `${basePath}.sourceId`, message: 'Invalid slide anchor source id.' });
  } else {
    sourceId = raw.sourceId;
  }

  const anchor: SlideAnchor = { kind, sourceId };

  if ('pageIndex' in raw && raw.pageIndex !== undefined) {
    if (
      typeof raw.pageIndex !== 'number' ||
      !Number.isInteger(raw.pageIndex) ||
      raw.pageIndex < 0
    ) {
      issues.push({
        path: `${basePath}.pageIndex`,
        message: 'Expected a non-negative whole page index.',
      });
    } else {
      anchor.pageIndex = raw.pageIndex;
    }
  }

  if ('leadShotId' in raw && raw.leadShotId !== undefined) {
    if (raw.leadShotId === null) {
      anchor.leadShotId = null;
    } else if (!isValidShotId(raw.leadShotId)) {
      issues.push({
        path: `${basePath}.leadShotId`,
        message: 'Expected a valid shot id or null.',
      });
    } else {
      anchor.leadShotId = raw.leadShotId;
    }
  }

  return anchor;
}

function parseSlidesMap(
  raw: Record<string, unknown>,
  issues: ValidationIssue[],
): Record<SlideId, SlideAdjustment> {
  const out: Record<SlideId, SlideAdjustment> = {};
  for (const slideId of Object.keys(raw)) {
    if (!isSafeKey(slideId)) continue;
    if (!isValidSlideId(slideId)) {
      issues.push({ path: `slides.${slideId}`, message: 'Invalid slide id key.' });
      continue;
    }
    const entry = raw[slideId];
    if (!isPlainObject(entry)) {
      issues.push({ path: `slides.${slideId}`, message: 'Expected a slide adjustment object.' });
      continue;
    }
    const shots = validateStringArray(
      entry.shots,
      `slides.${slideId}.shots`,
      isValidShotId,
      'shot id',
      issues,
    );
    const settings = parseSlideSettings(entry.settings, `slides.${slideId}.settings`, issues);
    const anchor =
      'anchor' in entry && entry.anchor !== undefined
        ? parseSlideAnchor(entry.anchor, `slides.${slideId}.anchor`, issues)
        : undefined;
    out[slideId] = anchor !== undefined ? { shots, settings, anchor } : { shots, settings };
  }
  return out;
}

function parseShotsMap(
  raw: Record<string, unknown>,
  issues: ValidationIssue[],
): Record<ShotId, ShotSettingsOverride> {
  const out: Record<ShotId, ShotSettingsOverride> = {};
  for (const shotId of Object.keys(raw)) {
    if (!isSafeKey(shotId)) continue;
    if (!isValidShotId(shotId)) {
      issues.push({ path: `shots.${shotId}`, message: 'Invalid shot id key.' });
      continue;
    }
    out[shotId] = parseShotSettings(raw[shotId], `shots.${shotId}`, issues);
  }
  return out;
}

export function parseMaster(raw: unknown): ParseResult<Master> {
  return parseMasterInternal(raw);
}

export function parseVersion(raw: unknown, expectedId?: VersionId): ParseResult<Version> {
  return parseVersionInternal(raw, expectedId);
}

export function validateMaster(master: unknown): ValidationIssue[] {
  const result = parseMasterInternal(master);
  if (!result.ok) return result.issues;
  if (result.schema !== PORTFOLIO_SCHEMA_VERSION) {
    return [
      {
        path: 'schema',
        message: `Expected schema ${PORTFOLIO_SCHEMA_VERSION}, got ${result.schema}.`,
      },
    ];
  }
  return [];
}

export function validateVersion(version: unknown): ValidationIssue[] {
  const result = parseVersionInternal(version);
  if (!result.ok) return result.issues;
  if (result.schema !== PORTFOLIO_SCHEMA_VERSION) {
    return [
      {
        path: 'schema',
        message: `Expected schema ${PORTFOLIO_SCHEMA_VERSION}, got ${result.schema}.`,
      },
    ];
  }
  return [];
}

function serializePortfolioSettings(
  settings: MasterSettingsOverride,
  existingRaw: unknown,
): Record<string, unknown> {
  const existing = isPlainObject(existingRaw) ? existingRaw : undefined;
  const out: Record<string, unknown> = {};
  copyUnknownKeys(out, existing, ALL_KNOWN_SETTING_KEYS);

  if (settings.pageFormat !== undefined) out.pageFormat = settings.pageFormat;
  if (settings.layouts !== undefined) {
    const existingLayouts = existing && isPlainObject(existing.layouts) ? existing.layouts : undefined;
    const layoutsOut: Record<string, unknown> = {};
    copyUnknownKeys(layoutsOut, existingLayouts, LAYOUT_ROLE_KEYS);
    for (const role of LAYOUT_ROLES) {
      if (settings.layouts[role] !== undefined) layoutsOut[role] = settings.layouts[role];
    }
    if (Object.keys(layoutsOut).length > 0) out.layouts = layoutsOut;
  }
  if (settings.pairPhotos !== undefined) out.pairPhotos = settings.pairPhotos;
  if (settings.maxPhotosPerWork !== undefined) out.maxPhotosPerWork = settings.maxPhotosPerWork;
  if (settings.background !== undefined) out.background = settings.background;
  for (const key of THEME_KEYS) {
    if (settings[key] !== undefined) out[key] = settings[key];
  }
  if (settings.accent !== undefined) out.accent = settings.accent;
  if (settings.showTitle !== undefined) out.showTitle = settings.showTitle;
  if (settings.showDescription !== undefined) out.showDescription = settings.showDescription;
  if (settings.showCaption !== undefined) out.showCaption = settings.showCaption;
  if (settings.textSource !== undefined) out.textSource = settings.textSource;
  if (settings.imageFit !== undefined) out.imageFit = settings.imageFit;
  return out;
}

function serializeShotSettings(
  settings: ShotSettingsOverride,
  existingRaw: unknown,
): Record<string, unknown> {
  const existing = isPlainObject(existingRaw) ? existingRaw : undefined;
  const out: Record<string, unknown> = {};
  copyUnknownKeys(out, existing, ALL_KNOWN_SETTING_KEYS);

  if (settings.showTitle !== undefined) out.showTitle = settings.showTitle;
  if (settings.showDescription !== undefined) out.showDescription = settings.showDescription;
  if (settings.showCaption !== undefined) out.showCaption = settings.showCaption;
  if (settings.textSource !== undefined) out.textSource = settings.textSource;
  if (settings.imageFit !== undefined) out.imageFit = settings.imageFit;
  return out;
}

function serializeSlideSettings(
  settings: SlideSettingsOverride,
  existingRaw: unknown,
): Record<string, unknown> {
  const existing = isPlainObject(existingRaw) ? existingRaw : undefined;
  const out = serializeShotSettings(settings, existing);
  if (settings.background !== undefined) out.background = settings.background;
  if (settings.layout !== undefined) out.layout = settings.layout;
  if (settings.variant !== undefined) out.variant = settings.variant;
  return out;
}

/**
 * Serializes `Master` to a plain JSON object while preserving unknown keys from `existingRaw`
 * at root and inside nested known objects (`intro`, `settings`, `settings.layouts`, `shotRefs[id]`).
 * Known optional keys omitted from `master` are deleted from the serialized output.
 */
export function serializeMaster(
  master: Master,
  existingRaw?: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  copyUnknownKeys(out, existingRaw, MASTER_KEYS);

  out.schema = master.schema;
  out.order = [...master.order];
  out.excludedShots = [...master.excludedShots];
  if (master.excludedWorks !== undefined) out.excludedWorks = [...master.excludedWorks];

  const introOut: Record<string, unknown> = {};
  copyUnknownKeys(
    introOut,
    existingRaw && isPlainObject(existingRaw.intro) ? existingRaw.intro : undefined,
    INTRO_KEYS,
  );
  introOut.heading = master.intro.heading;
  introOut.body = master.intro.body;
  introOut.contact = master.intro.contact;
  if (master.intro.shotId !== undefined) introOut.shotId = master.intro.shotId;
  if (master.intro.links !== undefined) introOut.links = structuredClone(master.intro.links);
  out.intro = introOut;

  out.settings = serializePortfolioSettings(master.settings, existingRaw?.settings);

  if (master.shotRefs !== undefined) {
    const existingRefs =
      existingRaw && isPlainObject(existingRaw.shotRefs) ? existingRaw.shotRefs : undefined;
    const refsOut: Record<string, unknown> = {};
    for (const shotId of Object.keys(master.shotRefs)) {
      if (!isSafeKey(shotId)) continue;
      const ref = master.shotRefs[shotId];
      const existingEntry =
        existingRefs && isPlainObject(existingRefs[shotId]) ? existingRefs[shotId] : undefined;
      const entryOut: Record<string, unknown> = {};
      copyUnknownKeys(entryOut, existingEntry, SHOT_REF_KEYS);
      if (ref.documentIds !== undefined) entryOut.documentIds = [...ref.documentIds];
      if (ref.contentHashes !== undefined) entryOut.contentHashes = [...ref.contentHashes];
      if (ref.originalDocumentIds !== undefined) {
        entryOut.originalDocumentIds = [...ref.originalDocumentIds];
      }
      if (ref.pdqHashes !== undefined) {
        entryOut.pdqHashes = [...ref.pdqHashes];
      }
      refsOut[shotId] = entryOut;
    }
    out.shotRefs = refsOut;
  }

  return out;
}

/**
 * Serializes `Version` to a plain JSON object while preserving unknown keys from `existingRaw`
 * at root and inside nested known objects (`selection`, `intro`, `settings`, `settings.layouts`,
 * `slides[id]`, `slides[id].settings`, `shots[id]`).
 * Known optional keys omitted from `version` are deleted from the serialized output.
 */
export function serializeVersion(
  version: Version,
  existingRaw?: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  copyUnknownKeys(out, existingRaw, VERSION_KEYS);

  out.schema = version.schema;
  out.id = version.id;
  out.name = version.name;

  const selectionOut: Record<string, unknown> = {};
  copyUnknownKeys(
    selectionOut,
    existingRaw && isPlainObject(existingRaw.selection) ? existingRaw.selection : undefined,
    SELECTION_KEYS,
  );
  selectionOut.mode = version.selection.mode;
  selectionOut.ids = [...version.selection.ids];
  out.selection = selectionOut;

  if (version.order !== undefined) out.order = [...version.order];
  out.hiddenShots = [...version.hiddenShots];

  if (version.intro !== undefined) {
    const introOut: Record<string, unknown> = {};
    copyUnknownKeys(
      introOut,
      existingRaw && isPlainObject(existingRaw.intro) ? existingRaw.intro : undefined,
      INTRO_KEYS,
    );
    if (version.intro.heading !== undefined) introOut.heading = version.intro.heading;
    if (version.intro.body !== undefined) introOut.body = version.intro.body;
    if (version.intro.contact !== undefined) introOut.contact = version.intro.contact;
    if (version.intro.shotId !== undefined) introOut.shotId = version.intro.shotId;
    out.intro = introOut;
  }

  out.settings = serializePortfolioSettings(version.settings, existingRaw?.settings);

  const existingSlides =
    existingRaw && isPlainObject(existingRaw.slides) ? existingRaw.slides : undefined;
  const slidesOut: Record<string, unknown> = {};
  for (const slideId of Object.keys(version.slides)) {
    if (!isSafeKey(slideId)) continue;
    const adj = version.slides[slideId];
    const existingAdj =
      existingSlides && isPlainObject(existingSlides[slideId]) ? existingSlides[slideId] : undefined;
    const adjOut: Record<string, unknown> = {};
    copyUnknownKeys(adjOut, existingAdj, SLIDE_ADJUSTMENT_KEYS);
    adjOut.shots = [...adj.shots];
    adjOut.settings = serializeSlideSettings(adj.settings, existingAdj?.settings);
    if (adj.anchor !== undefined) {
      const anchorOut: Record<string, unknown> = {};
      copyUnknownKeys(
        anchorOut,
        existingAdj && isPlainObject(existingAdj.anchor) ? existingAdj.anchor : undefined,
        SLIDE_ANCHOR_KEYS,
      );
      anchorOut.kind = adj.anchor.kind;
      anchorOut.sourceId = adj.anchor.sourceId;
      if (adj.anchor.pageIndex !== undefined) anchorOut.pageIndex = adj.anchor.pageIndex;
      if (adj.anchor.leadShotId !== undefined) anchorOut.leadShotId = adj.anchor.leadShotId;
      adjOut.anchor = anchorOut;
    }
    slidesOut[slideId] = adjOut;
  }
  out.slides = slidesOut;

  const existingShots =
    existingRaw && isPlainObject(existingRaw.shots) ? existingRaw.shots : undefined;
  const shotsOut: Record<string, unknown> = {};
  for (const shotId of Object.keys(version.shots)) {
    if (!isSafeKey(shotId)) continue;
    shotsOut[shotId] = serializeShotSettings(version.shots[shotId], existingShots?.[shotId]);
  }
  out.shots = shotsOut;

  return out;
}
