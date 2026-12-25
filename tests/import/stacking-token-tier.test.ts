import { describe, expect, it } from 'vitest';
import {
  HIGH_TIER_TOKENS,
  LOW_TIER_TOKENS,
  REDUCED_COPY_TOKENS,
  analyzeTokens,
  tierHintForToken,
  tokenize,
} from '../../src/core/ingest/stacking';
import type { StackFile, StackContext } from '../../src/core/ingest/stacking';

function syntheticFile(stem: string): StackFile {
  return {
    fsPath: `/delivery/${stem}.jpg`,
    relativePath: `${stem}.jpg`,
    directorySegments: [],
    name: `${stem}.jpg`,
    stem,
    extension: '.jpg',
    family: 'raster',
    size: 1,
    mtimeMs: 1,
    width: null,
    height: null,
    dataless: false,
    device: null,
    tokens: [],
    analysisTokens: [],
    qualityHint: null,
    reducedCopy: false,
    variantLabel: null,
    verdict: 'pending',
    role: null,
    flags: [],
  };
}

function analyze(stem: string, context: StackContext = {}): StackFile {
  const file = syntheticFile(stem);
  analyzeTokens(file, context);
  return file;
}

describe('E1 token analysis', () => {
  it('resolves the whole closed tier vocabulary', () => {
    for (const token of HIGH_TIER_TOKENS) {
      expect(tierHintForToken(token)).toBe('high');
    }
    for (const token of LOW_TIER_TOKENS) {
      expect(tierHintForToken(token)).toBe('low');
    }
    expect(tierHintForToken('4000px')).toBe('sized');
    expect(tierHintForToken('40px')).toBe('sized');
  });

  it('records the first tier token of a name, in token order', () => {
    expect(analyze('Hr_Repassage_001').qualityHint).toBe('high');
    expect(analyze('Web_Repassage_001').qualityHint).toBe('low');
    expect(analyze('Repassage_4000px_001').qualityHint).toBe('sized');
    expect(analyze('Hr_Repassage_web_001').qualityHint).toBe('high');
    expect(analyze('Repassage_001').qualityHint).toBeNull();
  });

  it('matches whole tokens only', () => {
    expect(analyze('hires_Repassage_001').qualityHint).toBe('high');
    expect(analyze('hiresolution_Repassage_001').qualityHint).toBeNull();
    expect(analyze('XYZ7008').qualityHint).toBeNull();
    expect(analyze('Repassage_4px_001').qualityHint).toBeNull();
    expect(analyze('Repassage_400000px_001').qualityHint).toBeNull();
  });

  it('marks reduced-copy names and leaves other words alone', () => {
    expect([...REDUCED_COPY_TOKENS].sort()).toEqual([
      'copy',
      'edit',
      'final',
      'scaled',
      'thumb',
      'v2',
    ]);
    for (const marker of ['scaled', 'THUMB', 'copy', 'edit', 'final', 'v2']) {
      expect(analyze(`Repassage_${marker}_001`).reducedCopy).toBe(true);
    }
    for (const word of ['finale', 'edited', 'copying', 'v2m', 'Repassage']) {
      expect(analyze(`Repassage_${word}_001`).reducedCopy).toBe(false);
    }
  });

  it('keeps a Polish NFC stem intact through tokenization', () => {
    const file = analyze('zażółć_gęśl_001');
    expect(file.tokens).toEqual(['zażółć', 'gęśl', '001']);
    expect(file.tokens.every((token) => token === token.normalize('NFC'))).toBe(true);
    expect(file.analysisTokens).toEqual(['zażółć', 'gęśl', '001']);
  });

  it('never masks a bare number, even when the context names one', () => {
    expect(tokenize('Open_Field_2026_001')).toEqual(['Open', 'Field', '2026', '001']);
    const file = analyze('Open_Field_2026_001', { eventTitle: 'Open Field 2026' });
    expect(file.analysisTokens).toEqual(['2026', '001']);
  });

  it('removes known-meaning words from the analysis list only', () => {
    const context: StackContext = {
      venue: 'indica gallery',
      artistName: 'Meret Oppenheim Katarzyna Kobro',
    };
    const file = analyze('Web_Open_Field_Meret_Oppenheim_Katarzyna_Kobro_indica_gallery_001', context);

    expect(file.analysisTokens).toEqual(['open', 'field', '001']);
    expect(file.tokens).toEqual([
      'Web',
      'Open',
      'Field',
      'Meret',
      'Oppenheim',
      'Katarzyna',
      'Kobro',
      'indica',
      'gallery',
      '001',
    ]);
    expect(file.reducedCopy).toBe(false);
    expect(file.qualityHint).toBe('low');
  });

  it('keeps words that merely resemble a known-meaning word', () => {
    const file = analyze('Merets_indicaful_gallery_001', { artistName: 'Meret', venue: 'indica' });
    expect(file.analysisTokens).toEqual(['merets', 'indicaful', 'gallery', '001']);
  });
});
