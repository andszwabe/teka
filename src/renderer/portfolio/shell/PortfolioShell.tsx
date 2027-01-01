import React, { useEffect, useMemo, useRef, useState } from 'react';
import { hasOpenDialog } from '../../components/TopBar';
import type { PortfolioLayoutRole, PortfolioSettingsOverride } from '../../../shared/ipc';
import { DraftStore } from '../../lib/draft-store';
import { commitFocusedField } from '../../lib/keyboard-focus';
import type { VersionNameDraft } from '../version/name-draft';
import type { ModeRenderContext } from '../../modes';
import { ExportStatusBar } from '../export/ExportStatusBar';
import { usePortfolioExport } from '../export/usePortfolioExport';
import { useWebsiteExport } from '../export/useWebsiteExport';
import { WebsiteExportReview } from '../export/WebsiteExportReview';
import { WebsiteExportStatusBar } from '../export/WebsiteExportStatusBar';
import { LayoutsModal } from '../layouts/LayoutsModal';
import { DefaultsSection } from '../master/DefaultsSection';
import { IntroSection } from '../master/IntroSection';
import { WorksList } from '../master/WorksList';
import { VersionWorkspace } from '../version/VersionWorkspace';
import { withRoleLayout } from '../version/model';
import { READ_ONLY_MESSAGE, unmatchedShotIds } from './model';
import { usePortfolio } from './usePortfolio';

const MASTER_TAB = 'master';

const textButton = 'text-[13px] underline-offset-2 hover:underline';

/** Which tab a mode shortcut lands on, or null when the key is not one of them. */
export function resolvePortfolioTabShortcut(
  e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>,
  tabs: readonly string[],
  active: string,
): string | null {
  if ((!e.ctrlKey && !e.metaKey) || e.altKey || tabs.length === 0) return null;
  if (e.key === 'Tab') {
    const current = Math.max(0, tabs.indexOf(active));
    return tabs[(current + (e.shiftKey ? -1 : 1) + tabs.length) % tabs.length];
  }
  if (e.shiftKey || !/^[1-4]$/.test(e.key)) return null;
  return tabs[Number(e.key) - 1] ?? null;
}

