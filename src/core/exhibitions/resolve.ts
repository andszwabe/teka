import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  ExhibitionAttachment,
  ExhibitionAttachmentState,
  ExhibitionPhotoRef,
} from '../../shared/exhibitions';
import type { FileRecord } from '../../shared/types';

export function photoRefOf(file: FileRecord): ExhibitionPhotoRef {
  return {
    documentId: file.xmpDocId || null,
    contentHash:
      file.imageDataHash ?? (file.headTailHash ? `sample:${file.headTailHash}` : null),
    file: file.relativeNfcPath,
  };
}

/** Two different document ids never match, even with the same content (docs/71). */
function findPhoto(ref: ExhibitionPhotoRef, files: readonly FileRecord[]): FileRecord | null {
  if (ref.documentId) {
    const byId = files.filter((f) => f.xmpDocId === ref.documentId);
    if (byId.length > 0) return byId.find((f) => f.relativeNfcPath === ref.file) ?? byId[0];
  }
  if (!ref.contentHash) return null;
  const byContent = files.filter((f) => {
    const other = photoRefOf(f);
    return (
      other.contentHash === ref.contentHash && (!ref.documentId || !other.documentId)
    );
  });
  return byContent.find((f) => f.relativeNfcPath === ref.file) ?? byContent[0] ?? null;
}

const inside = (root: string, target: string): boolean => {
  const relative = path.relative(root, target);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
};

const hashFile = (filePath: string): string =>
  crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');

/** The attachment a PDF page is recorded as. The PDF must already be in the vault. */
export function pdfPageAttachment(
  vaultRoot: string,
  pdfPath: string,
  page: number,
): ExhibitionAttachment {
  const root = fs.realpathSync(vaultRoot);
  const target = fs.realpathSync(pdfPath);
  if (!inside(root, target)) {
    throw new Error(
      'That PDF is not in this vault, so it was not attached. Copy it into the vault folder first.',
    );
  }
  if (path.extname(target).toLowerCase() !== '.pdf') {
    throw new Error('That file is not a PDF, so it was not attached.');
  }
  if (!Number.isInteger(page) || page < 1) {
    throw new Error('Enter the page number, 1 or higher. Nothing was attached.');
  }
  return {
    kind: 'pdfPage',
    file: path.relative(root, target).split(path.sep).join('/').normalize('NFC'),
    sizeBytes: fs.statSync(target).size,
    sha256: hashFile(target),
    page,
  };
}

function missing(note: string): ExhibitionAttachmentState {
  return { found: false, note, fileId: null };
}

export function attachmentState(
  vaultRoot: string,
  attachment: ExhibitionAttachment,
  files: readonly FileRecord[],
  artworkInvNos: ReadonlySet<string>,
): ExhibitionAttachmentState {
  if (attachment.kind === 'shot') {
    const found = attachment.photos.map((ref) => findPhoto(ref, files));
    const present = found.filter((f): f is FileRecord => f !== null);
    const gone = found.length - present.length;
    return {
      found: gone === 0 && present.length > 0,
      note:
        gone === 0
          ? null
          : present.length === 0
            ? 'Missing from the vault'
            : `${gone} of ${found.length} files missing`,
      fileId: present[0]?.fileId ?? null,
    };
  }
  if (attachment.kind === 'work') {
    return artworkInvNos.has(attachment.artworkInvNo)
      ? { found: true, note: null, fileId: null }
      : missing('Missing from the vault');
  }
  if (attachment.kind === 'pdfPage') {
    const target = path.resolve(vaultRoot, attachment.file);
    if (!inside(path.resolve(vaultRoot), target)) return missing('Missing from the vault');
    try {
      // Size only: reading the whole PDF on every look would be slow, most of all from Drive.
      return fs.statSync(target).size === attachment.sizeBytes
        ? { found: true, note: null, fileId: null }
        : missing('This PDF has changed since it was attached');
    } catch {
      return missing('Missing from the vault');
    }
  }
  return { found: true, note: 'Added by a newer TEKA', fileId: null };
}
