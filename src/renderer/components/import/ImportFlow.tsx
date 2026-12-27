import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DEFAULT_CREDIT_TEMPLATE } from '../../../shared/credit';
import type { ImportContext } from '../../../shared/import-context';
import {
  isImportRefusal,
  type ImportBranchName,
  type ImportCopyProgress,
  type ImportProbeSummary,
  type ImportSessionSnapshot,
  type RawsDecisionName,
  type ResumableSummary,
} from '../../../shared/import-session';
import { personNames } from '../../../shared/person-names';
import { copyProgressToTask, type TaskProgress } from '../../../shared/progress';
import { useAdvanceShortcut } from '../advance-shortcut';
import { ProgressBar } from '../ProgressBar';
import { ResumeBanner } from './ResumeBanner';
import { StepContext, type ContextProfileDefaults } from './StepContext';
import { StepRaws } from './StepRaws';
import { StepSource } from './StepSource';
import { StepSummary } from './StepSummary';
import { StepType } from './StepType';
import { studioImportName, todayIsoDate } from './wizard-rules';

export interface ImportFlowEnterClassify {
  /** The session the flow created (or resumed); its record is the classify screen's source. */
  sessionId: string;
  /** The copied `edited/` folder the cards are derived from. */
  editedDir: string;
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

  const visibleError = useMemo(() => (screen === 'type' ? error : null), [error, screen]);
  // Ctrl+Enter on whichever primary button this step shows (S5A-4); disabled means nothing.
  useAdvanceShortcut(importAdvanceSelector(screen));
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
      setInitialName(name || studioImportName(todayIsoDate(), 1));
    });
    return () => {
      cancelled = true;
    };
  }, [vault]);

  const goBack = useCallback(() => {
    setError(null);
    if (screen === 'summary') {
      setScreen('source');
      return;
    }
    if (screen === 'context') {
      setScreen('type');
      return;
    }
    // The source screen is the first screen after the folder is frozen; there is no draft to return to.
  }, [screen]);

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
        // A session left at `type` was created but never committed its context. Reuse it only when
        // the branch, context, and studio folder name still match; otherwise abandon the superseded
        // draft and create a fresh session with the corrected context (D-96).
        const existing = session && session.stage === 'type' ? session : null;
        const canReuseExisting =
          existing !== null &&
          existing.branch === branch &&
          importContextEquals(context, payload.context) &&
          (branch !== 'studio' ||
            payload.studioName.trim() === '' ||
            payload.studioName.trim() === initialName.trim() ||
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
        setInitialName(created.data.folderName);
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
        setScreen('source');
      } catch (err) {
        setProgress(null);
        setHandoffProgress(null);
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    },
    [branch, context, effectiveImportsRoot, initialName, session, vault],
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

        if (source.data.stage === 'summary') {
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
          if (atSource.stage !== 'raws') {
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
    [effectiveImportsRoot, session],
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

  const handleConfirm = useCallback(async () => {
    if (!session || !probe) return;
    setBusy(true);
    setError(null);
    setHandoffProgress(null);
    setProgress({ phase: 'preparing', done: 0, total: 0, label: 'Preparing delivery…' });
    setScreen('copy');
    try {
      const copied = await window.teka.confirmImportCopy(
        effectiveImportsRoot,
        session.id,
        (next) => setProgress(next),
      );
      if (isImportRefusal(copied)) {
        setProgress(null);
        setHandoffProgress(null);
        setError(copied.message);
        setScreen('summary');
        return;
      }
      // Branch A of the raws screen: the copy placed only the originals, so the session stops here
      // until the artist's exports land in `edited/` (spec §4).
      if (copied.data.rawsAwaitingEdits) {
        setProgress(null);
        setHandoffProgress(null);
        const atCopy = await window.teka.setImportStage(
          effectiveImportsRoot,
          session.id,
          'copy',
        );
        if (isImportRefusal(atCopy)) {
          setError(atCopy.message);
          return;
        }
        setSession(atCopy.data);
        const atAwaiting = await window.teka.setImportStage(
          effectiveImportsRoot,
          session.id,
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
        session.id,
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
        session.id,
        'classify',
      );
      if (isImportRefusal(atClassify)) {
        setHandoffProgress(null);
        setError(atClassify.message);
        return;
      }
      setSession(atClassify.data);
      await onEnterClassify({
        sessionId: atClassify.data.id,
        editedDir: copied.data.editedDir,
      });
      setHandoffProgress(null);
    } catch (err) {
      setProgress(null);
      setHandoffProgress(null);
      setError(err instanceof Error ? err.message : String(err));
      setScreen('summary');
    } finally {
      setBusy(false);
    }
  }, [effectiveImportsRoot, onEnterClassify, probe, session]);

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

        if (record.stage === 'type') {
          setInitialName(record.folderName);
          setScreen('context');
          return;
        }
        if (record.stage === 'summary') {
          if (record.sourcePath) {
            const probed = await window.teka.probeImportSource(record.sourcePath);
            if (!isImportRefusal(probed)) setProbe(probed.data);
          }
          setScreen('summary');
          return;
        }
        if (record.stage === 'copy') {
          // Resume re-runs the copy: the per-file verification skips what already landed.
          setScreen('copy');
          setHandoffProgress(null);
          setProgress({ phase: 'preparing', done: 0, total: 0, label: 'Preparing delivery…' });
          const copied = await window.teka.confirmImportCopy(
            effectiveImportsRoot,
            record.id,
            (next) => setProgress(next),
          );
          if (isImportRefusal(copied)) {
            setProgress(null);
            setHandoffProgress(null);
            setError(copied.message);
            setScreen('summary');
            return;
          }
          if (copied.data.rawsAwaitingEdits) {
            setProgress(null);
            setHandoffProgress(null);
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
          await onEnterClassify({
            sessionId: record.id,
            editedDir: copied.data.editedDir,
          });
          setHandoffProgress(null);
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
    [effectiveImportsRoot, onEnterClassify],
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

      if (event.key === 'Escape' && screen !== 'copy') {
        event.preventDefault();
        goBack();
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
  }, [goBack, handleTypeConfirm, resuming, screen]);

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
          className="p-2.5 border text-[12px]"
          style={{
            color: 'var(--alert-error)',
            borderColor: 'var(--alert-error)',
            backgroundColor: 'var(--surface-panel)',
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
          busy={busy}
          error={error}
        />
      )}

      {screen === 'summary' && probe && session && (
        <StepSummary
          importName={session.folderName}
          sourcePath={sourcePath}
          probe={probe}
          progress={progress}
          copying={false}
          busy={busy}
          error={error}
          onBack={goBack}
          onConfirm={() => void handleConfirm()}
        />
      )}

      {screen === 'copy' && (
        <div data-testid="import-copy-screen" className="flex flex-col gap-3 max-w-xl">
          <div className="font-editorial text-[20px]">Copying the delivery</div>
          {(handoffProgress || progress) && (
            <ProgressBar progress={handoffProgress ?? copyProgressToTask(progress)} />
          )}
          {error && (
            <div className="text-[12px]" style={{ color: 'var(--alert-error)' }}>
              {error}
            </div>
          )}
        </div>
      )}

      {screen === 'awaiting-edits' && session && (
        <div data-testid="import-awaiting-edits" className="flex flex-col gap-3 max-w-xl">
          <div className="font-editorial text-[20px]">Copy complete — waiting for your exports</div>
          <p
            data-testid="import-awaiting-notification"
            className="m-0 text-[12px]"
            style={{ color: 'var(--text-secondary)' }}
          >
            {awaitingNotification ?? 'Copy complete. TEKA is waiting for your edited files.'}
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              data-testid="import-awaiting-open-folder"
              disabled={busy}
              onClick={() => void handleOpenRawFolder()}
              className="h-9 px-4 text-[12px] border cursor-pointer disabled:opacity-40"
              style={{
                borderColor: 'var(--border-hairline)',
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
              className={`h-9 px-5 text-[12px] font-medium border disabled:opacity-40 ${
                resuming ? 'cursor-wait' : 'cursor-pointer'
              }`}
              style={{
                backgroundColor: 'var(--accent-bg)',
                color: 'var(--accent-fg)',
                borderColor: 'var(--accent-bg)',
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
