import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ELECTRON_DIR = path.resolve(__dirname, '..', '..', 'src', 'electron');

function channels(source: string, pattern: RegExp): string[] {
  return [...source.matchAll(pattern)].map((match) => match[1]!);
}

describe('IPC channel parity', () => {
  it('registers a main-process handler for every channel the preload invokes', () => {
    const preload = fs.readFileSync(path.join(ELECTRON_DIR, 'preload.ts'), 'utf8');
    const main = fs
      .readdirSync(ELECTRON_DIR, { recursive: true, encoding: 'utf8' })
      .filter((name) => name.endsWith('.ts') && path.basename(name) !== 'preload.ts')
      .map((name) => fs.readFileSync(path.join(ELECTRON_DIR, name), 'utf8'))
      .join('\n');

    const invoked = channels(preload, /\.invoke\(\s*'([^']+)'/g);
    const handled = new Set([
      ...channels(main, /(?:handleSafe|ipcMain\.handle)\(\s*'([^']+)'/g),
      ...channels(main, /registerSafe\([^,]+,\s*'([^']+)'/g),
    ]);

    expect(invoked.length).toBeGreaterThan(50);
    expect(invoked.filter((channel) => !handled.has(channel))).toEqual([]);
  });
});
