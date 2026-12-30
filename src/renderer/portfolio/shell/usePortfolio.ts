import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  PortfolioCustomizeLayoutInput,
  PortfolioExportPdfResult,
  PortfolioLoadResult,
  PortfolioMaster,
  PortfolioReply,
  PortfolioVersion,
} from '../../../shared/ipc';
import type { ModeRenderContext } from '../../modes';
import {
  CONFLICT_MESSAGE,
  displayOrder,
  failureMessage,
  mergeOrder,
  planRemoval,
} from './model';

export interface RemovalUndo {
  txId: string;
  workId: string;
  title: string;
  order: string[];
}

export interface PendingRemoval {
  workId: string;
  alsoRemoved: string[];
}

export interface PortfolioController {
  data: PortfolioLoadResult | null;
  /** Work ids in the order shown. */
  order: string[];
  loading: boolean;
  saving: boolean;
  loadError: string | null;
  notice: string | null;
  removalUndo: RemovalUndo | null;
  pendingRemoval: PendingRemoval | null;
  reload: () => Promise<void>;
  saveMaster: (change: (master: PortfolioMaster) => PortfolioMaster) => Promise<boolean>;
  reorder: (visible: string[]) => Promise<boolean>;
  createFullPortfolio: () => Promise<void>;
  /** Goes up after every full read, so previews know to ask again. */
  loadCount: number;
  saveVersion: (
    versionId: string,
    change: (version: PortfolioVersion) => PortfolioVersion,
  ) => Promise<boolean>;
  /** Each returns the new version's id, or null when nothing was made. */
  createVersion: (name: string) => Promise<string | null>;
  duplicateVersion: (versionId: string) => Promise<string | null>;
  deleteVersion: (versionId: string) => Promise<boolean>;
  reloadLayouts: () => Promise<string | null>;
  customizeLayout: (
    input: PortfolioCustomizeLayoutInput,
  ) => Promise<{ ok: true; id: string } | { ok: false; message: string }>;
  removeWork: (workId: string, confirmed?: boolean) => Promise<void>;
  cancelRemoval: () => void;
  undoRemoval: () => Promise<void>;
  /** Waits for every change still being saved. Null, and no PDF, when one of them was not saved. */
  exportPdf: (versionId: string) => Promise<PortfolioReply<PortfolioExportPdfResult> | null>;
}

const GENERIC_ERROR = failureMessage({ code: 'IO_ERROR' });

/** The engine's own default order, read back from the slides it would make. */
async function engineOrder(data: PortfolioLoadResult): Promise<string[]> {
  const workIds = data.snapshot.works.map((w) => w.id);
  if (workIds.every((id) => data.master.data.order.includes(id))) return workIds;
  const reply = await window.teka.portfolioPreview({
    masterOverride: { ...data.master.data, order: [], excludedShots: [] },
    versionOverride: {
      schema: 1,
      id: 'full-portfolio',
      name: 'Full portfolio',
      selection: { mode: 'follow', ids: [] },
      hiddenShots: [],
      settings: {},
      slides: {},
      shots: {},
    },
    runFitCheck: false,
  });
  if (!reply.ok) return workIds;
  const known = new Set(workIds);
  const fromSlides = reply.data.deck.slides
    .filter((slide) => slide.kind !== 'intro' && slide.kind !== 'project-opener')
    .flatMap((slide) => slide.images.map((image) => image.workId ?? ''))
    .filter((id) => known.has(id));
  return displayOrder(fromSlides, workIds);
}

/**
 * Portfolio data for the screens. Loads and saves run one at a time, every save names the revision
 * it was made from, and nothing is ever written over a newer copy.
 */
