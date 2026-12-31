import fs from 'node:fs';
import path from 'node:path';
import { normalizeTitleQuery } from '../../shared/title-matcher';
import type {
  ArtworkSummary,
  FileRecord,
  ImageRole,
  ImageStack,
  VenueCoverCandidate,
  VenueCoverCandidatesOptions,
  VenueCoverInfo,
  VenueSummary,
} from '../../shared/types';
import type { ArtworkEventRow, FileArtworkRow, FileEventRow } from '../db/database';
import { isViewStack } from '../db/queries';
import { isConflictCopy, trustedFiles } from '../identity/conflict-copy';
import type { ExifToolEngine } from '../metadata/exiftool-adapter';
import { extractFilenameSequenceOrder } from '../naming/patterns';
import {
  allocateFunctionalImageFileName,
  type FunctionalImageEntry,
  type FunctionalImageSource,
  type FunctionalImageStore,
} from './functional-image-store';

export const VENUE_COVER_CATEGORY = 'venues';
export const VENUE_COVER_SLOT = 'cover';

const PREVIEW_ROLE_PRIORITY: Record<ImageRole, number> = {
  web: 0,
  master: 1,
  raw: 2,
  other: 99,
  sidecar: 99,
};

export interface VenueCoverContext {
  files: readonly FileRecord[];
  stacks: readonly ImageStack[];
  fileEvents: readonly FileEventRow[];
  fileArtworks: readonly FileArtworkRow[];
  artworkEvents: readonly ArtworkEventRow[];
  artworkSummaries: readonly ArtworkSummary[];
}

export interface VenueCoverCandidateSelection {
  candidate: {
    file: FileRecord;
    eventId: string | null;
    visibleArtworkCount: number;
  } | null;
  skippedCloudOnlyBetter: boolean;
}

export interface RenamedVenueHint {
  oldKey: string;
  newKey: string;
  newName: string;
}

interface Deferred<T> {
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
}

interface QueuedTask {
  run: () => void;
}

/**
 * Per-store prioritized mutex + auto-reconciliation coalescer.
 * - All cover JPEG writes and `index.json` updates run strictly one step at a time.
 * - Manual actions (`setVenueCoverFromTeka`, `setVenueCoverFromDisk`, `refreshVenueCover`)
 *   wait for any currently executing step to finish, then always run ahead of queued auto steps.
 * - Concurrent automatic reconciliations coalesce into at most one running pass plus one pending
 *   pass (at most two runs), preserving any accumulated `RenamedVenueHint`s.
 */
class VenueCoverQueue {
  private serialRunning = false;
  private manualQueue: QueuedTask[] = [];
  private autoStepQueue: QueuedTask[] = [];
  private autoRunning = false;
  private autoPending: {
    fn: (renamedVenues: RenamedVenueHint[]) => Promise<void>;
    waiters: Array<Deferred<void>>;
  } | null = null;
  private pendingRenamedVenues: RenamedVenueHint[] = [];

  constructor(private readonly onIdle: () => void) {}

  get isIdle(): boolean {
    return (
      !this.serialRunning &&
      this.manualQueue.length === 0 &&
      this.autoStepQueue.length === 0 &&
      !this.autoRunning &&
      this.autoPending === null
    );
  }

  runManual<T>(fn: () => Promise<T> | T): Promise<T> {
    return this.enqueueSerial(this.manualQueue, fn);
  }

  runAutoStep<T>(fn: () => Promise<T> | T): Promise<T> {
    return this.enqueueSerial(this.autoStepQueue, fn);
  }

  enqueueAuto(
    fn: (renamedVenues: RenamedVenueHint[]) => Promise<void>,
    renamedVenue?: RenamedVenueHint,
  ): Promise<void> {
    if (!this.autoRunning) {
      this.autoRunning = true;
      const initialHints = renamedVenue ? [renamedVenue] : [];
      return new Promise<void>((resolve, reject) => {
        void this.runAutoLoop(fn, initialHints, { resolve, reject });
      });
    }

    if (renamedVenue) {
      this.pendingRenamedVenues.push(renamedVenue);
    }
    return new Promise<void>((resolve, reject) => {
      if (!this.autoPending) {
        this.autoPending = { fn, waiters: [{ resolve, reject }] };
      } else {
        this.autoPending.fn = fn;
        this.autoPending.waiters.push({ resolve, reject });
      }
    });
  }

