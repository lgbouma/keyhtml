#!/usr/bin/env bash
# Builds the macOS app: desktop/dist/keyhtml-<version>-arm64.dmg (and .zip), or with --dir only the
# unpacked dist/mac-arm64/keyhtml.app.
#
# Signing: with a "Developer ID Application" certificate (in the keychain, or as CSC_LINK and
# CSC_KEY_PASSWORD) the app is signed with it, and notarized when the notary credentials are set
# (APPLE_API_KEY, APPLE_API_KEY_ID, APPLE_API_ISSUER; or APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD,
# APPLE_TEAM_ID). Without a certificate the app is signed ad hoc: it runs on this Mac, and
# elsewhere only after the user approves it in System Settings ▸ Privacy & Security.
set -euo pipefail
cd "$(dirname "$0")/.."

PYV="$(sed -n 's/^__version__ *= *"\(.*\)"/\1/p' ../keyhtml/__init__.py)"
JSV="$(node -p "require('./package.json').version")"
[ "$PYV" = "$JSV" ] || { echo "version mismatch: keyhtml/__init__.py has $PYV, desktop/package.json has $JSV" >&2; exit 1; }

[ -d node_modules/electron ] || npm ci
bash scripts/bundle-python.sh

ARGS=(--mac "$@")
if [ -z "${CSC_LINK:-}" ] && ! security find-identity -v -p codesigning 2>/dev/null | grep -q "Developer ID Application"; then
  echo "no Developer ID certificate: signing ad hoc, not notarizing"
  ARGS+=(-c.mac.identity=- -c.mac.notarize=false)
elif [ -z "${APPLE_API_KEY:-}${APPLE_ID:-}" ]; then
  echo "no notary credentials: signing, not notarizing"
  ARGS+=(-c.mac.notarize=false)
fi
npx electron-builder "${ARGS[@]}" --publish never
