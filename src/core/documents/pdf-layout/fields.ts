/**
 * Reads suggestions out of captions and headings. Each one keeps the words it came from and where
 * they stand, so a person can check it. Nothing here is saved as data.
 */
import type {
  CaptionSuggestions,
  DocumentReading,
  PageLayout,
  SuggestedField,
  Suggestion,
  TextBlock,
  TextLine,
} from '../../../shared/pdf-layout';
import {
  DATE_RANGE,
  DIMENSIONS,
  FIGURE_PREFIX,
  looksLikeName,
  MEDIUM,
  SECTION_HEADING,
  VENUE,
  YEAR,
} from './words';

const trim = (text: string): string =>
  text.replace(/^[\s,;:.–—-]+|[\s,;:–—-]+$/g, '').replace(/\s+/g, ' ');

const unquoted = (text: string): string => trim(text.replace(/^[“"„«‘']+|[”"“»’']+$/g, ''));

/** "Left:" or "(opposite)" say where the picture is; they are not part of any field. */
const POSITION_NOTE =
  /^\s*(?:left|right|above|below|top|bottom|opposite|overleaf|po lewej|po prawej|links|rechts)\s*:\s*|\([^)]*(?:left|right|above|below|opposite|page|overleaf|obok|lewej|prawej)[^)]*\)/giu;

function suggest(
  field: SuggestedField,
  value: string,
  block: TextBlock,
  line: TextLine,
  alternatives: string[] = [],
): Suggestion {
  return {
    field,
    value,
    sourceText: line.text,
    page: block.page,
    box: line.box,
    method: 'text',
    alternatives: [...new Set(alternatives.filter((a) => a && a !== value))],
  };
}

/** What is left of a line once the figure number, measurements, medium and years are taken out. */
interface Piece {
  text: string;
  line: TextLine;
}

export function captionFields(block: TextBlock, sectionArtist: TextBlock | null): Suggestion[] {
  const fields: Suggestion[] = [];
  const years: { value: string; line: TextLine }[] = [];
  const pieces: Piece[] = [];
  let dimensions: Suggestion | null = null;
  let medium: Suggestion | null = null;

  block.lines.forEach((line, at) => {
    let rest = line.text.replace(POSITION_NOTE, ' ');
    if (at === 0) rest = rest.replace(FIGURE_PREFIX, '');
    const size = DIMENSIONS.exec(rest);
    if (size) {
      dimensions ??= suggest('dimensions', size[0], block, line);
      rest = rest.replace(size[0], ' ');
    }
    for (const year of rest.match(YEAR) ?? []) years.push({ value: year, line });
    // Segments between commas or full stops; the ones naming a material make up the medium.
    const parts = rest
      .split(/[,;]|\.\s+/)
      .map((part) => trim(part.replace(YEAR, ' ')))
      .filter(Boolean);
    const material = parts.filter((p) => MEDIUM.test(p) && !line.italic.includes(p));
    if (material.length) medium ??= suggest('medium', material.join(', '), block, line);
    for (const text of parts) if (!material.includes(text)) pieces.push({ text, line });
  });

  if (years.length) {
    const [first, ...others] = years;
    fields.push(
      suggest('year', first.value, block, first.line, others.map((y) => y.value)),
    );
  }

  const italic = block.lines.find((l) => unquoted(l.italic.replace(YEAR, ' ')));
  const quoted = block.lines
    .map((line) => ({ line, found: /[“"„«]([^”"“»]{2,120})[”"“»]/.exec(line.text) }))
    .find((q) => q.found);
  const artistPiece = pieces.find(
    (p, i) => i === 0 && looksLikeName(p.text) && !p.line.italic.includes(p.text),
  );
  const others = pieces.filter((p) => p !== artistPiece).map((p) => unquoted(p.text));
  const titled = italic
    ? { value: unquoted(italic.italic.replace(YEAR, ' ')), line: italic }
    : quoted
      ? { value: trim(quoted.found![1]), line: quoted.line }
      : others[0]
        ? { value: others[0], line: pieces.find((p) => unquoted(p.text) === others[0])!.line }
        : null;
  if (titled?.value) {
    fields.push(suggest('title', titled.value, block, titled.line, others.slice(0, 3)));
  }

  if (artistPiece && artistPiece.text !== titled?.value) {
    fields.push(suggest('artist', artistPiece.text, block, artistPiece.line));
  } else if (sectionArtist) {
    const [line] = sectionArtist.lines;
    fields.push(suggest('artist', line.text, sectionArtist, line));
  }
  if (medium) fields.push(medium);
  if (dimensions) fields.push(dimensions);
  return fields;
}

/** Every caption and list entry, each with the artist named by the nearest heading before it. */
export function workSuggestions(pages: PageLayout[]): CaptionSuggestions[] {
  let section: TextBlock | null = null;
  const works: CaptionSuggestions[] = [];
  for (const page of pages) {
    for (const block of page.blocks) {
      // A heading that names a person opens that person's part of the document. The cover does not:
      // its names may belong to the title, the curator or the whole show.
      if (block.role === 'heading' && page.page > 1) {
        section = looksLikeName(block.lines[0].text) ? block : null;
      }
      if (block.role !== 'caption' && block.role !== 'list-entry') continue;
      works.push({ captionId: block.id, fields: captionFields(block, section) });
    }
  }
  return works;
}

/** The show's name, place and dates, read from the first two pages and the file's own title. */
export function exhibitionSuggestions(
  pages: PageLayout[],
  metadata: DocumentReading['metadata'],
): Suggestion[] {
  const opening = pages.slice(0, 2).flatMap((p) => [...p.blocks, ...p.furniture]);
  const fields: Suggestion[] = [];
  const headings = (pages[0]?.blocks ?? [])
    .filter((b) => b.role === 'heading')
    .sort((a, b) => b.size - a.size);
  const title = headings.find(
    (b) => !VENUE.test(b.text) && !DATE_RANGE.test(b.text) && !SECTION_HEADING.test(b.text),
  );
  if (title) {
    const text = title.lines.map((l) => l.text).join(' ');
    fields.push(
      suggest('exhibition', text, title, title.lines[0], [
        ...headings.filter((h) => h !== title).map((h) => h.lines[0].text),
        metadata.title ?? '',
      ]),
    );
  }
  for (const [field, pattern] of [
    ['venue', VENUE],
    ['dates', DATE_RANGE],
  ] as const) {
    const found = opening
      .filter((b) => b.role !== 'caption' && b.role !== 'credit')
      .flatMap((block) => block.lines.map((line) => ({ block, line })))
      // A sentence that mentions a museum is not the venue's name.
      .filter(({ line }) => pattern.test(line.text) && line.text.length < 80);
    if (found.length === 0) continue;
    const value = (text: string): string =>
      field === 'dates' ? DATE_RANGE.exec(text)![0] : trim(text.replace(DATE_RANGE, ''));
    const [first, ...rest] = found;
    fields.push(
      suggest(
        field,
        value(first.line.text),
        first.block,
        first.line,
        rest.map(({ line }) => value(line.text)),
      ),
    );
  }
  return fields;
}
