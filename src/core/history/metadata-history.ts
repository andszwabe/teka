import crypto from 'node:crypto';
import {
  HISTORY_CORRUPT_SAVE_MESSAGE,
  type MetadataHistoryCommandSummary,
  type MetadataHistoryStatus,
  type MetadataSaveCommandInput,
} from '../../shared/history';
import type { RawTagRecord } from '../metadata/exiftool-adapter';
import { classifyTag } from '../metadata/mutation-tags';
import { rawTagValuesEqual } from '../metadata/write-verify';
import {
  canonicalRecordSetDigest,
  type FileFingerprint,
  type JournalReadResult,
  type MetadataCommandRecordV2,
  type MetadataFileRecordV2,
  type MetadataRetirementRecordV2,
} from './journal-records';

export interface FoldedHistoryEntry {
  readonly saveCommand: MetadataCommandRecordV2;
  readonly saveFiles: readonly MetadataFileRecordV2[];
  /**
   * The most recent completing command that produced the current on-disk state for this entry:
   * - initially `saveCommand`/`saveFiles`;
   * - after undo: the completing undo command and its file records;
   * - after redo: the completing redo command and its file records.
   */
  readonly latestCommand: MetadataCommandRecordV2;
  readonly latestFiles: readonly MetadataFileRecordV2[];
}

export interface FoldedHistoryState {
  readonly historySessionId: string;
  readonly undoStack: FoldedHistoryEntry[];
  readonly redoStack: FoldedHistoryEntry[];
  readonly latestByDocumentId: ReadonlyMap<string, MetadataFileRecordV2>;
  readonly nextSequence: number;
  readonly usedInstanceIds: Set<string>;
  readonly corrupt: boolean;
  readonly corruptionMessage: string | null;
}

/**
 * Collects every non-null `instanceIdBefore` and `instanceIdAfter` across all v2 file records
 * (all sessions) and all v1 journal entries so newly minted InstanceIDs never collide with any
 * prior value recorded in the vault journal.
 */
export function collectAllJournalInstanceIds(readResult: JournalReadResult): Set<string> {
  const ids = new Set<string>();
  for (const record of readResult.v2Records) {
    if (record.recordType !== 'file') continue;
    if (record.instanceIdBefore) ids.add(record.instanceIdBefore);
    if (record.instanceIdAfter) ids.add(record.instanceIdAfter);
  }
  for (const entry of readResult.v1Entries) {
    if (entry.instanceIdBefore) ids.add(entry.instanceIdBefore);
    if (entry.instanceIdAfter) ids.add(entry.instanceIdAfter);
  }
  return ids;
}

/**
 * Mints a fresh `xmp.iid:...` distinct from every prior journal InstanceID and the current
 * on-disk value, recording it into `usedIds` so multi-file restores stay mutually distinct.
 */
export function mintDistinctInstanceId(
  usedIds: Set<string>,
  currentInstanceId?: string | null,
): string {
  for (;;) {
    const candidate = `xmp.iid:${crypto.randomUUID()}`;
    if (candidate === currentInstanceId) continue;
    if (usedIds.has(candidate)) continue;
    usedIds.add(candidate);
    return candidate;
  }
}

function corruptFoldState(
  historySessionId: string,
  nextSequence: number,
  usedInstanceIds: Set<string>,
  message: string,
): FoldedHistoryState {
  return {
    historySessionId,
    undoStack: [],
    redoStack: [],
    latestByDocumentId: new Map(),
    nextSequence,
    usedInstanceIds,
    corrupt: true,
    corruptionMessage: message,
  };
}

type SessionTimelineEvent =
  | { kind: 'command'; sequence: number; order: number; record: MetadataCommandRecordV2 }
  | { kind: 'retirement'; sequence: number; order: number; record: MetadataRetirementRecordV2 };

/**
 * Folds all v2 records belonging to `historySessionId` into the active undo/redo stacks.
 * Only completed commands with complete, digest-verified file-record sets enter the stack.
 */
