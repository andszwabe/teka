import { contextBridge, ipcRenderer, webFrame, webUtils } from 'electron';
import type {
  MetadataRetirementReason,
  MetadataSaveCommandInput,
  NavigationLocation,
} from '../shared/history';
import type { ArtistInfo } from '../shared/artist-info';
import type {
  CompleteFirstRunIdentityInput,
  CreateVaultInput,
  NavigationCommitOptions,
  OpenArchiveIpcOptions,
  ProbeImportSourceOptions,
  PortfolioCreateVersionInput,
  PortfolioCustomizeLayoutInput,
  PortfolioExportPdfInput,
  PortfolioMaster,
  PortfolioPreviewInput,
  PortfolioSaveOptions,
  PortfolioVersion,
  SaveVaultNameInput,
  TekaApi,
} from '../shared/ipc';
import type { ExhibitionDetails } from '../shared/exhibitions';
import type { SavePicturesInput } from '../shared/documents';
import type { PdfScanProgress, SavePdfReviewInput } from '../shared/pdf-review';
import type { PersonDetails, VenueDetails } from '../shared/entities';
import type {
  CopyClashDecisions,
  CopyToVaultPlan,
  CopyToVaultSelection,
} from '../shared/transfer';
import type { EventCorrection } from '../shared/event-fields';
import type { VaultLanguages } from '../shared/title-languages';
import type { TaskProgress } from '../shared/progress';
import type { UpdateState } from '../shared/updates';
import type { VaultLinkStatus } from '../shared/vault-link';
import type { LinkArtistVaultInput } from '../shared/linked-archive';
import type { GalleristInfo } from '../shared/gallerist';
import type { RecordImportChoices } from '../shared/record-share';
import type {
  ImportCopyProgress,
  ImportCreateInput,
  ImportStageName,
  RawsDecisionName,
  ResumableStageFilter,
} from '../shared/import-session';
import type {
  AddVaultInput,
  AppSettings,
  ArtistProfile,
  IngestDefaults,
  ArtworkFilter,
  ArtworkObjectEntry,
  BatchMetadataPatch,
  DisagreementFilter,
  DualLayerMetadata,
  EventFilter,
  ExternalConflictFileBaseline,
  FilterQuery,
  IngestRequest,
  PersonFilter,
  SourceProfileChoice,
  SuggestField,
  UserProfile,
  VenueCoverCandidatesOptions,
  VenueFilter,
} from '../shared/types';

function taskProgressSubscription(
  id: string,
  listener?: (progress: TaskProgress) => void,
): { listen: () => void; stop: () => void } {
  if (!listener) return { listen: () => undefined, stop: () => undefined };
  const wrapped = (
    _event: Electron.IpcRendererEvent,
    payload: { id: string; progress: TaskProgress },
  ) => {
    if (payload?.id === id) listener(payload.progress);
  };
  return {
    listen: () => ipcRenderer.on('teka:importTaskProgress', wrapped),
    stop: () => ipcRenderer.removeListener('teka:importTaskProgress', wrapped),
  };
}

let nextProbeRequestSeq = 0;

function nextProbeRequestId(): string {
  nextProbeRequestSeq += 1;
  return `probe:${Date.now()}:${nextProbeRequestSeq}`;
}