export function usePortfolio(ctx: ModeRenderContext): PortfolioController {
  const [data, setData] = useState<PortfolioLoadResult | null>(null);
  const [order, setOrder] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [savingCount, setSavingCount] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [removalUndo, setRemovalUndo] = useState<RemovalUndo | null>(null);
  const [pendingRemoval, setPendingRemoval] = useState<PendingRemoval | null>(null);
  const [loadCount, setLoadCount] = useState(0);

  const dataRef = useRef<PortfolioLoadResult | null>(null);
  const orderRef = useRef<string[]>([]);
  const queueRef = useRef<Promise<unknown>>(Promise.resolve());
  /** Bumped on a conflict so changes made against the old copy are dropped. */
  const generationRef = useRef(0);
  const removingRef = useRef(false);
  /** Settles when a removal or its undo, which also save outside the queue, is over. */
  const removalRef = useRef<Promise<void>>(Promise.resolve());
  /** Changes that were not saved, and how many of them an export has already stopped for. */
  const failedSavesRef = useRef(0);
  const reportedFailuresRef = useRef(0);
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;

  const enqueue = useCallback(<T,>(job: () => Promise<T>): Promise<T> => {
    const next = queueRef.current.then(job, job);
    queueRef.current = next.catch(() => undefined);
    return next;
  }, []);

  const readNow = useCallback(async () => {
    setLoading(true);
    try {
      const reply = await window.teka.portfolioLoad();
      if (!reply.ok) {
        setLoadError(failureMessage(reply));
        return;
      }
      const fallback = await engineOrder(reply.data);
      dataRef.current = reply.data;
      orderRef.current = displayOrder(reply.data.master.data.order, fallback);
      setData(reply.data);
      setOrder(orderRef.current);
      setLoadCount((n) => n + 1);
      setLoadError(null);
    } catch {
      setLoadError(GENERIC_ERROR);
    } finally {
      setLoading(false);
    }
  }, []);

  const reload = useCallback(() => enqueue(readNow), [enqueue, readNow]);

  useEffect(() => {
    if (ctx.vaultLinked) void reload();
  }, [ctx.vaultLinked, ctx.dataRevision, reload]);

  const writeMaster = useCallback(
    async (change: (master: PortfolioMaster) => PortfolioMaster): Promise<boolean> => {
      const current = dataRef.current;
      if (!current || current.master.readOnly) return false;
      try {
        const reply = await window.teka.portfolioSaveMaster(change(current.master.data), {
          expectedRevision: current.master.revision,
        });
        if (!reply.ok) {
          failedSavesRef.current += 1;
          setNotice(failureMessage(reply));
          if (reply.code === 'CONFLICT' || reply.code === 'NEWER_SCHEMA') {
            generationRef.current += 1;
            await readNow();
          }
          return false;
        }
        const next = { ...(dataRef.current ?? current), master: reply.data };
        dataRef.current = next;
        orderRef.current = displayOrder(reply.data.data.order, orderRef.current);
        setData(next);
        setOrder(orderRef.current);
        setNotice((shown) => (shown === CONFLICT_MESSAGE ? shown : null));
        return true;
      } catch {
        failedSavesRef.current += 1;
        setNotice(GENERIC_ERROR);
        return false;
      }
    },
    [readNow],
  );

  const saveMaster = useCallback(
    (change: (master: PortfolioMaster) => PortfolioMaster) => {
      const generation = generationRef.current;
      setSavingCount((n) => n + 1);
      return enqueue(async () =>
        generation === generationRef.current ? writeMaster(change) : false,
      ).finally(() => setSavingCount((n) => n - 1));
    },
    [enqueue, writeMaster],
  );

  const saveVersion = useCallback(
    (versionId: string, change: (version: PortfolioVersion) => PortfolioVersion) => {
      const generation = generationRef.current;
      setSavingCount((n) => n + 1);
      return enqueue(async () => {
        const record = dataRef.current?.versions.find((v) => v.data.id === versionId);
        if (generation !== generationRef.current || !record || record.readOnly) return false;
        try {
          const reply = await window.teka.portfolioSaveVersion(change(record.data), {
            expectedRevision: record.revision,
          });
          if (!reply.ok) {
            failedSavesRef.current += 1;
            setNotice(failureMessage(reply));
            if (reply.code === 'CONFLICT' || reply.code === 'NEWER_SCHEMA') {
              generationRef.current += 1;
              await readNow();
            }
            return false;
          }
          const current = dataRef.current!;
          const next = {
            ...current,
            versions: current.versions.map((v) => (v.data.id === versionId ? reply.data : v)),
          };
          dataRef.current = next;
          setData(next);
          setNotice((shown) => (shown === CONFLICT_MESSAGE ? shown : null));
          return true;
        } catch {
          failedSavesRef.current += 1;
          setNotice(GENERIC_ERROR);
          return false;
        }
      }).finally(() => setSavingCount((n) => n - 1));
    },
    [enqueue, readNow],
  );

  /** Adding and deleting versions: after any waiting saves, then read everything again. */
  const changeVersions = useCallback(
    <T,>(call: () => Promise<PortfolioReply<T>>): Promise<T | null> => {
      setSavingCount((n) => n + 1);
      return enqueue(async () => {
        try {
          const reply = await call();
          setNotice(reply.ok ? null : failureMessage(reply));
          await readNow();
          return reply.ok ? reply.data : null;
        } catch {
          setNotice(GENERIC_ERROR);
          return null;
        }
      }).finally(() => setSavingCount((n) => n - 1));
    },
    [enqueue, readNow],
  );

  const createVersion = useCallback(
    async (name: string) => {
      const made = await changeVersions(() => window.teka.portfolioCreateVersion({ name }));
      return made?.data.id ?? null;
    },
    [changeVersions],
  );

  const duplicateVersion = useCallback(
    async (versionId: string) => {
      const made = await changeVersions(() => {
        const source = dataRef.current?.versions.find((v) => v.data.id === versionId);
        const name = `${source?.data.name ?? 'Version'} copy`;
        return window.teka.portfolioDuplicateVersion(versionId, name);
      });
      return made?.data.id ?? null;
    },
    [changeVersions],
  );

  const deleteVersion = useCallback(
    async (versionId: string) =>
      (await changeVersions(() => window.teka.portfolioDeleteVersion(versionId))) !== null,
    [changeVersions],
  );

  const reloadLayouts = useCallback((): Promise<string | null> => {
    return enqueue(async () => {
      try {
        const reply = await window.teka.portfolioListLayouts();
        if (!reply.ok) {
          return reply.message || failureMessage(reply);
        }
        const current = dataRef.current;
        if (current) {
          const next = { ...current, layouts: reply.data };
          dataRef.current = next;
          setData(next);
          setLoadCount((n) => n + 1);
        }
        return null;
      } catch {
        return 'TEKA could not reload Layouts. Check that the vault folder is available, then try again.';
      }
    });
  }, [enqueue]);

  const customizeLayout = useCallback(
    (
      input: PortfolioCustomizeLayoutInput,
    ): Promise<{ ok: true; id: string } | { ok: false; message: string }> => {
      return enqueue(async () => {
        try {
          const reply = await window.teka.portfolioCustomizeLayout(input);
          if (!reply.ok) {
            return {
              ok: false,
              message: reply.message || failureMessage(reply),
            };
          }
          const current = dataRef.current;
          if (current) {
            const next = { ...current, layouts: reply.data.layouts };
            dataRef.current = next;
            setData(next);
            setLoadCount((n) => n + 1);
          }
          return { ok: true, id: reply.data.layout.id };
        } catch {
          return {
            ok: false,
            message: 'TEKA could not create the custom Layout. Check that the vault folder is writable and try again.',
          };
        }
      });
    },
    [enqueue],
  );

  const reorder = useCallback(
    (visible: string[]) => {
      orderRef.current = visible;
      setOrder(visible);
      return saveMaster((m) => ({ ...m, order: mergeOrder(m.order, visible) })).then(
        async (saved) => {
          if (!saved) await reload();
          return saved;
        },
      );
    },
    [reload, saveMaster],
  );

  const createFullPortfolio = useCallback(async () => {
    try {
      const reply = await window.teka.portfolioCreateVersion({
        name: 'Full portfolio',
        id: 'full-portfolio',
      });
      if (!reply.ok) setNotice(failureMessage(reply));
      await reload();
    } catch {
      setNotice(GENERIC_ERROR);
    }
  }, [reload]);

  const removeWork = useCallback(
    async (workId: string, confirmed = false) => {
      const save = ctxRef.current.saveMetadata;
      if (!save || removingRef.current || dataRef.current?.master.readOnly) return;
      removingRef.current = true;
      let finished = () => {};
      removalRef.current = new Promise<void>((resolve) => (finished = resolve));
      setSavingCount((n) => n + 1);
      try {
        const plan = planRemoval(await window.teka.listStacks({}), workId);
        if (plan.items.length === 0) {
          setNotice(
            'TEKA could not find the Portfolio mark for this work. Nothing was changed. Open the work in Browse and turn Portfolio off there.',
          );
          return;
        }
        if (plan.alsoRemoved.length > 0 && !confirmed) {
          setPendingRemoval({ workId, alsoRemoved: plan.alsoRemoved });
          return;
        }
        setPendingRemoval(null);
        const before = [...orderRef.current];
        // Keep every place on record first, so Undo can put the work back where it was.
        if (!(await saveMaster((m) => ({ ...m, order: mergeOrder(m.order, before) })))) return;
        const title =
          dataRef.current?.snapshot.works.find((w) => w.id === workId)?.title || 'The work';
        const res = await save({ items: plan.items, label: 'Remove from portfolio' });
        if (!res.ok) {
          failedSavesRef.current += 1;
          setNotice(res.message);
          return;
        }
        setRemovalUndo({ txId: res.data.txId, workId, title, order: before });
        await reload();
      } catch {
        failedSavesRef.current += 1;
        setNotice(GENERIC_ERROR);
        await reload();
      } finally {
        finished();
        removingRef.current = false;
        setSavingCount((n) => n - 1);
      }
    },
    [reload, saveMaster],
  );

  const undoRemoval = useCallback(async () => {
    const undo = ctxRef.current.undoMetadataSave;
    if (!undo || !removalUndo || removingRef.current) return;
    removingRef.current = true;
    let finished = () => {};
    removalRef.current = new Promise<void>((resolve) => (finished = resolve));
    setSavingCount((n) => n + 1);
    try {
      const status = await window.teka.getMetadataHistoryStatus();
      if (status.undoCommand?.txId !== removalUndo.txId) {
        setNotice(
          'Something else was changed after this, so TEKA did not undo it. To put the work back, turn Portfolio on for it in Browse.',
        );
        setRemovalUndo(null);
        return;
      }
      const res = await undo();
      if (!res?.ok) {
        failedSavesRef.current += 1;
        setNotice(res?.message ?? 'TEKA could not undo just now. Nothing was changed. Try again.');
        return;
      }
      setRemovalUndo(null);
      await reload();
      const restored = displayOrder(removalUndo.order, orderRef.current);
      if (restored.join('\n') !== orderRef.current.join('\n')) await reorder(restored);
    } catch {
      failedSavesRef.current += 1;
      setNotice(GENERIC_ERROR);
    } finally {
      finished();
      removingRef.current = false;
      setSavingCount((n) => n - 1);
    }
  }, [removalUndo, reload, reorder]);

  const exportPdf = useCallback(
    async (versionId: string) => {
      // A removal adds its own saves to the queue, so it is waited for before taking a place in it.
      await removalRef.current;
      return enqueue(async () => {
        if (failedSavesRef.current > reportedFailuresRef.current) {
          reportedFailuresRef.current = failedSavesRef.current;
          return null;
        }
        return window.teka.portfolioExportPdf({ versionId });
      });
    },
    [enqueue],
  );

  return {
    data,
    order,
    loading,
    saving: savingCount > 0,
    loadError,
    notice,
    removalUndo,
    pendingRemoval,
    reload,
    saveMaster,
    reorder,
    createFullPortfolio,
    loadCount,
    saveVersion,
    createVersion,
    duplicateVersion,
    deleteVersion,
    reloadLayouts,
    customizeLayout,
    removeWork,
    cancelRemoval: () => setPendingRemoval(null),
    undoRemoval,
    exportPdf,
  };
}
