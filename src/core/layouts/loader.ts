import fs from 'node:fs';
import path from 'node:path';
import { isValidLayoutId } from '../portfolio/ids';
import type { LayoutId, LayoutManifest, LayoutRole } from '../portfolio/types';
import { ensureDirInVault } from '../vault/root-guard';
import type { CustomLayoutEntry, LoadLayoutResult, LoadedLayout } from './types';
import { validateLayout, validateLayoutManifest } from './validate';

export const BUILT_IN_LAYOUT_ROLES: readonly LayoutRole[] = ['opener', 'pair', 'wide'];

interface FontFileSpec {
  file: string;
  weight: 400 | 500 | 600;
  style: 'normal' | 'italic';
  unicodeRange: string;
}

const UNICODE_RANGE_LATIN_EXT =
  'U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF';
const UNICODE_RANGE_LATIN =
  'U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD';

const INTER_FONT_SPECS: readonly FontFileSpec[] = [
  { file: 'inter-latin-ext-400-normal.woff2', weight: 400, style: 'normal', unicodeRange: UNICODE_RANGE_LATIN_EXT },
  { file: 'inter-latin-400-normal.woff2', weight: 400, style: 'normal', unicodeRange: UNICODE_RANGE_LATIN },
  { file: 'inter-latin-ext-400-italic.woff2', weight: 400, style: 'italic', unicodeRange: UNICODE_RANGE_LATIN_EXT },
  { file: 'inter-latin-400-italic.woff2', weight: 400, style: 'italic', unicodeRange: UNICODE_RANGE_LATIN },
  { file: 'inter-latin-ext-500-normal.woff2', weight: 500, style: 'normal', unicodeRange: UNICODE_RANGE_LATIN_EXT },
  { file: 'inter-latin-500-normal.woff2', weight: 500, style: 'normal', unicodeRange: UNICODE_RANGE_LATIN },
  { file: 'inter-latin-ext-600-normal.woff2', weight: 600, style: 'normal', unicodeRange: UNICODE_RANGE_LATIN_EXT },
  { file: 'inter-latin-600-normal.woff2', weight: 600, style: 'normal', unicodeRange: UNICODE_RANGE_LATIN },
];

const cachedFontCssByDir = new Map<string, string>();

export function resolveBuiltInLayoutsDir(overrideDir?: string): string {
  if (overrideDir) return path.resolve(overrideDir);

  const procResources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const candidates: string[] = [];
  if (process.env.TEKA_LAYOUTS_PATH) {
    candidates.push(process.env.TEKA_LAYOUTS_PATH);
  }
  if (process.env.TEKA_RESOURCES_PATH) {
    candidates.push(path.join(process.env.TEKA_RESOURCES_PATH, 'layouts'));
  }
  if (typeof procResources === 'string') {
    candidates.push(path.join(procResources, 'layouts'));
  }
  candidates.push(path.resolve(process.cwd(), 'resources', 'layouts'));
  if (typeof __dirname !== 'undefined') {
    candidates.push(path.resolve(__dirname, '..', '..', '..', 'resources', 'layouts'));
  }

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error('Could not locate built-in portfolio Layouts directory.');
}

function readUtf8Safe(filePath: string): { ok: true; content: string } | { ok: false; message: string } {
  try {
    return { ok: true, content: fs.readFileSync(filePath, 'utf8') };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      return { ok: false, message: `Missing file: ${path.basename(filePath)}.` };
    }
    return { ok: false, message: `Could not read ${path.basename(filePath)}.` };
  }
}

