#!/usr/bin/env bash
# Create a temporary keychain holding the release signing identity (macOS).
#
# Usage: scripts/macos/ci-keychain.sh <p12-path> <keychain-path> <p12-password>
#
# A relative <keychain-path> is placed in $RUNNER_TEMP. The keychain gets its own
# random password. Delete it afterwards with: security delete-keychain <path>
set -euo pipefail
set +x
umask 077

die() {
  printf 'ci-keychain: %s\n' "$1" >&2
  exit 1
}

[ "$#" -eq 3 ] || die 'usage: ci-keychain.sh <p12-path> <keychain-path> <p12-password>'
p12=$1
keychain=$2
p12_password=$3
[ -f "$p12" ] || die 'p12 file not found'
[ -n "$keychain" ] || die 'keychain path is empty'
[ -n "$p12_password" ] || die 'p12 password is empty'
case "$keychain" in
  /*) ;;
  *)
    [ -n "${RUNNER_TEMP:-}" ] || die 'relative keychain path needs RUNNER_TEMP'
    keychain="$RUNNER_TEMP/$keychain"
    ;;
esac
[ ! -e "$keychain" ] || die "keychain already exists: $keychain"
[ "$(uname -s)" = Darwin ] || die 'macOS only'

keychain_password=$(openssl rand -hex 24)
created=0
cleanup() {
  status=$?
  if [ "$status" -ne 0 ] && [ "$created" -eq 1 ]; then
    security delete-keychain "$keychain" >/dev/null 2>&1 || true
  fi
  exit "$status"
}
trap cleanup EXIT

security create-keychain -p "$keychain_password" "$keychain" || die 'create-keychain failed'
created=1
security set-keychain-settings -lut 21600 "$keychain"
security unlock-keychain -p "$keychain_password" "$keychain"
security import "$p12" -k "$keychain" -f pkcs12 -P "$p12_password" \
  -T /usr/bin/codesign >/dev/null || die 'p12 import failed'
security set-key-partition-list -S apple-tool:,apple:,codesign: -s \
  -k "$keychain_password" "$keychain" >/dev/null || die 'set-key-partition-list failed'

# Prepend to the user search list, keeping the existing entries.
existing=$(security list-keychains -d user)
set -- "$keychain"
while IFS= read -r line; do
  line=${line#*\"}
  line=${line%\"*}
  [ -n "$line" ] && set -- "$@" "$line"
done <<EOF
$existing
EOF
security list-keychains -d user -s "$@"

printf 'Keychain ready: %s\n' "$keychain"
