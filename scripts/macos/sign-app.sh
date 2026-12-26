#!/usr/bin/env bash
# Sign TEKA.app inside-out with a self-signed certificate (macOS).
#
# Usage: scripts/macos/sign-app.sh <app-path> <sha1[,spare-sha1]> <keychain-path>
#
# The first SHA-1 is the signing identity. Every listed SHA-1 is pinned in the main
# app's designated requirement, so a later release may be signed with the spare.
# TEKA_MAC_UPDATES_ENABLED=1 adds Contents/Resources/mac-updates-enabled;
# unset or 0 removes it.
#
# No hardened runtime: it is only needed for notarization, and without a Team ID
# library validation could block ShipIt or Perl. --deep is used for verifying only.
set -euo pipefail

readonly APP_ID='io.github.andszwabe.teka'

die() {
  printf 'sign-app: %s\n' "$1" >&2
  exit 1
}

[ "$#" -eq 3 ] || die 'usage: sign-app.sh <app-path> <sha1[,spare-sha1]> <keychain-path>'
app=${1%/}
pins=$2
keychain=$3

pin_pattern='^[0-9A-Fa-f]{40}(,[0-9A-Fa-f]{40})?$'
[[ "$pins" =~ $pin_pattern ]] || die 'expected one SHA-1, or two separated by a comma'
identity=${pins%%,*}
spare=''
case "$pins" in
  *,*) spare=${pins#*,} ;;
esac

updates=${TEKA_MAC_UPDATES_ENABLED:-0}
case "$updates" in
  0 | 1) ;;
  *) die 'TEKA_MAC_UPDATES_ENABLED must be 0, 1 or unset' ;;
esac

case "$app" in
  *.app) ;;
  *) die 'app path must end in .app' ;;
esac
[ -d "$app/Contents" ] || die "not an app bundle: $app"
[ -f "$keychain" ] || die "keychain not found: $keychain"

feed="$app/Contents/Resources/app-update.yml"
[ -f "$feed" ] || die 'Contents/Resources/app-update.yml is missing'
provider=$(sed -n 's/^provider:[[:space:]]*//p' "$feed")
case "$provider" in
  github)
    for entry in 'owner: andszwabe' 'repo: teka'; do
      grep -Eq "^${entry}[[:space:]]*$" "$feed" || die "app-update.yml lacks '$entry'"
    done
    ;;
  generic)
    # The update e2e signs an app pointed at a loopback feed. Real releases use GitHub.
    grep -Eq '^url:[[:space:]]*http://(127\.0\.0\.1|localhost):[0-9]+/?[[:space:]]*$' "$feed" ||
      die 'generic app-update.yml must point at a loopback http feed'
    ;;
  *) die 'app-update.yml must use the GitHub or a loopback generic provider' ;;
esac

[ "$(uname -s)" = Darwin ] || die 'macOS only'

marker="$app/Contents/Resources/mac-updates-enabled"
rm -f -- "$marker"
if [ "$updates" = 1 ]; then
  : >"$marker"
fi

# Squirrel's installer removes quarantine attributes from every bundled file; a
# read-only resource (relocatable Perl ships 0555 change-shebang) fails with
# EACCES and aborts the update. Keep owner-writable modes before signing.
chmod -R u+w "$app"
xattr -cr "$app"

work=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/teka-sign.XXXXXX")
trap 'rm -rf -- "$work"' EXIT

sign() {
  codesign --force --timestamp=none --sign "$identity" --keychain "$keychain" "$@"
}

deepest_first() {
  awk -F/ '{ print NF "\t" $0 }' | sort -rn | cut -f2-
}

# A bundle's main executable is signed by signing the bundle itself.
is_bundle_executable() {
  local file=$1 dir name bundle
  dir=${file%/*}
  name=${file##*/}
  case "$dir" in
    *.app/Contents/MacOS)
      bundle=${dir%/Contents/MacOS}
      [ "$name" = "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$bundle/Contents/Info.plist")" ]
      ;;
    *.framework/Versions/*)
      bundle=${dir%/Versions/*}
      [ "${dir%/*}" = "$bundle/Versions" ] && [ "${bundle##*/}" = "$name.framework" ]
      ;;
    *) return 1 ;;
  esac
}

# 1. Loose Mach-O files: Resources (Perl, .node, dylibs), framework libraries,
#    ShipIt, crashpad. -type f skips the symlinks inside frameworks.
find "$app/Contents" -type f >"$work/files"
deepest_first <"$work/files" >"$work/ordered-files"
while IFS= read -r file <&3; do
  kind=$(file -b "$file")
  case "$kind" in
    *Mach-O*) ;;
    *) continue ;;
  esac
  if is_bundle_executable "$file"; then
    continue
  fi
  sign "$file"
done 3<"$work/ordered-files"

# 2. Nested frameworks and helper apps, innermost first.
find "$app/Contents" -type d \( -name '*.framework' -o -name '*.app' \) >"$work/bundles"
deepest_first <"$work/bundles" >"$work/ordered-bundles"
while IFS= read -r bundle <&3; do
  case "$bundle" in
    *.framework)
      if [ -d "$bundle/Versions" ]; then
        for version in "$bundle/Versions"/*; do
          if [ -d "$version" ] && [ ! -L "$version" ]; then
            sign "$version"
          fi
        done
      else
        sign "$bundle"
      fi
      ;;
    *) sign "$bundle" ;;
  esac
done 3<"$work/ordered-bundles"

# 3. The main app, with the pinned designated requirement.
if [ -n "$spare" ]; then
  leaf="(certificate leaf = H\"$identity\" or certificate leaf = H\"$spare\")"
else
  leaf="certificate leaf = H\"$identity\""
fi
requirement="identifier \"$APP_ID\" and $leaf"

# A leading "=" makes codesign read the value as requirement text, not a file path.
sign -i "$APP_ID" --requirements "=designated => $requirement" "$app"

codesign --verify --deep --strict --all-architectures "$app" || die 'signature verification failed'
codesign --verify --strict --all-architectures -R "=$requirement" "$app" ||
  die 'app does not satisfy the expected requirement'

# -R above proves the signer; this proves the pins that were actually embedded.
embedded=$(codesign --display -r- "$app" 2>/dev/null) || die 'cannot read the designated requirement'
embedded=$(printf '%s' "$embedded" | tr '[:upper:]' '[:lower:]')
for pin in "$identity" $spare; do
  lower=$(printf '%s' "$pin" | tr '[:upper:]' '[:lower:]')
  case "$embedded" in
    *"h\"$lower\""*) ;;
    *) die 'embedded designated requirement lacks an expected pin' ;;
  esac
done
case "$embedded" in
  *"identifier \"$APP_ID\""*) ;;
  *) die 'embedded designated requirement lacks the app identifier' ;;
esac

printf 'Signed and verified: %s\n' "$app"
