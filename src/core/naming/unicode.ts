/**
 * Unicode NFC normalization helpers.
 * 16 of 18 Polish diacritic letters differ between macOS NFD (3 bytes) and NFC (2 bytes);
 * every stored path key and display name in TEKA is normalized to NFC while raw_fs_path
 * preserves exact OS bytes for filesystem syscalls.
 */
export function toNfc(value: string): string {
  return value.normalize('NFC');
}

export function normalizePathNfc(fsPath: string): string {
  return fsPath.normalize('NFC');
}
