import { describe, expect, it } from 'vitest';
import { sanitizeSlugAscii } from '../../src/core/naming/engine';
import {
  filenameStem,
  validateTitleInput,
  type TitleValidationReason,
} from '../../src/shared/name-key';

const VALID_TITLES = [
  'Who’s Afraid of Red?',
  "Who's Afraid of Red?",
  'Bez tytułu?',
  'Кассовый зал',
  '展厅',
  'What!',
  'A? B!',
  'Study 1',
  'No title bajka',
  '  Padded title   ',
  'No — title, bajka!',
];

const LEADING_REFUSED = [
  '-bad',
  '_bad',
  '/bad',
  '\\bad',
  '.bad',
  ',bad',
  ':bad',
  ';bad',
  '!bad',
  '?bad',
  "'bad",
  '"bad',
  '„bad',
  '(bad',
  '[bad',
  '#bad',
  '*bad',
  '—bad',
  '“bad',
  '  -still bad',
];

describe('validateTitleInput', () => {
  it.each(VALID_TITLES)('accepts the typed title %j', (title) => {
    expect(validateTitleInput(title)).toEqual({ ok: true });
  });

  it.each(LEADING_REFUSED)('refuses %j for starting with punctuation', (title) => {
    expect(validateTitleInput(title)).toEqual({
      ok: false,
      reason: 'leading-punctuation',
    });
  });

  it.each([
    ['', 'empty'],
    ['   ', 'empty'],
    ['\t\n', 'empty'],
    ['-', 'leading-punctuation'],
    ['---', 'leading-punctuation'],
    ['— ?!', 'leading-punctuation'],
    ['...', 'leading-punctuation'],
    ['""', 'quotes-only'],
    ["''", 'quotes-only'],
    ['„”', 'quotes-only'],
    ['  «»  ', 'quotes-only'],
  ] satisfies Array<[string, TitleValidationReason]>)(
    'refuses %j with reason %s',
    (title, reason) => {
      expect(validateTitleInput(title)).toEqual({ ok: false, reason });
    },
  );

  it('allows ? and ! at the end while still refusing them at the start', () => {
    expect(validateTitleInput('Who’s Afraid of Red?')).toEqual({ ok: true });
    expect(validateTitleInput('Enough!')).toEqual({ ok: true });
    expect(validateTitleInput('?Who’s Afraid of Red')).toEqual({
      ok: false,
      reason: 'leading-punctuation',
    });
  });

  it('never rewrites what the user typed', () => {
    const typed = '  Bez tytułu?  ';
    const result = validateTitleInput(typed);
    expect(result).toEqual({ ok: true });
    expect(typed).toBe('  Bez tytułu?  ');
  });
});

describe('filenameStem', () => {
  it.each([
    ["Who's Afraid of Red?", 'Whos Afraid of Red'],
    ['Who’s Afraid of Red?', 'Whos Afraid of Red'],
    ['Bez tytułu?', 'Bez tytułu'],
    ['No — title, bajka!', 'No title bajka'],
    ['Кассовый зал?', 'Кассовый зал'],
    ['展厅!', '展厅'],
    ['A? B!', 'A B'],
    ['  Padded title  ?', 'Padded title'],
    ['Study_01: test.', 'Study01 test'],
    ['', ''],
  ])('shows %j as %j', (title, stem) => {
    expect(filenameStem(title)).toBe(stem);
  });

  it('strips the terminal sentence mark but leaves the display title untouched', () => {
    const display = "Who's Afraid of Red?";
    expect(filenameStem(display)).not.toContain('?');
    expect(display.endsWith('?')).toBe(true);
  });
});

describe('a valid title still produces today’s slug', () => {
  it.each([
    ["Who's Afraid of Red?", 'who-s-afraid-of-red'],
    ['Bez tytułu?', 'bez-tytulu'],
    ['No — title, bajka!', 'no-title-bajka'],
  ])('%j → %s', (title, slug) => {
    expect(validateTitleInput(title)).toEqual({ ok: true });
    expect(sanitizeSlugAscii(title)).toBe(slug);
  });
});
