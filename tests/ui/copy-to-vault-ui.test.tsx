import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CopyToVaultPlan, CopyToVaultResult, CopyVaultOption } from '../../src/shared/transfer';
import type { ImageStack } from '../../src/shared/types';
import { createFakeDom } from '../fixtures/fake-dom';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function makeStack(shotKey: string, title: string): ImageStack {
  return {
    shotKey,
    baseName: 'blue-horizon_40x30cm_web_crop',
    displayTitle: title,
    logicalParentDirNfc: '/vault/2025/blue-horizon_40x30cm',
    relativeFolderNfc: '2025/blue-horizon_40x30cm',
    year: '2025',
    assetRole: 'work_stack',
    files: [],
    previewFile: null,
    hasJpeg: true,
    hasMaster: true,
    hasRaw: false,
    hasCloudOnlyFiles: false,
    totalSizeBytes: 1024,
    latestMtimeMs: 1_700_000_000_000,
    ambiguous: false,
    ambiguousReason: null,
    parsed: {
      title,
      year: '2025',
      dimensionsRaw: '40 × 30 cm',
      shotVariant: 'crop',
      imageVariant: null,
      venue: null,
    },
    metadata: null,
  };
}

describe('F-016 UI: SelectionDock trigger & CopyToVaultModal review flow', () => {
  let server: ViteDevServer;
  let dom: ReturnType<typeof createFakeDom>;
  let root: Root | null = null;
  let SelectionDock: React.FC<Record<string, unknown>>;
  let CopyToVaultModal: React.FC<Record<string, unknown>>;

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    SelectionDock = (
      (await server.ssrLoadModule('/src/renderer/components/SelectionDock.tsx')) as {
        SelectionDock: React.FC<Record<string, unknown>>;
      }
    ).SelectionDock;
    CopyToVaultModal = (
      (await server.ssrLoadModule('/src/renderer/components/CopyToVaultModal.tsx')) as {
        CopyToVaultModal: React.FC<Record<string, unknown>>;
      }
    ).CopyToVaultModal;
  });

  beforeEach(() => {
    dom = createFakeDom();
    root = null;
  });

  afterEach(async () => {
    await act(async () => {
      root?.unmount();
    });
    root = null;
    dom.cleanup();
  });

  afterAll(async () => {
    await server?.close();
  });

  const find = (testId: string) => dom.container.querySelector(`[data-testid="${testId}"]`);
  const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 15))));

  it('renders Copy to vault… button in SelectionDock and triggers callback', async () => {
    const onCopy = vi.fn();

    await act(async () => {
      root = createRoot(dom.container as unknown as Element);
      root.render(
        React.createElement(SelectionDock, {
          stacks: [makeStack('2025/blue::blue_crop', 'Blue Horizon')],
          open: false,
          onToggleOpen: vi.fn(),
          onRemove: vi.fn(),
          onClear: vi.fn(),
          onOpenStack: vi.fn(),
          onCopyToVault: onCopy,
        }),
      );
    });

    const btn = find('selection-dock-copy-to-vault');
    expect(btn).not.toBeNull();
    expect(btn!.textContent).toBe('Copy to vault…');
    await act(async () => {
      btn!.click();
    });
    expect(onCopy).toHaveBeenCalledTimes(1);
  });

  it('lists vaults, shows New / Already there / Needs a decision review, confirms copy, and renders done summary', async () => {
    const vaults: CopyVaultOption[] = [
      {
        id: '22222222-2222-4222-8222-222222222222',
        path: '/vaults/curator',
        label: 'Soren Lind',
        artistName: null,
        role: 'curator',
      },
    ];
    const plan: CopyToVaultPlan = {
      planId: 'plan-1',
      createdAt: '2026-01-01T00:00:00.000Z',
      sourceVault: {
        id: '11111111-1111-4111-8111-111111111111',
        root: '/vaults/alex',
        label: 'Alex Novak',
        role: 'artist',
      },
      destVault: {
        id: '22222222-2222-4222-8222-222222222222',
        root: '/vaults/curator',
        label: 'Soren Lind',
        role: 'curator',
      },
      shots: [
        {
          shotKey: 's1',
          displayTitle: 'Blue Horizon',
          assetRole: 'work_stack',
          creators: ['Alex Novak'],
          artworkInvNos: ['TK-25-A1B2C3D4E5'],
          status: 'new',
          message: 'Ready to copy (2 files).',
          folderSuffixed: false,
          destFolderRelative: '2025/blue-horizon_40x30cm',
          files: [],
        },
        {
          shotKey: 's2',
          displayTitle: 'Red Interval',
          assetRole: 'work_stack',
          creators: ['Alex Novak'],
          artworkInvNos: ['TK-25-B1B2C3D4E5'],
          status: 'already_there',
          message: 'Already in the destination vault with identical files.',
          folderSuffixed: false,
          destFolderRelative: null,
          files: [],
        },
        {
          shotKey: 's3',
          displayTitle: 'Vessel',
          assetRole: 'work_stack',
          creators: ['Alex Novak'],
          artworkInvNos: ['001'],
          status: 'needs_decision',
          decisionReason: 'ambiguous_work_number',
          conflictingWorkNumber: '001',
          message: 'Destination already has a work numbered “001”. Skipped so two works are not merged by mistake.',
          folderSuffixed: false,
          destFolderRelative: null,
          files: [],
        },
      ],
      counts: {
        totalShots: 3,
        newShots: 1,
        alreadyThereShots: 1,
        needsDecisionShots: 1,
        filesToCopy: 2,
        bytesToCopy: 4096,
      },
      hasCameraOriginalsInSource: true,
      cameraOriginalsCount: 3,
      cameraOriginalsNote: 'Camera originals in imports/ stay in the source vault and are not copied.',
      presentationEntries: [],
    };
    const done: CopyToVaultResult = {
      transferId: 'tr-1',
      txId: 'tx-1',
      copiedShots: 1,
      copiedFiles: 2,
      skippedAlreadyThereShots: 1,
      skippedNeedsDecisionShots: 1,
      originFilePath: '/vaults/curator/.teka/origins/11111111-1111-4111-8111-111111111111.json',
      destVaultId: '22222222-2222-4222-8222-222222222222',
      destVaultLabel: 'Soren Lind',
      choices: { sameWork: 0, keptSeparate: 0, skipped: 1, renumbered: [] },
    };

    const teka = {
      listCopyTargetVaults: vi.fn(async () => vaults),
      planCopyToVault: vi.fn(async () => plan),
      executeCopyToVault: vi.fn(async () => done),
      pickArchiveFolder: vi.fn(async () => null),
    };
    (dom.win as unknown as { teka: object }).teka = teka;

    await act(async () => {
      root = createRoot(dom.container as unknown as Element);
      root.render(
        React.createElement(CopyToVaultModal, {
          selection: { shotKeys: ['s1', 's2', 's3'] },
          selectionLabel: '3 selected shots',
          onClose: vi.fn(),
        }),
      );
    });
    await settle();

    const targetBtn = find('copy-target-vault-22222222-2222-4222-8222-222222222222');
    expect(targetBtn).not.toBeNull();
    expect(targetBtn!.textContent).toContain('Soren Lind');
    expect(targetBtn!.textContent).toContain('Curator');

    await act(async () => {
      targetBtn!.click();
    });
    await settle();

    expect(find('copy-review-new')?.textContent).toContain('Blue Horizon');
    expect(find('copy-review-already-there')?.textContent).toContain('Red Interval');
    expect(find('copy-review-needs-decision')?.textContent).toContain('Vessel');
    expect(dom.container.textContent).toContain('Camera originals in imports/');
    expect(dom.container.textContent).toContain('stay out of your Portfolio, Website, and Me');

    const confirmBtn = find('copy-to-vault-confirm')!;
    expect(confirmBtn.textContent).toBe('Copy 1 shot');

    await act(async () => {
      confirmBtn.click();
    });
    await settle();

    const doneEl = find('copy-to-vault-done');
    expect(doneEl).not.toBeNull();
    expect(doneEl!.textContent).toContain('Copied 1 shot (2 files) to Soren Lind');
    expect(teka.executeCopyToVault).toHaveBeenCalledWith(plan);
  });

  it('offers Same work / Keep separate / Skip on a clash and previews again with the choice', async () => {
    const clashShot = {
      shotKey: 's3',
      displayTitle: 'Vessel',
      assetRole: 'work_stack' as const,
      creators: [],
      artworkInvNos: ['001'],
      status: 'needs_decision' as const,
      clash: 'ambiguous_work_number' as const,
      allowedChoices: ['same_work' as const, 'keep_separate' as const, 'skip' as const],
      message: 'Skipped.',
      folderSuffixed: false,
      destFolderRelative: null,
      files: [],
    };
    const vault = { id: 'dest', path: '/vaults/dest', label: 'Example Gallery' };
    const plan = {
      destVault: { ...vault, root: vault.path, role: null },
      shots: [clashShot],
      counts: { newShots: 0, filesToCopy: 0, bytesToCopy: 0 },
      cameraOriginalsNote: '',
    };
    const teka = {
      listCopyTargetVaults: vi.fn(async () => [{ ...vault, artistName: null, role: null }]),
      planCopyToVault: vi.fn(async () => plan),
    };
    (dom.win as unknown as { teka: object }).teka = teka;

    await act(async () => {
      root = createRoot(dom.container as unknown as Element);
      root.render(
        React.createElement(CopyToVaultModal, {
          selection: { all: true },
          selectionLabel: 'Every shot in this vault',
          onClose: vi.fn(),
        }),
      );
    });
    await settle();
    await act(async () => {
      find('copy-target-vault-dest')!.click();
    });
    await settle();

    expect(find('copy-choice-same_work')?.textContent).toBe('Same work');
    expect(find('copy-choice-keep_separate')?.textContent).toBe('Keep separate');
    expect(find('copy-choice-skip')?.textContent).toBe('Skip');

    await act(async () => {
      find('copy-choice-keep_separate')!.click();
    });
    await settle();
    expect(teka.planCopyToVault).toHaveBeenLastCalledWith({ all: true }, '/vaults/dest', {
      s3: 'keep_separate',
    });
  });
});
