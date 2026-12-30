import fs from 'node:fs';
import path from 'node:path';
import {
  BUILT_IN_LAYOUT_ROLES,
  customLayoutsDirPath,
  customizeLayout,
  discoverCustomLayouts,
  loadBuiltInLayouts,
  loadLayoutFromDir,
} from '../../core/layouts/loader';
import type { CustomLayoutEntry, LoadedLayout } from '../../core/layouts/types';
import { isValidLayoutId } from '../../core/portfolio/ids';
import type {
  Deck,
  DeckWarning,
  LayoutId,
  LayoutManifest,
  LayoutRole,
  TextTier,
} from '../../core/portfolio/types';
import { ensureDirInVault } from '../../core/vault/root-guard';
import type { PortfolioLayoutSummary } from '../../shared/ipc';
import { isPathStrictlyInside } from './images';

const VALID_ROLES = new Set<LayoutRole>(BUILT_IN_LAYOUT_ROLES);
const VALID_TIERS = new Set<TextTier>(['none', 'S', 'M', 'L', 'XL']);
const FALLBACK_LAYOUT_ID_RE = /^Layout "([a-z0-9][a-z0-9_-]*)" could not be found/;

export class PortfolioLayoutValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PortfolioLayoutValidationError';
  }
}

export class PortfolioLayoutPathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PortfolioLayoutPathError';
  }
}

interface BestEffortManifest {
  name?: string;
  role?: LayoutRole;
  variants?: string[];
  images?: { min: number; max: number };
  textTiers?: TextTier[];
}

function readBestEffortManifest(dirPath: string): BestEffortManifest {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dirPath, 'layout.json'), 'utf8')) as unknown;
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {};
    const rec = raw as Record<string, unknown>;
    const out: BestEffortManifest = {};
    if (typeof rec.name === 'string' && rec.name.trim().length > 0) {
      out.name = rec.name.trim();
    }
    if (typeof rec.role === 'string' && VALID_ROLES.has(rec.role as LayoutRole)) {
      out.role = rec.role as LayoutRole;
    }
    if (Array.isArray(rec.variants)) {
      const variants = rec.variants.filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
      if (variants.length > 0) out.variants = variants;
    }
    if (typeof rec.images === 'object' && rec.images !== null && !Array.isArray(rec.images)) {
      const img = rec.images as Record<string, unknown>;
      if (
        typeof img.min === 'number' &&
        Number.isInteger(img.min) &&
        typeof img.max === 'number' &&
        Number.isInteger(img.max) &&
        img.min >= 0 &&
        img.max >= img.min
      ) {
        out.images = { min: img.min, max: img.max };
      }
    }
    if (Array.isArray(rec.textTiers)) {
      const tiers = rec.textTiers.filter(
        (t): t is TextTier => typeof t === 'string' && VALID_TIERS.has(t as TextTier),
      );
      if (tiers.length > 0) out.textTiers = tiers;
    }
    return out;
  } catch {
    return {};
  }
}

export function summarizePortfolioLayouts(
  builtIns: Readonly<Record<LayoutRole, LoadedLayout>>,
  customEntries: readonly CustomLayoutEntry[],
): PortfolioLayoutSummary[] {
  const result: PortfolioLayoutSummary[] = [];
  for (const role of BUILT_IN_LAYOUT_ROLES) {
    const layout = builtIns[role];
    result.push({
      id: layout.id,
      name: layout.manifest.name,
      role: layout.manifest.role,
      variants: [...layout.manifest.variants],
      builtIn: true,
      valid: true,
      summary: 'Built-in Layout',
      issues: [],
      images: { ...layout.manifest.images },
      textTiers: [...layout.manifest.textTiers],
    });
  }
  for (const entry of customEntries) {
    if (entry.layout) {
      result.push({
        id: entry.id,
        name: entry.layout.manifest.name,
        role: entry.layout.manifest.role,
        variants: [...entry.layout.manifest.variants],
        builtIn: false,
        valid: entry.validation.valid,
        summary: entry.validation.summary,
        issues: entry.validation.issues.map((i) => ({ area: i.area, message: i.message })),
        images: { ...entry.layout.manifest.images },
        textTiers: [...entry.layout.manifest.textTiers],
      });
    } else {
      const fallback = readBestEffortManifest(entry.dirPath);
      result.push({
        id: entry.id,
        name: fallback.name ?? entry.id,
        role: fallback.role ?? 'opener',
        variants: fallback.variants ?? [],
        builtIn: false,
        valid: entry.validation.valid,
        summary: entry.validation.summary,
        issues: entry.validation.issues.map((i) => ({ area: i.area, message: i.message })),
        ...(fallback.images ? { images: fallback.images } : {}),
        ...(fallback.textTiers ? { textTiers: fallback.textTiers } : {}),
      });
    }
  }
  return result;
}

