/** The packaged Linux app carries its own Tesseract where the app looks for it (F-047). */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ocrBundleDir } from '../../src/core/documents/ocr/ocr';

const ROOT = path.resolve(__dirname, '../..');
const config = fs.readFileSync(path.join(ROOT, 'electron-builder.yml'), 'utf8');
const section = (name: string): string =>
  config.split(/^(?=\S)/m).find((part) => part.startsWith(`${name}:`)) ?? '';

const bundle = ocrBundleDir(path.join(ROOT, 'resources'), 'linux', 'x64');

describe('the bundled OCR', () => {
  it('is packed for Linux only, as resources/ocr', () => {
    expect(section('linux')).toMatch(/- from: resources\/ocr\n\s+to: ocr\n/);
    expect(section('extraResources')).not.toContain('resources/ocr');
    expect(section('mac')).not.toContain('resources/ocr');
  });

  // Tesseract binaries are kept out of git (privacy hook); a dev/build machine adds them locally.
  const present = bundle !== null && fs.existsSync(path.join(bundle, 'tesseract'));
  it.skipIf(!present)('has the program, its libraries, five languages and the licences', () => {
    if (!bundle) throw new Error('OCR bundle missing');
    expect(fs.statSync(path.join(bundle, 'tesseract')).mode & 0o111).not.toBe(0);
    for (const file of [
      'lib/libtesseract.so.5.0.3',
      'lib/liblept.so.5.0.4',
      'tessdata/eng.traineddata',
      'tessdata/pol.traineddata',
      'tessdata/deu.traineddata',
      'tessdata/dan.traineddata',
      'tessdata/nor.traineddata',
      'licenses/tesseract-copyright.txt',
      'licenses/libtesseract-copyright.txt',
      'licenses/leptonica-copyright.txt',
    ]) {
      expect(fs.existsSync(path.join(bundle, file)), file).toBe(true);
    }
  });
});
