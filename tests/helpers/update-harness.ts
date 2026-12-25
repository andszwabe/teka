/** Mounts an update component against a fake `window.teka` in the fake DOM. */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { vi } from 'vitest';
import type { UpdateInstallResult, UpdateState } from '../../src/shared/updates';
import { installDomHarness, type FakeElement } from './fake-dom';

export function updateState(patch: Partial<UpdateState> = {}): UpdateState {
  return { currentVersion: '0.1.99', mode: 'in-place', phase: 'idle', ...patch };
}

export function createUpdateBridge(initial: UpdateState) {
  let current = initial;
  const listeners = new Set<(state: UpdateState) => void>();
  return {
    listeners,
    push(next: UpdateState): void {
      current = next;
      for (const listener of listeners) listener(next);
    },
    api: {
      getUpdateState: vi.fn(async () => current),
      onUpdateState: vi.fn((listener: (state: UpdateState) => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      }),
      checkForUpdates: vi.fn(async () => current),
      downloadUpdate: vi.fn(async () => current),
      installUpdate: vi.fn(async (): Promise<UpdateInstallResult> => ({ ok: true })),
      openReleasesPage: vi.fn(async () => undefined),
    },
  };
}

export async function mount(element: React.ReactElement, bridge?: Record<string, unknown>) {
  const dom = installDomHarness(bridge);
  const root: Root = createRoot(dom.container as unknown as Element);
  await act(async () => {
    root.render(element);
  });

  const query = (testId: string): FakeElement | null =>
    dom.container.querySelector(`[data-testid="${testId}"]`);

  return {
    container: dom.container,
    query,
    text: (testId: string): string | undefined => query(testId)?.textContent,
    async click(target: string | FakeElement): Promise<void> {
      const element = typeof target === 'string' ? query(target) : target;
      if (!element) throw new Error(`Nothing to click: ${String(target)}`);
      await act(async () => {
        element.click();
      });
    },
    async unmount(): Promise<void> {
      await act(async () => {
        root.unmount();
      });
      dom.cleanup();
    },
  };
}
