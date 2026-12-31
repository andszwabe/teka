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

export const WEBSITE_EXPORT_GENERIC_ERROR =
  'TEKA could not create the website files. Your previous export is unchanged. Check that the vault folder is available, then try again.';

export const WEBSITE_SHOW_FOLDER_GENERIC_ERROR =
  'TEKA could not open the website kit folder. Check that the vault folder is available, then try again.';

export function countLabel(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

export function formatWebsiteExportSummary(workCount: number, imageCount: number): string {
  if (workCount === 0) {
    return 'Exported website kit (0 works, 0 photos). Mark photos for Website in Browse to include them.';
  }
  const works = workCount === 1 ? '1 work' : `${workCount} works`;
  const photos = imageCount === 1 ? '1 photo' : `${imageCount} photos`;
  return `Exported website kit (${works}, ${photos}).`;
}

export function websiteExportFailureMessage(reply?: { message?: string } | null): string {
  return reply?.message?.trim() || WEBSITE_EXPORT_GENERIC_ERROR;
}

export function websiteShowFolderFailureMessage(reply?: { message?: string } | null): string {
  return reply?.message?.trim() || WEBSITE_SHOW_FOLDER_GENERIC_ERROR;
}
