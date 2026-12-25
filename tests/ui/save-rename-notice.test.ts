import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const DETAILS_PANEL = path.join(REPO_ROOT, 'src/renderer/components/DetailsPanel.tsx');
const APP = path.join(REPO_ROOT, 'src/renderer/App.tsx');

const detailsSource = readFileSync(DETAILS_PANEL, 'utf8');
const appSource = readFileSync(APP, 'utf8');

function sliceFrom(source: string, startMarker: string, endMarker: string): string {
  const start = source.indexOf(startMarker);
  expect(start, `missing start marker: ${startMarker}`).toBeGreaterThan(-1);
  const end = source.indexOf(endMarker, start + startMarker.length);
  expect(end, `missing end marker after ${startMarker}`).toBeGreaterThan(-1);
  return source.slice(start, end);
}

describe('save rename notice (S3c-3)', () => {
  const commitSingleSave = sliceFrom(
    detailsSource,
    'const commitSingleSave = async (',
    'const confirmRenameSave = async () => {',
  );
  const confirmRenameSave = sliceFrom(
    detailsSource,
    'const confirmRenameSave = async () => {',
    'const cancelRenameSave = () => {',
  );
  const sheet = sliceFrom(
    detailsSource,
    '{renameConfirmation && (',
    '{externalConflictFiles && (',
  );

  it("previews the rename on the first save attempt and applies it only from the confirmation handler", () => {
    expect(commitSingleSave).toContain("renames: 'preview' | 'apply' = 'preview'");
    expect(commitSingleSave).toContain(
      'buildSingleSaveCommandInput(selectedStack.shotKey, draft, propagate, renames)',
    );

    expect(confirmRenameSave).toContain("commitSingleSave(draft, propagate, 'apply')");
    expect(confirmRenameSave).not.toContain("'preview'");
  });

  it('renders the plain-language sheet with InDesign, Photoshop, the folder name and both counts', () => {
    expect(sheet).toContain("Rename this artwork's files?");
    expect(sheet).toContain('Saving this will rename');
    expect(sheet).toContain('renameConfirmation.preview.folderName');
    expect(sheet).toContain('renameConfirmation.preview.folderCount');
    expect(sheet).toContain('renameConfirmation.preview.fileCount');
    expect(sheet).toContain('InDesign');
    expect(sheet).toContain('Photoshop');
    expect(sheet).toContain('will need to be re-linked afterwards');
    expect(sheet).toContain('data-testid="save-rename-confirm"');
    expect(sheet).toContain('data-testid="save-rename-cancel"');
    expect(sheet).toContain('Rename and save');
    expect(sheet).toContain('Cancel');
  });

  it('surfaces RENAME_CONFLICT through message and nextSteps, never through the sheet', () => {
    const conflictBranch = sliceFrom(
      detailsSource,
      "else if (res.code === 'RENAME_CONFLICT') {",
      '} else {',
    );

    expect(conflictBranch).toContain('res.message');
    expect(conflictBranch).toContain('res.nextSteps');
    expect(conflictBranch).toContain('setStatusNote');
    expect(conflictBranch).not.toContain('setRenameConfirmation');
  });

  it('removes the obsolete "use Rename" hint and its titleChangeRequiresRename call', () => {
    expect(detailsSource).not.toContain('titleChangeRequiresRename');
    expect(detailsSource).not.toContain('folder label no longer matches the title');
    expect(detailsSource).not.toContain('use Rename');
  });

  it('forwards the save command input without rebuilding it', () => {
    expect(appSource).toContain('window.teka.saveMetadataCommand(input)');
  });
});
