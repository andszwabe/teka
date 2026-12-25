import { writeJsonAtomic } from '../import-session/atomic-json';
import { readJsonObjectForUpdate } from '../vault/vault-id';

/** The one preferences writer: atomic, and it refuses to merge into a damaged file. */
export function writePreferencesPatch(prefsPath: string, patch: object): void {
  writeJsonAtomic(prefsPath, { ...readJsonObjectForUpdate(prefsPath), ...patch });
}
