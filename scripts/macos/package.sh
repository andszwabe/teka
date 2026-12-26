#!/usr/bin/env bash
# Package a signed TEKA.app as TEKA-arm64.zip and TEKA-arm64.dmg (macOS).
#
# Usage: scripts/macos/package.sh <app-path> <outdir>
#
# Existing outputs are never overwritten.
set -euo pipefail

die() {
  printf 'package: %s\n' "$1" >&2
  exit 1
}

[ "$#" -eq 2 ] || die 'usage: package.sh <app-path> <outdir>'
app=${1%/}
out=${2%/}
[ "${app##*/}" = TEKA.app ] || die 'app path must end in TEKA.app'
[ -d "$app/Contents" ] || die "not an app bundle: $app"
[ -n "$out" ] || die 'output directory is empty'

zip="$out/TEKA-arm64.zip"
dmg="$out/TEKA-arm64.dmg"
for target in "$zip" "$dmg"; do
  [ ! -e "$target" ] || die "refusing to overwrite $target"
done

[ "$(uname -s)" = Darwin ] || die 'macOS only'

mkdir -p "$out"
stage=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/teka-package.XXXXXX")
complete=0
cleanup() {
  status=$?
  rm -rf -- "$stage"
  if [ "$complete" -ne 1 ]; then
    rm -f -- "$zip" "$dmg"
  fi
  exit "$status"
}
trap cleanup EXIT

# ditto keeps symlinks, executable bits and the signature.
ditto -c -k --sequesterRsrc --keepParent "$app" "$zip"

ditto "$app" "$stage/TEKA.app"
ln -s /Applications "$stage/Applications"
hdiutil create -volname TEKA -srcfolder "$stage" -ov -format UDZO "$dmg"

complete=1
printf '%s\n' "$zip" "$dmg"
