import fs from 'node:fs';
import path from 'node:path';
import React, { act } from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { UpdateState } from '../../src/shared/updates';
import { loadComponentModule } from '../helpers/load-component';
import { createUpdateBridge, mount, updateState } from '../helpers/update-harness';

interface Module {
  UpdateNotice: React.FC<{ onOpenSettings: () => void; hidden?: boolean }>;
}

let loaded: Awaited<ReturnType<typeof loadComponentModule<Module>>>;
let UpdateNotice: Module['UpdateNotice'];
let view: Awaited<ReturnType<typeof mount>> | null = null;

beforeAll(async () => {
  loaded = await loadComponentModule<Module>('/src/renderer/components/UpdateNotice.tsx');
  UpdateNotice = loaded.module.UpdateNotice;
});

afterAll(async () => {
  await loaded.close();
});

afterEach(async () => {
  await view?.unmount();
  view = null;
});

async function render(state: UpdateState, hidden = false) {
  const bridge = createUpdateBridge(state);
  const onOpenSettings = vi.fn();
  view = await mount(
    React.createElement(UpdateNotice, { onOpenSettings, hidden }),
    bridge.api,
  );
  return { bridge, onOpenSettings, view };
}

describe('UpdateNotice', () => {
  it('stays hidden when there is nothing to act on', async () => {
    const { bridge, view } = await render(updateState());
    const quiet: Partial<UpdateState>[] = [
      { phase: 'idle' },
      { phase: 'checking' },
      { phase: 'up-to-date' },
      { phase: 'available', mode: 'unsupported', version: '0.2.3' },
      { phase: 'error', error: "Couldn't check for updates." },
    ];
    for (const patch of quiet) {
      await act(async () => bridge.push(updateState(patch)));
      expect(view.query('update-notice')).toBeNull();
    }
  });

  it('stays hidden when asked to', async () => {
    const { view } = await render(updateState({ phase: 'available', version: '0.2.3' }), true);
    expect(view.query('update-notice')).toBeNull();
  });

  it('downloads an available update in place', async () => {
    const { bridge, view } = await render(updateState({ phase: 'available', version: '0.2.3' }));
    expect(view.query('update-notice')?.getAttribute('data-phase')).toBe('available');
    expect(view.text('update-notice-action')).toBe('Update to v0.2.3');
    await view.click('update-notice-action');
    expect(bridge.api.downloadUpdate).toHaveBeenCalledTimes(1);
    expect(bridge.api.openReleasesPage).not.toHaveBeenCalled();
  });

  it('opens the releases page in download-page mode', async () => {
    const { bridge, view } = await render(
      updateState({ mode: 'download-page', phase: 'available', version: '0.2.3' }),
    );
    expect(view.text('update-notice-action')).toBe('Update to v0.2.3');
    await view.click('update-notice-action');
    expect(bridge.api.openReleasesPage).toHaveBeenCalledExactlyOnceWith(undefined);
    expect(bridge.api.downloadUpdate).not.toHaveBeenCalled();
  });

  it('opens the offered release file in download-page mode', async () => {
    const downloadUrl = 'https://github.com/andszwabe/teka/releases/download/v0.2.3/TEKA.dmg';
    const { bridge, view } = await render(
      updateState({ mode: 'download-page', phase: 'available', version: '0.2.3', downloadUrl }),
    );
    await view.click('update-notice-action');
    expect(bridge.api.openReleasesPage).toHaveBeenCalledExactlyOnceWith(downloadUrl);
  });

  it('shows download progress as text, announcing no percentages', async () => {
    const { bridge, view } = await render(
      updateState({ phase: 'downloading', version: '0.2.3', percent: 41.6 }),
    );
    expect(view.text('update-notice-text')).toBe('Downloading v0.2.3… 42%');
    expect(view.query('update-notice-action')).toBeNull();
    expect(view.text('update-notice-status')).toBe('Downloading v0.2.3…');

    await act(async () =>
      bridge.push(updateState({ phase: 'downloading', version: '0.2.3', percent: 90 })),
    );
    expect(view.text('update-notice-text')).toBe('Downloading v0.2.3… 90%');
    expect(view.text('update-notice-status')).toBe('Downloading v0.2.3…');
  });

  it.each([
    [true, 'Update will install on restart'],
    [false, 'Restart to update'],
    [undefined, 'Restart to update'],
  ])('opens Settings when ready (installsOnQuit %s), without installing', async (quit, label) => {
    const { bridge, onOpenSettings, view } = await render(
      updateState({ phase: 'ready', version: '0.2.3', installsOnQuit: quit }),
    );
    expect(view.text('update-notice-action')).toBe(label);
    await view.click('update-notice-action');
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
    expect(bridge.api.installUpdate).not.toHaveBeenCalled();
  });

  it('shows installing as plain text', async () => {
    const { view } = await render(updateState({ phase: 'installing', version: '0.2.3' }));
    expect(view.text('update-notice-text')).toBe('Installing update…');
    expect(view.query('update-notice-action')).toBeNull();
  });

  it('links a failed update to Settings', async () => {
    const { bridge, onOpenSettings, view } = await render(
      updateState({ phase: 'error', version: '0.2.3', error: 'Checksum mismatch' }),
    );
    expect(view.text('update-notice-action')).toBe('Update failed');
    await view.click('update-notice-action');
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
    expect(bridge.api.openReleasesPage).not.toHaveBeenCalled();
  });

  it('replaces the full-width banner and lives in the top bar between search and actions', () => {
    const appSource = fs.readFileSync(path.resolve(__dirname, '../../src/renderer/App.tsx'), 'utf8');
    const topBarSource = fs.readFileSync(
      path.resolve(__dirname, '../../src/renderer/components/TopBar.tsx'),
      'utf8',
    );
    expect(appSource).not.toContain('UpdateBanner');
    expect(appSource).not.toMatch(/<LeftSidebar[\s\S]*?updateNotice=/);
    expect(appSource).toMatch(/<TopBar[\s\S]*?updateNotice=\{/);
    const search = topBarSource.indexOf('data-testid="topbar-search-input"');
    const notice = topBarSource.indexOf('{updateNotice}');
    const actions = topBarSource.indexOf('data-testid="topbar-import-btn"');
    expect(search).toBeGreaterThan(-1);
    expect(notice).toBeGreaterThan(search);
    expect(actions).toBeGreaterThan(notice);
  });
});
