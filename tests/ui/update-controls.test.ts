import React, { act } from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { UpdateState } from '../../src/shared/updates';
import { loadComponentModule } from '../helpers/load-component';
import { createUpdateBridge, mount, updateState } from '../helpers/update-harness';

interface Module {
  UpdateControls: React.FC<{
    checkOnStartup: boolean;
    onCheckOnStartupChange: (enabled: boolean) => void;
    importActive?: boolean;
  }>;
}

let loaded: Awaited<ReturnType<typeof loadComponentModule<Module>>>;
let UpdateControls: Module['UpdateControls'];
let view: Awaited<ReturnType<typeof mount>> | null = null;

beforeAll(async () => {
  loaded = await loadComponentModule<Module>('/src/renderer/components/UpdateControls.tsx');
  UpdateControls = loaded.module.UpdateControls;
});

afterAll(async () => {
  await loaded.close();
});

afterEach(async () => {
  await view?.unmount();
  view = null;
});

async function render(state: UpdateState, importActive = false) {
  const bridge = createUpdateBridge(state);
  const onChange = vi.fn();
  view = await mount(
    React.createElement(UpdateControls, {
      checkOnStartup: true,
      onCheckOnStartupChange: onChange,
      importActive,
    }),
    bridge.api,
  );
  return { bridge, onChange, view };
}

