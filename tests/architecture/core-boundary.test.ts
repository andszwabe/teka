import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function walkTsFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkTsFiles(full));
    } else if (/\.(ts|tsx|mts|cts)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

const FORBIDDEN_PATTERNS = [
  /\bfrom\s+['"]electron['"]/,
  /\bfrom\s+['"]electron\/[^'"]+['"]/,
  /\brequire\s*\(\s*['"]electron['"]\s*\)/,
  /\bimport\s*\(\s*['"]electron['"]\s*\)/,
  /\bfrom\s+['"][^'"]*\/electron(?:\/|['"])/,
];

describe('Core Tauri-portability boundary', () => {
  it('src/core/ and src/shared/ contain zero Electron imports', () => {
    const coreFiles = [
      ...walkTsFiles(path.join(REPO_ROOT, 'src', 'core')),
      ...walkTsFiles(path.join(REPO_ROOT, 'src', 'shared')),
    ];

    expect(coreFiles.length).toBeGreaterThan(0);

    const violations: string[] = [];
    for (const file of coreFiles) {
      const content = fs.readFileSync(file, 'utf8');
      for (const pattern of FORBIDDEN_PATTERNS) {
        if (pattern.test(content)) {
          violations.push(`${path.relative(REPO_ROOT, file)} matched ${pattern}`);
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it('src/renderer/ never imports src/core/geo (gazetteer stays strictly in main process)', () => {
    const rendererFiles = walkTsFiles(path.join(REPO_ROOT, 'src', 'renderer'));
    expect(rendererFiles.length).toBeGreaterThan(0);

    const violations: string[] = [];
    for (const file of rendererFiles) {
      const content = fs.readFileSync(file, 'utf8');
      if (/core\/geo|cities\.min\.json|countries\.min\.json/.test(content)) {
        violations.push(path.relative(REPO_ROOT, file));
      }
    }
    expect(violations).toEqual([]);
  });
});
