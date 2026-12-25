import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The sweep is only finished if it stays finished. Every word below was replaced by a decision, and each one creeping back
 * means the codebase is quietly speaking two vocabularies again — the exact failure the owner spent days correcting.
 *
 * This is a guard, not a to-do list: a hit is a defect in the file that carries it, never a reason to widen the list.
 */

/** Superseded, with the word that replaced it. */
const SUPERSEDED: ReadonlyArray<{ token: string; replacedBy: string }> = [
  { token: 'StackCard', replacedBy: 'ImageStack' },
  { token: 'stackKey', replacedBy: 'shotKey' },
  { token: 'StackKey', replacedBy: 'ShotKey' },
  { token: 'mediaTier', replacedBy: 'imageRole' },
  { token: 'MediaTier', replacedBy: 'ImageRole' },
  { token: '_UExp', replacedBy: '_master' },
  { token: '_URaw', replacedBy: '(camera originals never enter the archive)' },
  { token: 'UExp', replacedBy: 'master' },
  { token: 'URaw', replacedBy: 'camera original' },
  { token: 'copy_readonly_raw', replacedBy: 'copy_readonly' },
  { token: 'stack_rename', replacedBy: 'shot_rename' },
  { token: 'share image', replacedBy: 'web image' },
  { token: 'derivative', replacedBy: 'web file' },
];

export interface Hit {
  file: string;
  token: string;
  line: number;
  text: string;
}

export function findSupersededTokens(files: ReadonlyArray<{ file: string; text: string }>): Hit[] {
  const hits: Hit[] = [];
  for (const { file, text } of files) {
    text.split('\n').forEach((line, index) => {
      for (const { token } of SUPERSEDED) {
        if (line.includes(token)) {
          hits.push({ file, token, line: index + 1, text: line.trim() });
        }
      }
    });
  }
  return hits;
}

function collectSourceFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectSourceFiles(full, acc);
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      acc.push(full);
    }
  }
  return acc;
}

describe('superseded vocabulary stays retired', () => {
  it('finds nothing in src/', () => {
    const root = path.resolve(process.cwd(), 'src');
    const files = collectSourceFiles(root).map((file) => ({
      file: path.relative(process.cwd(), file),
      text: fs.readFileSync(file, 'utf8'),
    }));

    const hits = findSupersededTokens(files);
    const report = hits
      .map((hit) => `${hit.file}:${hit.line} — "${hit.token}" (use ${replacedBy(hit.token)})`)
      .join('\n');
    expect(report).toBe('');
  });

  it('fails on a planted token, so a green run means something', () => {
    const hits = findSupersededTokens([
      { file: 'planted.ts', text: 'const card: StackCard = make();\nconst tier = mediaTier(file);' },
    ]);
    expect(hits.map((hit) => hit.token)).toEqual(['StackCard', 'mediaTier']);
  });
});

function replacedBy(token: string): string {
  return SUPERSEDED.find((entry) => entry.token === token)?.replacedBy ?? '?';
}
