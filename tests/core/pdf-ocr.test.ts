/** The OCR runner, against a stand-in program: no real Tesseract is used or needed here. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  OCR_CANCELLED,
  OCR_TIMED_OUT,
  OCR_UNAVAILABLE,
  ocrBundleDir,
  ocrLanguages,
  parseTsv,
  readPageText,
} from '../../src/core/documents/ocr/ocr';
import { hasBrokenText, hasUsableText } from '../../src/core/documents/ocr/usable-text';

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const LIBRARIES = ['liblept.so.5.0.4', 'libtesseract.so.5.0.3'];

function bundle(script: string, languages = ['eng', 'pol'], libraries = LIBRARIES): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-ocr-'));
  made.push(dir);
  fs.mkdirSync(path.join(dir, 'lib'));
  fs.mkdirSync(path.join(dir, 'tessdata'));
  for (const name of libraries) fs.writeFileSync(path.join(dir, 'lib', name), '');
  fs.writeFileSync(path.join(dir, 'tesseract'), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  for (const name of languages) {
    fs.writeFileSync(path.join(dir, 'tessdata', `${name}.traineddata`), '');
  }
  return dir;
}

const word = (line: number, left: number, confidence: number, text: string): string =>
  [5, 1, 1, 1, line, 1, left, line * 50, 40, 20, confidence, text].join('\t');

const image = new Uint8Array([1, 2, 3]);

describe('parseTsv', () => {
  it('joins words into lines with their confidence', () => {
    const lines = parseTsv([word(1, 10, 90, 'Marcel'), word(1, 60, 70, 'Broodthaers')].join('\n'));
    expect(lines).toEqual([
      { text: 'Marcel Broodthaers', box: [10, 50, 100, 70], confidence: 0.8, method: 'ocr' },
    ]);
  });

  it('leaves out lettering inside a picture', () => {
    const tsv = [word(1, 10, 90, 'caption'), word(4, 300, 90, 'painted')].join('\n');
    const lines = parseTsv(tsv, [[250, 150, 450, 300]]);
    expect(lines.map((line) => line.text)).toEqual(['caption']);
  });
});

describe('readPageText', () => {
  it('runs the bundled program with its own data and language paths', async () => {
    const dir = bundle(
      'cat >/dev/null\nprintf "5\\t1\\t1\\t1\\t1\\t1\\t0\\t0\\t9\\t9\\t95\\t%s|%s|%s|%s\\n" "$4" "$TESSDATA_PREFIX" "$LD_LIBRARY_PATH" "$LD_PRELOAD"',
    );
    const before = process.env.LD_LIBRARY_PATH;
    const [line] = await readPageText(image, { bundleDir: dir });
    expect(line.text).toBe(
      `eng|${path.join(dir, 'tessdata')}|${path.join(dir, 'lib')}|${LIBRARIES.join(':')}`,
    );
    expect(process.env.LD_LIBRARY_PATH).toBe(before);
  });

  it('reads with each language alone and keeps the surest reading of every word', async () => {
    const row = '5\\t1\\t1\\t1\\t1\\t1\\t0\\t0\\t40\\t20';
    const dir = bundle(
      `cat >/dev/null\nif [ "$4" = pol ]; then printf "${row}\\t95\\tŁąka\\n"; else printf "${row}\\t60\\tLaka\\n"; fi`,
    );
    const [line] = await readPageText(image, { bundleDir: dir });
    expect(line).toMatchObject({ text: 'Łąka', confidence: 0.95 });
  });

  it('never runs on the libraries of the system when a bundled one is missing', async () => {
    const dir = bundle('exit 0', ['eng'], ['libtesseract.so.5.0.3']);
    expect(await ocrLanguages(dir)).toEqual([]);
    await expect(readPageText(image, { bundleDir: dir })).rejects.toThrow(OCR_UNAVAILABLE);
  });

  it('is bundled for Linux on x64 only', () => {
    expect(ocrBundleDir('/res', 'linux', 'x64')).toBe(path.join('/res', 'ocr', 'linux-x64'));
    expect(ocrBundleDir('/res', 'darwin', 'arm64')).toBeNull();
    expect(ocrBundleDir('/res', 'linux', 'arm64')).toBeNull();
  });

  it('says OCR is unavailable without a bundle, languages or a working program', async () => {
    const missing = path.join(os.tmpdir(), 'teka-no-such-bundle');
    expect(await ocrLanguages(missing)).toEqual([]);
    for (const dir of [missing, bundle('exit 0', []), bundle('exit 1')]) {
      await expect(readPageText(image, { bundleDir: dir })).rejects.toThrow(OCR_UNAVAILABLE);
    }
  });

  it('stops at the time limit', async () => {
    const dir = bundle('exec sleep 30');
    await expect(readPageText(image, { bundleDir: dir, timeLimitMs: 100 })).rejects.toThrow(
      OCR_TIMED_OUT,
    );
  });

  it('stops when cancelled, before or during the run', async () => {
    const bundleDir = bundle('exec sleep 30');
    const early = AbortSignal.abort();
    await expect(readPageText(image, { bundleDir, signal: early })).rejects.toThrow(OCR_CANCELLED);
    const controller = new AbortController();
    const running = readPageText(image, { bundleDir, signal: controller.signal });
    setTimeout(() => controller.abort(), 100);
    await expect(running).rejects.toThrow(OCR_CANCELLED);
  });
});

describe('hasUsableText', () => {
  it('accepts ordinary text and rejects missing or garbled text', () => {
    expect(hasUsableText(['Marcel Broodthaers, 1968', 'olej na płótnie'])).toBe(true);
    expect(hasUsableText([])).toBe(false);
    expect(hasUsableText(['   '])).toBe(false);
    expect(hasUsableText(['\uE001\uE002\uE003 ab'])).toBe(false);
    expect(hasUsableText(['%$#@!^&*()'])).toBe(false);
  });

  it('does not take dot leaders or ornaments for broken text', () => {
    const contents = ['Blue Field ........................ 12', 'Garden Wall ................ 14'];
    expect(hasUsableText(contents)).toBe(true);
    expect(hasBrokenText(contents)).toBe(false);
    expect(hasBrokenText(['— — — — — — — — — —'])).toBe(false);
    expect(hasBrokenText(['\uE001\uE002\uE003'])).toBe(false);
    expect(hasBrokenText(['\uE001\uE002\uE003\uE004\uE005\uE006\uE007\uE008'])).toBe(true);
  });
});
