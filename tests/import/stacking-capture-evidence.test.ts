import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  captureEvidenceFrom,
  collectDelivery,
  compareCaptureEvidence,
  compareCaptureMoments,
  deriveCardGroups,
  parseCaptureMoment,
  type StackFile,
} from '../../src/core/ingest/stacking';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { LinuxPosixAdapter } from '../../src/core/platform';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

const moment = (time: string, subSec?: string | number, offset?: string) =>
  parseCaptureMoment(time, subSec, offset);

describe('comparing capture moments', () => {
  const compare = (left: ReturnType<typeof moment>, right: ReturnType<typeof moment>) =>
    compareCaptureMoments(left, right).moment;

  it('treats a missing or unset time as neutral', () => {
    expect(moment('0000:00:00 00:00:00')).toBeNull();
    expect(compare(null, moment('2024:03:02 10:11:12'))).toBe('unknown');
  });

  it('respects time zones', () => {
    const warsaw = moment('2024:03:02 10:11:12', undefined, '+01:00');
    expect(compare(warsaw, moment('2024:03:02 09:11:12', undefined, '+00:00'))).toBe('same');
    expect(compare(warsaw, moment('2024:03:02 10:11:12', undefined, '+00:00'))).toBe('different');
  });

  it('counts a whole-hour gap without both zones as unknown', () => {
    const plain = moment('2024:03:02 10:11:12');
    expect(compare(plain, moment('2024:03:02 12:11:12'))).toBe('unknown');
    expect(compare(plain, moment('2024:03:02 10:11:13'))).toBe('different');
  });

  it('tells a burst apart by the fraction of a second, as finely as both files say', () => {
    const first = moment('2024:03:02 10:11:12', '045');
    expect(compare(first, moment('2024:03:02 10:11:12', 450))).toBe('different');
    expect(compareCaptureMoments(first, moment('2024:03:02 10:11:12', '04'))).toEqual({
      moment: 'same',
      precision: 'subsecond',
    });
    expect(compareCaptureMoments(first, moment('2024:03:02 10:11:12'))).toEqual({
      moment: 'same',
      precision: 'second',
    });
  });

  it('keeps the camera apart from the moment', () => {
    const evidence = (model: string, serial?: number) =>
      captureEvidenceFrom(
        { 'IFD0:Model': model, ...(serial ? { 'ExifIFD:SerialNumber': serial } : {}) },
        null,
      );
    expect(compareCaptureEvidence(evidence('A'), evidence('B')).camera).toBe('different');
    expect(compareCaptureEvidence(evidence('A'), evidence('A')).camera).toBe('unknown');
    expect(compareCaptureEvidence(evidence('A', 1), evidence('A', 1)).camera).toBe('same');
  });
});

describe('capture evidence from the delivery scan', () => {
  let root = '';
  let files: StackFile[] = [];

  beforeAll(async () => {
    root = createTempDir('teka-capture-');
    const delivery = path.join(root, 'delivery');
    fs.mkdirSync(delivery);
    const blank = path.join(root, 'blank.jpg');
    fs.writeFileSync(blank, await makeJpegBuffer(60, 40, { r: 120, g: 120, b: 120 }));

    const engine = new PersistentExifToolEngine({ maxWorkers: 1 });
    try {
      await engine.writeMetadataToStaging(blank, path.join(delivery, 'Study 001.jpg'), [
        '-ExifIFD:DateTimeOriginal=2024:03:02 10:11:12',
        '-ExifIFD:SubSecTimeOriginal=045',
        '-ExifIFD:OffsetTimeOriginal=+02:00',
        '-IFD0:Make=Example Camera',
        '-IFD0:Model=Model One',
        '-ExifIFD:SerialNumber=0012345',
        '-ExifIFD:LensModel=Example 35mm',
        '-ExifIFD:FocalLength=35',
        '-ExifIFD:ISO=400',
        '-ExifIFD:ExposureTime=1/200',
        '-ExifIFD:FNumber=2.8',
        '-IFD0:Orientation#=6',
        '-XMP-crs:RawFileName=_ABC0001.ARW',
        '-XMP-crs:HasSettings=True',
        '-XMP-xmpMM:PreservedFileName=_ABC0001.ARW',
        '-XMP-xmpMM:OriginalDocumentID=xmp.did:original',
        '-XMP-xmpMM:DocumentID=xmp.did:document',
        '-XMP-xmpMM:InstanceID=xmp.iid:instance',
        '-XMP-xmpMM:DerivedFrom={DocumentID=xmp.did:parent}',
        '-XMP-xmpMM:History+={Action=saved,SoftwareAgent=Example Editor}',
        '-XMP-xmp:CreatorTool=Example Editor',
      ]);
    } finally {
      await engine.close();
    }
    fs.copyFileSync(blank, path.join(delivery, 'Study 002.jpg'));

    files = await collectDelivery(delivery, new LinuxPosixAdapter());
  }, 120000);

  afterAll(() => {
    if (root) cleanupTempDir(root);
  });

  it('keeps what the one metadata read returned', () => {
    expect(files[0].capture).toMatchObject({
      moment: { local: '2024-03-02T10:11:12', subSec: '045', offsetMinutes: 120 },
      make: 'Example Camera',
      model: 'Model One',
      serial: '0012345',
      lens: 'Example 35mm',
      focalLength: '35.0 mm',
      iso: '400',
      exposureTime: '1/200',
      fNumber: '2.8',
      orientation: 6,
      stored: { width: 60, height: 40 },
      oriented: { width: 40, height: 60 },
      rawFileName: '_ABC0001.ARW',
      preservedFileName: '_ABC0001.ARW',
      originalDocumentId: 'xmp.did:original',
      documentId: 'xmp.did:document',
      instanceId: 'xmp.iid:instance',
      derivedFrom: { documentId: 'xmp.did:parent' },
      creatorTool: 'Example Editor',
      hasSettings: true,
      history: [{ action: 'saved', softwareAgent: 'Example Editor' }],
    });
  });

  it('is neutral for a file that carries none, and changes no card', () => {
    expect(files[1].capture?.moment).toBeNull();
    expect(compareCaptureEvidence(files[0].capture, files[1].capture).moment).toBe('unknown');
    expect(deriveCardGroups(files, {})).toHaveLength(2);
  });
});