  private async runAutoLoop(
    firstFn: (renamedVenues: RenamedVenueHint[]) => Promise<void>,
    firstHints: RenamedVenueHint[],
    firstWaiter?: { resolve: () => void; reject: (reason?: unknown) => void },
  ): Promise<void> {
    // The first caller settles after its own pass; later queued passes must not delay it.
    try {
      await firstFn(firstHints);
      firstWaiter?.resolve();
    } catch (err) {
      firstWaiter?.reject(err);
    }

    while (this.autoPending !== null) {
      const next = this.autoPending;
      this.autoPending = null;
      const hints = this.pendingRenamedVenues;
      this.pendingRenamedVenues = [];
      try {
        await next.fn(hints);
        for (const waiter of next.waiters) waiter.resolve();
      } catch (err) {
        for (const waiter of next.waiters) waiter.reject(err);
      }
    }

    this.autoRunning = false;
    if (this.isIdle) this.onIdle();
  }

  private enqueueSerial<T>(target: QueuedTask[], fn: () => Promise<T> | T): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      target.push({
        run: () => {
          Promise.resolve()
            .then(fn)
            .then(resolve, reject)
            .finally(() => {
              this.serialRunning = false;
              this.drainSerial();
            });
        },
      });
      this.drainSerial();
    });
  }

  private drainSerial(): void {
    if (this.serialRunning) return;
    const next = this.manualQueue.shift() ?? this.autoStepQueue.shift();
    if (!next) {
      if (this.isIdle) this.onIdle();
      return;
    }
    this.serialRunning = true;
    next.run();
  }
}

const venueCoverQueues = new Map<string, VenueCoverQueue>();

function getVenueCoverQueue(store: FunctionalImageStore): VenueCoverQueue {
  const key = path.resolve(store.categoryDir);
  let queue = venueCoverQueues.get(key);
  if (!queue) {
    const created = new VenueCoverQueue(() => {
      if (venueCoverQueues.get(key) === created && created.isIdle) {
        venueCoverQueues.delete(key);
      }
    });
    queue = created;
    venueCoverQueues.set(key, created);
  }
  return queue;
}

/** Runs a manual cover operation serialized with auto reconciliations, prioritized ahead of queued auto steps. */
export function runVenueCoverManual<T>(
  store: FunctionalImageStore,
  fn: () => Promise<T> | T,
): Promise<T> {
  return getVenueCoverQueue(store).runManual(fn);
}

/** Coalesces automatic cover reconciliation passes per store (at most 1 running + 1 pending). */
export function enqueueVenueCoverAuto(
  store: FunctionalImageStore,
  fn: (renamedVenues: RenamedVenueHint[]) => Promise<void>,
  renamedVenue?: RenamedVenueHint,
): Promise<void> {
  return getVenueCoverQueue(store).enqueueAuto(fn, renamedVenue);
}

function compareCodePoint(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function isPreviewableRole(role: ImageRole): boolean {
  return role === 'web' || role === 'master' || role === 'raw';
}

function pickLocalStackFile(stack: ImageStack): FileRecord | null {
  if (
    stack.previewFile &&
    !stack.previewFile.isDataless &&
    isPreviewableRole(stack.previewFile.imageRole)
  ) {
    return stack.previewFile;
  }
  const locals = stack.files
    .filter((f) => !f.isDataless && isPreviewableRole(f.imageRole))
    .sort((a, b) => {
      const roleCmp = PREVIEW_ROLE_PRIORITY[a.imageRole] - PREVIEW_ROLE_PRIORITY[b.imageRole];
      if (roleCmp !== 0) return roleCmp;
      return compareCodePoint(a.relativeNfcPath, b.relativeNfcPath);
    });
  return locals[0] ?? null;
}

function isStackCloudOnly(stack: ImageStack): boolean {
  return stack.files.some((f) => f.isDataless && isPreviewableRole(f.imageRole));
}

function getStackFilenameOrder(stack: ImageStack): number | null {
  if (stack.filenameSequenceOrder !== undefined) {
    return stack.filenameSequenceOrder;
  }
  const name = stack.previewFile?.fileNameNfc ?? stack.files[0]?.fileNameNfc;
  return name ? extractFilenameSequenceOrder(name) : null;
}

function countVisibleArtworks(
  stack: ImageStack,
  artworkInvSetByStack: ReadonlyMap<string, Set<string>>,
): number {
  const linkCount = artworkInvSetByStack.get(stack.shotKey)?.size ?? 0;
  const metaArtworks = stack.metadata?.artworks ?? [];
  const metaKeys = new Set<string>();
  for (const art of metaArtworks) {
    const key = art.invNo?.trim() || (art.title ? normalizeTitleQuery(art.title) : '');
    if (key) metaKeys.add(key);
  }
  return Math.max(linkCount, metaKeys.size);
}

function buildArtworkInvSetByStack(
  fileById: ReadonlyMap<string, FileRecord>,
  fileArtworks: readonly FileArtworkRow[],
): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>();
  for (const fa of fileArtworks) {
    const file = fileById.get(fa.file_id);
    if (!file) continue;
    let set = map.get(file.shotKey);
    if (!set) {
      set = new Set<string>();
      map.set(file.shotKey, set);
    }
    set.add(fa.artwork_inv_no);
  }
  return map;
}

