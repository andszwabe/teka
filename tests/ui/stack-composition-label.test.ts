import path from 'node:path';
import type { ViteDevServer } from 'vite';
import { createServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

interface StackModule {
  compositionCountLabel: (imageCount: number) => string;
}

/**
 * One stack is one shot; the files inside it are images. The composition line under a card used
 * to read "2 shots" for a shot holding a master and a web derivative, which reads as two shots
 * when there is only one.
 */
describe('stack composition label', () => {
  let server: ViteDevServer;
  let stack: StackModule;

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    stack = (await server.ssrLoadModule(
      '/src/renderer/components/ImageStack.tsx',
    )) as StackModule;
  }, 30_000);

  afterAll(async () => {
    await server?.close();
  });

  it('counts images inside a shot, not shots', () => {
    expect(stack.compositionCountLabel(1)).toBe('1 image');
    expect(stack.compositionCountLabel(2)).toBe('2 images');
    expect(stack.compositionCountLabel(5)).toBe('5 images');
  });

  it('never says "shot" for the contents of one shot', () => {
    for (const n of [0, 1, 2, 3, 12]) {
      expect(stack.compositionCountLabel(n)).not.toMatch(/shot/);
    }
  });
});
