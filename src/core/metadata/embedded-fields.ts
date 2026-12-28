import { personNames } from '../../shared/person-names';
import { normalizeLanguageTagForXmp } from '../../shared/title-languages';
import type { ArtworkObjectEntry, EmbeddedFileFields } from '../../shared/types';
import { resolveEntryMediumParts, resolveEntryTypes } from '../../shared/vocabularies';
import { toNfc } from '../naming/unicode';
import type { RawTagRecord } from './exiftool-adapter';
import { parseDualLayerMetadata, readLanguageTitle } from './reader';

function textOf(value: unknown): string {
  const first: unknown = Array.isArray(value) ? value[0] : value;
  if (typeof first !== 'string' && typeof first !== 'number') return '';
  return toNfc(String(first)).trim();
}

/** `DSC01234`, `_MG_0001`: some programs put the file name in the title tag. It is not a work's title. */
const CAMERA_NAME_RE = /^_?[A-Z]{1,4}[_-]?\d{3,}$/i;

/** ExifTool prints a full date as `1965:01:01`; the form asks for the year. */
function yearOf(date: string | null): string | null {
  return date?.trim().replace(/^(\d{4})[:-]\d{2}.*$/, '$1') || null;
}

/** EXIF text exactly as ExifTool returns it, without folding. Cameras fill an unset field with spaces. */
function exifTextOf(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
}

/** The works a file names, for a shot that is a view. */
function visibleWorksOf(
  artworks: readonly ArtworkObjectEntry[],
): Pick<EmbeddedFileFields, 'visibleWorks' | 'untitledVisibleWorks'> {
  const titled = artworks
    .filter((work) => work.title)
    .map((work) => ({ ...work, year: yearOf(work.year) }));
  const untitled = artworks.filter((work) => !work.title).map((work) => work.invNo);
  return {
    ...(titled.length > 0 ? { visibleWorks: titled } : {}),
    ...(untitled.length > 0 ? { untitledVisibleWorks: untitled } : {}),
  };
}

/**
 * What a delivered file already carries for the fields the import form has, from the tags the delivery
 * scan reads anyway. Null when it carries none of them. `secondLanguage` is the vault's; without it no
 * second title is read.
 */
export function embeddedFileFields(
  raw: RawTagRecord,
  fileStem: string,
  secondLanguage: string | null = null,
): EmbeddedFileFields | null {
  const meta = parseDualLayerMetadata(raw);
  const writtenByTeka = raw['XMP-teka:AssetType'] !== undefined;
  const out: EmbeddedFileFields = {};

  // The form has one photographer field, so several names are shown in it together, not cut to the first.
  const creatorTag: unknown = raw['XMP-dc:Creator'];
  const creators = personNames(
    (Array.isArray(creatorTag) ? creatorTag : [creatorTag]).map((name) => textOf(name)),
  );
  const photographer = creators.join(', ') || meta.photographer;
  if (photographer) out.photographer = photographer;
  if (meta.credit) out.credit = meta.credit;
  if (meta.copyright) out.copyright = meta.copyright;
  // Read with `-G1`, the EXIF tags are in the group of their directory, IFD0.
  const exifPhotographer = photographer ? '' : exifTextOf(raw['IFD0:Artist']);
  const exifCopyright = meta.copyright ? '' : exifTextOf(raw['IFD0:Copyright']);
  if (exifPhotographer || exifCopyright) {
    out.exif = {
      ...(exifPhotographer ? { photographer: exifPhotographer } : {}),
      ...(exifCopyright ? { copyright: exifCopyright } : {}),
    };
  }
  if (meta.shotNote) out.shotNote = meta.shotNote;
  if (meta.imageVariant) out.imageVariant = meta.imageVariant;

  // TEKA composes the description itself and would replace a delivered one, so that text is shown too.
  const description = writtenByTeka
    ? ''
    : textOf(raw['XMP-dc:Description']) || textOf(raw['IPTC:Caption-Abstract']);
  const instructions = meta.captionExtra ?? '';
  const caption =
    description === instructions ? instructions : `${instructions} ${description}`.trim();
  if (caption) out.captionExtra = caption;

  if (meta.assetType === 'view') {
    if (meta.shotVariant) out.viewKind = meta.shotVariant;
    Object.assign(out, visibleWorksOf(meta.artworks));
  } else if (meta.assetType === 'artwork') {
    const work = meta.artworks[0];
    if (writtenByTeka && meta.shotVariant) out.shotVariant = meta.shotVariant;
    const tagTitle = writtenByTeka
      ? ''
      : textOf(raw['XMP-dc:Title']) || textOf(raw['IPTC:ObjectName']);
    const isFileName =
      CAMERA_NAME_RE.test(tagTitle) || tagTitle.toLowerCase() === fileStem.toLowerCase();
    if (work?.title) out.workTitle = work.title;
    else if (tagTitle && !isFileName && tagTitle !== meta.eventTitle) out.workTitle = tagTitle;
    // Read directly: the metadata reader attaches it to a work entry, and a file with plain title tags has none.
    const language = normalizeLanguageTagForXmp(secondLanguage);
    const secondTitle = language ? readLanguageTitle(raw, language) : null;
    if (language && secondTitle) {
      out.titleSecondary = secondTitle;
      out.titleSecondaryLang = language;
    }
    if (work) {
      const year = yearOf(work.year);
      if (year) out.year = year;
      if (work.heightCm !== null && work.widthCm !== null) {
        out.dimensions = {
          heightCm: work.heightCm,
          widthCm: work.widthCm,
          depthCm: work.depthCm,
        };
      }
      const mediumParts = resolveEntryMediumParts(work);
      if (mediumParts.length > 0) out.mediumParts = mediumParts;
      const types = resolveEntryTypes(work);
      if (types.length > 0) out.artworkTypes = types;
    }
  }

  if (meta.assetType !== 'view' && raw['XMP-iptcExt:ArtworkOrObject'] !== undefined) {
    const { artworks } = parseDualLayerMetadata({ ...raw, 'XMP-teka:AssetType': 'view' });
    const asView = visibleWorksOf(artworks);
    if (Object.keys(asView).length > 0) out.asView = asView;
  }

  if (meta.eventTitle) {
    out.event = {
      title: meta.eventTitle,
      ...(meta.eventYear ? { eventYear: meta.eventYear } : {}),
      ...(meta.openingDate ? { openingDate: meta.openingDate } : {}),
      ...(meta.closingDate ? { closingDate: meta.closingDate } : {}),
      ...(meta.eventKind ? { eventKind: meta.eventKind } : {}),
      ...(meta.showKind ? { showKind: meta.showKind } : {}),
      ...(meta.eventParticipants ? { eventParticipants: meta.eventParticipants } : {}),
    };
  }
  if (meta.venue || meta.city || meta.country || meta.countryCode) {
    out.place = {
      venue: meta.venue ?? null,
      city: meta.city ?? null,
      country: meta.country ?? null,
      countryCode: meta.countryCode ?? null,
    };
  }
  const curator = personNames(meta.curator);
  if (curator.length > 0) out.curator = curator;
  const textAuthor = personNames(meta.exhibitionTextAuthor);
  if (textAuthor.length > 0) out.exhibitionTextAuthor = textAuthor;
  if (meta.pressReleaseAuthor) out.pressReleaseAuthor = meta.pressReleaseAuthor;

  return Object.keys(out).length > 0 ? out : null;
}
