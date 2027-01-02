/**
 * The words and shapes that mark what a piece of text is about, in English, Polish, German and French.
 * Used both to name blocks and to read fields out of captions.
 */

/** `\b` does not know letters like ł or é, so the edges are spelled out. */
const word = (pattern: string, flags = 'iu'): RegExp =>
  new RegExp(`(?<![\\p{L}\\p{N}])(?:${pattern})(?![\\p{L}\\p{N}])`, flags);

export const MEDIUM = word(
  'oil|acrylic|tempera|watercolou?r|gouache|ink|pencil|charcoal|pastel|canvas|linen|paper|bronze|steel|wood|plaster|ceramic|photograph|print|lithograph|etching|screenprint|collage|installation|video|mixed media|' +
    'olej|akryl|płótno|płótnie|papier|papierze|drewno|brąz|tusz|akwarela|ołówek|technika własna|' +
    'öl|leinwand|radierung|' +
    'huile|toile|encre|gravure',
);

const NUMBER = '\\d{1,4}(?:[.,]\\d{1,2})?';
export const DIMENSIONS = new RegExp(
  `${NUMBER}\\s*[×x]\\s*${NUMBER}(?:\\s*[×x]\\s*${NUMBER})?\\s*(?:cm|mm|in\\.?|″)(?![\\p{L}])`,
  'iu',
);

export const YEAR = word('(?:1[5-9]|20)\\d\\d(?:\\s*[–-]\\s*(?:(?:1[5-9]|20)?\\d\\d))?', 'gu');

const MONTH =
  '(?:january|february|march|april|may|june|july|august|september|october|november|december|' +
  'stycznia|lutego|marca|kwietnia|maja|czerwca|lipca|sierpnia|września|października|listopada|grudnia|' +
  'januar|februar|märz|mai|juni|juli|oktober|dezember|' +
  'janvier|février|mars|avril|juin|juillet|août|septembre|octobre|novembre|décembre)';
const DAY_MONTH = `\\d{1,2}(?:\\.\\d{1,2}\\.?|\\.?\\s+${MONTH})`;
export const DATE_RANGE = new RegExp(
  `(?:${DAY_MONTH}(?:\\s*\\d{4})?|\\d{1,2})\\s*[–-]\\s*${DAY_MONTH}\\s*\\d{4}`,
  'iu',
);

export const VENUE = word(
  'gallery|galerie|galeria|museum|muzeum|musée|kunsthalle|kunstverein|foundation|fundacja|institute|centre for [\\p{L} ]+art',
);

/** "Fig. 3", "Plate 12", "il. 4", "Abb. 2" at the start, or a bare "3." before words. */
export const FIGURE_PREFIX =
  /^\s*(?:(?:fig(?:ure)?|plate|pl|cat|il|ill|abb|rys|fot|tabl)\.?\s*(\d{1,3})(?![\d.,]?\d)[.:)]?|(\d{1,3})[.)](?=\s+\p{L}))\s*/iu;

export const BARE_NUMBER = /^\s*(?:(?:fig|plate|pl|cat|il|ill|abb|rys)\.?\s*)?(\d{1,3})\.?\s*$/i;

export const CREDIT = /^\s*(?:photo(?:graph)?(?:\s+by|:)|fot\.|foto:|©|courtesy(?![\p{L}]))/iu;

export const DIRECTIONS: { pattern: RegExp; side: 'left' | 'right' | 'top' | 'bottom' }[] = [
  { pattern: word('left|po lewej|links|à gauche'), side: 'left' },
  { pattern: word('right|po prawej|rechts|à droite'), side: 'right' },
  { pattern: word('above|top|powyżej|u góry|oben|ci-dessus'), side: 'top' },
  { pattern: word('below|bottom|poniżej|u dołu|unten|ci-dessous'), side: 'bottom' },
];

export const OTHER_PAGE = word(
  'opposite|facing page|overleaf|previous page|next page|obok|na sąsiedniej stronie|gegenüber',
);

/** Words that say one caption speaks for several pictures. */
export const SEVERAL = word('details|views|installation views?|series|diptych|triptych|widoki|dyptyk|tryptyk');

const PARTICLES = /^(?:van|von|de|der|den|del|della|da|di|le|la|y|and|zu|af|av|ten|ter)$/;

/** Headings that name a part of a book, not a show. */
export const SECTION_HEADING =
  /^(?:list of works|works|contents|index|biography|foreword|introduction|acknowledge?ments|spis treści|spis prac|biografia|wstęp|inhalt)$/i;

/** A year that closes a caption line or follows a comma, unlike a year inside a sentence. */
export const CAPTION_YEAR = /(?:^|[,(]\s*)(?:c\.\s*|ca\.\s*)?(?:1[5-9]|20)\d\d|(?:1[5-9]|20)\d\d\)?\s*$/mu;

/** Two to four capitalised words and nothing else: how a person's name looks. */
export function looksLikeName(text: string): boolean {
  const words = text.trim().split(/\s+/);
  if (words.length < 2 || words.length > 5) return false;
  if (MEDIUM.test(text) || VENUE.test(text)) return false;
  const names = words.filter((w) => !PARTICLES.test(w));
  return (
    names.length >= 2 &&
    names.length <= 4 &&
    names.every((w) => /^\p{Lu}[\p{L}'’.-]*$/u.test(w)) &&
    !/^(?:The|A|An|On|In|Of|Untitled|List|Index|New|Selected|About|Works)$/u.test(words[0])
  );
}
