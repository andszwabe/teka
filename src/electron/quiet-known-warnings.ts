/**
 * Silences warnings that are known-benign in this app, before any module that can emit them is loaded.
 *
 * `sharp` warns on every Linux Electron start-up that Electron's binaries "may be incompatible with sharp". We ship
 * sharp's own prebuilt libvips (`npmRebuild: false`) and the packaged app decodes every image in the delivery, so the
 * warning is noise in the artist's terminal — it is printed by sharp's loader, not by a failure. Import this module
 * FIRST in `main.ts`; ES module evaluation order is what guarantees it runs before `sharp` is required.
 */
const originalEmitWarning = process.emitWarning.bind(process);

const BENIGN_CODES = new Set(['SharpElectronLinux']);

process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
  const first = rest[0];
  const code =
    (typeof first === 'string' ? first : (first as { code?: string } | undefined)?.code) ??
    (warning instanceof Error ? (warning as NodeJS.ErrnoException).code : undefined);
  if (code && BENIGN_CODES.has(code)) return;
  return (originalEmitWarning as (...args: unknown[]) => void)(warning, ...rest);
}) as typeof process.emitWarning;

export {};
