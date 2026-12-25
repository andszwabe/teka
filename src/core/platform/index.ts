import { LinuxPosixAdapter } from './linux';
import { MacOsPlatformAdapter } from './macos';
import type { PlatformAdapter, PlatformAdapterOptions } from './types';

export * from './types';
export { LinuxPosixAdapter, atomicMoveExdevSafe } from './linux';
export { MacOsPlatformAdapter } from './macos';

export function createDefaultPlatformAdapter(
  options: PlatformAdapterOptions = {},
): PlatformAdapter {
  if (process.platform === 'darwin') {
    return new MacOsPlatformAdapter(options);
  }
  return new LinuxPosixAdapter(options);
}