export function loadLayoutFromDir(
  dirPath: string,
  options: { expectedId?: LayoutId; builtIn?: boolean } = {},
): LoadLayoutResult {
  const resolvedDir = path.resolve(dirPath);
  const expectedId = options.expectedId ?? path.basename(resolvedDir);
  const builtIn = options.builtIn ?? false;

  const manifestFile = readUtf8Safe(path.join(resolvedDir, 'layout.json'));
  const templateFile = readUtf8Safe(path.join(resolvedDir, 'template.liquid'));
  const styleFile = readUtf8Safe(path.join(resolvedDir, 'style.css'));
  const readmeFile = readUtf8Safe(path.join(resolvedDir, 'README.md'));

  const fileIssues: Array<{ area: 'files' | 'manifest'; message: string }> = [];
  if (!manifestFile.ok) fileIssues.push({ area: 'files', message: manifestFile.message });
  if (!templateFile.ok) fileIssues.push({ area: 'files', message: templateFile.message });
  if (!styleFile.ok) fileIssues.push({ area: 'files', message: styleFile.message });

  if (!manifestFile.ok || !templateFile.ok || !styleFile.ok) {
    return {
      layout: null,
      validation: {
        valid: false,
        issues: fileIssues,
        summary: `This Layout could not be loaded: ${fileIssues.map((i) => i.message).join(' ')}`,
      },
    };
  }

  let rawManifest: unknown;
  try {
    rawManifest = JSON.parse(manifestFile.content);
  } catch {
    return {
      layout: null,
      validation: {
        valid: false,
        issues: [{ area: 'manifest', message: 'layout.json is not valid JSON.' }],
        summary: 'This Layout could not be loaded: layout.json is not valid JSON.',
      },
    };
  }

  const manifestResult = validateLayoutManifest(rawManifest, expectedId);
  if (!manifestResult.ok) {
    return {
      layout: null,
      validation: {
        valid: false,
        issues: manifestResult.issues,
        summary: `This Layout could not be loaded: ${manifestResult.issues.map((i) => i.message).join(' ')}`,
      },
    };
  }

  const layout: LoadedLayout = {
    id: manifestResult.manifest.id,
    dirPath: resolvedDir,
    builtIn,
    manifest: manifestResult.manifest,
    template: templateFile.content,
    style: styleFile.content,
    readme: readmeFile.ok ? readmeFile.content : null,
  };

  const validation = validateLayout(layout);
  return { layout: validation.valid ? layout : null, validation };
}

/** Loads and validates all three built-in Layouts (`opener`, `pair`, `wide`). */
export function loadBuiltInLayouts(builtInDir?: string): Record<LayoutRole, LoadedLayout> {
  const dir = resolveBuiltInLayoutsDir(builtInDir);
  const result = {} as Record<LayoutRole, LoadedLayout>;

  for (const role of BUILT_IN_LAYOUT_ROLES) {
    const loaded = loadLayoutFromDir(path.join(dir, role), {
      expectedId: role,
      builtIn: true,
    });
    if (!loaded.layout || !loaded.validation.valid) {
      throw new Error(`Built-in Layout "${role}" failed validation: ${loaded.validation.summary}`);
    }
    result[role] = loaded.layout;
  }

  return result;
}

export function customLayoutsDirPath(vaultRoot: string): string {
  return path.join(path.resolve(vaultRoot), '.teka', 'layouts');
}

/** Discovers and validates customised Layouts stored under `<vault>/.teka/layouts/`. */
export function discoverCustomLayouts(vaultRoot: string): CustomLayoutEntry[] {
  const dir = customLayoutsDirPath(vaultRoot);
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new Error(`Cannot read custom Layouts directory: ${dir}.`, { cause: err });
  }

  const sorted = entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && isValidLayoutId(entry.name))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  return sorted.map((entry) => {
    const entryDir = path.join(dir, entry.name);
    const loaded = loadLayoutFromDir(entryDir, { expectedId: entry.name, builtIn: false });
    return {
      id: entry.name,
      dirPath: entryDir,
      layout: loaded.layout,
      validation: loaded.validation,
    };
  });
}

export interface CustomizeLayoutOptions {
  vaultRoot: string;
  sourceRole: LayoutRole;
  newId: LayoutId;
  newName?: string;
  builtInDir?: string;
}

