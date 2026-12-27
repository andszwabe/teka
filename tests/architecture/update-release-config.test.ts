import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '..', '..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('update release configuration', () => {
  it('publishes Linux updates from GitHub with a versioned AppImage name', () => {
    const config = read('electron-builder.yml');
    expect(config).toMatch(
      /publish:\s*\n\s*provider: github\s*\n\s*owner: andszwabe\s*\n\s*repo: teka/,
    );
    expect(config).toMatch(/appImage:\s*\n\s*artifactName: TEKA-\$\{version\}-x86_64\.AppImage/);
    const scripts = JSON.parse(read('package.json')).scripts;
    expect(scripts['pack:linux']).toContain('--publish never');
    expect(scripts['pack:mac']).toContain('--publish never');
  });

  it('names macOS dmg, zip, and Linux AppImage assets with the release version', () => {
    expect(read('electron-builder.yml')).toMatch(
      /^dmg:\r?\n(?:[ \t]+.*\r?\n)*?[ \t]+artifactName: TEKA-\$\{version\}-arm64\.dmg\r?$/m,
    );
    const mac = read('.github/workflows/release-macos.yml');
    expect(mac).toContain('DMG_PATH="release/TEKA-${VERSION}-arm64.dmg"');
    expect(mac).toContain('ZIP_PATH="release/TEKA-${VERSION}-arm64.zip"');
    expect(mac).toContain('DMG_NAME="TEKA-${VERSION}-arm64.dmg"');
    const linux = read('.github/workflows/release-linux.yml');
    expect(linux).toContain('APPIMAGE="release/TEKA-${VERSION}-x86_64.AppImage"');
    expect(linux).toContain('DMG_NAME="TEKA-${VERSION}-arm64.dmg"');
    for (const old of ['TEKA-x86_64.AppImage', 'TEKA-arm64.dmg', 'TEKA-arm64.zip']) {
      expect(mac).not.toContain(old);
      expect(linux).not.toContain(old);
    }
  });

  it('builds unsigned macOS dmg and zip for arm64 only, with versioned names', () => {
    // The mac block runs from `mac:` to the next top-level key.
    const mac = read('electron-builder.yml').match(/^mac:\r?\n(?:(?:[ \t].*)?\r?\n)+/m)?.[0] ?? '';
    expect(mac).toMatch(/- target: dmg\s+arch:\s+- arm64/);
    expect(mac).toMatch(/- target: zip\s+arch:\s+- arm64/);
    expect(mac).not.toMatch(/\b(?:x64|universal)\b/);
    expect(mac).toMatch(/^ {2}identity: null\r?$/m);
    expect(mac).toMatch(/^ {2}hardenedRuntime: false\r?$/m);
    expect(mac).toMatch(/^ {2}artifactName: TEKA-\$\{version\}-arm64\.\$\{ext\}\r?$/m);
    expect(mac).not.toMatch(/entitlements|gatekeeperAssess/);
    const scripts = JSON.parse(read('package.json')).scripts;
    expect(scripts['pack:mac']).toContain('--mac zip dmg');
    expect(scripts['verify:update-mac']).toBe('node scripts/verify-update-mac.mjs');
  });

  // A job runs from its two-space key to the next one.
  const job = (workflow: string, name: string) =>
    workflow.match(new RegExp(`^  ${name}:\\n(?:(?: {4}.*)?\\n)+`, 'm'))?.[0] ?? '';

  it('runs the macOS release only by hand, with updates off by default', () => {
    const mac = read('.github/workflows/release-macos.yml');
    const on = mac.match(/^on:\n(?:(?:[ \t].*)?\n)+/m)?.[0] ?? '';
    expect(on).toMatch(/^on:\n {2}workflow_dispatch:\n {4}inputs:\n {6}enable_mac_updates:/);
    expect(on).toMatch(/type: boolean/);
    expect(on).toMatch(/default: false/);
    expect(on).not.toMatch(/\b(?:push|pull_request|schedule):/);
    expect(on).toMatch(
      /sign_runner:\n(?: {8}.*\n)*? {8}type: choice\n(?: {8}.*\n)*? {8}default: macos-26-intel\n {8}options:\n {10}- macos-26-intel\n {10}- macos-15-intel\n/,
    );
  });

  it('tests the macOS build in a reusable workflow without secrets', () => {
    const workflow = read('.github/workflows/build-test-mac.yml');
    expect(workflow).toMatch(/^on:\n {2}workflow_call:\n {4}inputs:\n {6}runner:/m);
    const build = job(workflow, 'build-test');
    expect(build).toContain('runs-on: ${{ inputs.runner }}');
    expect(build).toContain('if [ "$ARCH" != "arm64" ]; then');
    expect(build).toContain('npm run typecheck && npm run lint && npm test');
    expect(build).toContain('node scripts/verify-visual.mjs');
    expect(build).toContain('node scripts/verify-update-mac.mjs');
    expect(build).toContain('name: teka-macos-unsigned-zip');
    expect(build).toContain('test -f "release/TEKA-${VERSION}-arm64.zip"');
    expect(build).toContain('path: release/TEKA-*-arm64.zip');
    expect(build).not.toMatch(/secrets\.|environment:|contents: write/);
    expect(workflow).not.toContain('continue-on-error');
  });

  it('retries only a capacity-cancelled arm64 build on another arm64 label', () => {
    const workflow = read('.github/workflows/release-macos.yml');
    const first = job(workflow, 'build_test_1');
    const second = job(workflow, 'build_test_2');
    const third = job(workflow, 'build_test_3');
    for (const attempt of [first, second, third]) {
      expect(attempt).toContain('uses: ./.github/workflows/build-test-mac.yml');
    }
    expect(first).toMatch(/with:\n {6}runner: macos-26\b/);
    expect(second).toContain('needs: build_test_1');
    expect(second).toContain("if: ${{ always() && needs.build_test_1.result == 'cancelled' }}");
    expect(second).toMatch(/with:\n {6}runner: macos-15\b/);
    expect(third).toContain('needs: [build_test_1, build_test_2, wait_before_retry]');
    expect(third).toContain(
      "if: ${{ always() && needs.build_test_1.result == 'cancelled' && needs.build_test_2.result == 'cancelled' && needs.wait_before_retry.result == 'success' }}",
    );
    expect(third).toMatch(/with:\n {6}runner: macos-26\b/);
    expect(workflow).not.toContain('continue-on-error');
  });

  it('cools down for an hour before the third macOS attempt', () => {
    const wait = job(read('.github/workflows/release-macos.yml'), 'wait_before_retry');
    expect(wait).toContain('runs-on: ubuntu-22.04');
    expect(wait).toContain('needs: [build_test_1, build_test_2]');
    expect(wait).toContain(
      "if: ${{ always() && needs.build_test_1.result == 'cancelled' && needs.build_test_2.result == 'cancelled' }}",
    );
    expect(wait).toContain('timeout-minutes: 70');
    expect(wait).toContain('run: sleep 3600');
  });

  it('fails loudly only when all three macOS attempts were cancelled', () => {
    const report = job(read('.github/workflows/release-macos.yml'), 'report_capacity_failure');
    expect(report).toContain('runs-on: ubuntu-22.04');
    expect(report).toContain('needs: [build_test_1, build_test_2, build_test_3]');
    expect(report).toContain(
      "if: ${{ always() && needs.build_test_1.result == 'cancelled' && needs.build_test_2.result == 'cancelled' && needs.build_test_3.result == 'cancelled' }}",
    );
    expect(report).toContain(
      '::error::No Mac capacity; code not at fault; dispatch again on the same tag.',
    );
    expect(report).toMatch(/^ +exit 1$/m);
  });

  it('publishes only after Linux and macOS releases passed on the tag commit', () => {
    const publish = read('.github/workflows/publish-release.yml');
    expect(job(publish, 'publish')).toMatch(
      /permissions:\n {6}contents: write\n {6}actions: read\n/,
    );
    const download = publish.indexOf('gh release download "$TAG"');
    const edit = publish.indexOf('gh release edit "$TAG" --draft=false --latest');
    expect(download).toBeGreaterThan(-1);
    expect(download).toBeLessThan(edit);
    for (const check of [
      'gh api "repos/${GH_REPO}/commits/${TAG}" --jq .sha',
      'workflows/release-linux.yml/runs?head_sha=${TAG_SHA}&status=success"',
      'if [ "${LINUX_RUNS:-0}" -lt 1 ]; then',
      "ERROR: no successful release-linux.yml run for tag '${TAG}' at commit ${TAG_SHA}",
      'workflows/release-macos.yml/runs?head_sha=${TAG_SHA}&status=completed"',
      'select(.name == "sign" and .conclusion == "success")',
      'select((.name | startswith("Upload macOS assets")) and .conclusion == "success")',
      'if [ "$MAC_OK" != "1" ]; then',
      "ERROR: no release-macos.yml run for tag '${TAG}' at commit ${TAG_SHA} with successful sign and upload jobs",
    ]) {
      expect(publish.indexOf(check)).toBeGreaterThan(-1);
      expect(publish.indexOf(check)).toBeLessThan(download);
    }
  });

  it('records the pre-1.0 architecture freedom and 1.0.0 stability switch', () => {
    const agents = read('AGENTS.md');
    expect(agents).toContain('Project Stage: PRE-1.0');
    expect(agents).toContain('`1.0.0` starts stability commitments');
    const decisions = read('docs/DECISIONS.md');
    expect(decisions).toContain(
      '## D-162 · Pre-1.0 architecture freedom; 1.0.0 begins stability commitments',
    );
    expect(decisions).toMatch(/until TEKA reaches version `1\.0\.0`[\s\S]*rebuild from the ground up/);
  });

  it('records the release-only and immutable-tag rules', () => {
    expect(read('AGENTS.md')).toMatch(/Release-only builds:[\s\S]*`vX\.Y\.Z`\s+are\s+immutable/);
    const decisions = read('docs/DECISIONS.md');
    expect(decisions).toContain('## D-161 · Release-only builds, immutable tags');
    expect(decisions).toMatch(/only for release testing or production/);
    expect(decisions).toMatch(/ruleset `Protect release tags` on `v\*` is active[\s\S]*cannot be moved or deleted/);
  });

  it('disables the sandbox through the environment so the e2e relaunch inherits it', () => {
    const script = read('scripts/verify-update.mjs');
    const launch = script.slice(script.indexOf('async function launchAppImage('));
    expect(launch.slice(0, launch.indexOf('const args = ['))).toContain(
      "childEnv.ELECTRON_DISABLE_SANDBOX = '1';",
    );
  });

  it('signs in an isolated job that always removes the keychain', () => {
    const workflow = read('.github/workflows/release-macos.yml');
    const sign = job(workflow, 'sign');
    expect(sign).toContain('needs: [build_test_1, build_test_2, build_test_3]');
    expect(sign).toContain(
      "if: ${{ always() && startsWith(github.ref, 'refs/tags/v') && github.repository == 'andszwabe/teka' && (needs.build_test_1.result == 'success' || needs.build_test_2.result == 'success' || needs.build_test_3.result == 'success') }}",
    );
    expect(sign).toContain("runs-on: ${{ inputs.sign_runner || 'macos-26-intel' }}");
    expect(sign).toContain('environment: macos-signing');
    expect(sign).toContain('contents: read');
    expect(sign).not.toMatch(/contents: write|npm |npx |electron-builder|verify-/);
    for (const script of ['ci-keychain.sh', 'sign-app.sh', 'package.sh', 'write-latest-mac.mjs']) {
      expect(sign).toContain(`scripts/macos/${script}`);
    }
    expect(sign).toMatch(/lipo -archs[^\n]*\n\s*if \[ "\$ARCHS" != "arm64" \]/);
    expect(sign).toMatch(/if: always\(\)[\s\S]*security delete-keychain/);
    expect(workflow.match(/\$\{\{ secrets\./g)).toHaveLength(2);
    expect(sign.match(/\$\{\{ secrets\./g)).toHaveLength(2);
  });

  it('uploads macOS binaries before metadata, to a draft only', () => {
    const upload = job(read('.github/workflows/release-macos.yml'), 'upload-draft');
    const at = (name: string) => upload.indexOf(`gh release upload "$TAG" "$${name}" --clobber`);
    expect(at('DMG_PATH')).toBeGreaterThan(-1);
    expect(at('ZIP_PATH')).toBeGreaterThan(at('DMG_PATH'));
    expect(at('LATEST_YML')).toBeGreaterThan(at('ZIP_PATH'));
    expect(upload).toContain('needs: sign');
    expect(upload).toContain(
      "if: ${{ always() && needs.sign.result == 'success' && startsWith(github.ref, 'refs/tags/v') && github.repository == 'andszwabe/teka' }}",
    );
    expect(upload).toContain('if [ "$VIEW_OUT" != "true" ]; then');
    expect(upload).not.toContain('--draft=false');
  });

  it('publishes only a draft whose five assets match the update metadata', () => {
    const publish = read('.github/workflows/publish-release.yml');
    expect(publish).toMatch(/^on:\n {2}workflow_dispatch:\n {4}inputs:\n {6}tag:/m);
    expect(publish).toContain(
      'ASSETS=("TEKA-${VERSION}-x86_64.AppImage" latest-linux.yml "TEKA-${VERSION}-arm64.dmg" "TEKA-${VERSION}-arm64.zip" latest-mac.yml)',
    );
    for (const versioned of [
      'TEKA-${version}-arm64.dmg',
      'TEKA-${version}-x86_64.AppImage',
      'TEKA-${version}-arm64.zip',
    ]) {
      expect(publish).toContain(versioned);
    }
    expect(publish).not.toContain('gh release upload');
    const edit = publish.indexOf('gh release edit "$TAG" --draft=false --latest');
    for (const check of ['"$IS_DRAFT" != "true"', 'top.version !== version', "createHash('sha512')"]) {
      expect(publish.indexOf(check)).toBeGreaterThan(-1);
      expect(publish.indexOf(check)).toBeLessThan(edit);
    }
  });

  it('accepts only stable vX.Y.Z tags in the publish workflow', () => {
    const publish = read('.github/workflows/publish-release.yml');
    const guard = 'if ! [[ "$TAG" =~ ^v[0-9]+\\.[0-9]+\\.[0-9]+$ ]]; then';
    const edit = publish.indexOf('gh release edit "$TAG" --draft=false --latest');
    expect(publish.indexOf(guard)).toBeGreaterThan(-1);
    expect(publish.indexOf(guard)).toBeLessThan(edit);
    expect(publish).not.toContain('(-[0-9A-Za-z.-]+)?');
    expect(publish).toContain(
      'echo "ERROR: tag must look like v1.2.3 (stable releases only; no pre-release suffix)" >&2',
    );
  });

  it('keeps macOS bundle files owner-writable before signing for Squirrel install', () => {
    const sign = read('scripts/macos/sign-app.sh');
    const chmod = sign.indexOf('chmod -R u+w "$app"');
    expect(chmod).toBeGreaterThan(-1);
    expect(chmod).toBeLessThan(sign.indexOf('xattr -cr "$app"'));
    expect(chmod).toBeLessThan(sign.indexOf('codesign --force'));
  });

  it('verifies every architecture after signing the macOS app', () => {
    const sign = read('scripts/macos/sign-app.sh');
    expect(sign).toContain(
      'codesign --verify --deep --strict --all-architectures "$app" || die \'signature verification failed\'',
    );
    expect(sign).toContain(
      'codesign --verify --strict --all-architectures -R "=$requirement" "$app"',
    );
  });

  it('leads the README with the screenshot, then latest-release downloads', () => {
    const readme = read('README.md');
    const latest = 'https://github.com/andszwabe/teka/releases/latest';
    expect(readme).toContain(`(${latest})`);
    expect(readme).toContain('TEKA-<version>-arm64.dmg');
    expect(readme).toContain('TEKA-<version>-x86_64.AppImage');
    expect(readme).toMatch(/^<img src="docs\/assets\/teka-screenshot\.png"/);
    const releases = readme.search(/^# Releases\r?$/m);
    const about = readme.search(/^# What is TEKA\r?$/m);
    expect(releases).toBeGreaterThan(0);
    expect(about).toBeGreaterThan(releases);
  });

  it('names packaged artifacts and update feeds with the release version', () => {
    const pkg = read('scripts/macos/package.sh');
    expect(pkg).toContain('zip="$out/TEKA-$version-arm64.zip"');
    expect(pkg).toContain('dmg="$out/TEKA-$version-arm64.dmg"');
    const feed = read('scripts/macos/write-latest-mac.mjs');
    expect(feed).toContain('const asset = `TEKA-${version}-arm64.zip`;');
    const verify = read('scripts/verify-update.mjs');
    expect(verify).toContain('function appImageName(version)');
    expect(verify).toContain('return `TEKA-${version}-x86_64.AppImage`;');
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

  it('keeps the automatic update-on-quit scenario in both e2e scripts', () => {
    for (const file of ['scripts/verify-update.mjs', 'scripts/verify-update-mac.mjs']) {
      const script = read(file);
      expect(script).toContain('update-auto-install');
      expect(script).toContain('settings-save-btn');
      expect(script).toContain('Update will install on restart');
    }
    expect(read('scripts/verify-update.mjs')).toContain('await runAutoInstallScenario(');
    expect(read('scripts/verify-update.mjs')).toContain('isSymbolicLink()');
    expect(read('scripts/verify-update-mac.mjs')).toContain('feeds.a, autoScenario]');
  });
});
