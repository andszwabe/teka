import type { ImportShotSuggestion } from './import-session';
import type { IngestCard, IngestCardFile, IngestClassification } from './types';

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

/** What the picture comparison found, in the artist's words; null when there is nothing to say. */
export function fileVerdictWords(file: IngestCardFile): string | null {
  switch (file.verdict) {
    case 'divergent':
      return 'may be a different shot';
    case 'uncertain':
      return 'not sure it is the same shot';
    case 'unverified':
      return 'could not be compared';
    default:
      return null;
  }
}

export function cardFlagWords(card: IngestCard): string[] {
  const words = new Set<string>();
  for (const verdict of ['divergent', 'uncertain', 'unverified'] as const) {
    const file = card.files.find((entry) => entry.verdict === verdict);
    const found = file ? fileVerdictWords(file) : null;
    if (found) words.add(found);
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

/**
 * The tooltip on a label TEKA judged from the picture. What it saw is known only while the import stays
 * open; an import opened again keeps the mark, and the tooltip leaves that part out.
 */
export function autoJudgedHelp(
  suggestion: ImportShotSuggestion | undefined,
  classification: IngestClassification,
): string {
  const seen = suggestion?.classification === classification ? `: ${suggestion.reason}` : '';
  return `Automatically judged from the picture${seen}. Change it if it is wrong.`;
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