export function foldSessionHistory(
  readResult: JournalReadResult,
  historySessionId: string,
): FoldedHistoryState {
  const usedInstanceIds = collectAllJournalInstanceIds(readResult);

  if (readResult.corruption !== null) {
    return corruptFoldState(
      historySessionId,
      1,
      usedInstanceIds,
      readResult.corruption.message,
    );
  }

  const fileByOpId = new Map<string, MetadataFileRecordV2>();
  const committedTxIds = new Set<string>();
  const rolledBackTxIds = new Set<string>();
  const events: SessionTimelineEvent[] = [];
  let maxSequence = 0;

  readResult.v2Records.forEach((record, index) => {
    if (record.recordType === 'session') return;
    if (record.historySessionId !== historySessionId) return;

    if (Number.isFinite(record.sequence) && record.sequence > maxSequence) {
      maxSequence = record.sequence;
    }

    if (record.recordType === 'file') {
      fileByOpId.set(record.opId, record);
      return;
    }

    if (record.recordType === 'command') {
      if (record.outcome === 'committed') {
        committedTxIds.add(record.txId);
        events.push({
          kind: 'command',
          sequence: record.sequence,
          order: index,
          record,
        });
      } else {
        rolledBackTxIds.add(record.txId);
      }
      return;
    }

    if (record.recordType === 'retirement') {
      events.push({
        kind: 'retirement',
        sequence: record.sequence,
        order: index,
        record,
      });
    }
  });

  const nextSequence = maxSequence + 1;

  for (const txId of committedTxIds) {
    if (rolledBackTxIds.has(txId)) {
      return corruptFoldState(
        historySessionId,
        nextSequence,
        usedInstanceIds,
        `History command ${txId} has both committed and rolled_back markers.`,
      );
    }
  }

  events.sort((a, b) => a.sequence - b.sequence || a.order - b.order);

  const undoStack: FoldedHistoryEntry[] = [];
  const redoStack: FoldedHistoryEntry[] = [];
  const latestByDocumentId = new Map<string, MetadataFileRecordV2>();

  for (const event of events) {
    if (event.kind === 'retirement') {
      const targetTxId = event.record.targetTxId;
      for (let i = undoStack.length - 1; i >= 0; i -= 1) {
        if (undoStack[i].saveCommand.txId === targetTxId) {
          undoStack.splice(i, 1);
        }
      }
      for (let i = redoStack.length - 1; i >= 0; i -= 1) {
        if (redoStack[i].saveCommand.txId === targetTxId) {
          redoStack.splice(i, 1);
        }
      }
      continue;
    }

    const cmd = event.record;
    if (cmd.opIds.length === 0) {
      return corruptFoldState(
        historySessionId,
        nextSequence,
        usedInstanceIds,
        `Incomplete or inconsistent file records for command ${cmd.txId}: empty opIds.`,
      );
    }

    const orderedFiles: MetadataFileRecordV2[] = [];
    for (const opId of cmd.opIds) {
      const file = fileByOpId.get(opId);
      if (!file || file.txId !== cmd.txId) {
        return corruptFoldState(
          historySessionId,
          nextSequence,
          usedInstanceIds,
          `Incomplete or inconsistent file records for command ${cmd.txId} (op ${opId}).`,
        );
      }
      orderedFiles.push(file);
    }

    if (canonicalRecordSetDigest(orderedFiles) !== cmd.snapshotDigest) {
      return corruptFoldState(
        historySessionId,
        nextSequence,
        usedInstanceIds,
        `Incomplete or inconsistent file records for command ${cmd.txId}: snapshotDigest mismatch.`,
      );
    }

    if (cmd.kind === 'save') {
      undoStack.push({
        saveCommand: cmd,
        saveFiles: orderedFiles,
        latestCommand: cmd,
        latestFiles: orderedFiles,
      });
      redoStack.length = 0;
      for (const file of orderedFiles) {
        latestByDocumentId.set(file.documentId, file);
      }
      continue;
    }

    if (cmd.kind === 'undo') {
      const top = undoStack[undoStack.length - 1];
      if (
        cmd.targetTxId === null ||
        !top ||
        top.saveCommand.txId !== cmd.targetTxId ||
        orderedFiles.length !== top.saveFiles.length
      ) {
        return corruptFoldState(
          historySessionId,
          nextSequence,
          usedInstanceIds,
          `History undo command ${cmd.txId} does not match the top of the undo stack.`,
        );
      }
      undoStack.pop();
      redoStack.push({
        ...top,
        latestCommand: cmd,
        latestFiles: orderedFiles,
      });
      for (const file of orderedFiles) {
        latestByDocumentId.set(file.documentId, file);
      }
      continue;
    }

    if (cmd.kind === 'redo') {
      const top = redoStack[redoStack.length - 1];
      if (
        cmd.targetTxId === null ||
        !top ||
        top.saveCommand.txId !== cmd.targetTxId ||
        orderedFiles.length !== top.saveFiles.length
      ) {
        return corruptFoldState(
          historySessionId,
          nextSequence,
          usedInstanceIds,
          `History redo command ${cmd.txId} does not match the top of the redo stack.`,
        );
      }
      redoStack.pop();
      undoStack.push({
        ...top,
        latestCommand: cmd,
        latestFiles: orderedFiles,
      });
      for (const file of orderedFiles) {
        latestByDocumentId.set(file.documentId, file);
      }
    }
  }

  return {
    historySessionId,
    undoStack,
    redoStack,
    latestByDocumentId,
    nextSequence,
    usedInstanceIds,
    corrupt: false,
    corruptionMessage: null,
  };
}

