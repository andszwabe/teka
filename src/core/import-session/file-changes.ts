import { cardEmbeddedFields } from '../../shared/embedded-fields';
import type { FileChangeLine } from '../../shared/import-session';
import { renderMediumParts } from '../../shared/medium-parts';
import { personNames } from '../../shared/person-names';
import { languageEnglishName } from '../../shared/title-languages';
import { findArtworkByTitleAndYear } from '../../shared/title-matcher';
import type {
  ArtworkObjectEntry,
  DualLayerMetadata,
  EmbeddedFileFields,
  IngestCard,
  IngestOperation,
} from '../../shared/types';

interface ComparedField {
  label: string;
  before: string;
  after: string;
}

/** Every work the file names as visible that the planned metadata no longer names. */
function removedVisibleWorks(
  file: EmbeddedFileFields,
  planned: readonly ArtworkObjectEntry[],
): string[] {
  const candidates = planned.map((work) => ({ ...work, source: 'session' as const }));
  const isKept = (work: ArtworkObjectEntry): boolean =>
    work.invNo
      ? planned.some((entry) => entry.invNo === work.invNo)
      : // The same match planning uses to find the work or give it a number.
        findArtworkByTitleAndYear(work.title, work.year, candidates) !== null ||
        planned.some((entry) => entry.title === work.title && entry.year === work.year);
  return [
    ...(file.visibleWorks ?? [])
      .filter((work) => !isKept(work))
      .map((work) => (work.year ? `${work.title} (${work.year})` : work.title)),
    ...(file.untitledVisibleWorks ?? []).filter(
      (invNo) => !planned.some((entry) => entry.invNo === invNo),
    ),
  ];
}

function comparedFields(file: EmbeddedFileFields, meta: DualLayerMetadata): ComparedField[] {
  const work = meta.assetType === 'artwork' ? meta.artworks[0] : undefined;
  const place = (venue?: string | null, city?: string | null, country?: string | null): string =>
    [venue, city, country].filter((part) => part?.trim()).join(', ');
  const size = (h?: number | null, w?: number | null, d?: number | null): string =>
    h == null || w == null ? '' : [h, w, ...(d == null ? [] : [d])].join(' × ');
  return [
    { label: 'Photographer', before: file.photographer ?? '', after: meta.photographer ?? '' },
    { label: 'Photo credit', before: file.credit ?? '', after: meta.credit ?? '' },
    { label: 'Copyright', before: file.copyright ?? '', after: meta.copyright ?? '' },
    { label: 'Title', before: file.workTitle ?? '', after: work?.title ?? '' },
    ...(file.titleSecondary && file.titleSecondaryLang
      ? [
          {
            label: `Title in ${languageEnglishName(file.titleSecondaryLang)}`,
            before: file.titleSecondary,
            // The writer touches this title only for a work that names its language.
            after:
              work?.titleSecondaryLang === file.titleSecondaryLang
                ? (work.titleSecondary ?? '')
                : file.titleSecondary,
          },
        ]
      : []),
    { label: 'Year', before: file.year ?? '', after: work?.year ?? '' },
    {
      label: 'Medium',
      before: renderMediumParts(file.mediumParts ?? []),
      after: work ? renderMediumParts(work.mediumParts ?? []) || (work.medium ?? '') : '',
    },
    {
      label: 'Size (cm)',
      before: size(
        file.dimensions?.heightCm,
        file.dimensions?.widthCm,
        file.dimensions?.depthCm,
      ),
      after: size(work?.heightCm, work?.widthCm, work?.depthCm),
    },
    { label: 'Note', before: file.shotNote ?? '', after: meta.shotNote ?? '' },
    { label: 'Caption note', before: file.captionExtra ?? '', after: meta.captionExtra ?? '' },
    { label: 'Event', before: file.event?.title ?? '', after: meta.eventTitle ?? '' },
    {
      label: 'Place',
      before: place(file.place?.venue, file.place?.city, file.place?.country),
      after: place(meta.venue, meta.city, meta.country),
    },
    {
      label: 'Curator',
      before: personNames(file.curator).join(', '),
      after: personNames(meta.curator).join(', '),
    },
    {
      label: 'Text by',
      before: personNames(file.exhibitionTextAuthor).join(', '),
      after: personNames(meta.exhibitionTextAuthor).join(', '),
    },
    {
      label: 'Works visible',
      before: removedVisibleWorks(file, meta.artworks).join(', '),
      after: '',
    },
  ];
}

const KEPT_LABELS: Readonly<Record<string, string>> = {
  photographer: 'Photographer',
  credit: 'Photo credit',
  copyright: 'Copyright',
};

/**
 * One line for every value a delivered file carries that this import replaces or removes. A value
 * added where the file had none is not a change of the file's data and is not listed.
 */
export function fileChangeLines(
  cards: readonly IngestCard[],
  operations: readonly IngestOperation[],
  labelOf: (card: IngestCard) => string,
): FileChangeLine[] {
  const operationByCard = new Map<string, IngestOperation>();
  for (const operation of operations) {
    if (!operation.cardId || !operation.metadata || operationByCard.has(operation.cardId)) continue;
    operationByCard.set(operation.cardId, operation);
  }

  const lines: FileChangeLine[] = [];
  for (const card of cards) {
    const operation = operationByCard.get(card.cardId);
    if (!operation?.metadata) continue;
    const file = cardEmbeddedFields(card, operation.metadata.assetType);
    if (!file) continue;
    const kept = new Set((operation.keepEmbedded ?? []).map((field) => KEPT_LABELS[field]));
    for (const { label, before, after } of comparedFields(file, operation.metadata)) {
      const was = before.normalize('NFC').trim();
      const willBe = after.normalize('NFC').trim();
      if (!was || was === willBe || (!willBe && kept.has(label))) continue;
      lines.push({ shot: labelOf(card), field: label, before: was, after: willBe });
    }
  }
  return lines;
}
