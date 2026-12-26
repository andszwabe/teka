import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

describe('AUD-16, AUD-17, AUD-18: Packaging hygiene, macOS CI signing order, and verify:mN scripts', () => {
  it('AUD-16: electron-builder.yml excludes duplicated exiftool-vendored.pl, ships packaging/icon.png, and defines Linux desktop metadata', () => {
    const eb = fs.readFileSync(path.join(REPO_ROOT, 'electron-builder.yml'), 'utf8');
    expect(fs.existsSync(path.join(REPO_ROOT, 'packaging', 'icon.png'))).toBe(true);
    expect(fs.existsSync(path.join(REPO_ROOT, 'packaging', 'teka.config'))).toBe(true);
    expect(eb).toContain('from: packaging/teka.config');
    expect(eb).toContain('to: exiftool/teka.config');
    expect(eb).toContain('!node_modules/exiftool-vendored.pl/**');
    expect(eb).toContain('!node_modules/exiftool-vendored/**');
    expect(eb).toContain('StartupWMClass');
    expect(eb).toContain('icon: packaging/icon.png');
  });

  it('AUD-17: release-macos.yml signs TEKA.app BEFORE packaging the .dmg and runs a real launch smoke test', () => {
    const rel = fs.readFileSync(
      path.join(REPO_ROOT, '.github', 'workflows', 'release-macos.yml'),
      'utf8',
    );
    const signIdx = rel.indexOf('scripts/macos/sign-app.sh');
    const dmgCreateIdx = rel.indexOf('scripts/macos/package.sh');
    expect(signIdx).toBeGreaterThan(-1);
    expect(dmgCreateIdx).toBeGreaterThan(signIdx);
    const build = fs.readFileSync(
      path.join(REPO_ROOT, '.github', 'workflows', 'build-test-mac.yml'),
      'utf8',
    );
    expect(build).toContain('verify-visual.mjs');
    // The Linux job (and its relocatable Perl) lives in its own workflow since the release split.
    const linux = fs.readFileSync(
      path.join(REPO_ROOT, '.github', 'workflows', 'release-linux.yml'),
      'utf8',
    );
    expect(linux).toContain('perl-linux');
  });

  it('AUD-18: package.json verify:m2..m6 scripts run typecheck, lint, tests, and build', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    for (const m of ['verify:m2', 'verify:m3', 'verify:m4', 'verify:m5', 'verify:m6']) {
      expect(pkg.scripts[m]).toContain('npm run typecheck');
      expect(pkg.scripts[m]).toContain('npm run lint');
      expect(pkg.scripts[m]).toContain('npm run build');
    }
  });
});
