import type { ArtistInfo } from '../../shared/artist-info';

/** The Me form as typed, held by the app so it outlasts the screen. */
export interface ProfileDraft {
  info: ArtistInfo;
  revision: string;
  /** What the form held when it was opened, to tell typing from only looking. */
  opened: string;
  /** Birth date text that is not a date yet. */
  birthDateText: string;
}

/** The typed content only: the portrait is saved at once, and an emptied language is no text. */
export function profileContent(info: ArtistInfo): string {
  const filled = (text: Record<string, string>) =>
    Object.entries(text)
      .filter(([, value]) => value !== '')
      .sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify({
    ...info,
    portrait: null,
    shortBio: filled(info.shortBio),
    longBio: filled(info.longBio),
    statement: filled(info.statement),
  });
}

export const isProfileDraftUnsaved = (draft: ProfileDraft): boolean =>
  draft.birthDateText !== '' || profileContent(draft.info) !== draft.opened;
