import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MAX_FONT_BYTES, readFontFile } from './font-file';

/** A font installed on this computer, with the files TEKA can copy. */
export interface ComputerFont {
  family: string;
  files: string[];
}

export interface ComputerFontOptions {
  platform?: NodeJS.Platform;
  /** Folders to look in when the system cannot list its fonts itself. */
  dirs?: readonly string[];
  /** `fc-list` output as `file<TAB>family` lines, or null when it is not available. */
  fcList?: () => Promise<string | null>;
}

const FONT_FILE = /\.(ttf|otf|woff2)$/i;

function defaultDirs(platform: NodeJS.Platform): string[] {
  const home = os.homedir();
  if (platform === 'darwin') {
    return ['/System/Library/Fonts', '/Library/Fonts', path.join(home, 'Library', 'Fonts')];
  }
  return ['/usr/share/fonts', '/usr/local/share/fonts', path.join(home, '.local', 'share', 'fonts'), path.join(home, '.fonts')];
}

function runFcList(): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      'fc-list',
      ['--format', '%{file}\t%{family}\n'],
      { timeout: 15_000, maxBuffer: 16 * 1024 * 1024 },
      (err, stdout) => resolve(err ? null : stdout),
    );
  });
}

async function scan(dirs: readonly string[]): Promise<Array<[string, string]>> {
  const found: Array<[string, string]> = [];
  for (const dir of dirs) {
    let names: string[];
    try {
      names = await fs.promises.readdir(dir, { recursive: true });
    } catch {
      continue;
    }
    for (const name of names) {
      if (!FONT_FILE.test(name)) continue;
      const file = path.join(dir, name);
      try {
        if ((await fs.promises.stat(file)).size > MAX_FONT_BYTES) continue;
        found.push([file, readFontFile(await fs.promises.readFile(file)).family]);
      } catch {
        // A font TEKA cannot use is simply not offered.
      }
    }
  }
  return found;
}

/** Installed fonts by family name. Empty when this computer's fonts cannot be found. */
export async function listComputerFonts(options: ComputerFontOptions = {}): Promise<ComputerFont[]> {
  const platform = options.platform ?? process.platform;
  const output = platform === 'linux' ? await (options.fcList ?? runFcList)() : null;
  const pairs: Array<[string, string]> = output
    ? output.split('\n').flatMap((line): Array<[string, string]> => {
        const [file, families] = line.split('\t');
        const family = families?.split(',')[0]?.trim();
        return file && family && FONT_FILE.test(file) ? [[file, family]] : [];
      })
    : await scan(options.dirs ?? defaultDirs(platform));

  const byFamily = new Map<string, Set<string>>();
  for (const [file, family] of pairs) {
    byFamily.set(family, (byFamily.get(family) ?? new Set()).add(file));
  }
  return [...byFamily]
    .map(([family, files]) => ({ family, files: [...files].sort() }))
    .sort((a, b) => a.family.localeCompare(b.family));
}
