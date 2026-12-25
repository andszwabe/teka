import fs from 'node:fs';

/**
 * The pre-flight for the open-folder verb: the shell must only be asked to open a path that is
 * really a folder, so a missing `raw/` becomes a refusal the renderer can print, not a silent no-op.
 */

export type OpenableFolderReply =
  | { ok: true; fsPath: string }
  | { ok: false; code: 'FOLDER_ABSENT'; message: string };

function statFailureReason(error: unknown): string {
  if (!(error instanceof Error)) return '';
  const code = (error as NodeJS.ErrnoException).code;
  // A missing path is the common case and speaks for itself; anything else (EACCES…) is worth naming.
  return code && code !== 'ENOENT' ? error.message : '';
}

export function openableFolder(fsPath: string): OpenableFolderReply {
  let stats: fs.Stats;
  try {
    stats = fs.statSync(fsPath);
  } catch (error) {
    const reason = statFailureReason(error);
    return {
      ok: false,
      code: 'FOLDER_ABSENT',
      message: `The folder does not exist or cannot be read: ${fsPath}${reason ? ` (${reason})` : ''}`,
    };
  }
  if (!stats.isDirectory()) {
    return {
      ok: false,
      code: 'FOLDER_ABSENT',
      message: `This path is not a folder: ${fsPath}`,
    };
  }
  return { ok: true, fsPath };
}
