import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DEFAULT_CREDIT_TEMPLATE } from '../../../shared/credit';
import type { ImportContext } from '../../../shared/import-context';
import {
  isImportRefusal,
  type ImportBranchName,
  type ImportCopyProgress,
  type ImportProbeSummary,
  type ImportSessionSnapshot,
  type ImportStageName,
  type RawsDecisionName,
  type ResumableSummary,
} from '../../../shared/import-session';
import { personNames } from '../../../shared/person-names';
import { copyProgressToTask, type TaskProgress } from '../../../shared/progress';
import { useAdvanceShortcut } from '../advance-shortcut';
import { ProgressBar } from '../ProgressBar';
import { ResumeBanner } from './ResumeBanner';
import {
  StepContext,
  type ContextProfileDefaults,
  type StepContextDraft,
} from './StepContext';
import { StepRaws } from './StepRaws';
import { StepSource } from './StepSource';
import { StepSummary } from './StepSummary';
import { StepType } from './StepType';
import { notInVaultYetSentence, studioImportName, todayIsoDate } from './wizard-rules';

export interface ImportFlowEnterClassify {
  /** The session the flow created (or resumed); its record is the classify screen's source. */
  sessionId: string;
  /** The copied `edited/` folder the cards are derived from. */
  editedDir: string;
  /** The artist came back to shots that were already open for classifying; false right after the copy. */
  resumed?: boolean;
}

export interface ImportFlowProps {
  vault: string;
  /** The Required Fields setting, for the form labels. */
  requiredFields?: readonly string[];
  /** Hands the wizard the session and its copied `edited/` folder — never a second prep. */
  onEnterClassify: (handoff: ImportFlowEnterClassify) => Promise<void> | void;
  /** The Browse banner's one-shot handoff: resume this session id on mount, then report back. */
  initialResumeId?: string | null;
  onInitialResumeHandled?: () => void;
  /** Opens a refused source folder as a vault; the app owns Browse state after the switch. */
  onOpenVault?: (vaultPath: string) => Promise<void> | void;
  /** False while hidden behind another mode so global shortcuts pause without losing state. */
  active?: boolean;
}

export type Screen = 'type' | 'context' | 'source' | 'raws' | 'summary' | 'copy' | 'awaiting-edits';

const ADVANCE_SELECTORS: Partial<Record<Screen, string>> = {
  type: '[data-testid="import-type-next"]',
  context: '[data-testid="import-next"]',
  source: '[data-testid="import-next"]',
  raws: '[data-testid="import-raws-confirm"]',
  summary: '[data-testid="import-confirm"]',
};

/** The primary button on each step; Ctrl+Enter clicks exactly this one. */
export function importAdvanceSelector(screen: Screen): string | null {
  return ADVANCE_SELECTORS[screen] ?? null;
}

/** Stages at which nothing has been copied yet, so the name and details can still change. */
const BEFORE_COPY_STAGES: ReadonlySet<ImportStageName> = new Set<ImportStageName>([
  'type',
  'context',
  'source',
  'raws',
  'summary',
]);

const CLASSIFY_HANDOFF_PROGRESS: TaskProgress = {
  task: 'copy',
  stage: 'handoff',
  done: 0,
  total: 0,
  label: 'Preparing shots for Classify…',
};

const RESUME_HANDOFF_PROGRESS: TaskProgress = {
  task: 'copy',
  stage: 'resume',
  done: 0,
  total: 0,
  label: 'Resuming import…',
};

function joinedEditedDir(sessionDir: string): string {
  return `${sessionDir.replace(/[\\/]+$/, '')}/edited`;
}

function joinedRawDir(sessionDir: string): string {
  return `${sessionDir.replace(/[\\/]+$/, '')}/raw`;
}

