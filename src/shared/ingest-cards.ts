import type { IngestCard, IngestCardFile } from './types';

/**
 * Presentation helpers for the classify screen. They read the derived card only: a candidate
 * master is a verified/unverified raster the pairing ladder left as `master` or `other`; a `web`
 * file is a delivery artefact and never becomes the archived master.
 */

export type CardState = 'undecided' | 'decided' | 'flagged';

export function largestCardImage(card: IngestCard): IngestCardFile | null {
  let best: IngestCardFile | null = null;
  let bestArea = -1;
  for (const file of card.files) {
    if (file.mediaFamily === 'sidecar') continue;
    const area = (file.pixelWidth ?? 0) * (file.pixelHeight ?? 0);
    if (area > bestArea) {
      best = file;
      bestArea = area;
    }
  }
  return best;
}

export function cardMasterCandidates(card: IngestCard): IngestCardFile[] {
  return card.files.filter(
    (file) =>
      file.mediaFamily === 'raster' &&
      file.imageRole !== 'web' &&
      file.imageRole !== 'raw' &&
      file.imageRole !== 'sidecar' &&
      (file.verdict === 'verified' || file.verdict === 'unverified'),
  );
}

export function cardFlagWords(card: IngestCard): string[] {
  const words = new Set<string>();
  if (card.files.some((file) => file.verdict === 'divergent')) {
    words.add('cannot confirm same frame');
  }
  if (card.files.some((file) => file.verdict === 'uncertain')) {
    words.add('frame not confirmed');
  }
  if (card.files.some((file) => file.verdict === 'unverified')) {
    words.add('not checked');
  }
  for (const flag of card.flags) {
    switch (flag.code) {
      case 'OUTLIER_DEVICE':
        words.add('from another camera');
        break;
      case 'OUTLIER_FORMAT':
        words.add('different file type');
        break;
      case 'OUTLIER_SERIES':
        words.add('name does not match the rest');
        break;
      case 'OUTLIER_SIZE':
        words.add('small copy');
        break;
      default:
        words.add('needs a look');
    }
  }
  return [...words];
}

export function cardState(
  card: IngestCard,
  classification: 'unassigned' | 'artwork' | 'view' | 'other' | 'exclude',
): CardState {
  if (cardFlagWords(card).length > 0) return 'flagged';
  return classification === 'unassigned' ? 'undecided' : 'decided';
}

/** A local role swap so the screen names the new master before the next derivation confirms it. */
export function swapCardMaster(
  cards: readonly IngestCard[],
  cardId: string,
  fsPath: string,
): IngestCard[] {
  return cards.map((card) => {
    if (card.cardId !== cardId) return card;
    const chosen = card.files.find((file) => file.rawFsPath === fsPath);
    if (!chosen || chosen.imageRole === 'master') return card;
    return {
      ...card,
      files: card.files.map((file) => {
        if (file.rawFsPath === fsPath) return { ...file, imageRole: 'master' };
        if (file.imageRole === 'master') return { ...file, imageRole: 'other' };
        return file;
      }),
    };
  });
}

export function archivedFileCount(card: IngestCard): number {
  return card.files.filter(
    (file) => file.imageRole === 'master' || file.imageRole === 'web',
  ).length;
}

/** Full untruncated filename representing the card (master preferred, falling back to baseName). */
export function cardPrimaryFileName(card: IngestCard): string {
  const master = card.files.find((file) => file.imageRole === 'master');
  if (master?.fileNameNfc) return master.fileNameNfc;
  const largest = largestCardImage(card);
  if (largest?.fileNameNfc) return largest.fileNameNfc;
  const preview = card.previewFsPath
    ? card.files.find((file) => file.rawFsPath === card.previewFsPath)
    : undefined;
  if (preview?.fileNameNfc) return preview.fileNameNfc;
  const first = card.files[0];
  if (first?.fileNameNfc) return first.fileNameNfc;
  return card.baseName;
}
