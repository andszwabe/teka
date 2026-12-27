import { afterEach, describe, expect, it } from 'vitest';
import { resolveOsDateLocale } from '../../src/electron/ipc-handlers';
import {
  formatClockTime,
  formatIsoDate,
  parseDateInput,
  resetActiveDateFormatForTests,
  setActiveSystemLocale,
} from '../../src/shared/date-format';

const linux = (env: NodeJS.ProcessEnv): string | null =>
  resolveOsDateLocale('linux', env, () => 'en-US');
const shown = (locale: string | null): string => formatIsoDate('2026-12-04', 'system', locale);

describe('region date formats', () => {
  afterEach(() => resetActiveDateFormatForTests());

  it.each([
    ['pl-PL', '04.12.2026'],
    ['de-DE', '04.12.2026'],
    ['en-GB', '04/12/2026'],
    ['nl-NL', '04-12-2026'],
    ['en-US', '12/04/2026'],
    ['sv-SE', '2026-12-04'],
    ['ja-JP', '2026/12/04'],
    // The region's own habit wins over the interface language.
    ['en-PL', '04.12.2026'],
    ['en-DE', '04.12.2026'],
    ['en-NL', '04-12-2026'],
    ['en-JP', '2026/12/04'],
  ])('shows %s as %s and reads it back', (locale, expected) => {
    expect(shown(locale)).toBe(expected);
    setActiveSystemLocale(locale);
    expect(parseDateInput(expected, 'system')).toEqual({ ok: true, iso: '2026-12-04' });
  });

  it('takes LC_ALL over LC_TIME over LANG', () => {
    const env = { LC_ALL: 'pl_PL.UTF-8', LC_TIME: 'en_US.UTF-8', LANG: 'sv_SE.UTF-8' };
    expect(shown(linux(env))).toBe('04.12.2026');
    expect(shown(linux({ ...env, LC_ALL: '' }))).toBe('12/04/2026');
    expect(shown(linux({ LANG: 'sv_SE.UTF-8' }))).toBe('2026-12-04');
  });

  it.each([{ LANG: 'C.UTF-8' }, { LC_ALL: 'POSIX' }, { LANG: 'en' }, {}])(
    'shows YYYY-MM-DD without a usable region: %o',
    (env) => {
      expect(shown(linux(env))).toBe('2026-12-04');
    },
  );

  it('uses a macOS custom short date format over the locale', () => {
    setActiveSystemLocale('en-US', 'd.MM.yy');
    expect(formatIsoDate('2026-12-04', 'system')).toBe('04.12.2026');
    expect(formatIsoDate('2026-12-04', 'YYYY-MM-DD')).toBe('2026-12-04');
  });

  it("follows the region's 12 or 24-hour habit", () => {
    const stamp = new Date(2026, 11, 4, 14, 5);
    expect(formatClockTime(stamp, 'en-US')).toBe('02:05 PM');
    expect(formatClockTime(stamp, 'pl-PL')).toBe('14:05');
    expect(formatClockTime(stamp, null)).toBe('14:05');
  });
});
