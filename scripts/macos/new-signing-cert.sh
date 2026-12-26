#!/usr/bin/env bash
# Generate a 20-year self-signed code-signing certificate for macOS releases (runs on Linux).
#
# Usage: MAC_P12_PASSWORD=... scripts/macos/new-signing-cert.sh A|B <outdir>
#
# Writes <outdir>/<A|B>.key (encrypted with MAC_P12_PASSWORD), .crt and .p12.
# <outdir> must be outside the repository; existing files are never overwritten.
set -euo pipefail
set +x
umask 077

die() {
  printf 'new-signing-cert: %s\n' "$1" >&2
  exit 1
}

[ "$#" -eq 2 ] || die 'usage: new-signing-cert.sh A|B <outdir>'
slot=$1
case "$slot" in
  A | B) ;;
  *) die 'first argument must be A or B' ;;
esac
[ -n "$2" ] || die 'output directory is empty'
[ -n "${MAC_P12_PASSWORD:-}" ] || die 'MAC_P12_PASSWORD must be set and non-empty'
export MAC_P12_PASSWORD
openssl_bin=${OPENSSL_BIN:-openssl}
if [ "${openssl_bin#*/}" != "$openssl_bin" ]; then
  [ -x "$openssl_bin" ] || die "openssl binary not executable: $openssl_bin"
else
  command -v "$openssl_bin" >/dev/null 2>&1 || die 'openssl not found'
fi
legacy_flag=''
if "$openssl_bin" version 2>/dev/null | grep -q 'OpenSSL 3'; then
  # macOS `security import` can reject OpenSSL 3's default PKCS#12 encryption.
  legacy_flag='-legacy'
fi

repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)
if outdir=$(realpath -m -- "$2" 2>/dev/null); then
  :
else
  outdir=$(python3 -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' "$2")
fi
case "$outdir/" in
  "$repo"/*) die 'output directory must be outside the repository' ;;
esac

for ext in key crt p12; do
  target="$outdir/$slot.$ext"
  if [ -e "$target" ] || [ -L "$target" ]; then
    die "refusing to overwrite $target"
  fi
done

mkdir -p -- "$outdir"
work=$(mktemp -d "$outdir/.new-cert.XXXXXX")
trap 'rm -rf -- "$work"' EXIT

cat >"$work/cert.cnf" <<EOF
[req]
distinguished_name=dn
x509_extensions=ext
prompt=no
[dn]
CN=TEKA Release Signing $slot
[ext]
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature
extendedKeyUsage=critical,codeSigning
EOF

if ! "$openssl_bin" req -x509 -newkey rsa:3072 -sha256 -days 7300 -config "$work/cert.cnf" \
  -passout env:MAC_P12_PASSWORD -keyout "$work/$slot.key" -out "$work/$slot.crt" 2>"$work/err"; then
  cat "$work/err" >&2
  die 'certificate generation failed'
fi

"$openssl_bin" pkcs12 -export $legacy_flag -inkey "$work/$slot.key" -in "$work/$slot.crt" \
  -name "TEKA Release Signing $slot" -passin env:MAC_P12_PASSWORD \
  -passout env:MAC_P12_PASSWORD -out "$work/$slot.p12" || die 'PKCS#12 export failed'

fingerprint=$("$openssl_bin" x509 -in "$work/$slot.crt" -noout -fingerprint -sha1)
fingerprint=${fingerprint#*=}
fingerprint=${fingerprint//:/}

for ext in key crt p12; do
  chmod 600 "$work/$slot.$ext"
  # -n: never replace a file that appeared since the check above.
  mv -n -- "$work/$slot.$ext" "$outdir/$slot.$ext"
  [ ! -e "$work/$slot.$ext" ] || die "refusing to overwrite $outdir/$slot.$ext"
done

printf 'SHA-1: %s\n' "$fingerprint"
printf '%s\n' "$outdir/$slot.key" "$outdir/$slot.crt" "$outdir/$slot.p12"