function stripSummaryPrefix(summary: string): string {
  return summary
    .replace(/^This Layout could not be used:\s*/i, '')
    .replace(/^This Layout could not be loaded:\s*/i, '')
    .trim();
}

export function enrichLayoutFallbackWarnings(
  warnings: readonly DeckWarning[],
  customEntries: readonly CustomLayoutEntry[],
  builtIns: Readonly<Record<LayoutRole, LoadedLayout>>,
  deck?: Deck,
): DeckWarning[] {
  const invalidById = new Map<LayoutId, CustomLayoutEntry>();
  for (const entry of customEntries) {
    if (!entry.validation.valid) {
      invalidById.set(entry.id, entry);
    }
  }
  if (invalidById.size === 0) return [...warnings];

  const slideById = new Map((deck?.slides ?? []).map((s) => [s.id, s]));

  return warnings.map((warning) => {
    if (warning.kind !== 'layout-fallback') return warning;
    const slide = warning.slideId ? slideById.get(warning.slideId) : undefined;
    const match = FALLBACK_LAYOUT_ID_RE.exec(warning.message);
    const layoutId = slide?.layoutId ?? match?.[1];
    if (!layoutId) return warning;

    const entry = invalidById.get(layoutId);
    if (!entry) return warning;

    const bestEffort = readBestEffortManifest(entry.dirPath);
    const role: LayoutRole = slide?.role ?? bestEffort.role ?? 'opener';
    const builtInName = builtIns[role].manifest.name;
    const displayName =
      bestEffort.name && bestEffort.name !== entry.id
        ? `“${bestEffort.name}” (${entry.id})`
        : `“${entry.id}”`;
    const reason = stripSummaryPrefix(entry.validation.summary) || 'It did not pass validation.';
    const reasonWithPeriod = reason.endsWith('.') ? reason : `${reason}.`;

    return {
      ...warning,
      message: `Custom Layout ${displayName} could not be used: ${reasonWithPeriod} TEKA used the built-in “${builtInName}” Layout instead.`,
    };
  });
}

export interface CustomizeVaultLayoutParams {
  vaultRoot: string;
  builtInDir: string;
  sourceRole: LayoutRole;
  sourceLayoutId?: string;
  newId: string;
  newName?: string;
}

