import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PersistentExifToolEngine, resolveExifToolPaths } from '../../src/core/metadata/exiftool-adapter';
import { cleanupTempDir, createTempDir } from '../fixtures/helpers';

function writeExecutableScript(filePath: string, body: string): string {
  fs.writeFileSync(filePath, body, { encoding: 'utf8', mode: 0o755 });
  return filePath;
}

describe('P-19: ExifTool worker process failures reject cleanly without hanging or crashing', () => {
  let tmpRoot: string;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-exiftool-fail-');
  });

  afterAll(() => {
    cleanupTempDir(tmpRoot);
  });

  it('rejects cleanly when the Perl binary does not exist and close() resolves promptly', async () => {
    const engine = new PersistentExifToolEngine({
      perlPath: path.join(tmpRoot, 'does-not-exist-perl'),
      maxWorkers: 1,
    });

    await expect(engine.getVersion()).rejects.toThrow(/failed to start|ENOENT/i);

    const start = Date.now();
    await engine.close();
    expect(Date.now() - start).toBeLessThan(1000);
  });

  it('rejects cleanly when the worker exits immediately instead of emitting an unhandled stdin error', async () => {
    const exitingScript = writeExecutableScript(
      path.join(tmpRoot, 'exit-immediately.sh'),
      '#!/bin/sh\nexit 0\n',
    );
    const engine = new PersistentExifToolEngine({
      perlPath: exitingScript,
      maxWorkers: 1,
    });

    await expect(engine.getVersion()).rejects.toThrow(/exited unexpectedly|stdin|closed/i);
    await engine.close();
  });

  it('rejects with a timeout error when a worker stalls without responding', async () => {
    const hangingScript = writeExecutableScript(
      path.join(tmpRoot, 'hang.sh'),
      '#!/bin/sh\nexec sleep 30\n',
    );
    const engine = new PersistentExifToolEngine({
      perlPath: hangingScript,
      maxWorkers: 1,
      commandTimeoutMs: 250,
    });

    const start = Date.now();
    await expect(engine.getVersion()).rejects.toThrow(/timed out/i);
    expect(Date.now() - start).toBeLessThan(3000);

    await engine.close();
  });

  it('runs the next command on a fresh worker after a timeout', async () => {
    const { perlPath } = resolveExifToolPaths();
    const flag = path.join(tmpRoot, 'hung-once');
    const hangOnceScript = writeExecutableScript(
      path.join(tmpRoot, 'hang-once.sh'),
      `#!/bin/sh\nif [ ! -e "${flag}" ]; then : > "${flag}"; exec sleep 30; fi\nexec "${perlPath}" "$@"\n`,
    );
    const engine = new PersistentExifToolEngine({
      perlPath: hangOnceScript,
      maxWorkers: 1,
      commandTimeoutMs: 4000,
    });
    try {
      await expect(engine.getVersion()).rejects.toThrow(/timed out/i);
      await expect(engine.getVersion()).resolves.toMatch(/^\d+\.\d+/);
    } finally {
      await engine.close();
    }
  }, 20000);

  it('replaces a worker that died while idle instead of leaving commands queued', async () => {
    const engine = new PersistentExifToolEngine({ maxWorkers: 1 });
    try {
      await engine.getVersion();
      const [worker] = (
        engine as unknown as {
          workers: Array<{ proc: ChildProcess; isClosed(): boolean }>;
        }
      ).workers;
      worker.proc.kill('SIGKILL');
      await vi.waitFor(() => expect(worker.isClosed()).toBe(true));

      await expect(engine.getVersion()).resolves.toMatch(/^\d+\.\d+/);
    } finally {
      await engine.close();
    }
  }, 20000);
});