const api: TekaApi = {
  pickArchiveFolder: () => ipcRenderer.invoke('teka:pickArchiveFolder'),
  pickVaultParentFolder: () => ipcRenderer.invoke('teka:pickVaultParentFolder'),
  pickIncomingFolder: () => ipcRenderer.invoke('teka:pickIncomingFolder'),
  pickIncomingZip: () => ipcRenderer.invoke('teka:pickIncomingZip'),
  pickImportSource: () => ipcRenderer.invoke('teka:pickImportSource'),
  getPathForFile: (file: File) => {
    try {
      return webUtils.getPathForFile(file) || '';
    } catch {
      return '';
    }
  },
  createImportSession: (input: ImportCreateInput) =>
    ipcRenderer.invoke('teka:createImportSession', input),
  getImportSessionView: (importsRoot: string, id: string) =>
    ipcRenderer.invoke('teka:getImportSessionView', importsRoot, id),
  listResumableImports: (importsRoot: string, stageFilter?: ResumableStageFilter) =>
    ipcRenderer.invoke('teka:listResumableImports', importsRoot, stageFilter),
  listPastImports: (importsRoot: string) => ipcRenderer.invoke('teka:listPastImports', importsRoot),
  probeImportSource: (path: string, options?: ProbeImportSourceOptions) => {
    if (!options?.onProgress) {
      return ipcRenderer.invoke('teka:probeImportSource', path);
    }
    const requestId = nextProbeRequestId();
    const task = taskProgressSubscription(requestId, options.onProgress);
    task.listen();
    return ipcRenderer
      .invoke('teka:probeImportSource', path, requestId)
      .finally(task.stop);
  },
  setImportSource: (
    importsRoot: string,
    id: string,
    sourcePath: string,
    kind: 'folder' | 'zip',
  ) => ipcRenderer.invoke('teka:setImportSource', importsRoot, id, sourcePath, kind),
  setImportStage: (importsRoot: string, id: string, to: ImportStageName) =>
    ipcRenderer.invoke('teka:setImportStage', importsRoot, id, to),
  setImportRawsDecision: (
    importsRoot: string,
    id: string,
    decision: RawsDecisionName,
  ) => ipcRenderer.invoke('teka:setImportRawsDecision', importsRoot, id, decision),
  confirmImportCopy: (
    importsRoot: string,
    id: string,
    onProgress?: (p: ImportCopyProgress) => void,
    onTaskProgress?: (p: TaskProgress) => void,
  ) => {
    const listener = onProgress
      ? (_event: Electron.IpcRendererEvent, payload: { id: string; progress: ImportCopyProgress }) => {
          if (payload?.id === id) onProgress(payload.progress);
        }
      : null;
    if (listener) ipcRenderer.on('teka:importCopyProgress', listener);
    const task = taskProgressSubscription(id, onTaskProgress);
    task.listen();
    return ipcRenderer
      .invoke('teka:confirmImportCopy', importsRoot, id)
      .finally(() => {
        if (listener) ipcRenderer.removeListener('teka:importCopyProgress', listener);
        task.stop();
      });
  },
  openImportRawFolder: (importsRoot: string, id: string) =>
    ipcRenderer.invoke('teka:openImportRawFolder', importsRoot, id),
  nextStudioImportName: (vault: string) =>
    ipcRenderer.invoke('teka:nextStudioImportName', vault),
  getImportCards: (importsRoot: string, id: string) =>
    ipcRenderer.invoke('teka:getImportCards', importsRoot, id),
  suggestImportClassifications: (importsRoot: string, id: string, cardIds?: string[]) =>
    ipcRenderer.invoke('teka:suggestImportClassifications', importsRoot, id, cardIds),
  decideImportShot: (
    importsRoot: string,
    id: string,
    cardId: string,
    classification: 'artwork' | 'view' | 'other' | 'reject' | null,
  ) => ipcRenderer.invoke('teka:decideImportShot', importsRoot, id, cardId, classification),
  describeImportShot: (
    importsRoot: string,
    id: string,
    cardId: string,
    patch: Record<string, string | string[]>,
  ) => ipcRenderer.invoke('teka:describeImportShot', importsRoot, id, cardId, patch),
  pickImportMaster: (importsRoot: string, id: string, cardId: string, fsPath: string) =>
    ipcRenderer.invoke('teka:pickImportMaster', importsRoot, id, cardId, fsPath),
  splitImportShot: (
    importsRoot: string,
    id: string,
    baseCardId: string,
    cardId: string,
    fsPaths: string[],
  ) => ipcRenderer.invoke('teka:splitImportShot', importsRoot, id, baseCardId, cardId, fsPaths),
  getImportPlan: (
    importsRoot: string,
    id: string,
    onTaskProgress?: (p: TaskProgress) => void,
  ) => {
    const task = taskProgressSubscription(id, onTaskProgress);
    task.listen();
    return ipcRenderer
      .invoke('teka:getImportPlan', importsRoot, id)
      .finally(task.stop);
  },
  commitImportSession: (
    importsRoot: string,
    id: string,
    planId?: string,
    onTaskProgress?: (p: TaskProgress) => void,
  ) => {
    const task = taskProgressSubscription(id, onTaskProgress);
    task.listen();
    return ipcRenderer
      .invoke('teka:commitImportSession', importsRoot, id, planId)
      .finally(task.stop);
  },
  cleanupImportEdited: (importsRoot: string, id: string) =>
    ipcRenderer.invoke('teka:cleanupImportEdited', importsRoot, id),
  prepareIncomingSource: (sourcePath: string, kind?: 'folder' | 'zip') =>
    ipcRenderer.invoke('teka:prepareIncomingSource', sourcePath, kind),
  pickExportDestination: (mode: 'csv' | 'zip' | 'folder', defaultFileName?: string) =>
    ipcRenderer.invoke('teka:pickExportDestination', mode, defaultFileName),
  openArchive: (folderPath: string, options?: OpenArchiveIpcOptions) =>
    ipcRenderer.invoke('teka:openArchive', folderPath, options),
  rescanArchive: () => ipcRenderer.invoke('teka:rescanArchive'),
  getVaultLinkStatus: () => ipcRenderer.invoke('teka:getVaultLinkStatus'),
  checkVaultLink: () => ipcRenderer.invoke('teka:checkVaultLink'),
  restoreVaultIdentity: () => ipcRenderer.invoke('teka:restoreVaultIdentity'),
  keepVaultFolder: () => ipcRenderer.invoke('teka:keepVaultFolder'),
  onVaultLinkStatus: (listener: (status: VaultLinkStatus) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, status: VaultLinkStatus) =>
      listener(status);
    ipcRenderer.on('teka:vaultLinkStatus', wrapped);
    return () => {
      ipcRenderer.removeListener('teka:vaultLinkStatus', wrapped);
    };
  },
  navigationCommit: (location: NavigationLocation, options?: NavigationCommitOptions) =>
    ipcRenderer.invoke('teka:navigationCommit', location, options),
  navigationBack: () => ipcRenderer.invoke('teka:navigationBack'),
  navigationForward: () => ipcRenderer.invoke('teka:navigationForward'),
  navigationStatus: () => ipcRenderer.invoke('teka:navigationStatus'),
  navigationFlush: () => ipcRenderer.invoke('teka:navigationFlush'),
  getSummary: () => ipcRenderer.invoke('teka:getSummary'),
  getFolderTree: () => ipcRenderer.invoke('teka:getFolderTree'),
  listStacks: (filter: FilterQuery) => ipcRenderer.invoke('teka:listStacks', filter),
  listArtworks: (filter?: ArtworkFilter) => ipcRenderer.invoke('teka:listArtworks', filter),
  listEvents: (filter?: EventFilter) => ipcRenderer.invoke('teka:listEvents', filter),
  listVenues: (filter?: VenueFilter) => ipcRenderer.invoke('teka:listVenues', filter),
  listVenueRecords: () => ipcRenderer.invoke('teka:listVenueRecords'),
  createVenueRecord: (details: VenueDetails) =>
    ipcRenderer.invoke('teka:createVenueRecord', details),
  saveVenueRecord: (id: string, details: VenueDetails, token: string) =>
    ipcRenderer.invoke('teka:saveVenueRecord', id, details, token),
  deleteVenueRecord: (id: string, token: string) =>
    ipcRenderer.invoke('teka:deleteVenueRecord', id, token),
  setEventVenue: (eventId: string, venueId: string | null) =>
    ipcRenderer.invoke('teka:setEventVenue', eventId, venueId),
  exportVenueRecords: (venueId: string) =>
    ipcRenderer.invoke('teka:exportVenueRecords', venueId),
  pickRecordsImport: () => ipcRenderer.invoke('teka:pickRecordsImport'),
  applyRecordsImport: (stamp: string, choices: RecordImportChoices) =>
    ipcRenderer.invoke('teka:applyRecordsImport', stamp, choices),
  listPersonRecords: () =>ipcRenderer.invoke('teka:listPersonRecords'),
  createPersonRecord: (details: PersonDetails) =>
    ipcRenderer.invoke('teka:createPersonRecord', details),
  savePersonRecord: (id: string, details: PersonDetails, token: string) =>
    ipcRenderer.invoke('teka:savePersonRecord', id, details, token),
  deletePersonRecord: (id: string, token: string) =>
    ipcRenderer.invoke('teka:deletePersonRecord', id, token),
  listVenueCoverCandidates: (venueKey: string, options?: VenueCoverCandidatesOptions) =>
    ipcRenderer.invoke('teka:listVenueCoverCandidates', venueKey, options),
  refreshVenueCover: (venueKey: string, options?: { force?: boolean }) =>
    ipcRenderer.invoke('teka:refreshVenueCover', venueKey, options),
  setVenueCoverFromTeka: (venueKey: string, fileId: string) =>
    ipcRenderer.invoke('teka:setVenueCoverFromTeka', venueKey, fileId),
  pickVenueCoverFromDisk: (venueKey: string) =>
    ipcRenderer.invoke('teka:pickVenueCoverFromDisk', venueKey),
  listPeople: (filter?: PersonFilter) => ipcRenderer.invoke('teka:listPeople', filter),
  listEventDetail: (eventId: string) => ipcRenderer.invoke('teka:listEventDetail', eventId),
  listArtworkDetail: (artworkInvNo: string) =>
    ipcRenderer.invoke('teka:listArtworkDetail', artworkInvNo),
  listDisagreements: (filter?: DisagreementFilter) =>
    ipcRenderer.invoke('teka:listDisagreements', filter),
  getEventFields: (eventId: string) => ipcRenderer.invoke('teka:getEventFields', eventId),
  correctEvent: (eventId: string, correction: EventCorrection) =>
    ipcRenderer.invoke('teka:correctEvent', eventId, correction),
  unlinkArtworkFromEvent: (artworkInvNo: string, eventId: string) =>
    ipcRenderer.invoke('teka:unlinkArtworkFromEvent', artworkInvNo, eventId),
  readTextSnippet: (fileId: string) => ipcRenderer.invoke('teka:readTextSnippet', fileId),
  showFolderInFileManager: (folderPath: string) =>
    ipcRenderer.invoke('teka:showFolderInFileManager', folderPath),
  getDiagnostics: () => ipcRenderer.invoke('teka:getDiagnostics'),
  getPreferencesPath: () => ipcRenderer.invoke('teka:getPreferencesPath'),
  getLastArchivePath: () => ipcRenderer.invoke('teka:getLastArchivePath'),
  saveStackMetadata: (shotKey: string, metadata: DualLayerMetadata) =>
    ipcRenderer.invoke('teka:saveStackMetadata', shotKey, metadata),
  batchSaveStackMetadata: (shotKeys: string[], patch: BatchMetadataPatch) =>
    ipcRenderer.invoke('teka:batchSaveStackMetadata', shotKeys, patch),
  reorderStacks: (orderedShotKeys: string[]) =>
    ipcRenderer.invoke('teka:reorderStacks', orderedShotKeys),
  setShotCover: (shotKey: string, fileId: string | null) =>
    ipcRenderer.invoke('teka:setShotCover', shotKey, fileId),
  getMetadataHistoryStatus: () => ipcRenderer.invoke('teka:getMetadataHistoryStatus'),
  saveMetadataCommand: (input: MetadataSaveCommandInput) =>
    ipcRenderer.invoke('teka:saveMetadataCommand', input),
  undoMetadataSave: () => ipcRenderer.invoke('teka:undoMetadataSave'),
  redoMetadataSave: () => ipcRenderer.invoke('teka:redoMetadataSave'),
  retireMetadataHistoryCommand: (targetTxId: string, reason: MetadataRetirementReason) =>
    ipcRenderer.invoke('teka:retireMetadataHistoryCommand', targetTxId, reason),
  formatTombstoneCaption: (metadata: DualLayerMetadata) =>
    ipcRenderer.invoke('teka:formatTombstoneCaption', metadata),
  getUserProfile: () => ipcRenderer.invoke('teka:getUserProfile'),
  saveUserProfile: (profile: UserProfile) => ipcRenderer.invoke('teka:saveUserProfile', profile),
  getVaultLanguages: () => ipcRenderer.invoke('teka:getVaultLanguages'),
  saveVaultLanguages: (languages: VaultLanguages, expectedVaultId?: string | null) =>
    ipcRenderer.invoke('teka:saveVaultLanguages', languages, expectedVaultId),
  getVaultAccent: () => ipcRenderer.invoke('teka:getVaultAccent'),
  saveVaultAccent: (accent: string | null, expectedVaultId?: string | null) =>
    ipcRenderer.invoke('teka:saveVaultAccent', accent, expectedVaultId),
  completeFirstRunIdentity: (input: CompleteFirstRunIdentityInput) =>
    ipcRenderer.invoke('teka:completeFirstRunIdentity', input),
  getVaultState: () => ipcRenderer.invoke('teka:getVaultState'),
  addVault: (input: AddVaultInput) => ipcRenderer.invoke('teka:addVault', input),
  checkVaultFolder: (folderPath: string) => ipcRenderer.invoke('teka:checkVaultFolder', folderPath),
  findVault: (vaultId: string) => ipcRenderer.invoke('teka:findVault', vaultId),
  createVault: (input: CreateVaultInput) => ipcRenderer.invoke('teka:createVault', input),
  saveVaultName: (input: SaveVaultNameInput) => ipcRenderer.invoke('teka:saveVaultName', input),
  switchVault: (vaultId: string) => ipcRenderer.invoke('teka:switchVault', vaultId),
  getGalleristInfo: () => ipcRenderer.invoke('teka:getGalleristInfo'),
  saveGalleristInfo: (info: GalleristInfo, expectedRevision: string) =>
    ipcRenderer.invoke('teka:saveGalleristInfo', info, expectedRevision),
  linkArtistVault: (input: LinkArtistVaultInput) => ipcRenderer.invoke('teka:linkArtistVault', input),
  openLinkedArchive: (archiveId: string) => ipcRenderer.invoke('teka:openLinkedArchive', archiveId),
  unlinkArchive: (archiveId: string) => ipcRenderer.invoke('teka:unlinkArchive', archiveId),
  listDocuments: (archiveId: string) => ipcRenderer.invoke('teka:listDocuments', archiveId),
  addDocuments: (archiveId: string) => ipcRenderer.invoke('teka:addDocuments', archiveId),
  readDocument: (documentId: string) => ipcRenderer.invoke('teka:readDocument', documentId),
  openDocument: (documentId: string) => ipcRenderer.invoke('teka:openDocument', documentId),
  listPagePictures: (documentId: string, page: number) =>
    ipcRenderer.invoke('teka:listPagePictures', documentId, page),
  savePagePictures: (input: SavePicturesInput) =>
    ipcRenderer.invoke('teka:savePagePictures', input),
  getPdfReview: (documentId: string) => ipcRenderer.invoke('teka:getPdfReview', documentId),
  savePdfReview: (input: SavePdfReviewInput) => ipcRenderer.invoke('teka:savePdfReview', input),
  readPdfScans: (documentId: string, onProgress?: (progress: PdfScanProgress) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, progress: PdfScanProgress): void => {
      if (progress?.documentId === documentId) onProgress?.(progress);
    };
    ipcRenderer.on('teka:pdfScanProgress', listener);
    return ipcRenderer
      .invoke('teka:readPdfScans', documentId)
      .finally(() => ipcRenderer.removeListener('teka:pdfScanProgress', listener));
  },
  readPdfPicture: (documentId: string, page: number, index: number) =>
    ipcRenderer.invoke('teka:readPdfPicture', documentId, page, index),
  cancelPdfScan: (documentId: string) => ipcRenderer.invoke('teka:cancelPdfScan', documentId),
  updateVault: (vaultId: string, patch: { label?: string; artistName?: string | null }) =>
    ipcRenderer.invoke('teka:updateVault', vaultId, patch),
  removeVault: (vaultId: string) => ipcRenderer.invoke('teka:removeVault', vaultId),
  getArtistProfile: () => ipcRenderer.invoke('teka:getArtistProfile'),
  getArtistInfo: () => ipcRenderer.invoke('teka:getArtistInfo'),
  saveArtistInfo: (info: ArtistInfo, expectedRevision?: string, expectedVaultId?: string | null) =>
    ipcRenderer.invoke('teka:saveArtistInfo', info, expectedRevision, expectedVaultId),
  pickArtistPortraitFromDisk: (expectedRevision?: string, expectedVaultId?: string | null) =>
    ipcRenderer.invoke('teka:pickArtistPortraitFromDisk', expectedRevision, expectedVaultId),
  removeArtistPortrait: (expectedRevision?: string, expectedVaultId?: string | null) =>
    ipcRenderer.invoke('teka:removeArtistPortrait', expectedRevision, expectedVaultId),
  getIngestDefaults: () => ipcRenderer.invoke('teka:getIngestDefaults'),
  saveIngestDefaults: (patch: Partial<IngestDefaults>) =>
    ipcRenderer.invoke('teka:saveIngestDefaults', patch),
  saveArtistProfile: (profile: ArtistProfile, expectedVaultId?: string | null) =>
    ipcRenderer.invoke('teka:saveArtistProfile', profile, expectedVaultId),
  searchCities: (query: string, limit?: number) =>
    ipcRenderer.invoke('teka:searchCities', query, limit),
  deriveCountryForCity: (cityName: string) =>
    ipcRenderer.invoke('teka:deriveCountryForCity', cityName),
  searchPeople: (query: string, limit?: number) =>
    ipcRenderer.invoke('teka:searchPeople', query, limit),
  getArchiveFieldSuggestions: () => ipcRenderer.invoke('teka:getArchiveFieldSuggestions'),
  suggestField: (field: SuggestField, query: string, limit?: number) =>
    ipcRenderer.invoke('teka:suggestField', field, query, limit),
  recordSessionSuggestion: (field: SuggestField, value: string) =>
    ipcRenderer.invoke('teka:recordSessionSuggestion', field, value),
  getAppSettings: () => ipcRenderer.invoke('teka:getAppSettings'),
  saveAppSettings: (settings: AppSettings) => ipcRenderer.invoke('teka:saveAppSettings', settings),
  // D-145: webFrame lives in the preload, so the renderer asks for a zoom factor and never
  // touches Electron itself. Out-of-range values are refused by the renderer's normalizer.
  setInterfaceScale: (factor: number) => {
    webFrame.setZoomFactor(factor);
  },
  scanIncomingFolder: (inputFolder: string) =>
    ipcRenderer.invoke('teka:scanIncomingFolder', inputFolder),
  planIngest: (request: IngestRequest) => ipcRenderer.invoke('teka:planIngest', request),
  executeIngest: (planId: string) => ipcRenderer.invoke('teka:executeIngest', planId),
  checkStackRenameWarnings: (shotKey: string) =>
    ipcRenderer.invoke('teka:checkStackRenameWarnings', shotKey),
  renameShotImages: (shotKey: string, newBaseName: string) =>
    ipcRenderer.invoke('teka:renameShotImages', shotKey, newBaseName),
  previewArtworkPropagation: (artworkInvNo: string) =>
    ipcRenderer.invoke('teka:previewArtworkPropagation', artworkInvNo),
  renameArtwork: (
    subject: { artworkInvNo?: string; folderPath: string },
    newTitle: string,
  ) => ipcRenderer.invoke('teka:renameArtwork', subject, newTitle),
  propagateArtworkEdit: (artworkInvNo: string, updatedArtwork: ArtworkObjectEntry) =>
    ipcRenderer.invoke('teka:propagateArtworkEdit', artworkInvNo, updatedArtwork),
  listPendingRecoveryTransactions: () =>
    ipcRenderer.invoke('teka:listPendingRecoveryTransactions'),
  recoverTransaction: (txId: string, action: 'resume' | 'rollback') =>
    ipcRenderer.invoke('teka:recoverTransaction', txId, action),
  getExportDestinations: () => ipcRenderer.invoke('teka:getExportDestinations'),
  saveExportDestination: (exportType: string, folderPath: string) =>
    ipcRenderer.invoke('teka:saveExportDestination', exportType, folderPath),
  exportCsv: (shotKeys: string[] | null, outputPath: string, rememberDestination?: boolean) =>
    ipcRenderer.invoke('teka:exportCsv', shotKeys, outputPath, rememberDestination),
  exportShareFolder: (
    shotKeys: string[] | null,
    outputDir: string,
    includeTexts: boolean,
    rememberDestination?: boolean,
  ) => ipcRenderer.invoke('teka:exportShareFolder', shotKeys, outputDir, includeTexts, rememberDestination),
  exportShareZip: (
    shotKeys: string[] | null,
    outputPath: string,
    includeTexts: boolean,
    rememberDestination?: boolean,
  ) => ipcRenderer.invoke('teka:exportShareZip', shotKeys, outputPath, includeTexts, rememberDestination),
  previewExportPacks: (shotKeys: string[] | null) =>
    ipcRenderer.invoke('teka:previewExportPacks', shotKeys),
  exportPack: (
    packSlug: string,
    shotKeys: string[] | null,
    destinationPath: string,
    rememberDestination?: boolean,
  ) => ipcRenderer.invoke('teka:exportPack', packSlug, shotKeys, destinationPath, rememberDestination),
  inspectStackColorProfile: (shotKey: string) =>
    ipcRenderer.invoke('teka:inspectStackColorProfile', shotKey),
  generateMissingJpeg: (shotKey: string, assignSourceProfile?: SourceProfileChoice) =>
    ipcRenderer.invoke('teka:generateMissingJpeg', shotKey, assignSourceProfile),
  checkStackExternalConflict: (
    shotKey: string,
    expectedFiles?: readonly ExternalConflictFileBaseline[],
  ) => ipcRenderer.invoke('teka:checkStackExternalConflict', shotKey, expectedFiles),
  onArchiveExternalChange: (listener: () => void) => {
    const wrapped = () => listener();
    ipcRenderer.on('teka:archiveExternalChange', wrapped);
    return () => {
      ipcRenderer.removeListener('teka:archiveExternalChange', wrapped);
    };
  },
  getUpdateState: () => ipcRenderer.invoke('teka:getUpdateState'),
  checkForUpdates: () => ipcRenderer.invoke('teka:checkForUpdates'),
  downloadUpdate: () => ipcRenderer.invoke('teka:downloadUpdate'),
  installUpdate: () => ipcRenderer.invoke('teka:installUpdate'),
  openReleasesPage: (url?: string) => ipcRenderer.invoke('teka:openReleasesPage', url),
  onUpdateState: (listener: (state: UpdateState) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, state: UpdateState) => listener(state);
    ipcRenderer.on('teka:updateState', wrapped);
    return () => {
      ipcRenderer.removeListener('teka:updateState', wrapped);
    };
  },
  portfolioLoad: () => ipcRenderer.invoke('teka:portfolioLoad'),
  portfolioSaveMaster: (master: PortfolioMaster, options?: PortfolioSaveOptions) =>
    ipcRenderer.invoke('teka:portfolioSaveMaster', master, options),
  portfolioSaveVersion: (version: PortfolioVersion, options?: PortfolioSaveOptions) =>
    ipcRenderer.invoke('teka:portfolioSaveVersion', version, options),
  portfolioCreateVersion: (input: PortfolioCreateVersionInput) =>
    ipcRenderer.invoke('teka:portfolioCreateVersion', input),
  portfolioDuplicateVersion: (sourceVersionId: string, newName: string, newId?: string) =>
    ipcRenderer.invoke('teka:portfolioDuplicateVersion', sourceVersionId, newName, newId),
  portfolioDeleteVersion: (versionId: string) =>
    ipcRenderer.invoke('teka:portfolioDeleteVersion', versionId),
  portfolioPreview: (input?: PortfolioPreviewInput) =>
    ipcRenderer.invoke('teka:portfolioPreview', input),
  portfolioExportPdf: (input: PortfolioExportPdfInput) =>
    ipcRenderer.invoke('teka:portfolioExportPdf', input),
  portfolioShowExportedPdf: (filePath: string) =>
    ipcRenderer.invoke('teka:portfolioShowExportedPdf', filePath),
  portfolioListLayouts: () => ipcRenderer.invoke('teka:portfolioListLayouts'),
  portfolioCustomizeLayout: (input: PortfolioCustomizeLayoutInput) =>
    ipcRenderer.invoke('teka:portfolioCustomizeLayout', input),
  portfolioShowLayoutFolder: (layoutId: string) =>
    ipcRenderer.invoke('teka:portfolioShowLayoutFolder', layoutId),
  portfolioListComputerFonts: () => ipcRenderer.invoke('teka:portfolioListComputerFonts'),
  portfolioAddComputerFont: (family: string) =>
    ipcRenderer.invoke('teka:portfolioAddComputerFont', family),
  portfolioAddFontFiles: () => ipcRenderer.invoke('teka:portfolioAddFontFiles'),
  portfolioRemoveFont: (fontId: string) => ipcRenderer.invoke('teka:portfolioRemoveFont', fontId),
  websitePreviewKit: () => ipcRenderer.invoke('teka:websitePreviewKit'),
  websiteExportKit: () => ipcRenderer.invoke('teka:websiteExportKit'),
  websiteShowExportedFolder: () => ipcRenderer.invoke('teka:websiteShowExportedFolder'),
  listCopyTargetVaults: () => ipcRenderer.invoke('teka:listCopyTargetVaults'),
  planCopyToVault: (
    selection: CopyToVaultSelection,
    destVaultRoot: string,
    decisions?: CopyClashDecisions,
  ) => ipcRenderer.invoke('teka:planCopyToVault', selection, destVaultRoot, decisions),
  executeCopyToVault: (plan: CopyToVaultPlan) =>
    ipcRenderer.invoke('teka:executeCopyToVault', plan),
  listExhibitions: () => ipcRenderer.invoke('teka:listExhibitions'),
  listExhibitionChoices: () => ipcRenderer.invoke('teka:listExhibitionChoices'),
  createExhibition: (details: ExhibitionDetails, fromEventId: string | null) =>
    ipcRenderer.invoke('teka:createExhibition', details, fromEventId),
  saveExhibition: (eventId: string, details: ExhibitionDetails, revision: string) =>
    ipcRenderer.invoke('teka:saveExhibition', eventId, details, revision),
  deleteExhibition: (eventId: string, revision: string) =>
    ipcRenderer.invoke('teka:deleteExhibition', eventId, revision),
  pickExhibitionPdfPage: (page: number) =>
    ipcRenderer.invoke('teka:pickExhibitionPdfPage', page),
};

contextBridge.exposeInMainWorld('teka', api);
