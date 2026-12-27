/** In-app update: shared types and pure logic. No Electron imports. */

export type UpdateMode = 'in-place' | 'download-page' | 'unsupported';

export type UpdatePhase =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'ready'
  | 'installing'
  | 'error';

export interface UpdateState {
  currentVersion: string;
  mode: UpdateMode;
  phase: UpdatePhase;
  version?: string;
  /** Download-page builds only: the offered release's disk image, or its page. */
  downloadUrl?: string;
  percent?: number;
  error?: string;
  checkedAt?: string;
  /** An ordinary quit also installs the update: always on macOS, on Linux once it is staged. */
  installsOnQuit?: boolean;
}

export type UpdateInstallResult =
  | { ok: true }
  | { ok: false; reason: 'busy' | 'not-ready' | 'not-writable' | 'error' };

export type UpdateAction =
  | { type: 'start-check' }
  | { type: 'check-abandoned' }
  | { type: 'up-to-date'; checkedAt: string }
  | { type: 'available'; version: string; checkedAt: string; downloadUrl?: string }
  | { type: 'download-start' }
  | { type: 'download-progress'; percent: number }
  | { type: 'download-done' }
  /** A download nobody asked for failed: the update is offered again, without an error. */
  | { type: 'download-abandoned' }
  /** Whether an ordinary quit installs the ready update. */
  | { type: 'install-on-quit'; enabled: boolean }
  | { type: 'install-start' }
  /** An install that was turned down before anything changed: the update stays ready. */
  | { type: 'install-refused'; message: string }
  | { type: 'error'; message: string };

export const TEKA_REPO = 'andszwabe/teka';
export const RELEASES_URL = `https://github.com/${TEKA_REPO}/releases`;
export const RELEASES_API_URL = `https://api.github.com/repos/${TEKA_REPO}/releases?per_page=100`;

/** True only for an address below TEKA's Releases page, after `..` segments are resolved. */
export function isReleaseUrl(value: unknown): value is string {
  if (typeof value !== 'string' || !URL.canParse(value)) return false;
  return new URL(value).href.startsWith(`${RELEASES_URL}/`);
}

export function updateReducer(state: UpdateState, action: UpdateAction): UpdateState {
  const base = {
    currentVersion: state.currentVersion,
    mode: state.mode,
    ...(state.installsOnQuit ? { installsOnQuit: true } : {}),
    ...(state.checkedAt ? { checkedAt: state.checkedAt } : {}),
  };
  const offer = {
    ...(state.version ? { version: state.version } : {}),
    ...(state.downloadUrl ? { downloadUrl: state.downloadUrl } : {}),
  };
  switch (action.type) {
    case 'start-check':
      return { ...base, phase: 'checking' };
    case 'check-abandoned':
      return { ...base, phase: 'idle' };
    case 'up-to-date':
      return { ...base, phase: 'up-to-date', checkedAt: action.checkedAt };
    case 'available':
      return {
        ...base,
        phase: 'available',
        version: action.version,
        checkedAt: action.checkedAt,
        ...(action.downloadUrl ? { downloadUrl: action.downloadUrl } : {}),
      };
    case 'download-start':
      return { ...base, ...offer, phase: 'downloading', percent: 0 };
    case 'download-progress': {
      if (state.phase !== 'downloading') return state;
      const percent = Number.isFinite(action.percent)
        ? Math.min(100, Math.max(0, action.percent))
        : 0;
      return { ...state, percent };
    }
    case 'download-done':
      return { ...base, ...offer, phase: 'ready' };
    case 'download-abandoned':
      if (state.phase !== 'downloading') return state;
      return { ...base, ...offer, phase: 'available' };
    case 'install-on-quit': {
      if (state.phase !== 'ready') return state;
      const next = { ...state };
      delete next.installsOnQuit;
      return action.enabled ? { ...next, installsOnQuit: true } : next;
    }
    case 'install-start':
      return { ...base, ...offer, phase: 'installing' };
    case 'install-refused':
      return { ...base, ...offer, phase: 'ready', error: action.message };
    case 'error':
      return { ...base, ...offer, phase: 'error', error: action.message };
  }
}

/** True while an operation owns the state, so a new check must not replace it. */
export function isUpdatePhaseBusy(phase: UpdatePhase): boolean {
  return phase === 'checking' || phase === 'downloading' || phase === 'installing';
}

const VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function parseVersion(value: string): [number, number, number] | null {
  const match = VERSION_PATTERN.exec(value);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

/** Strict `x.y.z` comparison: negative, zero or positive. Throws on anything else. */
export function compareVersions(a: string, b: string): number {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) {
    throw new Error(`Not an x.y.z version: ${left ? b : a}`);
  }
  for (let i = 0; i < 3; i += 1) {
    if (left[i] !== right[i]) return left[i] < right[i] ? -1 : 1;
  }
  return 0;
}

export function isNewerVersion(candidate: string, current: string): boolean {
  if (!parseVersion(candidate) || !parseVersion(current)) return false;
  return compareVersions(candidate, current) > 0;
}
