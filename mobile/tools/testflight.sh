#!/bin/sh
# Archives the iPhone and iPad app and uploads it to TestFlight. This is the normal way to put a
# new build on the phone: once Apple has processed it (a few minutes), it appears in the
# TestFlight app there. The Mac app goes the same way with desktop/scripts/testflight.sh.
#
# Usage: mobile/tools/testflight.sh            archive and upload
#        mobile/tools/testflight.sh --archive  archive only (checks that it builds and signs)
#
# Signing and the upload use the Apple account that Xcode is signed in to
# (Xcode > Settings > Accounts), with automatic signing for the team in project.yml.
# The app must exist in App Store Connect with the bundle id io.github.lgbouma.keyhtml.
set -e
cd "$(dirname "$0")/.."

TEAM="${DEVELOPMENT_TEAM:-$(sed -n 's/^ *DEVELOPMENT_TEAM: *\([A-Z0-9]\{10\}\).*/\1/p' project.yml | head -1)}"
[ -n "$TEAM" ] || { echo "no DEVELOPMENT_TEAM in project.yml" >&2; exit 1; }
BUNDLE_ID="$(sed -n 's/^ *PRODUCT_BUNDLE_IDENTIFIER: *\([A-Za-z0-9.-]*\) *$/\1/p' project.yml | head -1)"
# The app has the version of keyhtml itself.
VERSION="$(sed -n 's/^__version__ *= *"\(.*\)"/\1/p' ../keyhtml/__init__.py)"
[ -n "$VERSION" ] || { echo "no version in keyhtml/__init__.py" >&2; exit 1; }

# Each upload needs a build number higher than the last one.
BUILD="$(date +%Y%m%d%H%M)"
OUT="${TMPDIR:-/tmp}/keyhtml-testflight-$BUILD"
mkdir -p "$OUT"

cat > "$OUT/export.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>method</key><string>app-store-connect</string>
	<key>destination</key><string>upload</string>
	<key>signingStyle</key><string>automatic</string>
	<key>teamID</key><string>$TEAM</string>
</dict>
</plist>
PLIST

xcodegen generate --quiet
echo "archiving keyhtml $VERSION, build $BUILD"
xcodebuild archive -project Keyhtml.xcodeproj -scheme Keyhtml \
  -configuration Release -destination 'generic/platform=iOS' \
  -archivePath "$OUT/Keyhtml.xcarchive" MARKETING_VERSION="$VERSION" CURRENT_PROJECT_VERSION="$BUILD" \
  DEVELOPMENT_TEAM="$TEAM" -allowProvisioningUpdates > "$OUT/archive.log" 2>&1 || { grep -E "error:" "$OUT/archive.log" | sort -u; echo "full log: $OUT/archive.log" >&2; exit 1; }

if [ "$1" = "--archive" ]; then
  echo "archived: $OUT/Keyhtml.xcarchive"
  exit 0
fi

echo "uploading"
xcodebuild -exportArchive -archivePath "$OUT/Keyhtml.xcarchive" \
  -exportOptionsPlist "$OUT/export.plist" -exportPath "$OUT/export" \
  -allowProvisioningUpdates > "$OUT/export.log" 2>&1 || {
    grep -E "error:|Error" "$OUT/export.log" | sort -u | head -20
    if grep -qE "App record with bundle identifier|Error Downloading App Information" "$OUT/export.log"; then
      echo "If the app is not in App Store Connect yet, create it once (appstoreconnect.apple.com >" >&2
      echo "Apps > + > New App: iOS and macOS, bundle id $BUNDLE_ID, any free name and SKU), then run this again." >&2
    fi
    echo "full log: $OUT/export.log" >&2
    exit 1
  }

echo "uploaded build $BUILD; it shows up in TestFlight once Apple has processed it"
