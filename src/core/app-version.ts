import fs from 'node:fs';
import path from 'node:path';

declare const __TEKA_VERSION__: string | undefined;

let injectedAppVersion: string | null = null;
let cachedPackageVersion: string | null = null;

/** Injects the host application version (e.g. Electron's `app.getVersion()`) for history/provenance records. */
export function setAppVersion(version: string | null | undefined): void {
  const trimmed = typeof version === 'string' ? version.trim() : '';
  injectedAppVersion = trimmed || null;
  cachedPackageVersion = null;
}

export function readAppVersionFromPackageJson(): string {
  if (injectedAppVersion) return injectedAppVersion;
  if (typeof __TEKA_VERSION__ === 'string' && __TEKA_VERSION__.trim()) {
    return __TEKA_VERSION__.trim();
  }
  if (cachedPackageVersion) return cachedPackageVersion;

  let dir = __dirname;
  for (let depth = 0; depth < 8; depth += 1) {
    const candidate = path.join(dir, 'package.json');
    try {
      if (fs.existsSync(candidate)) {
        const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8')) as {
          name?: string;
          version?: string;
        };
        if (parsed.name === 'teka' && typeof parsed.version === 'string' && parsed.version.trim()) {
          cachedPackageVersion = parsed.version.trim();
          return cachedPackageVersion;
        }
      }
    } catch {
      // keep walking upward from module location
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return '0.0.0-unknown';
}
