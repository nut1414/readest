#!/usr/bin/env bash
# Local ARM64 release. The personal signing key stays outside the checkout.
set -euo pipefail
cd "$(dirname "$0")/.."
: "${ANDROID_HOME:?Set ANDROID_HOME to the Android SDK directory}"
export NDK_HOME="${NDK_HOME:-$ANDROID_HOME/ndk/28.2.13676358}"
export ORG_GRADLE_PROJECT_migakuSideload=true
tools="$ANDROID_HOME/build-tools/36.0.0"
android=src-tauri/gen/android
version=$(node -p "require('./package.json').version")
out="../../dist/Readest-Migaku-$version-arm64.apk"
keys="$HOME/.android/readest-migaku"
if [ ! -x "$tools/apksigner" ] || [ ! -d "$NDK_HOME" ]; then
  echo "Install Android build-tools 36.0.0 and NDK 28.2.13676358" >&2
  exit 1
fi
if [ -e "$android/keystore.properties" ]; then
  echo "The Android project already has a signing configuration. Use a checkout without it." >&2
  exit 1
fi
rustup target add aarch64-linux-android
[ -d public/vendor/pdfjs ] || pnpm setup-vendors
if [ ! -x "$android/gradlew" ]; then
  # Tauri regenerates the platform, including tracked customizations.
  # Keep a copy and restore the originals even if initialization fails.
  backup=$(mktemp -d)
  mv "$android" "$backup/android"
  restore_android() {
    mkdir -p "$android"
    cp -R "$backup/android/." "$android/"
    rm -rf "$backup"
  }
  trap restore_android EXIT
  pnpm tauri android init --ci
  pnpm tauri icon ../../data/icons/readest-book.png -o "$backup/icons"
  cp -R "$backup/icons/android/." "$android/app/src/main/res/"
  restore_android
  trap - EXIT
fi
# Reuse the same static export for a paired iOS and Android release.
if [ "${1:-}" != "--reuse-frontend" ]; then
  NEXT_PUBLIC_BUNDLED_JAPANESE=1 pnpm build
  node --max-old-space-size=4096 scripts/build-japanese.mjs
fi
test -s out/index.html
test -s out/japanese/jmdict/index.json
test -s out/japanese/jmnedict/index.json
pnpm tauri android build --ci --apk -t aarch64 -c '{"build":{"beforeBuildCommand":""}}'
apk="$android/app/build/outputs/apk/universal/release/app-universal-release-unsigned.apk"
"$tools/aapt" dump badging "$apk" | grep "^package: name='com.bilingify.readest.migaku'"
(
  umask 077
  mkdir -p "$keys"
  if [ ! -e "$keys/release.p12" ] && [ ! -e "$keys/password" ]; then
    openssl rand -hex 32 > "$keys/password"
    keytool -genkeypair -keystore "$keys/release.p12" -storetype PKCS12 \
      -alias readest-migaku -keyalg RSA -keysize 3072 -validity 10000 \
      -storepass:file "$keys/password" -dname "CN=Readest Migaku Sideload"
  fi
)
mkdir -p ../../dist
"$tools/zipalign" -c -P 16 4 "$apk"
"$tools/apksigner" sign --ks "$keys/release.p12" --ks-pass "file:$keys/password" \
  --v4-signing-enabled false --out "$out" "$apk"
"$tools/apksigner" verify --verbose "$out"
echo "$out"