function toCommandSummary(entry: FoldedHistoryEntry): MetadataHistoryCommandSummary {
  return {
    txId: entry.saveCommand.txId,
    sequence: entry.saveCommand.sequence,
    label: entry.saveCommand.label,
    timestamp: entry.saveCommand.timestamp,
    fileCount: entry.saveFiles.length,
  };
}

export class MetadataHistoryStack {
  readonly historySessionId: string;
  private readonly undoStack: FoldedHistoryEntry[];
  private readonly redoStack: FoldedHistoryEntry[];
  private readonly latestByDocumentId: Map<string, MetadataFileRecordV2>;
  private nextSequence: number;
  private readonly usedInstanceIds: Set<string>;
  private corrupt: boolean;
  private corruptionMessage: string | null;

  private constructor(state: FoldedHistoryState) {
    this.historySessionId = state.historySessionId;
    this.undoStack = [...state.undoStack];
    this.redoStack = [...state.redoStack];
    this.latestByDocumentId = new Map(state.latestByDocumentId);
    this.nextSequence = state.nextSequence;
    this.usedInstanceIds = new Set(state.usedInstanceIds);
    this.corrupt = state.corrupt;
    this.corruptionMessage = state.corruptionMessage;
  }

  static fromJournal(
    readResult: JournalReadResult,
    historySessionId: string,
  ): MetadataHistoryStack {
    return new MetadataHistoryStack(foldSessionHistory(readResult, historySessionId));
  }

  canUndo(): boolean {
    return !this.corrupt && this.undoStack.length > 0;
  }

  canRedo(): boolean {
    return !this.corrupt && this.redoStack.length > 0;
  }

  peekUndo(): FoldedHistoryEntry | null {
    if (this.corrupt || this.undoStack.length === 0) return null;
    return this.undoStack[this.undoStack.length - 1];
  }

  peekRedo(): FoldedHistoryEntry | null {
    if (this.corrupt || this.redoStack.length === 0) return null;
    return this.redoStack[this.redoStack.length - 1];
  }

  isCorrupt(): boolean {
    return this.corrupt;
  }

  getCorruptionMessage(): string | null {
    return this.corruptionMessage;
  }

  getNextSequence(): number {
    return this.nextSequence;
  }

  getUsedInstanceIds(): Set<string> {
    return new Set(this.usedInstanceIds);
  }

  getLatestFileForDocument(documentId: string): MetadataFileRecordV2 | null {
    return this.latestByDocumentId.get(documentId) ?? null;
  }

