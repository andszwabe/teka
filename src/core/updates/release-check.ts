/** Release lookup for builds that cannot update themselves in place (unsigned macOS). */
import {
  isNewerVersion,
  LATEST_RELEASE_API_URL,
  parseVersion,
  RELEASES_URL,
} from '../../shared/updates';

export interface ReleaseCandidate {
  version: string;
  downloadUrl?: string;
  htmlUrl?: string;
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

const REQUEST_TIMEOUT_MS = 15_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function releaseUrl(value: unknown): string | undefined {
  return typeof value === 'string' && value.startsWith(`${RELEASES_URL}/`) ? value : undefined;
}

function isDmgFor(name: string, arch: string): boolean {
  if (!name.endsWith('.dmg')) return false;
  if (name.includes('universal')) return true;
  // electron-builder leaves the x64 dmg without an architecture suffix.
  return arch === 'arm64' ? name.includes('arm64') : !name.includes('arm64');
}

/**
 * Reads a GitHub `releases/latest` answer. Null for drafts, prereleases, tags other than
 * `vX.Y.Z`, and (on macOS) releases without a disk image for this architecture.
 */
export function pickReleaseForPlatform(
  json: unknown,
  arch: string,
  platform: NodeJS.Platform,
): ReleaseCandidate | null {
  if (!isRecord(json) || json.draft === true || json.prerelease === true) return null;
  const tag = json.tag_name;
  if (typeof tag !== 'string' || !tag.startsWith('v') || !parseVersion(tag.slice(1))) return null;

  let downloadUrl: string | undefined;
  if (platform === 'darwin') {
    const assets = Array.isArray(json.assets) ? json.assets : [];
    const dmg = assets.find(
      (asset): asset is Record<string, unknown> =>
        isRecord(asset) && typeof asset.name === 'string' && isDmgFor(asset.name, arch),
    );
    if (!dmg) return null;
    downloadUrl = releaseUrl(dmg.browser_download_url);
  }

  const htmlUrl = releaseUrl(json.html_url);
  return {
    version: tag.slice(1),
    ...(downloadUrl ? { downloadUrl } : {}),
    ...(htmlUrl ? { htmlUrl } : {}),
  };
}

/** A newer release for this machine, or null. Network, HTTP and JSON failures throw. */
export async function checkLatestRelease(options: {
  fetch: ReleaseFetch;
  currentVersion: string;
  arch: string;
  platform: NodeJS.Platform;
}): Promise<ReleaseCandidate | null> {
  const response = await options.fetch(LATEST_RELEASE_API_URL, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'TEKA' },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`Release check failed with HTTP ${response.status}`);
  }
  const json = await response.json();
  if (!isRecord(json)) {
    throw new Error('Release check returned an unexpected answer');
  }
  const release = pickReleaseForPlatform(json, options.arch, options.platform);
  return release && isNewerVersion(release.version, options.currentVersion) ? release : null;
}
