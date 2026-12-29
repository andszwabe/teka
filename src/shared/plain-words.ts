/**
 * Sentences TEKA shows in more than one place (D-169, docs/67 §8). Each says what happened and what the
 * user can do next, without codes or developer words.
 */

export const ONLY_IN_DRIVE_NEXT_STEP = 'Make it available offline in Google Drive, then try again.';

export function onlyInDriveMessage(fileName: string): string {
  return `“${fileName}” is only in Google Drive, not on this computer. Nothing was changed.`;
}

/** The label on a photo whose file the sync client keeps online, and what to do about it. */
export const ONLY_IN_DRIVE_LABEL = 'Only in Google Drive';
export const ONLY_IN_DRIVE_HELP =
  'This photo is only in Google Drive, not on this computer. To see and edit it here, make it available offline in Google Drive.';

/** A shot of an import that was already added. */
export const IN_VAULT_LABEL = 'In your vault';
export const SHOT_IN_VAULT_NOTICE =
  'This shot is already in your vault. To change it, find it in your vault after the import.';
export const REJECT_HELP = 'A rejected shot is not added to your vault. The original is not changed.';

/** `1 artwork · 3 views`: every count is spelled out. */
export function countWords(...counts: ReadonlyArray<readonly [number, string]>): string {
  return counts.map(([count, word]) => `${count} ${word}${count === 1 ? '' : 's'}`).join(' · ');
}

export const UNFINISHED_SAVE_MESSAGE =
  'TEKA closed while saving, so saving and undo are paused until that is settled.';
export const UNFINISHED_SAVE_NEXT_STEP =
  'Restart TEKA, then choose “Finish saving” or “Put everything back”.';

/** The button that takes one change out of the undo list. The files stay as they are. */
export const SKIP_CHANGE_LABEL = 'Skip this change';
export const SKIP_CHANGE_NEXT_STEP = `Your files stay as they are. To go on to the other changes, choose “${SKIP_CHANGE_LABEL}”.`;

export const HISTORY_UNREADABLE_NEXT_STEP =
  'Close TEKA and open it again. If this message comes back, you can still look through your photos, but ask for help before changing anything.';
