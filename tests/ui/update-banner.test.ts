import React, { act } from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { UpdateState } from '../../src/shared/updates';
import { loadComponentModule } from '../helpers/load-component';
import { createUpdateBridge, mount, updateState } from '../helpers/update-harness';

interface Module {
  UpdateBanner: React.FC<{ onOpenSettings: () => void }>;
}

let loaded: Awaited<ReturnType<typeof loadComponentModule<Module>>>;
let UpdateBanner: Module['UpdateBanner'];
let view: Awaited<ReturnType<typeof mount>> | null = null;

beforeAll(async () => {
  loaded = await loadComponentModule<Module>('/src/renderer/components/UpdateBanner.tsx');
  UpdateBanner = loaded.module.UpdateBanner;
});

afterAll(async () => {
  await loaded.close();
});

afterEach(async () => {
  await view?.unmount();
  view = null;
});

async function render(state: UpdateState) {
  const bridge = createUpdateBridge(state);
  const onOpenSettings = vi.fn();
  view = await mount(React.createElement(UpdateBanner, { onOpenSettings }), bridge.api);
  return { bridge, onOpenSettings, view };
}

describe('UpdateBanner', () => {
  it('stays hidden when there is nothing to act on', async () => {
    const { bridge, view } = await render(updateState());
    const quiet: Partial<UpdateState>[] = [
      { phase: 'idle' },
      { phase: 'checking' },
      { phase: 'up-to-date' },
      { phase: 'installing' },
      { phase: 'error', error: 'x' },
      { phase: 'available', mode: 'unsupported' },
    ];
    for (const patch of quiet) {
      await act(async () => bridge.push(updateState(patch)));
      expect(view.query('update-banner')).toBeNull();
    }
  });

  it('downloads an available update', async () => {
    const { bridge, view } = await render(updateState({ phase: 'available', version: '0.2.0' }));
    expect(view.text('update-banner')).toContain('TEKA 0.2.0 is available.');
    await view.click('update-banner-action');
    expect(bridge.api.downloadUpdate).toHaveBeenCalledTimes(1);
  });

  it('opens Settings to restart, without installing', async () => {
    const { bridge, onOpenSettings, view } = await render(updateState({ phase: 'ready' }));
    await view.click('update-banner-action');
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
    expect(bridge.api.installUpdate).not.toHaveBeenCalled();
  });

  it('opens the releases page in download-page mode', async () => {
    const { bridge, view } = await render(
      updateState({ mode: 'download-page', phase: 'available', version: '0.2.0' }),
    );
    await view.click('update-banner-action');
    expect(bridge.api.openReleasesPage).toHaveBeenCalledTimes(1);
  });

  it('stays hidden after Later, even as the phase moves on', async () => {
    const { bridge, view } = await render(updateState({ phase: 'available' }));
    await view.click('update-banner-later');
    await act(async () => bridge.push(updateState({ phase: 'ready' })));
    expect(view.query('update-banner')).toBeNull();
  });

  it('keeps a failed banner download visible with a Settings link', async () => {
    const { bridge, onOpenSettings, view } = await render(updateState({ phase: 'available', version: '0.2.0' }));
    await view.click('update-banner-action');
    await act(async () => bridge.push(updateState({ phase: 'error', version: '0.2.0', error: 'Checksum mismatch' })));
    expect(view.query('update-banner')).not.toBeNull();
    expect(view.text('update-banner')).toContain('The update download failed.');
    await view.click('update-banner-action');
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
    await view.click('update-banner-later');
    expect(view.query('update-banner')).toBeNull();
  });

  it('uses quit-to-install copy on macOS ready state and preserves Restart to update', async () => {
    const { bridge, onOpenSettings, view } = await render(
      updateState({ phase: 'ready', version: '0.2.0', installsOnQuit: true }),
    );
    expect(view.text('update-banner')).toContain(
      'TEKA 0.2.0 will be installed when you quit TEKA.',
    );
    expect(view.text('update-banner-action')).toBe('Restart to update');
    await view.click('update-banner-action');
    expect(onOpenSettings).toHaveBeenCalledTimes(1);

    await act(async () =>
      bridge.push(updateState({ phase: 'ready', version: undefined, installsOnQuit: true })),
    );
    expect(view.text('update-banner')).toContain(
      'A TEKA update will be installed when you quit TEKA.',
    );

    await act(async () => bridge.push(updateState({ phase: 'ready', version: '0.2.0' })));
    expect(view.text('update-banner')).toContain('TEKA 0.2.0 is ready to install.');
  });

  it('shows Open Releases page directly on macOS error without Settings detour', async () => {
    const { bridge, onOpenSettings, view } = await render(
      updateState({ phase: 'error', error: 'Signature check failed.', installsOnQuit: true }),
    );
    expect(view.query('update-banner')).not.toBeNull();
    expect(view.text('update-banner')).toContain('The update failed.');
    expect(view.text('update-banner-action')).toBe('Open Releases page');
    await view.click('update-banner-action');
    expect(bridge.api.openReleasesPage).toHaveBeenCalledTimes(1);
    expect(onOpenSettings).not.toHaveBeenCalled();
  });
});
