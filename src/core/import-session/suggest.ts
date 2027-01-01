import path from 'node:path';
import { IMPORT_EDITED_DIR } from '../../shared/import-context';
import { largestCardImage } from '../../shared/ingest-cards';
import type { ImportShotSuggestion } from '../../shared/import-session';
import type { IngestCard } from '../../shared/types';
import { preclassifyImage } from '../ingest/preclassify';
import { deriveSessionCards } from './cards';
import { getSessionWithContext, SHOT_MUTATION_FORBIDDEN_STAGES } from './service';

const PARALLEL_PICTURES = 3;

async function suggestForCard(card: IngestCard, editedDir: string): Promise<ImportShotSuggestion> {
  // The preview is the card's web file when it has one: the same picture, much quicker to open.
  const image =
    card.files.find((file) => file.rawFsPath === card.previewFsPath) ?? largestCardImage(card);
  if (!image || image.isDataless) {
    return {
      cardId: card.cardId,
      classification: 'unclassified',
      reason: 'there is no picture to look at on this computer',
    };
  }
  const folder = path.relative(editedDir, path.dirname(image.rawFsPath));
  const { classification, reason } = await preclassifyImage({
    fsPath: image.rawFsPath,
    fileName: image.fileNameNfc,
    folderName: path.basename(folder),
  });
  return { cardId: card.cardId, classification, reason };
}

/**
 * Suggests Artwork or Exhibition view for the shots of an event import nobody has classified yet, in
 * card order. Only a suggestion: the session is read, never written, and `decideShot` records what the
 * caller accepts. A studio import has no views, so there is nothing to suggest.
 */
export async function suggestShotClassifications(
  importsRoot: string,
  id: string,
  cardIds?: readonly string[],
): Promise<ImportShotSuggestion[]> {
  const { record, sessionDir } = getSessionWithContext(importsRoot, id);
  if (record.branch === 'studio' || SHOT_MUTATION_FORBIDDEN_STAGES.has(record.stage)) return [];

  const wanted = cardIds ? new Set(cardIds) : null;
  const open = (await deriveSessionCards(importsRoot, id)).filter((card) => {
    const shot = record.shots[card.cardId];
    return (!wanted || wanted.has(card.cardId)) && !shot?.classification && !shot?.committedAt;
  });

  const editedDir = path.join(sessionDir, IMPORT_EDITED_DIR);
  const suggestions = new Array<ImportShotSuggestion>(open.length);
  let next = 0;
  const work = async (): Promise<void> => {
    while (next < open.length) {
      const index = next;
      next += 1;
      suggestions[index] = await suggestForCard(open[index], editedDir);
    }
  };
  await Promise.all(Array.from({ length: PARALLEL_PICTURES }, work));
  return suggestions;
}