export function customizeVaultLayout(params: CustomizeVaultLayoutParams): {
  layout: PortfolioLayoutSummary;
  layouts: PortfolioLayoutSummary[];
} {
  if (!VALID_ROLES.has(params.sourceRole)) {
    throw new PortfolioLayoutValidationError(
      'Choose a valid Layout role: Text + photo, Two photos, or One wide photo.',
    );
  }
  const newId = params.newId.trim();
  if (!isValidLayoutId(newId)) {
    throw new PortfolioLayoutValidationError(
      `Invalid Layout id "${newId}". Use lowercase letters, digits, "-" or "_".`,
    );
  }
  if (VALID_ROLES.has(newId as LayoutRole)) {
    throw new PortfolioLayoutValidationError(
      `"${newId}" is reserved for a built-in Layout. Choose a different name.`,
    );
  }

  const customRoot = customLayoutsDirPath(params.vaultRoot);
  const targetDir = path.join(customRoot, newId);
  if (!isPathStrictlyInside(customRoot, targetDir)) {
    throw new PortfolioLayoutValidationError('The new Layout folder must stay inside .teka/layouts/.');
  }
  if (fs.existsSync(targetDir)) {
    throw new PortfolioLayoutValidationError(`A custom Layout named "${newId}" already exists.`);
  }

  const sourceId = params.sourceLayoutId?.trim();
  if (sourceId && !VALID_ROLES.has(sourceId as LayoutRole)) {
    if (!isValidLayoutId(sourceId)) {
      throw new PortfolioLayoutValidationError(
        `Source Layout id "${sourceId}" is not valid.`,
      );
    }
    const sourceDir = path.join(customRoot, sourceId);
    if (!isPathStrictlyInside(customRoot, sourceDir)) {
      throw new PortfolioLayoutValidationError(
        'Source custom Layout must live inside .teka/layouts/.',
      );
    }
    const loadedSource = loadLayoutFromDir(sourceDir, { expectedId: sourceId, builtIn: false });
    if (!loadedSource.layout || !loadedSource.validation.valid) {
      throw new PortfolioLayoutValidationError(
        `Source Layout "${sourceId}" could not be copied: ${loadedSource.validation.summary}`,
      );
    }

    const builtInRole = loadBuiltInLayouts(params.builtInDir)[loadedSource.layout.manifest.role];
    ensureDirInVault(params.vaultRoot, targetDir);

    const manifest: LayoutManifest = {
      ...loadedSource.layout.manifest,
      id: newId,
      name: params.newName?.trim() || `${loadedSource.layout.manifest.name} (copy)`,
    };

    try {
      fs.writeFileSync(
        path.join(targetDir, 'layout.json'),
        `${JSON.stringify(manifest, null, 2)}\n`,
        'utf8',
      );
      fs.writeFileSync(path.join(targetDir, 'template.liquid'), loadedSource.layout.template, 'utf8');
      fs.writeFileSync(path.join(targetDir, 'style.css'), loadedSource.layout.style, 'utf8');
      const readme = loadedSource.layout.readme ?? builtInRole.readme;
      if (readme !== null) {
        fs.writeFileSync(path.join(targetDir, 'README.md'), readme, 'utf8');
      }

      const reloaded = loadLayoutFromDir(targetDir, { expectedId: newId, builtIn: false });
      if (!reloaded.layout || !reloaded.validation.valid) {
        throw new PortfolioLayoutValidationError(reloaded.validation.summary);
      }
    } catch (err) {
      fs.rmSync(targetDir, { recursive: true, force: true });
      if (err instanceof PortfolioLayoutValidationError) throw err;
      throw new PortfolioLayoutValidationError(
        err instanceof Error ? err.message : 'Could not create the custom Layout.',
      );
    }
  } else {
    try {
      customizeLayout({
        vaultRoot: params.vaultRoot,
        sourceRole: params.sourceRole,
        newId,
        newName: params.newName?.trim() || undefined,
        builtInDir: params.builtInDir,
      });
    } catch (err) {
      throw new PortfolioLayoutValidationError(
        err instanceof Error ? err.message : 'Could not create the custom Layout.',
      );
    }
  }

  const builtIns = loadBuiltInLayouts(params.builtInDir);
  const customEntries = discoverCustomLayouts(params.vaultRoot);
  const layouts = summarizePortfolioLayouts(builtIns, customEntries);
  const created = layouts.find((l) => l.id === newId);
  if (!created) {
    throw new PortfolioLayoutValidationError(
      `Custom Layout "${newId}" was written but could not be reloaded.`,
    );
  }
  return { layout: created, layouts };
}

export function resolveCustomLayoutFolder(vaultRoot: string, layoutId: string): string {
  if (typeof layoutId !== 'string' || layoutId.trim().length === 0 || layoutId.includes('\0')) {
    throw new PortfolioLayoutPathError('The custom Layout id is not valid.');
  }
  const trimmed = layoutId.trim();
  if (!isValidLayoutId(trimmed) || VALID_ROLES.has(trimmed as LayoutRole)) {
    throw new PortfolioLayoutPathError(
      'Only custom Layouts inside the vault can be opened from here.',
    );
  }
  const customRoot = customLayoutsDirPath(vaultRoot);
  const resolved = path.resolve(path.join(customRoot, trimmed));
  if (!isPathStrictlyInside(customRoot, resolved)) {
    throw new PortfolioLayoutPathError(
      'Only custom Layouts inside .teka/layouts/ can be opened from here.',
    );
  }
  let stats: fs.Stats;
  try {
    stats = fs.statSync(resolved);
  } catch {
    throw new PortfolioLayoutPathError(`Custom Layout folder "${trimmed}" could not be found.`);
  }
  if (!stats.isDirectory()) {
    throw new PortfolioLayoutPathError(`Custom Layout folder "${trimmed}" could not be found.`);
  }
  return resolved;
}
