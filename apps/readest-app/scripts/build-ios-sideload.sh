#!/usr/bin/env bash
# Builds an unsigned Readest IPA for sideloading (Sideloadly, AltStore, ...).
# The sideloading tool signs it with your own Apple ID.
#
# Needs Xcode, Rust with the aarch64-apple-ios target, xcodegen and cocoapods
# (brew install xcodegen cocoapods). Run from apps/readest-app.
set -euo pipefail

cd "$(dirname "$0")/.."
VERSION=$(node -p "require('./package.json').version")
APPLE=src-tauri/gen/apple
# Upstream may ship several fixes without changing the marketing version.
# Increment this independently for each published iOS revision.
IOS_BUILD_NUMBER=${IOS_BUILD_NUMBER:-1}
if ! [[ "$IOS_BUILD_NUMBER" =~ ^[1-9][0-9]{0,3}$ ]]; then
  echo "IOS_BUILD_NUMBER must be a positive integer up to 9999" >&2
  exit 1
fi
OUT=../../dist/Readest-Migaku-$VERSION-build$IOS_BUILD_NUMBER-unsigned.ipa

rustup target add aarch64-apple-ios >/dev/null

[ -d public/vendor/pdfjs ] || pnpm setup-vendors

# Committed files this script rewrites and then restores with git; refuse to
# run over uncommitted edits to them.
STAMPED=("$APPLE/Readest.xcodeproj/project.pbxproj" "$APPLE/ShareExtension/Info.plist")
require_clean() {
  if [ -n "$(git status --porcelain -- "$@")" ]; then
    echo "Uncommitted changes in $* would be overwritten; commit or stash them first." >&2
    exit 1
  fi
}
require_clean "${STAMPED[@]}"
RESTORE=("${STAMPED[@]}")
# Put them back however the script ends, a failed build included.
trap 'git checkout -- "${RESTORE[@]}"' EXIT

# The generated iOS files are gitignored; create them once, then put back the
# committed project files that `ios init` rewrites.
if [ ! -d "$APPLE/Sources" ]; then
  require_clean src-tauri/gen src-tauri/icons
  RESTORE+=(src-tauri/gen src-tauri/icons)
  CI=true pnpm tauri ios init --ci
  pnpm tauri icon ../../data/icons/readest-book.png
  git checkout -- src-tauri/gen src-tauri/icons
fi

# The committed project.yml reads a hand-kept Info.plist that `ios init` does
# not write; Tauri merges src-tauri/Info-ios.plist into it at build time.
if [ ! -f "$APPLE/Readest_iOS/Info.plist" ]; then
  cat > "$APPLE/Readest_iOS/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>CFBundleDevelopmentRegion</key><string>\$(DEVELOPMENT_LANGUAGE)</string>
	<key>CFBundleExecutable</key><string>\$(EXECUTABLE_NAME)</string>
	<key>CFBundleIdentifier</key><string>\$(PRODUCT_BUNDLE_IDENTIFIER)</string>
	<key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
	<key>CFBundleName</key><string>\$(PRODUCT_NAME)</string>
	<key>CFBundlePackageType</key><string>\$(PRODUCT_BUNDLE_PACKAGE_TYPE)</string>
	<key>CFBundleShortVersionString</key><string>$VERSION</string>
	<key>CFBundleVersion</key><string>$VERSION</string>
	<key>LSRequiresIPhoneOS</key><true/>
	<key>UILaunchStoryboardName</key><string>LaunchScreen</string>
	<key>UIRequiredDeviceCapabilities</key><array><string>arm64</string><string>metal</string></array>
	<key>UISupportedInterfaceOrientations</key>
	<array>
		<string>UIInterfaceOrientationPortrait</string>
		<string>UIInterfaceOrientationLandscapeLeft</string>
		<string>UIInterfaceOrientationLandscapeRight</string>
	</array>
	<key>UISupportedInterfaceOrientations~ipad</key>
	<array>
		<string>UIInterfaceOrientationPortrait</string>
		<string>UIInterfaceOrientationPortraitUpsideDown</string>
		<string>UIInterfaceOrientationLandscapeLeft</string>
		<string>UIInterfaceOrientationLandscapeRight</string>
	</array>
</dict>
</plist>
EOF
fi

# Reuse the same static export for a paired Android and iOS release.
if [ "${1:-}" != "--reuse-frontend" ]; then
  NEXT_PUBLIC_BUNDLED_JAPANESE=1 pnpm build
  node --max-old-space-size=4096 scripts/build-japanese.mjs
fi
test -s out/index.html
test -s out/japanese/jmdict/index.json
test -s out/japanese/jmnedict/index.json
# Frontend is built above; skip the Sentry source map upload in beforeBuildCommand.
CI=true pnpm tauri ios build --ci --no-sign --archive-only -c '{"build":{"beforeBuildCommand":""}}'


WORK=$(mktemp -d)
mkdir "$WORK/Payload"
cp -R "$APPLE/build/Readest_iOS.xcarchive/Products/Applications/Readest.app" "$WORK/Payload/"
# Match both versions in the unsigned copy before sideload signing.
APP="$WORK/Payload/Readest.app"
MARKETING_VERSION=$(plutil -extract CFBundleShortVersionString raw "$APP/Info.plist")
plutil -replace CFBundleVersion -string "$IOS_BUILD_NUMBER" "$APP/Info.plist"
test -f "$APP/PlugIns/ReadestWidget.appex/Info.plist"
test -f "$APP/PlugIns/ShareExtension.appex/Info.plist"
for extension in "$APP"/PlugIns/*.appex; do
  plutil -replace CFBundleVersion -string "$IOS_BUILD_NUMBER" "$extension/Info.plist"
  plutil -replace CFBundleShortVersionString -string "$MARKETING_VERSION" "$extension/Info.plist"
done
(cd "$WORK" && zip -qry app.ipa Payload)
mkdir -p "$(dirname "$OUT")"
mv "$WORK/app.ipa" "$OUT"
rm -rf "$WORK"
echo "Unsigned IPA: $(cd "$(dirname "$OUT")" && pwd)/$(basename "$OUT")"
