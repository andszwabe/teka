import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { foldToLatin } from '../../shared/name-key';
import {
  ADDED_FONT_PREFIX,
  type AddedFont,
  type AddedFontId,
  type AddFontsResult,
} from '../../shared/portfolio-themes';
import { readJson, writeJsonAtomic } from '../import-session/atomic-json';
import { FontFileError, MAX_FONT_BYTES, readFontFile, type FontFormat } from './font-file';

/**
 * Fonts added on this computer: copies in app data plus one small registry. They are never written
 * to the vault, a website kit or anywhere that syncs.
 */

export interface RegisteredFace {
  fontId: AddedFontId;
  family: string;
  style: string;
  fullName: string;
  weight: number;
  weightMax?: number;
  italic: boolean;
  serif: boolean;
  /** Missing on faces saved before TEKA recorded it; read as normal. */
  width?: number;
  format: FontFormat;
  /** Name inside the fonts folder. */
  fileName: string;
  bytes: number;
  sha256: string;
  /** Where it came from, without the folder path. */
  source: { kind: 'file' | 'computer'; label: string };
  addedAt: string;
}

interface Registry {
  schemaVersion: 1;
  faces: RegisteredFace[];
}

/** An added font whose files are all in place, ready to be put into a page. */
export interface RenderFont extends AddedFont {
  faces: Array<Pick<RegisteredFace, 'weight' | 'weightMax' | 'italic' | 'format' | 'sha256'> & { path: string }>;
}

const REGISTRY_FILE = 'index.json';
const DAMAGED_LIST =
  'TEKA could not read its list of added fonts, so it changed nothing. Restart TEKA and try again.';

/** Lowercase and short, because a portfolio saves `added-<slug>` as an ordinary setting name. */
function slugOf(family: string): string {
  const words = foldToLatin(family)
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .join('-')
    .slice(0, 48);
  // Names with letters TEKA cannot spell in Latin get a stable code so two never share one id.
  const lossy = /[^\p{ASCII}]/u.test(foldToLatin(family)) || !words;
  if (!lossy) return words;
  const hash = crypto.createHash('sha256').update(family, 'utf8').digest('hex').slice(0, 8);
  return words ? `${words}-${hash}` : `font-${hash}`;
}

export function addedFontId(family: string): AddedFontId {
  return `${ADDED_FONT_PREFIX}${slugOf(family)}`;
}

export class FontStore {
  private readonly dir: string;

  constructor(dataBaseDir: string) {
    this.dir = path.join(dataBaseDir, 'fonts');
  }

  /** Throws a plain sentence when the registry cannot be read; it is then left as it is. */
  private read(): Registry {
    try {
      const registry = readJson<Registry>(path.join(this.dir, REGISTRY_FILE));
      if (registry === null) return { schemaVersion: 1, faces: [] };
      if (registry.schemaVersion === 1 && Array.isArray(registry.faces)) return registry;
    } catch (cause) {
      throw new Error(DAMAGED_LIST, { cause });
    }
    throw new Error(DAMAGED_LIST);
  }

  private write(registry: Registry): void {
    writeJsonAtomic(path.join(this.dir, REGISTRY_FILE), registry);
  }

  private faceInPlace(face: RegisteredFace): boolean {
    try {
      const file = path.join(this.dir, path.basename(face.fileName));
      fs.accessSync(file, fs.constants.R_OK);
      return fs.statSync(file).size === face.bytes;
    } catch {
      return false;
    }
  }