function arraysEqual(a: readonly string[] | undefined, b: readonly string[]): boolean {
  if (!a || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function sortedVenueEventIds(venue: VenueSummary): string[] {
  return Array.from(new Set(venue.events.map((e) => e.eventId))).sort(compareCodePoint);
}

export function buildPhotoSource(
  file: FileRecord,
  eventId: string | null,
  eventIds: readonly string[],
): FunctionalImageSource {
  return {
    fileId: file.fileId,
    ...(file.xmpDocId ? { documentId: file.xmpDocId } : {}),
    ...(file.imageDataHash ? { imageDataHash: file.imageDataHash } : {}),
    ...(file.headTailHash ? { headTailHash: file.headTailHash } : {}),
    relativePath: file.relativeNfcPath,
    ...(eventId ? { eventId } : {}),
    eventIds: [...eventIds],
  };
}

function sameRecordedPhoto(source: FunctionalImageSource, file: FileRecord): boolean {
  if (source.documentId && file.xmpDocId && source.documentId === file.xmpDocId) return true;
  if (source.imageDataHash && file.imageDataHash && source.imageDataHash === file.imageDataHash) {
    return true;
  }
  if (source.headTailHash && file.headTailHash && source.headTailHash === file.headTailHash) {
    return true;
  }
  if (source.fileId && source.fileId === file.fileId) return true;
  return false;
}

/**
 * Finds the recorded source photo in the indexed files using content identity first
 * (`documentId` -> `imageDataHash` -> `headTailHash` -> `fileId`). Returns a match only
 * when the file is local (not Drive-only) and exists on disk.
 */
export function matchRecordedSourceFile(
  source: FunctionalImageSource,
  files: readonly FileRecord[],
): FileRecord | null {
  const rankCandidate = (list: readonly FileRecord[]): FileRecord | null => {
    const usable = list.filter((f) => !f.isDataless && isPreviewableRole(f.imageRole));
    if (usable.length === 0) return null;
    usable.sort((a, b) => {
      const conflictCmp = Number(isConflictCopy(a)) - Number(isConflictCopy(b));
      if (conflictCmp !== 0) return conflictCmp;
      const roleCmp = PREVIEW_ROLE_PRIORITY[a.imageRole] - PREVIEW_ROLE_PRIORITY[b.imageRole];
      if (roleCmp !== 0) return roleCmp;
      return compareCodePoint(a.relativeNfcPath, b.relativeNfcPath);
    });
    for (const candidate of usable) {
      if (fs.existsSync(candidate.rawFsPath)) return candidate;
    }
    return null;
  };

  if (source.documentId) {
    const match = rankCandidate(files.filter((f) => f.xmpDocId === source.documentId));
    if (match) return match;
  }
  if (source.imageDataHash) {
    const match = rankCandidate(files.filter((f) => f.imageDataHash === source.imageDataHash));
    if (match) return match;
  }
  if (source.headTailHash) {
    const match = rankCandidate(files.filter((f) => f.headTailHash === source.headTailHash));
    if (match) return match;
  }
  if (source.fileId) {
    const match = rankCandidate(files.filter((f) => f.fileId === source.fileId));
    if (match) return match;
  }
  return null;
}

/**
 * The single resolver for automatic venue cover selection and fallback (docs/67 §10).
 *
 * Unlike `resolveEventThumbnail`, manual shot order (`stackOrder`) is deliberately ignored so
 * the widest / most representative shot (the one showing the most artworks) always wins.
 *
 * Order:
 *   1. Exhibition view shots across all events at the venue, sorted by:
 *      visibleArtworkCount DESC -> eventYear DESC -> latestMtimeMs DESC ->
 *      filenameOrder ASC -> relativePath ASC.
 *      Drive-only shots are skipped and flagged via `skippedCloudOnlyBetter` so future rescans retry.
 *   2. Fallback: first artwork linked to the venue's events with a local preview file
 *      (sorted deterministically by title, then artworkInvNo).
 */
export function selectBestVenueCoverCandidate(
  venue: VenueSummary,
  ctx: VenueCoverContext,
): VenueCoverCandidateSelection {
  const venueEventById = new Map(venue.events.map((e) => [e.eventId, e]));
  const fileById = new Map(ctx.files.map((f) => [f.fileId, f]));
  const stackByKey = new Map(ctx.stacks.map((s) => [s.shotKey, s]));
  const artworkInvSetByStack = buildArtworkInvSetByStack(fileById, ctx.fileArtworks);

  const viewEntryByShot = new Map<
    string,
    { stack: ImageStack; eventId: string; eventYear: string }
  >();
  for (const fe of ctx.fileEvents) {
    const ev = venueEventById.get(fe.event_id);
    if (!ev) continue;
    const file = fileById.get(fe.file_id);
    if (!file) continue;
    const stack = stackByKey.get(file.shotKey);
    if (!stack || !isViewStack(stack)) continue;

    const year = ev.year?.trim() ?? '';
    const existing = viewEntryByShot.get(stack.shotKey);
    if (
      !existing ||
      year > existing.eventYear ||
      (year === existing.eventYear && compareCodePoint(ev.eventId, existing.eventId) < 0)
    ) {
      viewEntryByShot.set(stack.shotKey, { stack, eventId: ev.eventId, eventYear: year });
    }
  }

  const trustedStacks = new Set(
    trustedFiles(Array.from(viewEntryByShot.values()).map((entry) => entry.stack)).map(
      (s) => s.shotKey,
    ),
  );

  const rankedViews = Array.from(viewEntryByShot.values())
    .filter((entry) => trustedStacks.has(entry.stack.shotKey))
    .map((entry) => {
      const localFile = pickLocalStackFile(entry.stack);
      const isCloudOnly = !localFile && isStackCloudOnly(entry.stack);
      const repPath =
        localFile?.relativeNfcPath ??
        entry.stack.previewFile?.relativeNfcPath ??
        entry.stack.files[0]?.relativeNfcPath ??
        entry.stack.shotKey;
      return {
        stack: entry.stack,
        eventId: entry.eventId,
        eventYear: entry.eventYear,
        visibleArtworkCount: countVisibleArtworks(entry.stack, artworkInvSetByStack),
        filenameOrder: getStackFilenameOrder(entry.stack),
        latestMtimeMs: entry.stack.latestMtimeMs,
        repPath,
        localFile,
        isCloudOnly,
      };
    })
    .filter((item) => item.localFile !== null || item.isCloudOnly);

  rankedViews.sort((a, b) => {
    if (b.visibleArtworkCount !== a.visibleArtworkCount) {
      return b.visibleArtworkCount - a.visibleArtworkCount;
    }
    if (b.eventYear !== a.eventYear) {
      return compareCodePoint(b.eventYear, a.eventYear);
    }
    if (b.latestMtimeMs !== a.latestMtimeMs) {
      return b.latestMtimeMs - a.latestMtimeMs;
    }
    const aOrder = a.filenameOrder ?? Number.POSITIVE_INFINITY;
    const bOrder = b.filenameOrder ?? Number.POSITIVE_INFINITY;
    if (aOrder !== bOrder) return aOrder - bOrder;
    return compareCodePoint(a.repPath, b.repPath);
  });

  let sawCloudOnlyBeforeLocal = false;
  for (const item of rankedViews) {
    if (item.localFile) {
      return {
        candidate: {
          file: item.localFile,
          eventId: item.eventId,
          visibleArtworkCount: item.visibleArtworkCount,
        },
        skippedCloudOnlyBetter: sawCloudOnlyBeforeLocal,
      };
    }
    if (item.isCloudOnly) {
      sawCloudOnlyBeforeLocal = true;
    }
  }

  // Fallback tier: first linked artwork with a local preview file.
  const artworkByInv = new Map(ctx.artworkSummaries.map((a) => [a.artworkInvNo, a]));
  const eventIdByArtwork = new Map<string, string>();
  for (const ae of ctx.artworkEvents) {
    if (!venueEventById.has(ae.event_id)) continue;
    const prev = eventIdByArtwork.get(ae.artwork_inv_no);
    if (!prev || compareCodePoint(ae.event_id, prev) < 0) {
      eventIdByArtwork.set(ae.artwork_inv_no, ae.event_id);
    }
  }

  const artworks = Array.from(eventIdByArtwork.keys())
    .map((inv) => artworkByInv.get(inv))
    .filter((art): art is ArtworkSummary => Boolean(art))
    .sort((a, b) => {
      const titleCmp = a.title.localeCompare(b.title);
      if (titleCmp !== 0) return titleCmp;
      return compareCodePoint(a.artworkInvNo, b.artworkInvNo);
    });

  for (const art of artworks) {
    if (
      art.thumbnailFile &&
      !art.thumbnailFile.isDataless &&
      isPreviewableRole(art.thumbnailFile.imageRole)
    ) {
      return {
        candidate: {
          file: art.thumbnailFile,
          eventId: eventIdByArtwork.get(art.artworkInvNo) ?? null,
          visibleArtworkCount: 1,
        },
        skippedCloudOnlyBetter: sawCloudOnlyBeforeLocal,
      };
    }
  }

  return {
    candidate: null,
    skippedCloudOnlyBetter: sawCloudOnlyBeforeLocal,
  };
}

function collectVenueEventFileIds(
  venue: VenueSummary,
  ctx: VenueCoverContext,
): Set<string> {
  const venueEventIds = new Set(venue.events.map((e) => e.eventId));
  const fileIds = new Set<string>();
  for (const fe of ctx.fileEvents) {
    if (venueEventIds.has(fe.event_id)) fileIds.add(fe.file_id);
  }
  for (const ae of ctx.artworkEvents) {
    if (!venueEventIds.has(ae.event_id)) continue;
    for (const fa of ctx.fileArtworks) {
      if (fa.artwork_inv_no === ae.artwork_inv_no) fileIds.add(fa.file_id);
    }
  }
  return fileIds;
}

async function migrateRenamedVenues(
  store: FunctionalImageStore,
  venues: readonly VenueSummary[],
  ctx: VenueCoverContext,
  renamedVenue?: RenamedVenueHint,
): Promise<void> {
  const venueByKey = new Map(venues.map((v) => [v.venueKey, v]));
  let index = store.readIndex();

  if (
    renamedVenue &&
    renamedVenue.oldKey !== renamedVenue.newKey &&
    index.entries[renamedVenue.oldKey] &&
    !venueByKey.has(renamedVenue.oldKey) &&
    !index.entries[renamedVenue.newKey]
  ) {
    await store.renameEntry(
      renamedVenue.oldKey,
      renamedVenue.newKey,
      renamedVenue.newName,
      'venue',
    );
    index = store.readIndex();
  }

  const orphanKeys = Object.keys(index.entries).filter((key) => !venueByKey.has(key));
  const newVenues = venues.filter((v) => !index.entries[v.venueKey]);
  if (orphanKeys.length === 0 || newVenues.length === 0) return;

  const newVenueEventIds = new Map(newVenues.map((v) => [v.venueKey, new Set(v.events.map((e) => e.eventId))]));
  const newVenueFileIds = new Map(newVenues.map((v) => [v.venueKey, collectVenueEventFileIds(v, ctx)]));
  const fileById = new Map(ctx.files.map((f) => [f.fileId, f]));

  const claimedNewKeys = new Set<string>();
  for (const orphanKey of orphanKeys) {
    const entry = index.entries[orphanKey];
    if (!entry) continue;
    const oldEventIds = new Set<string>([
      ...(entry.source.eventIds ?? []),
      ...(entry.source.eventId ? [entry.source.eventId] : []),
    ]);

    let bestVenue: VenueSummary | null = null;
    let bestScore = 0;

    for (const candidateVenue of newVenues) {
      if (claimedNewKeys.has(candidateVenue.venueKey)) continue;
      let score = 0;
      const candEvents = newVenueEventIds.get(candidateVenue.venueKey)!;
      for (const evId of oldEventIds) {
        if (candEvents.has(evId)) score += 10;
      }
      if (score === 0) {
        const candFiles = newVenueFileIds.get(candidateVenue.venueKey)!;
        for (const fid of candFiles) {
          const file = fileById.get(fid);
          if (file && sameRecordedPhoto(entry.source, file)) {
            score += 5;
            break;
          }
        }
      }
      if (score > bestScore) {
        bestScore = score;
        bestVenue = candidateVenue;
      }
    }

    if (bestVenue && bestScore > 0) {
      claimedNewKeys.add(bestVenue.venueKey);
      await store.renameEntry(orphanKey, bestVenue.venueKey, bestVenue.name, 'venue');
    }
  }
}

export async function reconcileVenueCoversImmediate(params: {
  store: FunctionalImageStore;
  venues: readonly VenueSummary[];
  ctx: VenueCoverContext;
  exiftool: ExifToolEngine;
  renamedVenue?: RenamedVenueHint;
  renamedVenues?: readonly RenamedVenueHint[];
}): Promise<void> {
  const { store, venues, ctx, exiftool } = params;
  const queue = getVenueCoverQueue(store);
  const hints: RenamedVenueHint[] = [
    ...(params.renamedVenues ?? []),
    ...(params.renamedVenue ? [params.renamedVenue] : []),
  ];

  await queue.runAutoStep(async () => {
    if (hints.length === 0) {
      await migrateRenamedVenues(store, venues, ctx);
    } else {
      for (const hint of hints) {
        await migrateRenamedVenues(store, venues, ctx, hint);
      }
    }
  });

  for (const venue of venues) {
    await queue.runAutoStep(() => reconcileSingleVenueCover({ store, venue, ctx, exiftool }));
  }
}

export async function reconcileVenueCovers(params: {
  store: FunctionalImageStore;
  venues: readonly VenueSummary[];
  ctx: VenueCoverContext;
  exiftool: ExifToolEngine;
  renamedVenue?: RenamedVenueHint;
}): Promise<void> {
  const queue = getVenueCoverQueue(params.store);
  await queue.enqueueAuto(
    (renamedVenues) =>
      reconcileVenueCoversImmediate({
        store: params.store,
        venues: params.venues,
        ctx: params.ctx,
        exiftool: params.exiftool,
        renamedVenues,
      }),
    params.renamedVenue,
  );
}

async function reconcileSingleVenueCover(params: {
  store: FunctionalImageStore;
  venue: VenueSummary;
  ctx: VenueCoverContext;
  exiftool: ExifToolEngine;
}): Promise<void> {
  const { store, venue, ctx, exiftool } = params;
  {
    const eventIds = sortedVenueEventIds(venue);
    const index = store.readIndex();
    const entry = index.entries[venue.venueKey] ?? null;

    if (!entry) {
      const { candidate, skippedCloudOnlyBetter } = selectBestVenueCoverCandidate(venue, ctx);
      if (candidate) {
        const fileName = allocateFunctionalImageFileName(
          index.entries,
          venue.venueKey,
          venue.name,
          VENUE_COVER_SLOT,
          'venue',
        );
        try {
          await store.processAndWriteJpeg(candidate.file.rawFsPath, fileName, {
            isRaw: candidate.file.imageRole === 'raw',
            exiftool,
          });
          store.upsertEntry({
            key: venue.venueKey,
            label: venue.name,
            slot: VENUE_COVER_SLOT,
            fileName,
            origin: 'auto',
            source: buildPhotoSource(candidate.file, candidate.eventId, eventIds),
            selectedAt: new Date().toISOString(),
            missing: false,
            revision: 1,
            ...(skippedCloudOnlyBetter ? { pendingRetry: true } : {}),
          });
        } catch (err) {
          console.warn(`[TEKA] Could not create cover for venue "${venue.name}":`, err);
        }
      } else if (skippedCloudOnlyBetter) {
        const fileName = allocateFunctionalImageFileName(
          index.entries,
          venue.venueKey,
          venue.name,
          VENUE_COVER_SLOT,
          'venue',
        );
        store.upsertEntry({
          key: venue.venueKey,
          label: venue.name,
          slot: VENUE_COVER_SLOT,
          fileName,
          origin: 'auto',
          source: { eventIds },
          selectedAt: new Date().toISOString(),
          missing: false,
          revision: 0,
          pendingRetry: true,
        });
      }
      return;
    }

    const fileExists = entry.revision > 0 && store.hasFileOnDisk(entry.fileName);

    if (entry.origin === 'auto') {
      if (entry.pendingRetry) {
        const { candidate, skippedCloudOnlyBetter } = selectBestVenueCoverCandidate(venue, ctx);
        const isSameSource =
          candidate !== null &&
          fileExists &&
          sameRecordedPhoto(entry.source, candidate.file);
        if (candidate && !isSameSource) {
          try {
            await store.processAndWriteJpeg(candidate.file.rawFsPath, entry.fileName, {
              isRaw: candidate.file.imageRole === 'raw',
              exiftool,
            });
            store.upsertEntry({
              ...entry,
              label: venue.name,
              source: buildPhotoSource(candidate.file, candidate.eventId, eventIds),
              selectedAt: new Date().toISOString(),
              missing: false,
              revision: entry.revision + 1,
              pendingRetry: skippedCloudOnlyBetter || undefined,
            });
          } catch (err) {
            console.warn(`[TEKA] Could not update cover for venue "${venue.name}":`, err);
          }
        } else if (!skippedCloudOnlyBetter && fileExists) {
          const rest: FunctionalImageEntry = { ...entry };
          delete rest.pendingRetry;
          store.upsertEntry({
            ...rest,
            label: venue.name,
            source: { ...entry.source, eventIds },
            missing: false,
          });
        } else if (!arraysEqual(entry.source.eventIds, eventIds)) {
          store.upsertEntry({
            ...entry,
            label: venue.name,
            source: { ...entry.source, eventIds },
          });
        }
      } else if (!fileExists) {
        // Missing auto cover file: rebuild from recorded source first, then best candidate.
        const recordedFile = matchRecordedSourceFile(entry.source, ctx.files);
        if (recordedFile) {
          try {
            await store.processAndWriteJpeg(recordedFile.rawFsPath, entry.fileName, {
              isRaw: recordedFile.imageRole === 'raw',
              exiftool,
            });
            store.upsertEntry({
              ...entry,
              label: venue.name,
              source: {
                ...entry.source,
                fileId: recordedFile.fileId,
                relativePath: recordedFile.relativeNfcPath,
                eventIds,
              },
              missing: false,
              revision: entry.revision + 1,
            });
            return;
          } catch (err) {
            console.warn(`[TEKA] Could not rebuild cover for venue "${venue.name}":`, err);
          }
        }

        const { candidate, skippedCloudOnlyBetter } = selectBestVenueCoverCandidate(venue, ctx);
        if (candidate) {
          try {
            await store.processAndWriteJpeg(candidate.file.rawFsPath, entry.fileName, {
              isRaw: candidate.file.imageRole === 'raw',
              exiftool,
            });
            store.upsertEntry({
              ...entry,
              label: venue.name,
              source: buildPhotoSource(candidate.file, candidate.eventId, eventIds),
              selectedAt: new Date().toISOString(),
              missing: false,
              revision: entry.revision + 1,
              pendingRetry: skippedCloudOnlyBetter || undefined,
            });
          } catch (err) {
            console.warn(`[TEKA] Could not regenerate cover for venue "${venue.name}":`, err);
          }
        } else if (skippedCloudOnlyBetter) {
          store.upsertEntry({
            ...entry,
            label: venue.name,
            source: { ...entry.source, eventIds },
            missing: false,
            pendingRetry: true,
          });
        }
      } else if (!arraysEqual(entry.source.eventIds, eventIds) || entry.missing) {
        // One-time rule: keep the existing auto cover untouched; only record latest eventIds.
        store.upsertEntry({
          ...entry,
          label: venue.name,
          source: { ...entry.source, eventIds },
          missing: false,
        });
      }
      return;
    }

    // Manual choice (`teka` or `disk`): never overwrite origin/source with an automatic pick.
    if (fileExists) {
      if (entry.missing || !arraysEqual(entry.source.eventIds, eventIds)) {
        store.upsertEntry({
          ...entry,
          label: venue.name,
          source: { ...entry.source, eventIds },
          missing: false,
        });
      }
      return;
    }

    const matched = matchRecordedSourceFile(entry.source, ctx.files);
    if (matched) {
      try {
        await store.processAndWriteJpeg(matched.rawFsPath, entry.fileName, {
          isRaw: matched.imageRole === 'raw',
          exiftool,
        });
        store.upsertEntry({
          ...entry,
          label: venue.name,
          source: {
            ...entry.source,
            fileId: matched.fileId,
            relativePath: matched.relativeNfcPath,
            eventIds,
          },
          missing: false,
          revision: entry.revision + 1,
        });
        return;
      } catch (err) {
        console.warn(`[TEKA] Could not rebuild manual cover for venue "${venue.name}":`, err);
      }
    }

    if (!entry.missing || !arraysEqual(entry.source.eventIds, eventIds)) {
      store.upsertEntry({
        ...entry,
        label: venue.name,
        source: { ...entry.source, eventIds },
        missing: true,
      });
    }
  }
}

export function buildVenueCoverInfo(
  venue: VenueSummary,
  entry: FunctionalImageEntry | null,
  store: FunctionalImageStore,
  ctx: VenueCoverContext,
): VenueCoverInfo {
  if (!entry) {
    return {
      origin: null,
      fileName: null,
      revision: 0,
      missing: false,
      selectedAt: null,
      fallbackFileId: null,
      sourceFileId: null,
    };
  }

  const exists = entry.revision > 0 && store.hasFileOnDisk(entry.fileName);
  if (exists && !entry.missing) {
    return {
      origin: entry.origin,
      fileName: entry.fileName,
      revision: entry.revision,
      missing: false,
      selectedAt: entry.selectedAt || null,
      fallbackFileId: null,
      sourceFileId: entry.source.fileId ?? null,
    };
  }

  if (entry.origin === 'teka' || entry.origin === 'disk') {
    const fallback = selectBestVenueCoverCandidate(venue, ctx).candidate;
    return {
      origin: entry.origin,
      fileName: null,
      revision: entry.revision,
      missing: true,
      selectedAt: entry.selectedAt || null,
      fallbackFileId: fallback?.file.fileId ?? null,
      sourceFileId: entry.source.fileId ?? null,
    };
  }

  return {
    origin: 'auto',
    fileName: null,
    revision: entry.revision,
    missing: false,
    selectedAt: entry.selectedAt || null,
    fallbackFileId: null,
    sourceFileId: null,
  };
}

export function listVenueCoverCandidatesForVenue(
  venue: VenueSummary,
  ctx: VenueCoverContext,
  options: VenueCoverCandidatesOptions = {},
): VenueCoverCandidate[] {
  const scope = options.scope ?? 'venue';
  const query = options.search ? normalizeTitleQuery(options.search) : '';
  const venueEventById = new Map(venue.events.map((e) => [e.eventId, e]));
  const fileById = new Map(ctx.files.map((f) => [f.fileId, f]));
  const stackByKey = new Map(ctx.stacks.map((s) => [s.shotKey, s]));
  const artworkInvSetByStack = buildArtworkInvSetByStack(fileById, ctx.fileArtworks);

  const eventTitleById = new Map<string, string>();
  for (const ev of venue.events) {
    eventTitleById.set(ev.eventId, ev.title);
  }

  const seenShots = new Set<string>();
  const results: VenueCoverCandidate[] = [];

  const pushStack = (
    stack: ImageStack,
    eventId: string | null,
    eventTitle: string | null,
    fromVenue: boolean,
  ): void => {
    if (seenShots.has(stack.shotKey)) return;
    if (stack.assetRole !== 'exhibition_view' && stack.assetRole !== 'work_stack') return;
    const localFile = pickLocalStackFile(stack);
    const isCloudOnly = !localFile && isStackCloudOnly(stack);
    const displayFile =
      localFile ??
      stack.previewFile ??
      stack.files.find((f) => isPreviewableRole(f.imageRole)) ??
      null;
    if (!displayFile) return;

    const artworkCount = countVisibleArtworks(stack, artworkInvSetByStack);
    const title = stack.displayTitle || displayFile.fileNameNfc;
    const subtitleParts: string[] = [];
    if (eventTitle) subtitleParts.push(eventTitle);
    if (stack.assetRole === 'exhibition_view') {
      subtitleParts.push(
        `${artworkCount} artwork${artworkCount === 1 ? '' : 's'}`,
      );
    } else if (stack.metadata?.artworks?.[0]?.year) {
      subtitleParts.push(stack.metadata.artworks[0].year);
    }
    const subtitle = subtitleParts.join(' · ');

    if (query) {
      const hay = [title, subtitle, eventTitle, displayFile.fileNameNfc]
        .filter((part): part is string => Boolean(part))
        .map((part) => normalizeTitleQuery(part));
      if (!hay.some((h) => h.includes(query))) return;
    }

    seenShots.add(stack.shotKey);
    results.push({
      fileId: displayFile.fileId,
      shotKey: stack.shotKey,
      title,
      subtitle,
      eventId,
      eventTitle,
      artworkCount,
      isCloudOnly,
      fromVenue,
    });
  };

  // 1. Venue view shots, sorted by most artworks first.
  const venueViews: Array<{ stack: ImageStack; eventId: string; artworkCount: number }> = [];
  for (const fe of ctx.fileEvents) {
    const ev = venueEventById.get(fe.event_id);
    if (!ev) continue;
    const file = fileById.get(fe.file_id);
    if (!file) continue;
    const stack = stackByKey.get(file.shotKey);
    if (!stack || !isViewStack(stack)) continue;
    venueViews.push({
      stack,
      eventId: ev.eventId,
      artworkCount: countVisibleArtworks(stack, artworkInvSetByStack),
    });
  }
  venueViews.sort((a, b) => {
    if (b.artworkCount !== a.artworkCount) return b.artworkCount - a.artworkCount;
    return compareCodePoint(a.stack.shotKey, b.stack.shotKey);
  });
  for (const entry of venueViews) {
    pushStack(entry.stack, entry.eventId, eventTitleById.get(entry.eventId) ?? null, true);
  }

  // 2. Artworks linked to this venue's events.
  const venueArtworkEvent = new Map<string, string>();
  for (const ae of ctx.artworkEvents) {
    if (!venueEventById.has(ae.event_id)) continue;
    if (!venueArtworkEvent.has(ae.artwork_inv_no)) {
      venueArtworkEvent.set(ae.artwork_inv_no, ae.event_id);
    }
  }
  for (const art of ctx.artworkSummaries) {
    const evId = venueArtworkEvent.get(art.artworkInvNo);
    if (!evId || !art.thumbnailFile) continue;
    const stack = stackByKey.get(art.thumbnailFile.shotKey);
    if (stack) {
      pushStack(stack, evId, eventTitleById.get(evId) ?? null, true);
    }
  }

  // 3. Optionally include all remaining vault photos.
  if (scope === 'all') {
    const remaining = [...ctx.stacks]
      .filter((s) => !seenShots.has(s.shotKey))
      .sort((a, b) => compareCodePoint(a.displayTitle, b.displayTitle));
    for (const stack of remaining) {
      const evTitle = stack.metadata?.eventTitle ?? null;
      pushStack(stack, stack.metadata?.eventId ?? null, evTitle, false);
    }
  }

  return results;
}
