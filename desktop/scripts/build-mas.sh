#!/usr/bin/env bash
# Assembles the Mac App Store flavour of the app, desktop/dist/mas-arm64/keyhtml.app: the same app as
# scripts/build.sh makes, on Electron's "mas" build and signed for the App Sandbox, which TestFlight and
# the Mac App Store require. scripts/testflight.sh uploads it.
#
# Needs no Node: Electron is downloaded as a zip (the version in package.json, checked against its
# SHA-256) and made into keyhtml.app here, the way electron-builder does it for the ordinary build.
# Needs uv (for the bundled Python) and Xcode's command line tools.
#
# Usage: scripts/build-mas.sh [--team TEAMID] [--bundle-id ID] [--build NUMBER] [--identity NAME]
#                             [--out DIR] [--keep-python]
#   --team         Apple team id (default: $DEVELOPMENT_TEAM, else the one in ../mobile/project.yml)
#   --bundle-id    default: appId in package.json. Use another one for a build that is only run on this
#                  Mac, so that it gets a sandbox container of its own.
#   --build        CFBundleVersion (default: the date and time, as scripts/testflight.sh numbers builds)
#   --identity     what to sign with (default "-": ad hoc, which runs on this Mac, sandboxed)
#   --out          where keyhtml.app goes (default: dist/mas-arm64)
#   --keep-python  reuse build/python instead of building it again; only keyhtml itself is installed
#                  into the copy again, so the editor is always the one of this checkout
set -euo pipefail
cd "$(dirname "$0")/.."
REPO="$(cd .. && pwd)"

json() { plutil -extract "$1" raw -o - package.json; }
NAME="$(json productName)"
BUNDLE_ID="$(json build.appId)"
TEAM="${DEVELOPMENT_TEAM:-}"
BUILD="$(date +%Y%m%d%H%M)"
IDENTITY="-"
OUT=dist/mas-arm64
KEEP_PYTHON=
while [ $# -gt 0 ]; do
  case "$1" in
    --team) TEAM="$2"; shift 2;;
    --bundle-id) BUNDLE_ID="$2"; shift 2;;
    --build) BUILD="$2"; shift 2;;
    --identity) IDENTITY="$2"; shift 2;;
    --out) OUT="$2"; shift 2;;
    --keep-python) KEEP_PYTHON=1; shift;;
    *) echo "unknown option $1" >&2; exit 1;;
  esac
done
if [ -z "$TEAM" ] && [ -f ../mobile/project.yml ]; then
  TEAM="$(sed -n 's/^ *DEVELOPMENT_TEAM: *\([A-Z0-9]\{10\}\).*/\1/p' ../mobile/project.yml | head -1)"
fi
[ -n "$TEAM" ] || { echo "no team id: set DEVELOPMENT_TEAM, or pass --team" >&2; exit 1; }

VERSION="$(sed -n 's/^__version__ *= *"\(.*\)"/\1/p' ../keyhtml/__init__.py)"
[ "$VERSION" = "$(json version)" ] || { echo "version mismatch: keyhtml/__init__.py has $VERSION, desktop/package.json has $(json version)" >&2; exit 1; }

APP="$OUT/$NAME.app"
C="$APP/Contents"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/keyhtml-mas.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

# ---------------------------------------------------------------- Electron (mas, arm64)
EV="$(json devDependencies.electron | sed 's/^[^0-9]*//')"
ZIP="electron-v$EV-mas-arm64.zip"
URL="https://github.com/electron/electron/releases/download/v$EV"
CACHE=build/.electron-mas
mkdir -p "$CACHE"
fetch() { curl -fL --retry 3 --silent --show-error -o "$2.part" "$1" && mv "$2.part" "$2"; }
[ -f "$CACHE/SHASUMS256-$EV.txt" ] || fetch "$URL/SHASUMS256.txt" "$CACHE/SHASUMS256-$EV.txt"
[ -f "$CACHE/$ZIP" ] || { echo "downloading $ZIP"; fetch "$URL/$ZIP" "$CACHE/$ZIP"; }
WANT="$(sed -n "s/^\([0-9a-f]\{64\}\) [ *]$ZIP\$/\1/p" "$CACHE/SHASUMS256-$EV.txt")"
GOT="$(shasum -a 256 "$CACHE/$ZIP" | cut -d' ' -f1)"
if [ -z "$WANT" ] || [ "$WANT" != "$GOT" ]; then
  rm -f "$CACHE/$ZIP"
  echo "$ZIP does not have the SHA-256 that Electron published (removed it: run this again)" >&2; exit 1
fi

rm -rf "$APP"
mkdir -p "$OUT"
unzip -q "$CACHE/$ZIP" -d "$WORK/electron"
mv "$WORK/electron/Electron.app" "$APP"

