/**
 * What the Portfolio's first slide takes from Me: the short bio and the chosen links. Pure, so the
 * window and the engine show the same choice. Only public entries ever pass through here.
 */

import {
  ARTIST_LINK_KIND_LABELS,
  orderedGalleries,
  type ArtistLinkKind,
  type LocalizedText,
  type PublicArtistInfo,
} from './artist-info';

/** Which links a Master shows. `custom` with no ids means none. Absent on a Master means `auto`. */
export type IntroLinkSelection = { mode: 'auto' } | { mode: 'custom'; ids: string[] };

export const AUTO_INTRO_LINK_LIMIT = 3;

export interface IntroLink {
  /** The link's id in Me, or `gallery:<gallery id>:<field>`. */
  id: string;
  label: string;
  value: string;
}

interface Candidate extends IntroLink {
  kind: ArtistLinkKind;
  galleryId: string | null;
}

type LinkSource = Pick<PublicArtistInfo, 'links' | 'galleries' | 'primaryGalleryId'>;

const GALLERY_FIELDS = ['website', 'instagram', 'email'] as const;

function candidates(info: LinkSource): Candidate[] {
  const own = info.links.flatMap((l): Candidate[] => {
    if (!Object.prototype.hasOwnProperty.call(ARTIST_LINK_KIND_LABELS, l.kind) || !l.value) return [];
    const kind = l.kind as ArtistLinkKind;
    const label = l.label || ARTIST_LINK_KIND_LABELS[kind];
    return [{ id: l.id, kind, label, value: l.value, galleryId: null }];
  });
  const galleries = orderedGalleries(info).flatMap((g) =>
    GALLERY_FIELDS.flatMap((field): Candidate[] => {
      if (!g[field]) return [];
      const label = `${g.name}, ${field === 'instagram' ? 'Instagram' : field}`;
      return [{ id: `gallery:${g.id}:${field}`, kind: field, label, value: g[field], galleryId: g.id }];
    }),
  );
  return [...own, ...galleries];
}

const plain = ({ id, label, value }: Candidate): IntroLink => ({ id, label, value });

/** Every link a Master may choose: the artist's own first, then the galleries', in Me's order. */
export function listIntroLinks(info: LinkSource): IntroLink[] {
  return candidates(info).map(plain);
}

/** The same address written two ways counts once. */
const sameAs = (value: string): string =>
  value.toLowerCase().replace(/^(https?:\/\/)?(www\.)?/, '').replace(/^@/, '').replace(/\/+$/, '');

/**
 * The suggested links, at most three, each slot skipped when Me has nothing for it:
 * 1. See work: own website, own Instagram, another own public profile, a gallery website.
 * 2. Write: own email, a gallery email.
 * 3. Follow: own Instagram, if not already used.
 */
function suggestIntroLinks(info: LinkSource): IntroLink[] {
  const all = candidates(info);
  const picked: Candidate[] = [];
  const used = new Set<string>();
  const pick = (...wanted: Array<[ArtistLinkKind, 'own' | 'gallery']>): void => {
    if (picked.length >= AUTO_INTRO_LINK_LIMIT) return;
    for (const [kind, owner] of wanted) {
      const found = all.find(
        (c) => c.kind === kind && (c.galleryId === null) === (owner === 'own') && !used.has(sameAs(c.value)),
      );
      if (found) {
        used.add(sameAs(found.value));
        picked.push(found);
        return;
      }
    }
  };
  pick(['website', 'own'], ['instagram', 'own'], ['profile', 'own'], ['website', 'gallery']);
  pick(['email', 'own'], ['email', 'gallery']);
  pick(['instagram', 'own']);
  return picked.map(plain);
}

/** The links a selection shows. A chosen link that has since been deleted drops out, unreplaced. */
export function resolveIntroLinks(info: LinkSource, selection?: IntroLinkSelection): IntroLink[] {
  if (selection?.mode !== 'custom') return suggestIntroLinks(info);
  const byId = new Map(listIntroLinks(info).map((l) => [l.id, l]));
  return [...new Set(selection.ids)].flatMap((id) => byId.get(id) ?? []);
}

/** One plain line per link, e.g. `Website: example.org`. */
export function formatIntroLinks(links: readonly IntroLink[]): string {
  return links
    .map((l) => `${l.label}: ${l.value.replace(/^https?:\/\//i, '').replace(/\/+$/, '')}`)
    .join('\n');
}

/** The short bio in the first of `languages` that has one; never a language nobody asked for. */
export function resolveIntroBio(shortBio: LocalizedText, languages: readonly string[]): string {
  for (const language of languages) {
    const text = shortBio[language]?.trim();
    if (text) return text;
  }
  return '';
}
