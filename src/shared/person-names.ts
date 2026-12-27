import { normalizeCreatorList } from './creators';

/**
 * The people holding one role (curators, exhibition text authors) as ordered display names. A bare
 * string is one person: index rows cached before the field became a list still hold one.
 */
export function personNames(value: readonly string[] | string | null | undefined): string[] {
  if (!value) return [];
  return normalizeCreatorList(typeof value === 'string' ? [value] : value);
}

/** The metadata spelling of a list of people: `null` when there is nobody. */
export function personListOrNull(
  value: readonly string[] | string | null | undefined,
): string[] | null {
  const names = personNames(value);
  return names.length > 0 ? names : null;
}

/**
 * Applies a value from a single-name editor, which only ever shows the first person: that person is
 * replaced (or removed when blank) and everybody after them is kept.
 */
export function replaceFirstPerson(
  existing: readonly string[] | string | null | undefined,
  name: string,
): string[] | null {
  return personListOrNull([name, ...personNames(existing).slice(1)]);
}
