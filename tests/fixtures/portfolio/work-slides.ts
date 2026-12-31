import {
  composeDeck,
  type ComposeDeckInput,
} from '../../../src/core/portfolio/compose';
import type { Deck } from '../../../src/core/portfolio/types';

/**
 * `composeDeck` for tests about the pages after the first one: drops the name slide when neither the
 * Master nor the Version writes anything on it. The name slide itself is covered in `intro.test.ts`.
 */
export function composeWorkSlides(input: ComposeDeckInput): Deck {
  const deck = composeDeck(input);
  const { master, version } = input;
  const written = [master.intro, version.intro].some(
    (i) => i && (i.heading || i.body || i.contact || i.shotId),
  );
  return written ? deck : { ...deck, slides: deck.slides.filter((s) => s.kind !== 'intro') };
}