describe('UpdateControls', () => {
  it('shows the current version and the phase', async () => {
    const { bridge, view } = await render(updateState());
    expect(view.text('update-version')).toBe('Current version: 0.1.99');
    const cases: [Partial<UpdateState>, string][] = [
      [{ phase: 'idle' }, 'Not checked yet.'],
      [{ phase: 'checking' }, 'Checking for updates…'],
      [{ phase: 'up-to-date' }, 'TEKA is up to date.'],
      [{ phase: 'available', version: '0.2.0' }, 'Version 0.2.0 is available.'],
      [{ phase: 'downloading', percent: 41.6 }, 'Downloading update… 42%'],
      [{ phase: 'ready', version: '0.2.0' }, 'Version 0.2.0 is ready to install.'],
      [{ phase: 'installing' }, 'Installing update…'],
      [{ phase: 'error', error: "Couldn't check for updates." }, 'Update failed.'],
    ];
    for (const [patch, status] of cases) {
      await act(async () => bridge.push(updateState(patch)));
      expect(view.text('update-status')).toBe(status);
      expect(view.query('update-status')?.getAttribute('data-phase')).toBe(patch.phase);
    }
    expect(view.text('update-error')).toBe("Couldn't check for updates.");
  });

  it('disables the check while an operation runs', async () => {
    const { bridge, view } = await render(updateState());
    await view.click('update-check');
    expect(bridge.api.checkForUpdates).toHaveBeenCalledTimes(1);
    for (const phase of ['checking', 'downloading', 'installing'] as const) {
      await act(async () => bridge.push(updateState({ phase })));
      expect(view.query('update-check')?.hasAttribute('disabled')).toBe(true);
    }
  });

  it('offers no buttons when unsupported', async () => {
    const { view } = await render(updateState({ mode: 'unsupported' }));
    expect(view.text('update-status')).toBe('Updates are not available in this build.');
    expect(view.container.querySelectorAll('button')).toHaveLength(0);
  });

  it('opens the releases page in download-page mode', async () => {
    const { bridge, view } = await render(
      updateState({ mode: 'download-page', phase: 'available', version: '0.2.0' }),
    );
    expect(view.query('update-download')).toBeNull();
    expect(view.query('update-check')).not.toBeNull();
    await view.click('update-check');
    expect(bridge.api.checkForUpdates).toHaveBeenCalledTimes(1);
    await view.click('update-open-releases');
    expect(bridge.api.openReleasesPage).toHaveBeenCalledTimes(1);
  });

  it('downloads an available update', async () => {
    const { bridge, view } = await render(updateState({ phase: 'available', version: '0.2.0' }));
    await view.click('update-download');
    expect(bridge.api.downloadUpdate).toHaveBeenCalledTimes(1);
  });

  it('installs only after confirmation', async () => {
    const { bridge, view } = await render(updateState({ phase: 'ready', version: '0.2.0' }));
    expect(view.query('update-restart-confirm')).toBeNull();
    await view.click('update-restart');
    expect(bridge.api.installUpdate).not.toHaveBeenCalled();
    await view.click('update-restart-confirm');
    expect(bridge.api.installUpdate).toHaveBeenCalledTimes(1);
  });

  it('shows why an install was refused', async () => {
    const { bridge, view } = await render(updateState({ phase: 'ready' }));
    bridge.api.installUpdate.mockResolvedValue({ ok: false, reason: 'busy' });
    await view.click('update-restart');
    await view.click('update-restart-confirm');
    expect(view.text('update-error')).toContain('TEKA is busy');
    expect(view.query('update-restart-confirm')).toBeNull();
  });

  it('forgets the confirmation when the update is no longer ready', async () => {
    const { bridge, view } = await render(updateState({ phase: 'ready' }));
    await view.click('update-restart');
    await act(async () => bridge.push(updateState({ phase: 'error' })));
    await act(async () => bridge.push(updateState({ phase: 'ready' })));
    expect(view.query('update-restart-confirm')).toBeNull();
  });

  it('holds the restart back during an import', async () => {
    const { view } = await render(updateState({ phase: 'ready' }), true);
    expect(view.query('update-restart')?.hasAttribute('disabled')).toBe(true);
    expect(view.container.textContent).toContain('Finish or close Import before restarting.');
  });

  it('reports the startup checkbox to the settings form', async () => {
    const { onChange, view } = await render(updateState());
    const box = view.query('update-check-on-startup')!;
    expect(box.checked).toBe(true);
    box.checked = false;
    await view.click(box);
    expect(onChange).toHaveBeenCalledWith(false);
  });

  it('unsubscribes on unmount', async () => {
    const { bridge, view: mounted } = await render(updateState());
    expect(bridge.listeners.size).toBe(1);
    await mounted.unmount();
    view = null;
    expect(bridge.listeners.size).toBe(0);
  });

  it('renders the checkbox when the update API is absent', async () => {
    view = await mount(
      React.createElement(UpdateControls, {
        checkOnStartup: true,
        onCheckOnStartupChange: () => {},
      }),
    );
    expect(view.query('update-check-on-startup')).not.toBeNull();
    expect(view.query('update-version')).toBeNull();
  });

  it('uses quit-to-install copy on macOS ready state', async () => {
    const { bridge, view } = await render(
      updateState({ phase: 'ready', version: '0.2.0', installsOnQuit: true }),
    );
    expect(view.text('update-status')).toBe('Version 0.2.0 will be installed when you quit TEKA.');
    await act(async () =>
      bridge.push(updateState({ phase: 'ready', version: undefined, installsOnQuit: true })),
    );
    expect(view.text('update-status')).toBe('A new version will be installed when you quit TEKA.');
  });

  it('shows the quit hint before download only when installsOnQuit is set', async () => {
    const hint = 'After downloading, the update installs when you restart or quit TEKA.';
    const { bridge, view } = await render(updateState({ phase: 'available', version: '0.2.0' }));
    expect(view.container.textContent).not.toContain(hint);
    await act(async () =>
      bridge.push(updateState({ phase: 'available', version: '0.2.0', installsOnQuit: true })),
    );
    expect(view.container.textContent).toContain(hint);
    await act(async () =>
      bridge.push(updateState({ phase: 'downloading', percent: 50, installsOnQuit: true })),
    );
    expect(view.container.textContent).not.toContain(hint);
  });

  it('offers Open Releases page on error only when installsOnQuit is set', async () => {
    const { bridge, view } = await render(
      updateState({ phase: 'error', error: 'Signature check failed.' }),
    );
    expect(view.text('update-error')).toBe('Signature check failed.');
    expect(view.query('update-open-releases')).toBeNull();

    await act(async () =>
      bridge.push(
        updateState({ phase: 'error', error: 'Signature check failed.', installsOnQuit: true }),
      ),
    );
    expect(view.text('update-error')).toBe('Signature check failed.');
    expect(view.text('update-open-releases')).toBe('Open Releases page');
    await view.click('update-open-releases');
    expect(bridge.api.openReleasesPage).toHaveBeenCalledTimes(1);
  });
});
