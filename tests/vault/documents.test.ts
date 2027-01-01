import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { importDocument, readDocumentRecords } from '../../src/core/documents/store';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import type { PlatformAdapter } from '../../src/core/platform/types';
import { syntheticPdf } from '../helpers/synthetic-pdf';

const sha = (file: string): string =>
  crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

describe('artist PDFs (F-021)', () => {
  let tmp: string;
  let artist: string;
  let curator: string;
  let service: ArchiveService;
  let archiveId: string;
  const services: ArchiveService[] = [];

  function newService(machine: string): ArchiveService {
    const base = createDefaultPlatformAdapter();
    const platform: PlatformAdapter = Object.assign(Object.create(base), {
      getCacheBaseDir: () => path.join(tmp, machine, 'cache'),
      getDataBaseDir: () => path.join(tmp, machine, 'data'),
      getConfigBaseDir: () => path.join(tmp, machine, 'config'),
    });
    const created = new ArchiveService(platform);
    services.push(created);
    return created;
  }

  function source(name: string, bytes: Buffer = syntheticPdf(['One', 'Two'])): string {
    const file = path.join(tmp, 'incoming', name);
    fs.writeFileSync(file, bytes);
    return file;
  }

  const stored = (): string[] => fs.readdirSync(path.join(curator, '_documents')).sort();

  beforeEach(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-documents-'));
    artist = path.join(tmp, 'artist');
    curator = path.join(tmp, 'curator');
    for (const dir of [artist, curator, path.join(tmp, 'incoming')]) fs.mkdirSync(dir);
    const theirs = newService('artist-machine');
    await theirs.openArchive(artist);
    await theirs.close();
    service = newService('curator-machine');
    await service.addVault({ path: curator });
    const state = await service.linkArtistVault({ path: artist, name: 'Example Archive' });
    archiveId = state.archives![0].archiveId;
  });

  afterEach(async () => {
    for (const s of services.splice(0)) await s.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('copies the file unchanged, records it, and leaves the source and the artist vault alone', async () => {
    const file = source('Catalogue.pdf');
    const before = { hash: sha(file), mtime: fs.statSync(file).mtimeMs };
    const artistBefore = fs.readdirSync(artist, { recursive: true }).sort();
    expect(fs.existsSync(path.join(curator, '_documents'))).toBe(false);

    expect(await service.addDocuments(archiveId, [file])).toEqual({
      added: 1,
      duplicates: 0,
      failed: [],
    });

    const [doc] = await service.listDocuments(archiveId);
    expect(doc).toMatchObject({
      fileName: 'Catalogue.pdf',
      title: 'Synthetic catalogue',
      pageCount: 2,
      condition: 'ok',
      sha256: before.hash,
      available: true,
    });
    expect(sha(path.join(curator, '_documents', 'Catalogue.pdf'))).toBe(before.hash);
    expect({ hash: sha(file), mtime: fs.statSync(file).mtimeMs }).toEqual(before);
    expect(fs.readdirSync(artist, { recursive: true }).sort()).toEqual(artistBefore);
    expect(Buffer.from(await service.readDocument(doc.documentId))).toEqual(fs.readFileSync(file));
  });

  it('adds nothing for a duplicate and gives a different file of the same name its own', async () => {
    const first = source('Catalogue.pdf');
    await service.addDocuments(archiveId, [first]);
    const again = await service.addDocuments(archiveId, [first, source('Copy.pdf')]);
    expect(again).toMatchObject({ added: 0, duplicates: 2 });
    expect(stored()).toEqual(['Catalogue.pdf']);

    await service.addDocuments(archiveId, [source('Catalogue.pdf', syntheticPdf(['Other']))]);
    expect(stored()).toHaveLength(2);
    expect(await service.listDocuments(archiveId)).toHaveLength(2);
  });

  it('keeps damaged and protected files, and labels them', async () => {
    const damaged = source('Broken.pdf', Buffer.from('%PDF-1.7\nnot really a document'));
    const result = await service.addDocuments(archiveId, [damaged]);
    expect(result).toMatchObject({ added: 1, failed: [] });
    expect((await service.listDocuments(archiveId))[0]).toMatchObject({ condition: 'damaged' });

    await importDocument(
      {
        platform: createDefaultPlatformAdapter(),
        readTags: async () => ({
          'File:FileType': 'PDF',
          'PDF:Encryption': 'Standard V2.3',
          'PDF:PageCount': 3,
        }),
      },
      curator,
      'someone-else',
      source('Locked.pdf', syntheticPdf(['Locked'])),
    );
    expect(readDocumentRecords(curator).find((r) => r.fileName === 'Locked.pdf')).toMatchObject({
      condition: 'encrypted',
      pageCount: 3,
    });
  });

  it('leaves no record after an interrupted import, and takes the copy over next time', async () => {
    const file = source('Catalogue.pdf');
    const platform = createDefaultPlatformAdapter();
    const vaultId = service.listLinkedArchives()[0].vaultId;
    await expect(
      importDocument(
        { platform, readTags: async () => Promise.reject(new Error('stopped')) },
        curator,
        vaultId,
        file,
      ),
    ).rejects.toThrow('stopped');
    expect(readDocumentRecords(curator)).toEqual([]);
    expect(stored()).toEqual(['Catalogue.pdf']);

    expect(await service.addDocuments(archiveId, [file])).toMatchObject({ added: 1 });
    expect(stored()).toEqual(['Catalogue.pdf']);
  });

  it('is not indexed, and survives deleting the index and linking again', async () => {
    await service.addDocuments(archiveId, [source('Catalogue.pdf')]);
    await service.rescanArchive();
    expect(service.getSummary()!.totalStacks).toBe(0);
    await service.unlinkArchive(archiveId);
    await service.close();
    fs.rmSync(path.join(tmp, 'curator-machine', 'data'), { recursive: true, force: true });

    const again = newService('curator-machine');
    await again.openArchive(curator);
    const state = await again.linkArtistVault({ path: artist });
    const docs = await again.listDocuments(state.archives![0].archiveId);
    expect(docs).toMatchObject([{ fileName: 'Catalogue.pdf', available: true }]);
  });

  it('never hands out a file from outside _documents', async () => {
    await service.addDocuments(archiveId, [source('Catalogue.pdf')]);
    const [doc] = await service.listDocuments(archiveId);
    const outside = source('Outside.pdf');
    const kept = path.join(curator, '_documents', 'Catalogue.pdf');

    await expect(service.readDocument(outside)).rejects.toThrow(/cannot find/);
    fs.rmSync(kept);
    fs.symlinkSync(outside, kept);
    await expect(service.documentPath(doc.documentId)).rejects.toThrow(/cannot find/);

    const record = path.join(curator, '.teka', 'documents', `${doc.documentId}.json`);
    const json = JSON.parse(fs.readFileSync(record, 'utf8'));
    for (const bad of ['_documents/../.teka/vault.json', '../incoming/Outside.pdf', outside]) {
      fs.writeFileSync(record, JSON.stringify({ ...json, path: bad }));
      await expect(service.documentPath(doc.documentId), bad).rejects.toThrow(/cannot find/);
    }
  });

  it('can be read but not added to while the artist archive is shown', async () => {
    await service.addDocuments(archiveId, [source('Catalogue.pdf')]);
    await service.openLinkedArchive(archiveId);
    expect(await service.listDocuments(archiveId)).toHaveLength(1);
    await expect(async () => service.addDocuments(archiveId, [source('B.pdf')])).rejects.toThrow(
      /only look at/,
    );
  });
});
