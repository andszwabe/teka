import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '..', '..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('update release configuration', () => {
  it('publishes Linux updates from GitHub with a fixed AppImage name', () => {
    const config = read('electron-builder.yml');
    expect(config).toMatch(
      /publish:\s*\n\s*provider: github\s*\n\s*owner: andszwabe\s*\n\s*repo: teka/,
    );
    expect(config).toMatch(/appImage:\s*\n\s*artifactName: TEKA-x86_64\.AppImage/);
    const scripts = JSON.parse(read('package.json')).scripts;
    expect(scripts['pack:linux']).toContain('--publish never');
    expect(scripts['pack:mac']).toContain('--publish never');
  });

  it('keeps the macOS dmg name fixed', () => {
    expect(read('electron-builder.yml')).toMatch(
      /^dmg:\r?\n(?:[ \t]+.*\r?\n)*?[ \t]+artifactName: TEKA-arm64\.dmg\r?$/m,
    );
    const mac = read('.github/workflows/release-macos.yml');
    expect(mac).toContain('release/TEKA-arm64.dmg');
    expect(mac).not.toMatch(/TEKA-\$\{VERSION\}-arm64\.dmg/);
    const linux = read('.github/workflows/release-linux.yml');
    expect(linux).toContain('TEKA-arm64.dmg');
    expect(linux).not.toContain('${VERSION}-arm64.dmg');
  });

  it('builds the macOS dmg for arm64 only', () => {
    // The mac block runs from `mac:` to the next top-level key.
    const mac = read('electron-builder.yml').match(/^mac:\r?\n(?:(?:[ \t].*)?\r?\n)+/m)?.[0] ?? '';
    expect(mac).toMatch(/- target: dmg\s+arch:\s+- arm64/);
    expect(mac).not.toMatch(/\b(?:x64|universal)\b/);
  });

  it('leads the README with the screenshot, then latest-release downloads', () => {
    const readme = read('README.md');
    const latest = 'https://github.com/andszwabe/teka/releases/latest/download/';
    expect(readme).toContain(`(${latest}TEKA-arm64.dmg)`);
    expect(readme).toContain(`(${latest}TEKA-x86_64.AppImage)`);
    expect(readme).toMatch(/^<img src="docs\/assets\/teka-screenshot\.png"/);
    const releases = readme.search(/^# Releases\r?$/m);
    const about = readme.search(/^# What is TEKA\r?$/m);
    expect(releases).toBeGreaterThan(0);
    expect(about).toBeGreaterThan(releases);
  });

  it('runs the real self-update e2e before uploading a draft release', () => {
    const linux = read('.github/workflows/release-linux.yml');
    const mac = read('.github/workflows/release-macos.yml');
    expect(linux).toContain('scripts/verify-update.mjs');
    expect(linux).toContain('gh release create "$TAG" --draft');
    expect(linux).toContain('GH_REPO: ${{ github.repository }}');
    expect(linux.indexOf('gh release upload "$TAG" "$APPIMAGE" --clobber')).toBeLessThan(
      linux.indexOf('gh release upload "$TAG" "$LATEST_YML" --clobber'),
    );
    expect(linux).toContain('retention-days: 3');
    expect(mac).toContain('GH_REPO: ${{ github.repository }}');
    expect(mac).toContain('--draft');
  });

  it('keeps the e2e script pinned to the UI test ids and safety checks', () => {
    const script = read('scripts/verify-update.mjs');
    for (const id of [
      'update-version',
      'update-status',
      'update-error',
      'update-check',
      'update-download',
      'update-restart',
      'update-restart-confirm',
    ]) {
      expect(script).toContain(id);
    }
    expect(script).toContain('sha512');
    expect(script).toContain('snapshotDirectory');
  });
});