# ---------------------------------------------------------------- Electron.app becomes keyhtml.app
set_string() { plutil -replace "$2" -string "$3" "$1"; }
INFO="$C/Info.plist"
MINOS="$(plutil -extract LSMinimumSystemVersion raw -o - "$INFO")"
# arm64-only apps must ask for macOS 12 at least; no less than this Electron runs on either
MINOS="$(printf '%s\n12.0\n' "$MINOS" | sort -t. -k1,1n -k2,2n | tail -1)"
mv "$C/MacOS/Electron" "$C/MacOS/$NAME"
set_string "$INFO" CFBundleExecutable "$NAME"
set_string "$INFO" CFBundleName "$NAME"
set_string "$INFO" CFBundleDisplayName "$NAME"
set_string "$INFO" CFBundleIdentifier "$BUNDLE_ID"
set_string "$INFO" CFBundleShortVersionString "$VERSION"
set_string "$INFO" CFBundleVersion "$BUILD"
set_string "$INFO" CFBundleIconFile icon.icns
set_string "$INFO" LSApplicationCategoryType "$(json build.mac.category)"
set_string "$INFO" LSMinimumSystemVersion "$MINOS"
set_string "$INFO" NSHumanReadableCopyright "$(json build.copyright)"
set_string "$INFO" ElectronTeamID "$TEAM"
plutil -replace ITSAppUsesNonExemptEncryption -bool NO "$INFO"
# as fileAssociations in package.json
plutil -replace CFBundleDocumentTypes -json '[{"CFBundleTypeExtensions":["html","htm"],"CFBundleTypeIconFile":"icon.icns","CFBundleTypeName":"HTML Presentation","CFBundleTypeRole":"Editor","LSHandlerRank":"Alternate"}]' "$INFO"
plutil -remove ElectronAsarIntegrity "$INFO" 2>/dev/null || true   # it describes default_app.asar, which is not shipped

helper() { # helper "" helper;  helper " (GPU)" helper.GPU
  local from="$C/Frameworks/Electron Helper$1.app" to="$C/Frameworks/$NAME Helper$1.app"
  mv "$from" "$to"
  mv "$to/Contents/MacOS/Electron Helper$1" "$to/Contents/MacOS/$NAME Helper$1"
  local p="$to/Contents/Info.plist"
  set_string "$p" CFBundleExecutable "$NAME Helper$1"
  set_string "$p" CFBundleName "$NAME Helper$1"
  set_string "$p" CFBundleDisplayName "$NAME Helper$1"
  set_string "$p" CFBundleIdentifier "$BUNDLE_ID.$2"
  set_string "$p" CFBundleShortVersionString "$VERSION"
  set_string "$p" CFBundleVersion "$BUILD"
}
helper "" helper
helper " (GPU)" helper.GPU
helper " (Renderer)" helper.Renderer
helper " (Plugin)" helper.Plugin
rm -rf "$C/Library"   # Electron's login helper: the app has no login item
rm -f "$C/Resources/default_app.asar" "$C/Resources/electron.icns"

# the icon
ICONSET="$WORK/icon.iconset"
mkdir "$ICONSET"
for s in 16 32 128 256 512; do
  sips -z $s $s build/icon.png --out "$ICONSET/icon_${s}x${s}.png" >/dev/null
  sips -z $((s * 2)) $((s * 2)) build/icon.png --out "$ICONSET/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns -o "$C/Resources/icon.icns" "$ICONSET"

# the app's code: plain files (it has no modules of its own), which Electron loads from Resources/app
mkdir "$C/Resources/app"
cp main.js preload.js remote.js package.json "$C/Resources/app/"

# ---------------------------------------------------------------- the bundled Python
if [ -z "$KEEP_PYTHON" ] || [ ! -x build/python/bin/python3 ]; then
  bash scripts/bundle-python.sh
fi
PYDIR="$C/Resources/python"
cp -Rp build/python "$PYDIR"   # -p: a .pyc is only used while its .py has the time it was compiled at
PY="$PYDIR/bin/python3"
PYEXE="$PYDIR/bin/$(readlink "$PY")"
PYLIB="$(echo "$PYDIR"/lib/python3.*)"
if [ -n "$KEEP_PYTHON" ]; then
  uv pip install --quiet --python "$PY" --break-system-packages --no-cache --no-deps --reinstall "$REPO"
  find "$PYLIB/site-packages/keyhtml" -name '__pycache__' -type d -prune -exec rm -rf {} +
  "$PY" -I -B -m compileall -q "$PYLIB/site-packages/keyhtml" >/dev/null
