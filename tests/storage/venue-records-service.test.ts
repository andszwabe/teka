import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import type { PlatformAdapter } from '../../src/core/platform/types';
import { emptyVenueDetails } from '../../src/shared/entities';

describe('venue records through the service (F-024)', () => {
  let tmp: string | null = null;
  const services: ArchiveService[] = [];

  afterEach(async () => {
    for (const service of services.splice(0)) await service.close();
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('creates no folder until the first save, and survives losing the index', async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-venue-service-'));
    const root = tmp;
    const vault = path.join(root, 'vault');
    fs.mkdirSync(vault);
    const open = async () => {
      const base = createDefaultPlatformAdapter();
      const platform: PlatformAdapter = Object.assign(Object.create(base), {
        getCacheBaseDir: () => path.join(root, 'cache'),
        getDataBaseDir: () => path.join(root, 'data'),
        getConfigBaseDir: () => path.join(root, 'config'),
      });
      const service = new ArchiveService(platform);
      services.push(service);
      await service.openArchive(vault);
      return service;
    };

    const first = await open();
    expect(first.listVenueRecords()).toEqual({ venues: [], problems: [] });
    expect(fs.existsSync(path.join(vault, '.teka', 'entities'))).toBe(false);

    const details = emptyVenueDetails();
    details.public.name = 'Example Gallery';
    const { record } = await first.createVenueRecord(details);
    await first.close();
    fs.rmSync(path.join(root, 'data'), { recursive: true, force: true });

    const again = await open();
    expect(again.listVenueRecords().venues.map((v) => v.record)).toEqual([record]);
  });
});
