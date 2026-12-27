/**
 * Release lookup: the newest published stable release that has files for this computer. GitHub's
 * single "latest" release may hold files for another operating system only.
 */
import {
  compareVersions,
  isNewerVersion,
  parseVersion,
  RELEASES_API_URL,
  RELEASES_URL,
  type UpdateMode,
} from '../../shared/updates';

/** How this build gets an update: it installs it itself, or sends the user to a download. */
export type ReleaseCheckMode = Exclude<UpdateMode, 'unsupported'>;

export interface ReleaseCandidate {
  version: string;
  downloadUrl?: string;
  htmlUrl?: string;
  /** In-place updates only: the release, and the generic feed electron-updater reads from it. */
  tag?: string;
  feedUrl?: string;
}

export interface ReleaseResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

export type ReleaseFetch = (
  url: string,
  init: { headers: Record<string, string>; signal?: AbortSignal },
) => Promise<ReleaseResponse>;

interface PlatformTarget {
  arch: string;
  platform: NodeJS.Platform;
  mode: ReleaseCheckMode;
}

type Asset = Record<string, unknown> & { name: string };

const REQUEST_TIMEOUT_MS = 15_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function releaseUrl(value: unknown): string | undefined {
  return typeof value === 'string' && value.startsWith(`${RELEASES_URL}/`) ? value : undefined;
}

function isMacAssetFor(name: string, extension: '.dmg' | '.zip', arch: string): boolean {
  if (!name.endsWith(extension)) return false;
  if (name.includes('universal')) return true;
  // electron-builder leaves the x64 file without an architecture suffix.
  return arch === 'arm64' ? name.includes('arm64') : !name.includes('arm64');
}

/** The version of a published stable release tagged `vX.Y.Z`, else null. */
function stableVersion(release: Record<string, unknown>): string | null {
  if (release.draft === true || release.prerelease === true) return null;
  const tag = release.tag_name;
  if (typeof tag !== 'string' || !tag.startsWith('v')) return null;
  return parseVersion(tag.slice(1)) ? tag.slice(1) : null;
}

/**
 * The candidate for this computer, or null when the release lacks a file it needs or was
 * withdrawn for this platform.
 */
function toCandidate(
  release: Record<string, unknown>,
  version: string,
  { arch, platform, mode }: PlatformTarget,
): ReleaseCandidate | null {
  const assets = (Array.isArray(release.assets) ? release.assets : []).filter(
    (asset): asset is Asset => isRecord(asset) && typeof asset.name === 'string',
  );
  const has = (matches: (name: string) => boolean): boolean =>
    assets.some((asset) => matches(asset.name));

  // A withdrawn release is offered in no mode, even while its files are still attached.
  const os = platform === 'darwin' ? 'mac' : platform;
  if (has((name) => name === `withdrawn-latest-${os}.yml`)) return null;

  let downloadUrl: string | undefined;
  let inPlace = false;
  if (platform === 'linux') {
    inPlace = true;
    if (!has((name) => name === 'latest-linux.yml')) return null;
    if (!has((name) => name.endsWith('x86_64.AppImage'))) return null;
  } else if (platform === 'darwin' && mode === 'in-place') {
    inPlace = true;
    if (!has((name) => name === 'latest-mac.yml')) return null;
    if (!has((name) => isMacAssetFor(name, '.zip', arch))) return null;
  } else if (platform === 'darwin') {
    const dmg = assets.find((asset) => isMacAssetFor(asset.name, '.dmg', arch));
    if (!dmg) return null;
    downloadUrl = releaseUrl(dmg.browser_download_url);
  } else {
    return null;
  }

  const tag = `v${version}`;
  const htmlUrl = releaseUrl(release.html_url);
  return {
    version,
    ...(downloadUrl ? { downloadUrl } : {}),
    ...(htmlUrl ? { htmlUrl } : {}),
    ...(inPlace ? { tag, feedUrl: `${RELEASES_URL}/download/${tag}/` } : {}),
  };
}

/**
 * The highest newer version with files for this computer, or null. The list may come in any
 * order. Network, HTTP and JSON failures throw.
 */
export async function checkLatestRelease(options: {
  fetch: ReleaseFetch;
  currentVersion: string;
  arch: string;
  platform: NodeJS.Platform;
  mode?: ReleaseCheckMode;
}): Promise<ReleaseCandidate | null> {
  const response = await options.fetch(RELEASES_API_URL, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'TEKA' },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`Release check failed with HTTP ${response.status}`);
  }
  const json = await response.json();
  if (!Array.isArray(json)) {
    throw new Error('Release check returned an unexpected answer');
  }
  const { arch, platform, mode = 'download-page' } = options;
  let newest: ReleaseCandidate | null = null;
  for (const release of json) {
    if (!isRecord(release)) continue;
    const version = stableVersion(release);
    if (!version || !isNewerVersion(version, options.currentVersion)) continue;
    if (newest && compareVersions(version, newest.version) <= 0) continue;
    newest = toCandidate(release, version, { arch, platform, mode }) ?? newest;
  }
  return newest;
}