function normalizeStringArray(values: readonly string[] | undefined): string[] {
  return Array.isArray(values) ? values.map((v) => String(v)) : [];
}

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function importContextEquals(stored: ImportContext | null, incoming: ImportContext): boolean {
  if (!stored) return false;
  return (
    (stored.captureType ?? '') === (incoming.captureType ?? '') &&
    (stored.photographer ?? '') === (incoming.photographer ?? '') &&
    (stored.eventName ?? '') === (incoming.eventName ?? '') &&
    (stored.credit ?? '') === (incoming.credit ?? '') &&
    (stored.year ?? '') === (incoming.year ?? '') &&
    (stored.venue ?? '') === (incoming.venue ?? '') &&
    (stored.city ?? '') === (incoming.city ?? '') &&
    (stored.country ?? '') === (incoming.country ?? '') &&
    arraysEqual(personNames(stored.curator), personNames(incoming.curator)) &&
    arraysEqual(
      personNames(stored.exhibitionTextAuthor),
      personNames(incoming.exhibitionTextAuthor),
    ) &&
    (stored.untitledWord ?? '') === (incoming.untitledWord ?? '') &&
    arraysEqual(normalizeStringArray(stored.withArtists), normalizeStringArray(incoming.withArtists)) &&
    (stored.eventKind ?? '') === (incoming.eventKind ?? '') &&
    (stored.openingDate ?? '') === (incoming.openingDate ?? '') &&
    (stored.closingDate ?? '') === (incoming.closingDate ?? '') &&
    arraysEqual(
      normalizeStringArray(stored.hostGalleries),
      normalizeStringArray(incoming.hostGalleries),
    ) &&
    (stored.artistName ?? '') === (incoming.artistName ?? '') &&
    (stored.defaultMedium ?? '') === (incoming.defaultMedium ?? '') &&
    (stored.defaultCopyright ?? '') === (incoming.defaultCopyright ?? '')
  );
}

/**
 * The import, as the wizard meets it (spec §3): type → context → source → summary → copy, then the
 * existing classify pass. Every durable step calls a verb and re-reads the record; only the current
 * screen and the form being typed live here.
 */