  applyCommittedCommand(
    command: MetadataCommandRecordV2,
    files: readonly MetadataFileRecordV2[],
  ): void {
    if (this.corrupt || command.outcome !== 'committed') return;
    if (command.historySessionId !== this.historySessionId) return;

    for (const file of files) {
      if (file.instanceIdBefore) this.usedInstanceIds.add(file.instanceIdBefore);
      if (file.instanceIdAfter) this.usedInstanceIds.add(file.instanceIdAfter);
    }
    if (command.sequence >= this.nextSequence) {
      this.nextSequence = command.sequence + 1;
    }

    if (command.kind === 'save') {
      this.undoStack.push({
        saveCommand: command,
        saveFiles: files,
        latestCommand: command,
        latestFiles: files,
      });
      this.redoStack.length = 0;
      for (const file of files) {
        this.latestByDocumentId.set(file.documentId, file);
      }
      return;
    }

    if (command.kind === 'undo') {
      const top = this.undoStack[this.undoStack.length - 1];
      if (
        !top ||
        command.targetTxId !== top.saveCommand.txId ||
        files.length !== top.saveFiles.length
      ) {
        this.corrupt = true;
        this.corruptionMessage = `History undo command ${command.txId} does not match the top of the undo stack.`;
        this.undoStack.length = 0;
        this.redoStack.length = 0;
        return;
      }
      this.undoStack.pop();
      this.redoStack.push({
        ...top,
        latestCommand: command,
        latestFiles: files,
      });
      for (const file of files) {
        this.latestByDocumentId.set(file.documentId, file);
      }
      return;
    }

    if (command.kind === 'redo') {
      const top = this.redoStack[this.redoStack.length - 1];
      if (
        !top ||
        command.targetTxId !== top.saveCommand.txId ||
        files.length !== top.saveFiles.length
      ) {
        this.corrupt = true;
        this.corruptionMessage = `History redo command ${command.txId} does not match the top of the redo stack.`;
        this.undoStack.length = 0;
        this.redoStack.length = 0;
        return;
      }
      this.redoStack.pop();
      this.undoStack.push({
        ...top,
        latestCommand: command,
        latestFiles: files,
      });
      for (const file of files) {
        this.latestByDocumentId.set(file.documentId, file);
      }
    }
  }

  applyRetirement(retirement: MetadataRetirementRecordV2): void {
    if (this.corrupt) return;
    if (retirement.historySessionId !== this.historySessionId) return;
    if (retirement.sequence >= this.nextSequence) {
      this.nextSequence = retirement.sequence + 1;
    }
    for (let i = this.undoStack.length - 1; i >= 0; i -= 1) {
      if (this.undoStack[i].saveCommand.txId === retirement.targetTxId) {
        this.undoStack.splice(i, 1);
      }
    }
    for (let i = this.redoStack.length - 1; i >= 0; i -= 1) {
      if (this.redoStack[i].saveCommand.txId === retirement.targetTxId) {
        this.redoStack.splice(i, 1);
      }
    }
  }

  toStatus(options?: {
    pendingRecoveryCount?: number;
    externalCorruptionMessage?: string | null;
  }): MetadataHistoryStatus {
    if ((options?.pendingRecoveryCount ?? 0) > 0) {
      return {
        historySessionId: this.historySessionId,
        canUndo: false,
        canRedo: false,
        undoLabel: null,
        redoLabel: null,
        undoCommand: null,
        redoCommand: null,
        undoDepth: 0,
        redoDepth: 0,
        undoFileOps: 0,
        blockedReason: 'HISTORY_RECOVERY_REQUIRED',
        blockedMessage: 'Metadata history is paused while an interrupted transaction awaits recovery.',
        nextSteps: 'Resume or roll back the pending transaction before saving, undoing, or redoing.',
      };
    }

    if (options?.externalCorruptionMessage || this.corrupt) {
      return {
        historySessionId: this.historySessionId,
        canUndo: false,
        canRedo: false,
        undoLabel: null,
        redoLabel: null,
        undoCommand: null,
        redoCommand: null,
        undoDepth: 0,
        redoDepth: 0,
        undoFileOps: 0,
        blockedReason: 'HISTORY_CORRUPT',
        blockedMessage: HISTORY_CORRUPT_SAVE_MESSAGE,
        nextSteps: 'Resolve any corrupt journal file or Google Drive conflict copy before saving or using history.',
      };
    }

    const undoTop = this.peekUndo();
    const redoTop = this.peekRedo();

    return {
      historySessionId: this.historySessionId,
      canUndo: undoTop !== null,
      canRedo: redoTop !== null,
      undoLabel: undoTop ? `Undo: ${undoTop.saveCommand.label}` : null,
      redoLabel: redoTop ? `Redo: ${redoTop.saveCommand.label}` : null,
      undoCommand: undoTop ? toCommandSummary(undoTop) : null,
      redoCommand: redoTop ? toCommandSummary(redoTop) : null,
      undoDepth: this.undoStack.length,
      redoDepth: this.redoStack.length,
      undoFileOps: undoTop?.saveCommand.fileOps?.length ?? 0,
      blockedReason: null,
      blockedMessage: null,
      nextSteps: null,
    };
  }
}