  /** Every added font, including ones whose file has gone. Never throws: a bad list shows as empty. */
  list(): AddedFont[] {
    let registry: Registry;
    try {
      registry = this.read();
    } catch (err) {
      console.warn('[TEKA] Added fonts could not be listed:', err);
      return [];
    }
    const byId = new Map<AddedFontId, RegisteredFace[]>();
    for (const face of registry.faces) byId.set(face.fontId, [...(byId.get(face.fontId) ?? []), face]);
    return [...byId]
      .map(([id, faces]): AddedFont => {
        const missing = !faces.every((face) => this.faceInPlace(face));
        return {
          id,
          name: faces[0].family,
          family: `teka-added-${id.slice(ADDED_FONT_PREFIX.length)}`,
          generic: faces[0].serif ? 'serif' : 'sans-serif',
          italic: faces.some((face) => face.italic),
          missing,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** The added fonts that can be used now. */
  usable(): RenderFont[] {
    const fonts = this.list().filter((font) => !font.missing);
    if (fonts.length === 0) return [];
    const { faces } = this.read();
    return fonts.map((font) => ({
      ...font,
      faces: faces
        .filter((face) => face.fontId === font.id)
        .sort((a, b) => Number(a.italic) - Number(b.italic) || a.weight - b.weight)
        .map((face) => ({
          path: path.join(this.dir, path.basename(face.fileName)),
          weight: face.weight,
          ...(face.weightMax !== undefined ? { weightMax: face.weightMax } : {}),
          italic: face.italic,
          format: face.format,
          sha256: face.sha256,
        })),
    }));
  }

  /** Copies font files into app data. Each file succeeds or is refused on its own. */
  addFiles(filePaths: readonly string[], kind: 'file' | 'computer'): AddFontsResult {
    const registry = this.read();
    const added = new Set<string>();
    const already = new Set<string>();
    const problems: string[] = [];
    const passedOver = new Set<string>();

    for (const source of filePaths) {
      const label = path.basename(source);
      let data: Buffer;
      try {
        const stat = fs.statSync(source);
        if (!stat.isFile() || stat.size > MAX_FONT_BYTES) {
          problems.push(`${label}: This is not a font file TEKA can use. Choose a .ttf, .otf or .woff2 file.`);
          continue;
        }
        data = fs.readFileSync(source);
      } catch {
        problems.push(`${label}: TEKA could not open this file, so it was not added. Check that it is still there.`);
        continue;
      }

      try {
        const info = readFontFile(data);
        const sha256 = crypto.createHash('sha256').update(data).digest('hex');
        const fontId = addedFontId(info.family);
        const fileName = `${slugOf(info.family)}-${info.weight}${info.italic ? 'i' : ''}-${sha256.slice(0, 12)}.${info.format}`;
        const same = registry.faces.find((face) => face.sha256 === sha256);
        if (same && this.faceInPlace(same)) {
          already.add(same.family);
          continue;
        }
        // One face per weight and slant: keep the one closest to normal width.
        const fromNormal = (width = 5): number => Math.abs(width - 5);
        const closer = registry.faces.some(
          (face) =>
            face.fontId === fontId &&
            face.weight === info.weight &&
            face.italic === info.italic &&
            fromNormal(face.width) < fromNormal(info.width) &&
            this.faceInPlace(face),
        );
        if (closer) {
          passedOver.add(info.family);
          continue;
        }

        fs.mkdirSync(this.dir, { recursive: true });
        const target = path.join(this.dir, fileName);
        const temp = `${target}.tmp-${crypto.randomUUID()}`;
        try {
          fs.writeFileSync(temp, data);
          fs.renameSync(temp, target);
        } finally {
          fs.rmSync(temp, { force: true });
        }

        // A newer file for the same weight and slant takes the older one's place.
        const replaced = registry.faces.filter(
          (face) =>
            face.sha256 === sha256 ||
            (face.fontId === fontId && face.weight === info.weight && face.italic === info.italic),
        );
        registry.faces = registry.faces.filter((face) => !replaced.includes(face));
        registry.faces.push({
          fontId,
          ...info,
          fileName,
          bytes: data.length,
          sha256,
          source: { kind, label },
          addedAt: new Date().toISOString(),
        });
        this.write(registry);
        for (const old of replaced) {
          if (old.fileName !== fileName) fs.rmSync(path.join(this.dir, path.basename(old.fileName)), { force: true });
        }
        added.add(info.family);
      } catch (err) {
        if (err instanceof FontFileError) {
          problems.push(`${label}: ${err.message}`);
        } else {
          console.warn('[TEKA] Could not add font:', err);
          problems.push(`${label}: TEKA could not save this font. Check that the computer has free space, then try again.`);
        }
      }
    }

    for (const family of passedOver) if (!added.has(family)) already.add(family);

    return { added: [...added], already: [...already], problems };
  }

  /** Removes TEKA's copies. The files the person chose are untouched. */
  remove(id: string): boolean {
    const registry = this.read();
    const gone = registry.faces.filter((face) => face.fontId === id);
    if (gone.length === 0) return false;
    registry.faces = registry.faces.filter((face) => face.fontId !== id);
    this.write(registry);
    for (const face of gone) fs.rmSync(path.join(this.dir, path.basename(face.fileName)), { force: true });
    return true;
  }
}
