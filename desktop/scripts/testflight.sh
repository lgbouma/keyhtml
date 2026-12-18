#!/bin/sh
# Builds the Mac app for the App Store, archives it and uploads it to TestFlight, as
# mobile/tools/testflight.sh does for the iPhone app. Once Apple has processed the build
# (a few minutes), it appears in the TestFlight app on a tester's Mac.
#
# Usage: desktop/scripts/testflight.sh            build, archive and upload
#        desktop/scripts/testflight.sh --archive  build and archive only (checks that it assembles and signs)
#
# TestFlight takes only sandboxed Mac App Store builds: scripts/build-mas.sh assembles that
# flavour of the app (it needs uv, and no Node), and this script wraps it in an Xcode archive.
# Signing and the upload use the Apple account that Xcode is signed in to
# (Xcode > Settings > Accounts), with automatic signing for the team in mobile/project.yml
# (or DEVELOPMENT_TEAM). The Mac app has the iPhone app's bundle id, io.github.lgbouma.keyhtml,
# so both are one app in App Store Connect. That app must have the macOS platform added to it.
set -e
cd "$(dirname "$0")/.."

TEAM="${DEVELOPMENT_TEAM:-$(sed -n 's/^ *DEVELOPMENT_TEAM: *\([A-Z0-9]\{10\}\).*/\1/p' ../mobile/project.yml 2>/dev/null | head -1)}"
[ -n "$TEAM" ] || { echo "no DEVELOPMENT_TEAM in the environment or in mobile/project.yml" >&2; exit 1; }
BUNDLE_ID="$(plutil -extract build.appId raw -o - package.json)"
NAME="$(plutil -extract productName raw -o - package.json)"
# The app has the version of keyhtml itself.
VERSION="$(sed -n 's/^__version__ *= *"\(.*\)"/\1/p' ../keyhtml/__init__.py)"
[ -n "$VERSION" ] || { echo "no version in keyhtml/__init__.py" >&2; exit 1; }

# Each upload needs a build number higher than the last one.
BUILD="$(date +%Y%m%d%H%M)"
OUT="${TMPDIR:-/tmp}/keyhtml-testflight-mac-$BUILD"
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

# The signature made here only has to carry each program's entitlements (the sandbox): the export
# signs everything again for distribution. The "Apple Development" certificate if there is one,
# else ad hoc.
SIGNER="$(security find-identity -v -p codesigning 2>/dev/null | sed -n 's/^ *[0-9]*) \([0-9A-F]\{40\}\) "\(Apple Development: .*\)"$/\1 \2/p' | head -1)"
[ -z "$KEYHTML_SIGN_ADHOC" ] || SIGNER=""
IDENTITY="${SIGNER%% *}"
SIGNER_NAME="${SIGNER#* }"

# An Xcode archive is a folder: the app under Products/Applications, and an Info.plist that says what it is.
# The app is assembled there, not in dist/: a sandboxed app with the real bundle id is not left where
# the Finder could take it for the keyhtml to open presentations with.
ARCHIVE="$OUT/$NAME.xcarchive"
echo "building $NAME $VERSION, build $BUILD"
bash scripts/build-mas.sh --team "$TEAM" --bundle-id "$BUNDLE_ID" --build "$BUILD" --identity "${IDENTITY:--}" \
  --out "$ARCHIVE/Products/Applications" \
  > "$OUT/build.log" 2>&1 || { tail -15 "$OUT/build.log"; echo "full log: $OUT/build.log" >&2; exit 1; }

echo "archiving"
cat > "$ARCHIVE/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>ApplicationProperties</key>
	<dict>
		<key>ApplicationPath</key><string>Applications/$NAME.app</string>
		<key>Architectures</key><array><string>arm64</string></array>
		<key>CFBundleIdentifier</key><string>$BUNDLE_ID</string>
		<key>CFBundleShortVersionString</key><string>$VERSION</string>
		<key>CFBundleVersion</key><string>$BUILD</string>
		<key>SigningIdentity</key><string>${SIGNER_NAME:--}</string>
		<key>Team</key><string>$TEAM</string>
	</dict>
	<key>ArchiveVersion</key><integer>2</integer>
	<key>CreationDate</key><date>$(date -u +%Y-%m-%dT%H:%M:%SZ)</date>
	<key>Name</key><string>$NAME</string>
	<key>SchemeName</key><string>$NAME</string>
</dict>
</plist>
PLIST
plutil -lint "$ARCHIVE/Info.plist" > /dev/null
codesign --verify --deep --strict "$ARCHIVE/Products/Applications/$NAME.app" || { echo "the archived app does not verify" >&2; exit 1; }

if [ "$1" = "--archive" ]; then
  echo "archived: $ARCHIVE"
  exit 0
fi

echo "uploading"
xcodebuild -exportArchive -archivePath "$ARCHIVE" \
  -exportOptionsPlist "$OUT/export.plist" -exportPath "$OUT/export" \
  -allowProvisioningUpdates > "$OUT/export.log" 2>&1 || {
    if grep -qE "App record with bundle identifier|Error Downloading App Information" "$OUT/export.log"; then
      echo "The app is not in App Store Connect yet. Create it once (appstoreconnect.apple.com >" >&2
      echo "Apps > + > New App: iOS and macOS, bundle id $BUNDLE_ID, any free name and SKU), then run this again." >&2
    else
      grep -E "error:|Error" "$OUT/export.log" | sort -u | head -20
      echo "If Apple refused the upload, check that the app in App Store Connect has the macOS" >&2
      echo "platform (appstoreconnect.apple.com > Apps > keyhtml > Add Platform > macOS)." >&2
    fi
    echo "full log: $OUT/export.log" >&2
    exit 1
  }

echo "uploaded build $BUILD; it shows up in TestFlight once Apple has processed it"