/** Copies a built-in Layout (including its README) to `<vault>/.teka/layouts/<newId>/`. */
export function customizeLayout(options: CustomizeLayoutOptions): LoadedLayout {
  if (!isValidLayoutId(options.newId)) {
    throw new Error(
      `Invalid Layout id "${options.newId}". Use lowercase letters, digits, "-" or "_".`,
    );
  }
  if (BUILT_IN_LAYOUT_ROLES.includes(options.newId as LayoutRole)) {
    throw new Error(
      `"${options.newId}" is reserved for a built-in Layout. Choose a different name.`,
    );
  }

  const builtIn = loadBuiltInLayouts(options.builtInDir)[options.sourceRole];
  const targetDir = path.join(customLayoutsDirPath(options.vaultRoot), options.newId);
  if (fs.existsSync(targetDir)) {
    throw new Error(`A custom Layout named "${options.newId}" already exists.`);
  }

  ensureDirInVault(options.vaultRoot, targetDir);

  const manifest: LayoutManifest = {
    ...builtIn.manifest,
    id: options.newId,
    name: options.newName?.trim() || `${builtIn.manifest.name} (custom)`,
  };

  fs.writeFileSync(
    path.join(targetDir, 'layout.json'),
    `${JSON.stringify(manifest, null, 2)}\n`,
    'utf8',
  );
  fs.writeFileSync(path.join(targetDir, 'template.liquid'), builtIn.template, 'utf8');
  fs.writeFileSync(path.join(targetDir, 'style.css'), builtIn.style, 'utf8');
  if (builtIn.readme !== null) {
    fs.writeFileSync(path.join(targetDir, 'README.md'), builtIn.readme, 'utf8');
  }

  const loaded = loadLayoutFromDir(targetDir, { expectedId: options.newId, builtIn: false });
  if (!loaded.layout || !loaded.validation.valid) {
    throw new Error(loaded.validation.summary);
  }
  return loaded.layout;
}

function resolveFontsDir(builtInDir?: string): string {
  const candidates: string[] = [];
  try {
    candidates.push(path.join(resolveBuiltInLayoutsDir(builtInDir), '_fonts'));
  } catch {
    // Fall back to renderer assets below.
  }
  candidates.push(path.resolve(process.cwd(), 'src', 'renderer', 'assets', 'fonts'));
  if (typeof __dirname !== 'undefined') {
    candidates.push(path.resolve(__dirname, '..', '..', 'renderer', 'assets', 'fonts'));
  }
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, INTER_FONT_SPECS[0].file))) {
      return candidate;
    }
  }
  throw new Error('Could not locate bundled Polish-capable Inter font files.');
}

/**
 * Returns deterministic inline `@font-face` rules for the bundled Inter font (SIL OFL 1.1),
 * covering Latin and Latin-Ext (full Polish diacritics) in weights 400, 500, and 600, including 400 italic.
 */
export function getBundledFontFaceCss(builtInDir?: string): string {
  const fontsDir = resolveFontsDir(builtInDir);
  const cached = cachedFontCssByDir.get(fontsDir);
  if (cached !== undefined) return cached;

  const blocks: string[] = [];
  for (const spec of INTER_FONT_SPECS) {
    const filePath = path.join(fontsDir, spec.file);
    const bytes = fs.readFileSync(filePath);
    const base64 = bytes.toString('base64');
    blocks.push(
      [
        '@font-face {',
        "  font-family: 'Inter';",
        `  font-style: ${spec.style};`,
        `  font-weight: ${spec.weight};`,
        '  font-display: block;',
        `  src: url('data:font/woff2;base64,${base64}') format('woff2');`,
        `  unicode-range: ${spec.unicodeRange};`,
        '}',
      ].join('\n'),
    );
  }

  const css = blocks.join('\n\n');
  cachedFontCssByDir.set(fontsDir, css);
  return css;
}