fi
cp build/THIRD-PARTY.txt "$C/Resources/THIRD-PARTY.txt"
cp "$WORK/electron/LICENSE" "$C/Resources/LICENSE.electron.txt"
cp "$WORK/electron/LICENSES.chromium.html" "$C/Resources/LICENSES.chromium.html"
# The App Store's checks refuse an app in which the string "itms-services" occurs: it is one of the
# URL schemes urllib.parse knows (CPython's own --with-app-store-compliance build removes it this way).
sed -i '' "s/, *'itms-services'//" "$PYLIB/urllib/parse.py"
"$PY" -I -B -m compileall -q -f "$PYLIB/urllib/parse.py" >/dev/null
# The sandbox does not let Python open the system's mime.types files, and the mimetypes module stops at
# the first one it may not read (the server would not start). It gets this Mac's file to read instead
# (public domain, as the file says), so that files have the types they have in the ordinary build.
cp /etc/apache2/mime.types "$PYLIB/site-packages/mime.types"
cat > "$PYLIB/site-packages/sitecustomize.py" <<'PYTHON'
"""keyhtml, Mac App Store build (desktop/scripts/build-mas.sh): the App Sandbox keeps Python from the
system's mime.types files; the mimetypes module reads the copy next to this file instead."""
import mimetypes
import os

mimetypes.knownfiles[:] = [os.path.join(os.path.dirname(__file__), "mime.types")]
PYTHON
"$PY" -I -B -m compileall -q "$PYLIB/site-packages/sitecustomize.py" >/dev/null
# nor may it hold object files and static libraries; and it need not say where it was built
find "$PYDIR" -type f \( -name '*.o' -o -name '*.a' \) -delete
rm -f "$PYDIR"/bin/python3*-config "$PYLIB"/site-packages/keyhtml-*.dist-info/direct_url.json
"$PY" -I -B -c "
import os, urllib.parse, keyhtml, pymupdf, PIL
assert 'itms-services' not in urllib.parse.uses_netloc and urllib.parse.__cached__.endswith('.pyc')
import mimetypes
assert [os.path.basename(os.path.dirname(f)) for f in mimetypes.knownfiles] == ['site-packages'] and mimetypes.guess_type('a.webp')[0] == 'image/webp'
print('python: keyhtml %s, PyMuPDF %s, Pillow %s' % (keyhtml.__version__, pymupdf.VersionBind, PIL.__version__))"
if grep -rqa "itms-services" "$APP"; then
  echo "the string itms-services is still in the app:" >&2; grep -rla "itms-services" "$APP" >&2; exit 1
fi

# ---------------------------------------------------------------- signing, from the inside out
# Every Mach-O file gets a signature; executables also get the entitlements that put them in the
# sandbox: the app its own, everything else "inherit". No hardened runtime (the App Store does not ask
# for it, and Electron's Mac App Store entitlements are written for a build without it). No timestamp:
# for distribution, Xcode signs the archive again (scripts/testflight.sh).
xattr -cr "$APP"   # what the Finder or a file-sync service hung on the files copied in
ENT="$WORK/entitlements.plist"
sed "s/TEAM_ID\.BUNDLE_ID/$TEAM.$BUNDLE_ID/" build/entitlements.mas.plist > "$ENT"
INHERIT=build/entitlements.mas.inherit.plist
sign() {
  local log
  log="$(codesign --force --timestamp=none --sign "$IDENTITY" "$@" 2>&1)" || { echo "$log" >&2; return 1; }
}
machos() { # the Mach-O files under a folder
  find "$1" -type f -exec sh -c 'for f; do case "$(xxd -p -l 4 "$f")" in cffaedfe|cafebabe|cafebabf) echo "$f";; esac; done' sh {} +
}
FW="$C/Frameworks/Electron Framework.framework"
LIBS=()
while IFS= read -r f; do
  [ "$f" = "$PYEXE" ] || LIBS+=("$f")
done < <(machos "$PYDIR"; machos "$FW/Versions/A/Libraries")
echo "signing ${#LIBS[@]} libraries, Python, Electron and $NAME.app ($BUNDLE_ID, team $TEAM, build $BUILD)"
sign "${LIBS[@]}"
sign --identifier "$BUNDLE_ID.python" --entitlements "$INHERIT" "$PYEXE"
sign "$FW"
for h in "$C/Frameworks/$NAME Helper"*.app; do sign --entitlements "$INHERIT" "$h"; done
sign --entitlements "$ENT" "$APP"

codesign --verify --deep --strict "$APP"
while IFS= read -r f; do
  codesign --verify "$f" 2>/dev/null || { echo "not signed: $f" >&2; exit 1; }
done < <(machos "$APP")
du -sh "$APP" | cut -f1
echo "$APP"