/**
 * Formats the A6 verb + object + count command label for a save command.
 */
export function formatSaveCommandLabel(input: MetadataSaveCommandInput): string {
  if (input.label?.trim()) return input.label.trim();

  const shotCount = input.items.length;
  const artworkSuffix = input.propagate
    ? input.propagate.updatedArtwork.title?.trim()
      ? ` + artwork '${input.propagate.updatedArtwork.title.trim()}'`
      : ` + artwork ${input.propagate.artworkInvNo}`
    : '';

  if (shotCount === 0 && input.propagate) {
    return input.propagate.updatedArtwork.title?.trim()
      ? `Save artwork '${input.propagate.updatedArtwork.title.trim()}'`
      : `Save artwork ${input.propagate.artworkInvNo}`;
  }

  if (shotCount === 1) {
    const firstMeta = input.items[0].metadata;
    const title = firstMeta.artworks[0]?.title?.trim() || firstMeta.eventTitle?.trim() || null;
    const base = title ? `Save '${title}'` : 'Save 1 shot';
    return `${base}${artworkSuffix}`;
  }

  return `Save ${shotCount} shots${artworkSuffix}`;
}

/**
 * §2.4 / H3 obligation #1: proves every class-3 (stable identity/provenance) tag is unchanged by
 * a history-eligible write, except an explicit DocumentID first-mint when permitted.
 */
export function checkClass3ProvenanceUnchanged(
  rawBefore: RawTagRecord,
  rawAfter: RawTagRecord,
  options: { allowDocumentIdFirstMint: boolean },
): { ok: true } | { ok: false; tag: string; message: string } {
  const identityTags = new Set<string>();
  for (const key of Object.keys(rawBefore)) {
    if (classifyTag(key) === 'identity') identityTags.add(key);
  }
  for (const key of Object.keys(rawAfter)) {
    if (classifyTag(key) === 'identity') identityTags.add(key);
  }

  for (const tag of identityTags) {
    const beforeVal = rawBefore[tag];
    const afterVal = rawAfter[tag];

    if (
      tag === 'XMP-xmpMM:DocumentID' &&
      options.allowDocumentIdFirstMint &&
      beforeVal === undefined
    ) {
      if (typeof afterVal === 'string' && afterVal.length > 0) continue;
      return {
        ok: false,
        tag,
        message: `Cannot modify stable identity/provenance tag "${tag}" in a history-eligible save.`,
      };
    }

    if (beforeVal === undefined && afterVal === undefined) continue;
    if (
      beforeVal === undefined ||
      afterVal === undefined ||
      !rawTagValuesEqual(beforeVal, afterVal)
    ) {
      return {
        ok: false,
        tag,
        message: `Cannot modify stable identity/provenance tag "${tag}" in a history-eligible save.`,
      };
    }
  }

  return { ok: true };
}

export function fingerprintsEqual(a: FileFingerprint, b: FileFingerprint): boolean {
  return (
    a.stSize === b.stSize &&
    a.stMtimeMs === b.stMtimeMs &&
    a.stDev === b.stDev &&
    a.stIno === b.stIno
  );
}