export const PortfolioShell: React.FC<ModeRenderContext> = (ctx) => {
  const portfolio = usePortfolio(ctx);
  const pdfExport = usePortfolioExport(portfolio.exportPdf);
  const websiteExport = useWebsiteExport(
    ctx.activeVaultRawPath,
    portfolio.exportWebsiteKit,
    portfolio.previewWebsiteKit,
  );
  const websiteExportBusy =
    websiteExport.state.status === 'checking' || websiteExport.state.status === 'exporting';
  const websiteExportBtnRef = useRef<HTMLButtonElement | null>(null);
  // The button is disabled while checking and exporting, so neither the browser nor the dialog
  // can give focus back to it by itself. This runs after the dialog has closed.
  const restoreExportFocusRef = useRef(false);
  useEffect(() => {
    const { status } = websiteExport.state;
    if (status === 'idle' && restoreExportFocusRef.current) {
      restoreExportFocusRef.current = false;
      websiteExportBtnRef.current?.focus();
    } else if (status === 'success' || status === 'error') {
      // Only when focus was lost: never take it from a control or dialog the user moved to.
      const lost = !document.activeElement || document.activeElement === document.body;
      if (lost && !hasOpenDialog()) websiteExportBtnRef.current?.focus();
    }
  }, [websiteExport.state.status]);
  const [layoutsOpen, setLayoutsOpen] = useState(false);
  const { data } = portfolio;
  const [ownNameDrafts] = useState(() => new DraftStore<VersionNameDraft>());
  const nameDrafts = ctx.versionNameDrafts ?? ownNameDrafts;

  const tabs = [MASTER_TAB, ...(data?.versions.map((v) => `v:${v.data.id}`) ?? [])];
  const stored = typeof ctx.modeState.tab === 'string' ? ctx.modeState.tab : MASTER_TAB;
  const active = tabs.includes(stored) ? stored : MASTER_TAB;
  const version = data?.versions.find((v) => `v:${v.data.id}` === active);
  const exportState = version ? pdfExport.stateFor(version.data.id) : null;

  // Like the website export button, Export PDF is disabled while exporting and loses focus.
  const pdfExportBtnRef = useRef<HTMLButtonElement | null>(null);
  const shownPdfRef = useRef<{ id?: string; status?: string }>({});
  const versionId = version?.data.id;
  const exportStatus = exportState?.status;
  useEffect(() => {
    const before = shownPdfRef.current;
    shownPdfRef.current = { id: versionId, status: exportStatus };
    // Only an export that finishes on screen, not a tab switched to after it finished.
    if (before.id !== versionId || before.status !== 'exporting') return;
    if (exportStatus !== 'success' && exportStatus !== 'error') return;
    const lost = !document.activeElement || document.activeElement === document.body;
    if (lost && !hasOpenDialog()) pdfExportBtnRef.current?.focus();
  }, [versionId, exportStatus]);

  const unmatchedMasterShots = useMemo(
    () => (data ? unmatchedShotIds(data.master.data.excludedShots, data.knownShotIds) : []),
    [data],
  );
  const unmatchedVersionShots = useMemo(
    () => (data && version ? unmatchedShotIds(version.data.hiddenShots, data.knownShotIds) : []),
    [data, version],
  );
  const selectTab = (tab: string) => ctx.setModeState((prev) => ({ ...prev, tab }));
  const slideByVersion = (ctx.modeState.slides ?? {}) as Record<string, string | null>;
  const rememberSlide = (versionId: string, slideId: string | null) =>
    ctx.setModeState((prev) => ({
      ...prev,
      slides: { ...(prev.slides as object | undefined), [versionId]: slideId },
    }));

  /** The name being typed for a new version; null while the field is closed. */
  const [newName, setNewName] = useState<string | null>(null);
  const [newNameError, setNewNameError] = useState<string | null>(null);
  const newVersionBtnRef = useRef<HTMLButtonElement | null>(null);
  const restoreNewVersionFocusRef = useRef(false);
  const closeNewVersion = (restoreFocus = false) => {
    restoreNewVersionFocusRef.current = restoreFocus;
    setNewNameError(null);
    setNewName(null);
  };
  useEffect(() => {
    if (newName === null && restoreNewVersionFocusRef.current) {
      restoreNewVersionFocusRef.current = false;
      newVersionBtnRef.current?.focus();
    }
  }, [newName]);
  const [creating, setCreating] = useState(false);
  // State alone is too late to stop a second press that arrives before the next render.
  const creatingRef = useRef(false);
  const createNamed = async () => {
    if (creatingRef.current) return;
    const name = newName?.trim();
    if (!name) {
      setNewNameError('Enter a name for the new version.');
      return;
    }
    creatingRef.current = true;
    setCreating(true);
    const id = await portfolio.createVersion(name);
    creatingRef.current = false;
    setCreating(false);
    // On failure the field stays open with the name; the Portfolio notice says what happened.
    if (!id) return;
    closeNewVersion(false);
    selectTab(`v:${id}`);
  };

  const keysRef = useRef({ tabs, active, selectTab });
  keysRef.current = { tabs, active, selectTab };
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const { tabs: list, active: current, selectTab: select } = keysRef.current;
      const target = resolvePortfolioTabShortcut(e, list, current);
      if (!target || hasOpenDialog()) return;
      e.preventDefault();
      // Hands a half-typed field over before its tab goes away.
      commitFocusedField();
      select(target);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  if (!ctx.vaultLinked) {
    return (
      <Centered testId="portfolio-unlinked">
        Portfolio is available again when the vault folder is back.
      </Centered>
    );
  }
  if (!data) {
    return (
      <Centered testId={portfolio.loadError ? 'portfolio-load-error' : 'portfolio-loading'}>
        {portfolio.loadError ? (
          <>
            <p role="alert" style={{ color: 'var(--alert-error)' }}>
              {portfolio.loadError}
            </p>
            <button
              type="button"
              data-testid="portfolio-load-retry"
              className={textButton}
              style={{ color: 'var(--text-primary)' }}
              onClick={() => void portfolio.reload()}
            >
              Try again
            </button>
          </>
        ) : (
          'Loading your portfolio…'
        )}
      </Centered>
    );
  }

  const readOnly = data.master.readOnly;
  const showUpgradeNotice = !readOnly && data.master.data.excludedWorks === undefined;
  const empty = data.snapshot.works.length === 0;
  const assignedLayouts: Partial<Record<PortfolioLayoutRole, string>> = version
    ? { ...data.master.data.settings.layouts, ...version.data.settings.layouts }
    : { ...data.master.data.settings.layouts };
  const assignLayoutRole = (role: PortfolioLayoutRole, layoutId: string | undefined) => {
    if (version) {
      void portfolio.saveVersion(version.data.id, (v) => withRoleLayout(v, role, layoutId));
      return;
    }
    void portfolio.saveMaster((m) => {
      const layouts = { ...m.settings.layouts };
      if (layoutId === undefined) delete layouts[role];
      else layouts[role] = layoutId;
      const settings: PortfolioSettingsOverride = { ...m.settings, layouts };
      if (Object.keys(layouts).length === 0) delete settings.layouts;
      return { ...m, settings };
    });
  };
  const showLayoutFolder = async (layoutId: string): Promise<string | null> => {
    try {
      const reply = await window.teka.portfolioShowLayoutFolder(layoutId);
      return reply.ok ? null : reply.message || 'TEKA could not open the custom Layout folder.';
    } catch {
      return 'TEKA could not open the custom Layout folder.';
    }
  };
  const notice = portfolio.notice ?? portfolio.loadError;
  const notices = (readOnly ||
    showUpgradeNotice ||
    unmatchedMasterShots.length > 0 ||
    (version && unmatchedVersionShots.length > 0) ||
    notice ||
    data.corruptVersions.length > 0) && (
    <div className="flex flex-col gap-1 text-[13px]">
      {readOnly && (
        <p role="status" data-testid="portfolio-read-only">
          {READ_ONLY_MESSAGE}
        </p>
      )}
      {showUpgradeNotice && (
        <p role="status" data-testid="portfolio-upgrade-notice">
          Master now includes all works in your vault. Leave out any works you do not want in your
          portfolio.{' '}
          <button
            type="button"
            data-testid="portfolio-upgrade-dismiss"
            className={textButton}
            disabled={portfolio.saving}
            onClick={() =>
              void portfolio.saveMaster((m) => ({ ...m, excludedWorks: m.excludedWorks ?? [] }))
            }
          >
            Dismiss
          </button>
        </p>
      )}
      {unmatchedMasterShots.length > 0 && (
        <p
          role="alert"
          data-testid="portfolio-unmatched-excluded-shots"
          style={{ color: 'var(--alert-error)' }}
        >
          {unmatchedMasterShots.length === 1
            ? '1 photo you left out in Master could not be matched to a photo in your vault. Check that it was not replaced by a new copy, or clear the old entry.'
            : `${unmatchedMasterShots.length} photos you left out in Master could not be matched to photos in your vault. Check that they were not replaced by new copies, or clear the old entries.`}
          {!readOnly && !data.knownShotsIncomplete && (
            <>
              {' '}
              <button
                type="button"
                data-testid="portfolio-clear-unmatched-shots"
                className={textButton}
                style={{ color: 'var(--text-primary)' }}
                onClick={() => {
                  const unmatched = new Set(unmatchedMasterShots);
                  void portfolio.saveMaster((m) => ({
                    ...m,
                    excludedShots: m.excludedShots.filter((id) => !unmatched.has(id)),
                  }));
                }}
              >
                {unmatchedMasterShots.length === 1 ? 'Clear old entry' : 'Clear old entries'}
              </button>
            </>
          )}
        </p>
      )}
      {version && unmatchedVersionShots.length > 0 && (
        <p
          role="alert"
          data-testid="portfolio-unmatched-hidden-shots"
          style={{ color: 'var(--alert-error)' }}
        >
          {unmatchedVersionShots.length === 1
            ? '1 photo hidden in this version could not be matched to a photo in your vault. Check that it was not replaced by a new copy, or clear the old entry.'
            : `${unmatchedVersionShots.length} photos hidden in this version could not be matched to photos in your vault. Check that they were not replaced by new copies, or clear the old entries.`}
          {!version.readOnly && !data.knownShotsIncomplete && (
            <>
              {' '}
              <button
                type="button"
                data-testid="portfolio-clear-unmatched-version-shots"
                className={textButton}
                style={{ color: 'var(--text-primary)' }}
                onClick={() => {
                  const unmatched = new Set(unmatchedVersionShots);
                  void portfolio.saveVersion(version.data.id, (v) => ({
                    ...v,
                    hiddenShots: v.hiddenShots.filter((id) => !unmatched.has(id)),
                  }));
                }}
              >
                {unmatchedVersionShots.length === 1 ? 'Clear old entry' : 'Clear old entries'}
              </button>
            </>
          )}
        </p>
      )}
      {notice && (
        <p role="alert" data-testid="portfolio-notice" style={{ color: 'var(--alert-error)' }}>
          {notice}
          {portfolio.loadError && !portfolio.notice && (
            <>
              {' '}
              <button
                type="button"
                data-testid="portfolio-load-retry"
                className={textButton}
                style={{ color: 'var(--text-primary)' }}
                onClick={() => void portfolio.reload()}
              >
                Try again
              </button>
            </>
          )}
        </p>
      )}
      {data.corruptVersions.map((c) => (
        <p
          key={c.id}
          role="alert"
          data-testid="portfolio-damaged-version"
          style={{ color: 'var(--alert-error)' }}
        >
          The version “{c.id}” is damaged and is not shown. TEKA did not change its file. Bring back
          an earlier copy from your backup or sync history.
        </p>
      ))}
    </div>
  );

  return (
    <div
      data-testid="portfolio-shell"
      className="teka-portfolio flex-1 min-w-0 min-h-0 flex flex-col"
      style={{ color: 'var(--text-primary)' }}
    >
      <div className="teka-portfolio-tabbar">
        <div className="teka-portfolio-tabs-group">
          <div className="category-folder-tabs teka-portfolio-tablist" role="tablist" aria-label="Portfolio versions">
            {tabs.map((tab) => {
              const tabLabel =
                tab === MASTER_TAB
                  ? 'Master'
                  : (data.versions.find((v) => `v:${v.data.id}` === tab)?.data.name ?? '');
              return (
                <button
                  key={tab}
                  id={`portfolio-tab-${tab.replace('v:', '')}`}
                  ref={(el) => {
                    tabRefs.current[tab] = el;
                  }}
                  type="button"
                  role="tab"
                  aria-selected={tab === active}
                  aria-controls="portfolio-tabpanel"
                  tabIndex={tab === active ? 0 : -1}
                  title={tabLabel}
                  data-testid={`portfolio-tab-${tab.replace('v:', '')}`}
                  className={`category-tab-btn teka-portfolio-tab${tab === active ? ' active' : ''}`}
                  onClick={() => selectTab(tab)}
                  onKeyDown={(e) => {
                    if (e.ctrlKey || e.metaKey || e.altKey) return;
                    let nextTab: string | undefined;
                    if (e.key === 'ArrowRight') {
                      nextTab = tabs[(tabs.indexOf(tab) + 1) % tabs.length];
                    } else if (e.key === 'ArrowLeft') {
                      nextTab = tabs[(tabs.indexOf(tab) - 1 + tabs.length) % tabs.length];
                    } else if (e.key === 'Home') {
                      nextTab = tabs[0];
                    } else if (e.key === 'End') {
                      nextTab = tabs[tabs.length - 1];
                    }
                    if (!nextTab) return;
                    e.preventDefault();
                    selectTab(nextTab);
                    tabRefs.current[nextTab]?.focus();
                  }}
                >
                  {tabLabel}
                </button>
              );
            })}
          </div>
          {newName === null ? (
            <button
              ref={newVersionBtnRef}
              type="button"
              data-testid="portfolio-new-version"
              aria-label="New version"
              title="New version"
              className="self-center shrink-0 px-2 rounded-[5px] text-[16px] hover:bg-[var(--state-hover)]"
              onClick={() => {
                setNewNameError(null);
                setNewName('');
              }}
            >
              +
            </button>
          ) : (
            <form
              className="self-center min-w-0 flex items-center gap-2 text-[13px]"
              onSubmit={(e) => {
                e.preventDefault();
                void createNamed();
              }}
            >
              <input
                type="text"
                autoFocus
                aria-label="Name of the new version"
                aria-invalid={newNameError ? 'true' : undefined}
                data-testid="portfolio-new-name"
                placeholder="Example Gallery"
                value={newName}
                readOnly={creating}
                onChange={(e) => {
                  setNewName(e.target.value);
                  if (newNameError) setNewNameError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    // A create that has started cannot be cancelled.
                    if (!creating) closeNewVersion(true);
                  }
                }}
                className="min-w-0 w-36 bg-transparent border-b border-[var(--border-hairline)] outline-none focus:border-[var(--border-strong)]"
              />
              {newNameError && (
                <span
                  role="alert"
                  data-testid="portfolio-new-name-error"
                  className="text-[11px] shrink-0"
                  style={{ color: 'var(--alert-error)' }}
                >
                  {newNameError}
                </span>
              )}
              <button
                type="submit"
                data-testid="portfolio-new-create"
                className={`${textButton} shrink-0 aria-disabled:opacity-40 aria-disabled:no-underline`}
                // Not `disabled`: the button keeps keyboard focus if the create fails.
                aria-disabled={creating || undefined}
              >
                Create
              </button>
              <button
                type="button"
                className={`${textButton} shrink-0 disabled:opacity-40 disabled:no-underline`}
                disabled={creating}
                onClick={() => closeNewVersion(true)}
              >
                Cancel
              </button>
            </form>
          )}
        </div>
        <div className="teka-portfolio-tabbar-actions">
          <span className="text-[11px]" role="status" style={{ color: 'var(--text-muted)' }}>
            {portfolio.saving ? 'Saving…' : ''}
          </span>
          <button
            type="button"
            data-testid="portfolio-layouts-open"
            className={`${textButton} shrink-0 whitespace-nowrap`}
            onClick={() => setLayoutsOpen(true)}
          >
            Layouts
          </button>
          <button
            ref={websiteExportBtnRef}
            type="button"
            data-testid="website-export-kit"
            className={`${textButton} shrink-0 whitespace-nowrap disabled:opacity-40 disabled:no-underline`}
            disabled={websiteExportBusy}
            aria-busy={websiteExportBusy || undefined}
            onClick={() => void websiteExport.reviewKit()}
          >
            {websiteExport.state.status === 'exporting'
              ? 'Exporting website kit…'
              : 'Export website kit'}
          </button>
          {version && !empty && (
            <button
              ref={pdfExportBtnRef}
              type="button"
              data-testid="portfolio-export-pdf"
              className="shrink-0 whitespace-nowrap px-2.5 py-1 rounded-[5px] text-[13px] bg-[var(--state-selected)] disabled:opacity-40"
              disabled={exportState?.status === 'exporting'}
              onClick={() => void pdfExport.exportVersion(version.data.id, version.data.name)}
            >
              {exportState?.status === 'exporting' ? 'Exporting…' : 'Export PDF'}
            </button>
          )}
        </div>
      </div>

      <WebsiteExportStatusBar
        state={websiteExport.state}
        onShowFolder={() => void websiteExport.showFolder()}
        onRetry={() => void websiteExport.reviewKit()}
        onClose={() => {
          websiteExport.dismiss();
          websiteExportBtnRef.current?.focus();
        }}
      />

      {websiteExport.state.status === 'review' && (
        <WebsiteExportReview
          summary={websiteExport.state.summary}
          onExport={() => void websiteExport.exportKit()}
          onCancel={() => {
            restoreExportFocusRef.current = true;
            websiteExport.dismiss();
          }}
        />
      )}

      {version && !empty && exportState && (
        <ExportStatusBar
          state={exportState}
          onShowFile={() => void pdfExport.showFile(version.data.id)}
          onRetry={() => void pdfExport.exportVersion(version.data.id, version.data.name)}
          onClose={() => {
            pdfExport.dismiss(version.data.id);
            pdfExportBtnRef.current?.focus();
          }}
        />
      )}

      <div
        id="portfolio-tabpanel"
        role="tabpanel"
        aria-labelledby={`portfolio-tab-${active.replace('v:', '')}`}
        className="flex-1 min-w-0 min-h-0 flex flex-col"
      >
        {version && !empty ? (
          <>
            {notices && <div className="px-4 pt-2">{notices}</div>}
            <VersionWorkspace
              key={version.data.id}
              portfolio={portfolio}
              record={version}
              vaultAccent={ctx.vaultAccent}
              openVersion={(id) => selectTab(id ? `v:${id}` : MASTER_TAB)}
              openArtwork={ctx.openArtworkInBrowse}
              nameDrafts={nameDrafts}
              nameDraftKey={`${ctx.introDraftKey ?? ''}:${version.data.id}`}
              rememberedSlideId={slideByVersion[version.data.id] ?? null}
              rememberSlide={(slideId) => rememberSlide(version.data.id, slideId)}
              onManageLayouts={() => setLayoutsOpen(true)}
            />
          </>
        ) : (
        <div className="flex-1 min-h-0 overflow-y-auto px-6 py-4">
          <div className="max-w-3xl flex flex-col gap-8">
            {notices}

            {empty ? (
              <div data-testid="portfolio-empty" className="py-16 flex flex-col items-center gap-3 text-[13px]">
                <p>No works in your portfolio yet. Import or classify artworks in Browse and they will appear here automatically.</p>
                <button
                  type="button"
                  data-testid="portfolio-go-to-browse"
                  className="px-3 py-1.5 rounded-[6px] bg-[var(--state-selected)]"
                  onClick={() => ctx.setMode('browse')}
                >
                  Go to Browse
                </button>
              </div>
            ) : (
              <>
                {data.versions.length === 0 && (
                  <p className="text-[13px]">
                    <button
                      type="button"
                      data-testid="portfolio-create"
                      className={textButton}
                      disabled={readOnly}
                      onClick={() => void portfolio.createFullPortfolio()}
                    >
                      Create Full portfolio
                    </button>
                  </p>
                )}
                <WorksList portfolio={portfolio} openArtwork={ctx.openArtworkInBrowse} />
                <IntroSection
                  portfolio={portfolio}
                  drafts={ctx.introDrafts}
                  vaultKey={ctx.introDraftKey}
                />
                <DefaultsSection portfolio={portfolio} />
              </>
            )}
          </div>
        </div>
        )}
      </div>
      <LayoutsModal
        open={layoutsOpen}
        layouts={data.layouts}
        targetLabel={version ? `“${version.data.name}”` : 'Master defaults'}
        assignedLayouts={assignedLayouts}
        inheritedLayouts={version ? data.master.data.settings.layouts : undefined}
        readOnly={version ? version.readOnly : readOnly}
        onAssignRole={assignLayoutRole}
        onReload={portfolio.reloadLayouts}
        onCustomize={portfolio.customizeLayout}
        onShowFolder={showLayoutFolder}
        onClose={() => setLayoutsOpen(false)}
      />
    </div>
  );
};

const Centered: React.FC<{ testId: string; children: React.ReactNode }> = ({ testId, children }) => (
  <div
    data-testid={testId}
    className="flex-1 flex flex-col items-center justify-center gap-3 px-6 text-center text-[13px]"
    style={{ color: 'var(--text-secondary)' }}
  >
    {children}
  </div>
);
