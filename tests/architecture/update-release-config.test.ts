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

  const triggers = (workflow: string) =>
    workflow.match(/^on:\n(?:(?:[ \t].*)?\n)+/m)?.[0] ?? '';
  const releaseGuard =
    "startsWith(github.ref, 'refs/tags/v') && github.repository == 'andszwabe/teka'";
  const publishEdit = 'gh release edit "$TAG" --draft=false --latest\n';

  it('runs the macOS release only by hand, with updates on by default', () => {
    const mac = read('.github/workflows/release-macos.yml');
    const on = mac.match(/^on:\n(?:(?:[ \t].*)?\n)+/m)?.[0] ?? '';
    expect(on).toMatch(/^on:\n {2}workflow_dispatch:\n {4}inputs:\n {6}enable_mac_updates:/);
    expect(on).toMatch(/type: boolean/);
    expect(on).toMatch(/enable_mac_updates:\n(?: {8}.*\n)*? {8}default: true\n/);
    expect(on).toMatch(
      /platforms:\n(?: {8}.*\n)*? {8}type: choice\n(?: {8}.*\n)*? {8}default: mac\n {8}options:\n {10}- mac\n {10}- both\n/,
    );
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

  it('releases Linux only by hand on a version tag, never on a tag push', () => {
    const linux = read('.github/workflows/release-linux.yml');
    const on = triggers(linux);
    expect(on).toMatch(/^on:\n {2}workflow_dispatch:\n {4}inputs:\n {6}platforms:/);
    expect(on).toMatch(
      /type: choice\n(?: {8}.*\n)*? {8}default: both\n {8}options:\n {10}- both\n {10}- linux\n/,
    );
    expect(on).not.toMatch(/\b(?:push|pull_request|schedule):/);
    for (const name of ['build-linux', 'publish-release', 'dispatch-next']) {
      expect(job(linux, name)).toContain(`if: \${{ ${releaseGuard} }}`);
    }
    expect(job(linux, 'build-linux')).toContain('if [ "${GITHUB_REF_NAME}" != "$EXPECTED" ]; then');
    const mac = read('.github/workflows/release-macos.yml');
    expect(job(mac, 'build_test_1')).toContain(`if: \${{ ${releaseGuard} }}`);
  });

  it('continues a Linux release with macOS or publishing, never a duplicate macOS run', () => {
    const next = job(read('.github/workflows/release-linux.yml'), 'dispatch-next');
    expect(next).toContain('needs: publish-release');
    expect(next).toContain('runs-on: ubuntu-22.04');
    expect(next).toMatch(/permissions:\n {6}actions: write\n {6}contents: read\n/);
    expect(next).toContain('set -euo pipefail');
    expect(next).not.toMatch(/secrets\.|continue-on-error|\|\| true/);
    const query = next.indexOf('workflows/release-macos.yml/runs?head_sha=${TAG_SHA}');
    const skip = next.indexOf('if [ "$MAC_RUNS" -gt 0 ]; then');
    const startMac = next.indexOf(
      'gh workflow run release-macos.yml --ref "$TAG" -f enable_mac_updates=true -f platforms=both',
    );
    expect(query).toBeGreaterThan(-1);
    expect(next).toContain('select(.head_branch == \\"${TAG}\\")');
    expect(skip).toBeGreaterThan(query);
    expect(startMac).toBeGreaterThan(skip);
    expect(next.slice(skip, startMac)).toMatch(/echo "Skipping: [\s\S]*exit 0/);
    // Publishing from Linux is for a Linux-only version; for both, the macOS run publishes.
    expect(next.slice(next.indexOf('linux)\n'))).toContain(
      'gh workflow run publish-release.yml --ref "$TAG" -f tag="$TAG" -f platforms=linux',
    );
    expect(next.match(/gh workflow run/g)).toHaveLength(2);
  });

  it('dispatches publishing after the macOS upload', () => {
    const next = job(read('.github/workflows/release-macos.yml'), 'dispatch-publish');
    expect(next).toContain('needs: upload-draft');
    expect(next).toContain(
      `if: \${{ always() && needs.upload-draft.result == 'success' && ${releaseGuard} }}`,
    );
    expect(next).toContain('runs-on: ubuntu-22.04');
    expect(next).toMatch(/permissions:\n {6}actions: write\n {6}contents: read\n/);
    expect(next).toContain('PLATFORMS: ${{ inputs.platforms }}');
    expect(next).toContain('set -euo pipefail');
    expect(next).toContain(
      'gh workflow run publish-release.yml --ref "$TAG" -f tag="$TAG" -f platforms="$PLATFORMS"',
    );
    expect(next).not.toMatch(/secrets\.|\|\| true/);
  });

  it('grants actions: write only to the dispatch jobs', () => {
    for (const [file, count] of [
      ['release-linux.yml', 1],
      ['release-macos.yml', 1],
      ['publish-release.yml', 0],
      ['withdraw-release.yml', 0],
      ['build-test-mac.yml', 0],
    ] as const) {
      expect(read(`.github/workflows/${file}`).match(/actions: write/g) ?? []).toHaveLength(count);
    }
  });

  it('publishes only after the chosen platforms passed their jobs on the tag commit', () => {
    const publish = read('.github/workflows/publish-release.yml');
    expect(job(publish, 'publish')).toMatch(
      /permissions:\n {6}contents: write\n {6}actions: read\n/,
    );
    const download = publish.indexOf('gh release download "$TAG"');
    const edit = publish.indexOf(publishEdit);
    expect(download).toBeGreaterThan(-1);
    expect(download).toBeLessThan(edit);
    for (const check of [
      'gh api "repos/${GH_REPO}/commits/${TAG}" --jq .sha',
      'if [ "$PLATFORMS" != "mac" ]; then',
      'workflows/release-linux.yml/runs?head_sha=${TAG_SHA}&per_page=100"',
      'select(.name == "build-linux" and .conclusion == "success")',
      'select(.name == "Upload Linux assets to draft GitHub Release" and .conclusion == "success")',
      'if [ "$LINUX_OK" != "1" ]; then',
      "ERROR: no release-linux.yml run for tag '${TAG}' at commit ${TAG_SHA} with successful build and upload jobs",
      'if [ "$PLATFORMS" != "linux" ]; then',
      'workflows/release-macos.yml/runs?head_sha=${TAG_SHA}&per_page=100"',
      'select(.name == "sign" and .conclusion == "success")',
      'select((.name | startswith("Upload macOS assets")) and .conclusion == "success")',
      'if [ "$MAC_OK" != "1" ]; then',
      "ERROR: no release-macos.yml run for tag '${TAG}' at commit ${TAG_SHA} with successful sign and upload jobs",
    ]) {
      expect(publish.indexOf(check)).toBeGreaterThan(-1);
      expect(publish.indexOf(check)).toBeLessThan(download);
    }
    // The dispatching run may still be in progress: never filter runs by status.
    expect(publish).not.toMatch(/[?&]status=/);
    // The job name the gate looks for is the one the Linux workflow defines.
    expect(read('.github/workflows/release-linux.yml')).toContain(
      'name: Upload Linux assets to draft GitHub Release',
    );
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
    expect(decisions).toMatch(/only on the owner's call, for a real release \(testing or production\)/);
    expect(decisions).toMatch(/ruleset `Protect release tags` on `v\*` is active[\s\S]*cannot be moved or deleted/);
  });

  it('documents platform releases, per-OS lookup and withdrawal', () => {
    const agents = read('AGENTS.md');
    const d161 = read('docs/DECISIONS.md').match(/^## D-161 [\s\S]*?(?=^## D-162 )/m)?.[0] ?? '';
    for (const text of [agents, d161]) {
      expect(text).toContain('platforms=both|linux');
      expect(text).toContain('platforms=mac');
      expect(text).toContain('withdraw-release.yml');
      expect(text).toContain('--latest=false');
      expect(text).toContain('npm run pack:linux');
    }
    expect(agents).toMatch(/never\s+tagged,\s+uploaded\s+or\s+given\s+to\s+a\s+tester/);
    expect(d161).toMatch(/no\s+separate\s+unsigned\s+test\s+build/);
    expect(d161).toContain('### Per-OS update lookup');
    expect(d161).toMatch(/first release containing the\s+per-OS lookup must be `both`/);
  });

  it('writes draft notes only for the platforms a release includes', () => {
    for (const file of ['release-linux.yml', 'release-macos.yml']) {
      const workflow = read(`.github/workflows/${file}`);
      const upload = job(workflow, file === 'release-linux.yml' ? 'publish-release' : 'upload-draft');
      expect(upload).toContain('PLATFORMS: ${{ inputs.platforms }}');
      // The other platform's bullet is added for `both` only.
      const other = file === 'release-linux.yml' ? '- macOS (arm64)' : '- Linux (x86_64)';
      expect(upload).toMatch(
        new RegExp(`if \\[ "\\$PLATFORMS" = "both" \\]; then\\n.*${other.replace(/[()]/g, '\\$&')}.*\\n +fi\\n`),
      );
    }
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

  it('publishes only a draft whose assets match the platform choice and update metadata', () => {
    const publish = read('.github/workflows/publish-release.yml');
    expect(publish).toMatch(/^on:\n {2}workflow_dispatch:\n {4}inputs:\n {6}tag:/m);
    expect(publish).toContain('LINUX_ASSETS=("TEKA-${VERSION}-x86_64.AppImage" latest-linux.yml)');
    expect(publish).toContain(
      'MAC_ASSETS=("TEKA-${VERSION}-arm64.dmg" "TEKA-${VERSION}-arm64.zip" latest-mac.yml)',
    );
    for (const versioned of [
      'TEKA-${version}-arm64.dmg',
      'TEKA-${version}-x86_64.AppImage',
      'TEKA-${version}-arm64.zip',
    ]) {
      expect(publish).toContain(versioned);
    }
    expect(publish).not.toMatch(/gh release (?:upload|delete)/);
    const edit = publish.indexOf(publishEdit);
    for (const check of [
      '"$IS_DRAFT" != "true"',
      'which platforms=${PLATFORMS} does not include',
      'top.version !== version',
      "createHash('sha512')",
      '"TEKA.app/Contents/Resources/mac-updates-enabled" not in names',
      'ERROR: macOS build does not have in-app updates enabled',
    ]) {
      expect(publish.indexOf(check)).toBeGreaterThan(-1);
      expect(publish.indexOf(check)).toBeLessThan(edit);
    }
    expect(triggers(publish)).toMatch(
      /platforms:\n(?: {8}.*\n)*? {8}type: choice\n {8}required: true\n {8}default: both\n {8}options:\n {10}- both\n {10}- linux\n {10}- mac\n/,
    );
    expect(publish).toContain('both | linux | mac) ;;');
    expect(publish).toMatch(
      /linux\)\n +ASSETS=\("\$\{LINUX_ASSETS\[@\]\}"\)\n +EXCLUDED=\("\$\{MAC_ASSETS\[@\]\}"\)/,
    );
    expect(publish).toMatch(
      /mac\)\n +ASSETS=\("\$\{MAC_ASSETS\[@\]\}"\)\n +EXCLUDED=\("\$\{LINUX_ASSETS\[@\]\}"\)/,
    );
    expect(publish).toContain('ASSETS=("${LINUX_ASSETS[@]}" "${MAC_ASSETS[@]}")');
    expect(publish).toContain('PATTERNS+=(--pattern "$asset")');
    expect(publish).toContain("if (platforms !== 'mac') manifests.push(['latest-linux.yml'");
    expect(publish).toContain("manifests.push(['latest-mac.yml', macZip]);");
  });

  it('marks only a release for both platforms as latest', () => {
    const publish = read('.github/workflows/publish-release.yml');
    expect(publish).toMatch(
      /if \[ "\$PLATFORMS" = "both" \]; then\n +gh release edit "\$TAG" --draft=false --latest\n +else\n +gh release edit "\$TAG" --draft=false --latest=false\n +fi\n/,
    );
    expect(publish.match(/gh release edit/g)).toHaveLength(2);
  });

  it('withdraws and restores by renaming update manifests only', () => {
    const workflow = read('.github/workflows/withdraw-release.yml');
    const on = triggers(workflow);
    expect(on).toMatch(/^on:\n {2}workflow_dispatch:\n {4}inputs:\n {6}tag:/);
    expect(on).not.toMatch(/\b(?:push|pull_request|schedule):/);
    expect(on).toMatch(/platform:\n(?: {8}.*\n)*? {8}default: mac\n/);
    expect(on).toMatch(/action:\n(?: {8}.*\n)*? {8}default: withdraw\n/);
    expect(on).toMatch(/reason:\n(?: {8}.*\n)*? {8}required: false\n/);
    expect(workflow).toMatch(/^permissions:\n {2}contents: write\n/m);
    const withdraw = job(workflow, 'withdraw');
    expect(withdraw).toContain("if: github.repository == 'andszwabe/teka'");
    expect(withdraw).toContain('runs-on: ubuntu-22.04');
    expect(withdraw).toContain('FROM="$manifest" TO="withdrawn-${manifest}"');
    expect(withdraw).toContain('FROM="withdrawn-${manifest}" TO="$manifest"');
    expect(withdraw).toContain('MANIFESTS=(latest-linux.yml latest-mac.yml)');
    const rename = withdraw.indexOf(
      'gh api --method PATCH "repos/${GH_REPO}/releases/assets/${IDS[$i]}" -f name="${TARGETS[$i]}"',
    );
    for (const check of [
      'if ! [[ "$TAG" =~ ^v[0-9]+\\.[0-9]+\\.[0-9]+$ ]]; then',
      'if [ "$IS_DRAFT" != "false" ]; then',
      'nothing was changed',
    ]) {
      expect(withdraw.indexOf(check)).toBeGreaterThan(-1);
      expect(withdraw.indexOf(check)).toBeLessThan(rename);
    }
    expect(withdraw).toContain('LINE="Do not install: withdrawn on ${LABEL}: ${REASON:-');
    expect(withdraw).toContain('LINE="Restored on ${LABEL}: ${REASON:-');
    expect(withdraw).toContain(`printf '%s\\n\\n%s\\n' "$BODY" "$LINE"`);
    expect(withdraw).toContain('gh release edit "$TAG" --notes-file "$NOTES_FILE"');
    // Inputs reach the script through the environment only; nothing is deleted, uploaded or retagged.
    expect(withdraw.slice(withdraw.indexOf('run: |'))).not.toContain('${{');
    expect(workflow).not.toMatch(
      /gh release (?:upload|delete|create)|DELETE|git (?:tag|push)|git\/refs|--latest|--prerelease|--draft/,
    );
  });

  it('accepts only stable vX.Y.Z tags in the publish workflow', () => {
    const publish = read('.github/workflows/publish-release.yml');
    const guard = 'if ! [[ "$TAG" =~ ^v[0-9]+\\.[0-9]+\\.[0-9]+$ ]]; then';
    const edit = publish.indexOf(publishEdit);
    expect(edit).toBeGreaterThan(-1);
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