export function ImportFlow({
  vault,
  onEnterClassify,
  initialResumeId,
  onInitialResumeHandled,
  onOpenVault,
  requiredFields,
  active = true,
}: ImportFlowProps) {
  const [screen, setScreen] = useState<Screen>('type');
  const [branch, setBranch] = useState<ImportBranchName | null>(null);
  const [session, setSession] = useState<ImportSessionSnapshot | null>(null);
  const [context, setContext] = useState<ImportContext | null>(null);
  const [probe, setProbe] = useState<ImportProbeSummary | null>(null);
  const [sourcePath, setSourcePath] = useState('');
  const [sourceKind, setSourceKind] = useState<'folder' | 'zip' | null>(null);
  const [progress, setProgress] = useState<ImportCopyProgress | null>(null);
  const [handoffProgress, setHandoffProgress] = useState<TaskProgress | null>(null);
  const [rawsSelected, setRawsSelected] = useState<RawsDecisionName | null>(null);
  const [awaitingNotification, setAwaitingNotification] = useState<string | null>(null);
  const [resumable, setResumable] = useState<ResumableSummary[]>([]);
  const [defaults, setDefaults] = useState<ContextProfileDefaults | null>(null);
  const [initialName, setInitialName] = useState('');
  const [busy, setBusy] = useState(false);
  const [resuming, setResuming] = useState(() => Boolean(initialResumeId));
  const [error, setError] = useState<string | null>(null);
  const [contextDraft, setContextDraft] = useState<StepContextDraft | null>(null);
  // The name the current studio session was made from; its folder name is a folded form of it.
  const [submittedStudioName, setSubmittedStudioName] = useState<string | null>(null);
  // Once a copy has run (or may have, on a resumed import) the import keeps its name and details:
  // changing them would start another import and leave the files already copied behind.
  const [copyStarted, setCopyStarted] = useState(false);

  const visibleError = useMemo(() => (screen === 'type' ? error : null), [error, screen]);
  // Ctrl+Enter on whichever primary button this step shows (S5A-4); disabled means nothing.
  useAdvanceShortcut(active ? importAdvanceSelector(screen) : null);
  // The import-session core writes `<vault>/imports/<name>`; the wizard passes that same root to every
  // verb, so a session created here is always the one the next step reads back.
  const effectiveImportsRoot = useMemo(
    () => `${vault.replace(/[\\/]+$/, '')}/imports`,
    [vault],
  );

  // `<imports>/<frozen folder name>`: the raws screen names the real `raw/` and `edited/` folders.
  const currentSessionDir = useMemo(
    () =>
      session
        ? `${effectiveImportsRoot.replace(/[\\/]+$/, '')}/${session.folderName}`
        : '',
    [effectiveImportsRoot, session],
  );

  const refreshResumable = useCallback(() => {
    if (!vault.trim()) return;
    void window.teka
      .listResumableImports(effectiveImportsRoot)
      .then((reply) => {
        if (!isImportRefusal(reply)) setResumable(reply.data);
      })
      .catch(() => {
        // Offering a resume is optional; never block the entry screen on it.
      });
  }, [effectiveImportsRoot, vault]);

  useEffect(() => {
    refreshResumable();
  }, [refreshResumable]);

  useEffect(() => {
    if (!vault.trim()) return;
    let cancelled = false;
    void Promise.all([
      window.teka.getArtistProfile().catch(() => null),
      window.teka.getUserProfile().catch(() => null),
      window.teka.getIngestDefaults().catch(() => null),
      window.teka.nextStudioImportName(vault).catch(() => ''),
    ]).then(([profile, user, ingest, name]) => {
      if (cancelled) return;
      setDefaults({
        artistName: profile?.artistName ?? '',
        displayName: user?.displayName ?? '',
        city: profile?.defaultCity ?? '',
        country: profile?.defaultCountry ?? '',
        creditTemplate:
          ingest?.creditTemplate ||
          profile?.defaultCreditTemplate ||
          DEFAULT_CREDIT_TEMPLATE,
        untitledWord: ingest?.untitledWord || 'untitled',
        defaultMedium: profile?.defaultMedium ?? '',
        defaultCopyright: profile?.defaultCopyright ?? '',
      });
      // A resumed import may have set its own name while the defaults were still loading.
      setInitialName((prev) => prev || name || studioImportName(todayIsoDate(), 1));
    });
    return () => {
      cancelled = true;
    };
  }, [vault]);

  const goBack = useCallback(() => {
    setError(null);
    if (screen === 'copy') {
      setScreen('summary');
    } else if (screen === 'summary') {
      setScreen(probe?.rawsFound && !copyStarted ? 'raws' : 'source');
    } else if (screen === 'raws') {
      setScreen('source');
    } else if (screen === 'source') {
      setScreen('context');
    } else if (screen === 'context') {
      refreshResumable();
      setScreen('type');
    }
  }, [copyStarted, probe, refreshResumable, screen]);

  const handleTypeConfirm = useCallback(() => {
    if (!branch) return;
    setError(null);
    setScreen('context');
  }, [branch]);

  const handleContextNext = useCallback(
    async (payload: { context: ImportContext; studioName: string }) => {
      if (!branch) return;
      setBusy(true);
      setError(null);
      try {
        // The artist may come back here from any screen before the copy. Reuse the session only when
        // the branch, context, and studio folder name still match; otherwise abandon the superseded
        // draft and create a fresh session with the corrected context (D-96).
        const existing =
          session && !copyStarted && BEFORE_COPY_STAGES.has(session.stage) ? session : null;
        const canReuseExisting =
          existing !== null &&
          existing.branch === branch &&
          importContextEquals(context, payload.context) &&
          (branch !== 'studio' ||
            payload.studioName.trim() === '' ||
            payload.studioName.trim() === initialName.trim() ||
            payload.studioName.trim() === submittedStudioName ||
            payload.studioName.trim() === existing.folderName);
        if (existing && !canReuseExisting) {
          await window.teka
            .setImportStage(effectiveImportsRoot, existing.id, 'abandoned')
            .catch(() => undefined);
        }
        const created = canReuseExisting && existing
          ? { schemaVersion: 2 as const, ok: true as const, data: existing }
          : await window.teka.createImportSession({
              vault,
              branch,
              context: payload.context,
              ...(branch === 'studio' ? { studioName: payload.studioName } : {}),
            });
        if (isImportRefusal(created)) {
          setError(created.message);
          return;
        }
        setSession(created.data);
        setContext(payload.context);
        setCopyStarted(false);
        if (branch === 'studio') {
          setInitialName(created.data.folderName);
          setSubmittedStudioName(payload.studioName.trim());
        }
        if (created.data.stage === 'type') {
          const atContext = await window.teka.setImportStage(
            effectiveImportsRoot,
            created.data.id,
            'context',
          );
          if (isImportRefusal(atContext)) {
            setError(atContext.message);
            return;
          }
          setSession(atContext.data);
        }
        setScreen('source');
      } catch (err) {
        setProgress(null);
        setHandoffProgress(null);
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    },
    [
      branch,
      context,
      copyStarted,
      effectiveImportsRoot,
      initialName,
      session,
      submittedStudioName,
      vault,
    ],
  );

  const handleSourceNext = useCallback(
    async (payload: {
      sourcePath: string;
      kind: 'folder' | 'zip';
      probe: ImportProbeSummary;
    }) => {
      if (!session) return;
      setBusy(true);
      setError(null);
      try {
        const source = await window.teka.setImportSource(
          effectiveImportsRoot,
          session.id,
          payload.sourcePath,
          payload.kind,
        );
        if (isImportRefusal(source)) {
          setError(source.message);
          return;
        }
        setSession(source.data);
        setProbe(payload.probe);
        setSourcePath(payload.sourcePath);
        setSourceKind(payload.kind);

        if (source.data.stage === 'summary' && (copyStarted || !payload.probe.rawsFound)) {
          // Back from the summary: the source is already recorded and the stage is already there.
          setScreen('summary');
          return;
        }

        let atSource = source.data;
        if (atSource.stage === 'context') {
          const moved = await window.teka.setImportStage(
            effectiveImportsRoot,
            session.id,
            'source',
          );
          if (isImportRefusal(moved)) {
            setError(moved.message);
            return;
          }
          atSource = moved.data;
          setSession(moved.data);
        }

        // Screen 4 exists only when it has something to say (spec §3.5): no originals, no screen.
        if (payload.probe.rawsFound) {
          if (atSource.stage !== 'raws' && atSource.stage !== 'summary') {
            const atRaws = await window.teka.setImportStage(
              effectiveImportsRoot,
              session.id,
              'raws',
            );
            if (isImportRefusal(atRaws)) {
              setError(atRaws.message);
              return;
            }
            atSource = atRaws.data;
            setSession(atRaws.data);
          }
          setRawsSelected(atSource.rawsDecision);
          setScreen('raws');
          return;
        }

        const atSummary = await window.teka.setImportStage(
          effectiveImportsRoot,
          session.id,
          'summary',
        );
        if (isImportRefusal(atSummary)) {
          setError(atSummary.message);
          return;
        }
        setSession(atSummary.data);
        setScreen('summary');
      } catch (err) {
        setProgress(null);
        setHandoffProgress(null);
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    },
    [copyStarted, effectiveImportsRoot, session],
  );

  const handleRawsConfirm = useCallback(async () => {
    if (!session || !rawsSelected) return;
    setBusy(true);
    setError(null);
    try {
      const decided = await window.teka.setImportRawsDecision(
        effectiveImportsRoot,
        session.id,
        rawsSelected,
      );
      if (isImportRefusal(decided)) {
        setError(decided.message);
        return;
      }
      setSession(decided.data);
      if (decided.data.stage === 'summary') {
        // Back from the summary to change the choice: the stage is already there.
        setScreen('summary');
        return;
      }
      const atSummary = await window.teka.setImportStage(
        effectiveImportsRoot,
        session.id,
        'summary',
      );
      if (isImportRefusal(atSummary)) {
        setError(atSummary.message);
        return;
      }
      setSession(atSummary.data);
      setScreen('summary');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [effectiveImportsRoot, rawsSelected, session]);

  /**
   * The copy and the move to the next step. Try again runs it once more for the same import: files
   * already copied are verified and skipped, and stages already reached are not set twice. A failure
   * stays on the copy screen, which then offers Try again.
   */
  const runCopy = useCallback(
    async (record: ImportSessionSnapshot) => {
      setBusy(true);
      setError(null);
      setCopyStarted(true);
      setScreen('copy');
      try {
        if (record.stage === 'classify') {
          // Everything is copied; only opening the next step failed.
          setProgress(null);
          setHandoffProgress(CLASSIFY_HANDOFF_PROGRESS);
          await onEnterClassify({
            sessionId: record.id,
            editedDir: joinedEditedDir(
              `${effectiveImportsRoot.replace(/[\\/]+$/, '')}/${record.folderName}`,
            ),
          });
          return;
        }
        setHandoffProgress(null);
        setProgress({ phase: 'preparing', done: 0, total: 0, label: 'Preparing delivery…' });
        const copied = await window.teka.confirmImportCopy(
          effectiveImportsRoot,
          record.id,
          (next) => setProgress(next),
        );
        if (isImportRefusal(copied)) {
          setError(copied.message);
          return;
        }
        // Branch A of the raws screen: the copy placed only the originals, so the session stops here
        // until the artist's exports land in `edited/` (spec §4).
        const awaiting = copied.data.rawsAwaitingEdits;
        if (!awaiting) setHandoffProgress(CLASSIFY_HANDOFF_PROGRESS);
        setProgress(null);
        const next: ImportStageName = awaiting ? 'awaiting-edits' : 'classify';
        const stages: ImportStageName[] = record.stage === 'copy' ? [next] : ['copy', next];
        for (const stage of stages) {
          const moved = await window.teka.setImportStage(effectiveImportsRoot, record.id, stage);
          if (isImportRefusal(moved)) {
            setError(moved.message);
            return;
          }
          setSession(moved.data);
        }
        if (awaiting) {
          setAwaitingNotification(copied.data.notification);
          setScreen('awaiting-edits');
          return;
        }
        await onEnterClassify({ sessionId: record.id, editedDir: copied.data.editedDir });
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setProgress(null);
        setHandoffProgress(null);
        setBusy(false);
      }
    },
    [effectiveImportsRoot, onEnterClassify],
  );

  const handleOpenRawFolder = useCallback(async () => {
    if (!session) return;
    setError(null);
    try {
      const reply = await window.teka.openImportRawFolder(effectiveImportsRoot, session.id);
      if (isImportRefusal(reply)) setError(reply.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [effectiveImportsRoot, session]);

  const handleResume = useCallback(
    async (id: string) => {
      setBusy(true);
      setResuming(true);
      setError(null);
      setAwaitingNotification(null);
      try {
        const reply = await window.teka.getImportSessionView(effectiveImportsRoot, id);
        if (isImportRefusal(reply)) {
          setError(reply.message);
          return;
        }
        const { record, context: storedContext, sessionDir } = reply.data;
        setSession(record);
        setBranch(record.branch);
        setContext(storedContext);
        setSourcePath(record.sourcePath ?? '');
        setSourceKind(record.sourceKind);
        setProbe(null);
        setRawsSelected(record.rawsDecision);
        setContextDraft(null);
        setSubmittedStudioName(null);
        if (record.branch === 'studio') setInitialName(record.folderName);
        // The record does not say whether a copy already began at `summary`; assume it did.
        setCopyStarted(record.stage === 'summary' || !BEFORE_COPY_STAGES.has(record.stage));

        if (record.stage === 'type') {
          setScreen('context');
          return;
        }
        if (record.stage === 'summary') {
          const probed = record.sourcePath
            ? await window.teka.probeImportSource(record.sourcePath)
            : null;
          if (!probed || isImportRefusal(probed)) {
            // Without its source there is nothing to copy: ask for the folder again.
            if (probed) setError(probed.message);
            setScreen('source');
            return;
          }
          setProbe(probed.data);
          setScreen('summary');
          return;
        }
        if (record.stage === 'copy') {
          // Resume re-runs the copy: the per-file verification skips what already landed.
          await runCopy(record);
          return;
        }
        if (record.stage === 'raws') {
          if (record.sourcePath) {
            const probed = await window.teka.probeImportSource(record.sourcePath);
            if (isImportRefusal(probed)) {
              setError(probed.message);
              setScreen('source');
              return;
            }
            setProbe(probed.data);
          }
          setRawsSelected(record.rawsDecision);
          setScreen('raws');
          return;
        }
        if (record.stage === 'awaiting-edits') {
          // Resume reads exports already placed in `edited/` without re-probing `sourcePath`
          // (the camera card may already be unmounted after phase one).
          const atSource = await window.teka.setImportStage(
            effectiveImportsRoot,
            record.id,
            'source',
          );
          if (isImportRefusal(atSource)) {
            setError(atSource.message);
            return;
          }
          setSession(atSource.data);
          const atSummary = await window.teka.setImportStage(
            effectiveImportsRoot,
            record.id,
            'summary',
          );
          if (isImportRefusal(atSummary)) {
            setError(atSummary.message);
            return;
          }
          setSession(atSummary.data);
          setScreen('copy');
          setHandoffProgress(null);
          setProgress({
            phase: 'preparing',
            done: 0,
            total: 0,
            label: 'Reading edited exports…',
          });
          // A failed read must also put the stored stage back: left at `summary`, the session would drop out of the
          // awaiting-edits list and the next Resume would open the summary instead of re-reading `edited/`.
          const returnToAwaitingEdits = async (message: string): Promise<void> => {
            setProgress(null);
            setHandoffProgress(null);
            setError(message);
            setScreen('awaiting-edits');
            for (const stage of ['copy', 'awaiting-edits'] as const) {
              const restored = await window.teka.setImportStage(
                effectiveImportsRoot,
                record.id,
                stage,
              );
              if (isImportRefusal(restored)) return;
              setSession(restored.data);
            }
          };
          let copied: Awaited<ReturnType<typeof window.teka.confirmImportCopy>>;
          try {
            copied = await window.teka.confirmImportCopy(
              effectiveImportsRoot,
              record.id,
              (next) => setProgress(next),
            );
          } catch (err) {
            await returnToAwaitingEdits(err instanceof Error ? err.message : String(err));
            return;
          }
          if (isImportRefusal(copied)) {
            await returnToAwaitingEdits(copied.message);
            return;
          }
          if (copied.data.rawsAwaitingEdits) {
            setProgress(null);
            setHandoffProgress(null);
            const atCopy = await window.teka.setImportStage(
              effectiveImportsRoot,
              record.id,
              'copy',
            );
            if (isImportRefusal(atCopy)) {
              setError(atCopy.message);
              return;
            }
            setSession(atCopy.data);
            const atAwaiting = await window.teka.setImportStage(
              effectiveImportsRoot,
              record.id,
              'awaiting-edits',
            );
            if (isImportRefusal(atAwaiting)) {
              setError(atAwaiting.message);
              return;
            }
            setSession(atAwaiting.data);
            setAwaitingNotification(copied.data.notification);
            setScreen('awaiting-edits');
            return;
          }
          setHandoffProgress(CLASSIFY_HANDOFF_PROGRESS);
          setProgress(null);
          const atCopy = await window.teka.setImportStage(
            effectiveImportsRoot,
            record.id,
            'copy',
          );
          if (isImportRefusal(atCopy)) {
            setHandoffProgress(null);
            setError(atCopy.message);
            return;
          }
          setSession(atCopy.data);
          const atClassify = await window.teka.setImportStage(
            effectiveImportsRoot,
            record.id,
            'classify',
          );
          if (isImportRefusal(atClassify)) {
            setHandoffProgress(null);
            setError(atClassify.message);
            return;
          }
          setSession(atClassify.data);
          await onEnterClassify({
            sessionId: record.id,
            editedDir: copied.data.editedDir,
          });
          setHandoffProgress(null);
          return;
        }
        if (
          record.stage === 'classify' ||
          record.stage === 'describe' ||
          record.stage === 'review' ||
          record.stage === 'commit'
        ) {
          await onEnterClassify({
            sessionId: record.id,
            editedDir: joinedEditedDir(sessionDir),
            resumed: true,
          });
          return;
        }
        setScreen('source');
      } catch (err) {
        setProgress(null);
        setHandoffProgress(null);
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
        setResuming(false);
      }
    },
    [effectiveImportsRoot, onEnterClassify, runCopy],
  );

  // The Browse banner's handoff: resume the named session once on mount. The guard makes it
  // one-shot — a later re-render with the same id (or a remount with the id cleared) never repeats.
  const initialResumeHandled = useRef(false);
  useEffect(() => {
    if (!initialResumeId || initialResumeHandled.current) return;
    initialResumeHandled.current = true;
    onInitialResumeHandled?.();
    void handleResume(initialResumeId);
  }, [initialResumeId, handleResume, onInitialResumeHandled]);

  useEffect(() => {
    if (!active) return;
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable)
      ) {
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return;

      if (screen === 'type') {
        if (resuming) return;
        if (event.key === '1') {
          event.preventDefault();
          setBranch('event');
        } else if (event.key === '2') {
          event.preventDefault();
          setBranch('studio');
        } else if (event.key === 'Enter') {
          event.preventDefault();
          handleTypeConfirm();
        }
        return;
      }

      if (event.key === 'Escape') {
        event.preventDefault();
        // The visible Back button, so Esc keeps the same drafts and is off whenever Back is.
        const back = document.querySelector<HTMLButtonElement>('[data-testid="import-back"]');
        if (back && !back.disabled) back.click();
        return;
      }

      if (event.key === 'Enter' && (screen === 'source' || screen === 'summary')) {
        event.preventDefault();
        const selector =
          screen === 'summary'
            ? '[data-testid="import-confirm"]'
            : '[data-testid="import-next"]';
        const button = document.querySelector<HTMLButtonElement>(selector);
        if (button && !button.disabled) button.click();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, handleTypeConfirm, resuming, screen]);

  if (!vault.trim()) {
    return (
      <div className="text-[12px]" style={{ color: 'var(--text-muted)' }}>
        Open a vault first — the import folder lives inside it.
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {visibleError && (
        <div
          data-testid="import-error"
          className="text-[12px]"
          style={{
            color: 'var(--alert-error)',
          }}
        >
          {visibleError}
        </div>
      )}

      {screen === 'type' && (
        <>
          <ResumeBanner sessions={resumable} onResume={handleResume} busy={busy} />
          {resuming ? (
            <div
              data-testid="import-resuming-status"
              role="status"
              aria-live="polite"
              aria-busy="true"
              className="flex flex-col gap-3 max-w-xl"
            >
              <div className="font-editorial text-[20px]">Resuming import…</div>
              <ProgressBar progress={RESUME_HANDOFF_PROGRESS} />
            </div>
          ) : (
            <StepType selected={branch} onSelect={setBranch} onConfirm={handleTypeConfirm} />
          )}
        </>
      )}

      {screen === 'context' &&
        branch &&
        (defaults ? (
          <StepContext
            branch={branch}
            initialName={initialName}
            initialContext={context}
            defaults={defaults}
            onNext={(payload) => void handleContextNext(payload)}
            initialDraft={contextDraft}
            onDraft={setContextDraft}
            onBack={goBack}
            busy={busy}
            error={error}
            requiredFields={requiredFields}
          />
        ) : (
          <div className="text-[12px]" style={{ color: 'var(--text-muted)' }}>
            Reading your defaults…
          </div>
        ))}

      {screen === 'source' && (
        <StepSource
          initialPath={sourcePath}
          initialKind={sourceKind}
          initialProbe={probe}
          onNext={(payload) => void handleSourceNext(payload)}
          onBack={
            copyStarted
              ? undefined
              : (draft) => {
                  setSourcePath(draft.sourcePath);
                  setSourceKind(draft.kind);
                  setProbe(draft.probe);
                  goBack();
                }
          }
          busy={busy}
          error={error}
          onOpenVault={onOpenVault}
        />
      )}

      {screen === 'raws' && probe && session && (
        <StepRaws
          rawsByExtension={probe.rawsByExtension}
          rawDir={joinedRawDir(currentSessionDir)}
          editedDir={joinedEditedDir(currentSessionDir)}
          selected={rawsSelected}
          onSelect={setRawsSelected}
          onConfirm={() => void handleRawsConfirm()}
          onBack={goBack}
          busy={busy}
          error={error}
          active={active}
        />
      )}

      {screen === 'summary' && probe && session && (
        <StepSummary
          importName={session.folderName}
          sourcePath={sourcePath}
          probe={probe}
          rawsDecision={session.rawsDecision}
          progress={progress}
          copying={false}
          busy={busy}
          error={error}
          onBack={goBack}
          onConfirm={() => void runCopy(session)}
        />
      )}

      {screen === 'copy' && (
        <div data-testid="import-copy-screen" className="flex flex-col gap-3 max-w-xl">
          <div data-testid="import-copy-title" className="font-editorial text-[20px]">
            {busy
              ? 'Copying the photos'
              : session?.stage === 'classify'
                ? 'The photos are copied, but the next step did not open'
                : 'The copy did not finish'}
          </div>
          {(handoffProgress || progress) && (
            <ProgressBar progress={handoffProgress ?? copyProgressToTask(progress)} />
          )}
          {error && (
            <div
              data-testid="import-copy-error"
              className="text-[12px]"
              style={{ color: 'var(--alert-error)' }}
            >
              {error}
            </div>
          )}
          <p className="m-0 text-[12px]" style={{ color: 'var(--text-secondary)' }}>
            {busy
              ? notInVaultYetSentence('copy')
              : 'Your photos are not in the vault yet, and your originals are not changed. Try again continues with the same photos.'}
          </p>
          {!busy && session && (
            <div className="flex justify-between">
              {/* Past `summary` the photos are copied, so there is only the way forward. */}
              {session.stage === 'summary' && probe ? (
                <button
                  type="button"
                  data-testid="import-back"
                  onClick={goBack}
                  className="h-9 px-4 text-[12px] border-0 rounded-[5px] bg-transparent cursor-pointer transition-colors hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)] active:bg-[var(--state-selected)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  Back
                </button>
              ) : (
                <span />
              )}
              <button
                type="button"
                data-testid="import-copy-retry"
                onClick={() => void runCopy(session)}
                className="h-9 px-5 text-[12px] font-medium border-0 rounded-[5px] cursor-pointer transition-opacity hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]"
                style={{
                  backgroundColor: 'var(--accent-bg)',
                  color: 'var(--accent-fg)',
                }}
              >
                Try again
              </button>
            </div>
          )}
        </div>
      )}

      {screen === 'awaiting-edits' && session && (
        <div data-testid="import-awaiting-edits" className="flex flex-col gap-3 max-w-xl">
          <div className="font-editorial text-[20px]">
            Originals copied — waiting for your edited photos
          </div>
          <p data-testid="import-not-in-vault" className="m-0 text-[12px]">
            {notInVaultYetSentence('awaiting-edits')}
          </p>
          <p
            data-testid="import-awaiting-notification"
            className="m-0 text-[12px]"
            style={{ color: 'var(--text-secondary)' }}
          >
            {awaitingNotification ?? 'Copy complete. TEKA is waiting for your edited files.'}
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              data-testid="import-awaiting-open-folder"
              disabled={busy}
              onClick={() => void handleOpenRawFolder()}
              className="h-9 px-4 text-[12px] border-0 rounded-[5px] bg-transparent cursor-pointer transition-colors hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)] active:bg-[var(--state-selected)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] disabled:opacity-40 disabled:cursor-default disabled:hover:bg-transparent"
              style={{
                color: 'var(--text-secondary)',
              }}
            >
              Open that folder
            </button>
            <button
              type="button"
              data-testid="import-awaiting-resume"
              disabled={busy}
              aria-busy={resuming || undefined}
              onClick={() => void handleResume(session.id)}
              className={`h-9 px-5 text-[12px] font-medium border-0 rounded-[5px] transition-opacity hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] disabled:opacity-40 disabled:cursor-default ${
                resuming ? 'cursor-wait' : 'cursor-pointer'
              }`}
              style={{
                backgroundColor: 'var(--accent-bg)',
                color: 'var(--accent-fg)',
              }}
            >
              {resuming ? 'Resuming…' : 'Resume'}
            </button>
          </div>
          {error && (
            <div
              data-testid="import-awaiting-error"
              className="text-[12px]"
              style={{ color: 'var(--alert-error)' }}
            >
              {error}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
