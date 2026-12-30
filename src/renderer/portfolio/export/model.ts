/** Pure helpers and plain-English wording for Portfolio PDF export UI. */
import type { PortfolioFailure } from '../shell/model';

export function exportFileName(filePath: string): string {
  const parts = filePath.split(/[\\/]/);
  return parts[parts.length - 1] || filePath;
}

export function formatPageCount(count: number): string {
  return count === 1 ? '1 page' : `${count} pages`;
}

export function exportFailureMessage(
  failure: Pick<PortfolioFailure, 'code' | 'message' | 'previousExportPreserved'>,
): string {
  switch (failure.code) {
    case 'EXPORT_FAILED':
      return failure.previousExportPreserved
        ? "Couldn't create the PDF. Your previous export is unchanged."
        : "Couldn't create the PDF. Try again.";
    case 'NO_VAULT':
    case 'VAULT_NOT_AVAILABLE':
      return 'The vault folder is not available. Reconnect it, then try again.';
    case 'NOT_FOUND':
      return 'TEKA could not find this version to export. Reload and try again.';
    case 'INVALID_PATH':
      return failure.message || 'TEKA could not save the PDF to that location.';
    default:
      return "Couldn't create the PDF. Check that the vault folder is available and try again.";
  }
}

export function showFileFailureMessage(
  failure: Pick<PortfolioFailure, 'code' | 'message'>,
): string {
  if (failure.code === 'NO_VAULT' || failure.code === 'VAULT_NOT_AVAILABLE') {
    return 'The vault folder is not available. Reconnect it, then try again.';
  }
  if (failure.code === 'INVALID_PATH' && failure.message) {
    return failure.message;
  }
  return 'TEKA could not open the folder for this PDF. Check that the file is still in _exports/portfolio.';
}
