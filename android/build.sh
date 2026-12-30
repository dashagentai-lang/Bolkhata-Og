#!/usr/bin/env bash
# Build the offline Android APK without Gradle or Android Studio.
# Needs: Android SDK build-tools + platform (android-36), JDK 11+, keytool, zip.
# Usage: android/build.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ANDROID_HOME="${ANDROID_HOME:-$HOME/Android/Sdk}"
BT_VERSION="${BT_VERSION:-36.0.0}"
PLATFORM="${PLATFORM:-android-36}"
BT="$ANDROID_HOME/build-tools/$BT_VERSION"
ANDROID_JAR="$ANDROID_HOME/platforms/$PLATFORM/android.jar"
HERE="$ROOT/android"
BUILD="$HERE/build"
OUT="$ROOT/dist/Bolkhata-Og.apk"
VERSION_NAME="$(node -p "require('$ROOT/package.json').version" 2>/dev/null || echo 2.2.0)"

if [ ! -x "$BT/aapt2" ] || [ ! -f "$ANDROID_JAR" ]; then
  echo "Android SDK build-tools $BT_VERSION / platform $PLATFORM not found at $ANDROID_HOME" >&2
  exit 1
fi
if ! command -v javac >/dev/null || ! command -v keytool >/dev/null || ! command -v zip >/dev/null; then
  echo "Need javac, keytool and zip on PATH" >&2
  exit 1
fi

rm -rf "$BUILD"
mkdir -p "$BUILD/assets/www" "$BUILD/res/mipmap" "$BUILD/gen" "$BUILD/classes" "$BUILD/dex" "$ROOT/dist"

# 1. Bundle the web app (same files as the PWA, no tests/dev tooling)
cp "$ROOT/index.html" "$ROOT/manifest.webmanifest" "$ROOT/sw.js" "$BUILD/assets/www/"
cp -R "$ROOT/app" "$ROOT/lib" "$ROOT/styles" "$ROOT/icons" "$BUILD/assets/www/"
cp "$ROOT/icons/icon-192.png" "$BUILD/res/mipmap/ic_launcher.png"

# 2. Compile resources and link the base APK
"$BT/aapt2" compile --dir "$BUILD/res" -o "$BUILD/res.zip"
"$BT/aapt2" link \
  -o "$BUILD/base.apk" \
  -I "$ANDROID_JAR" \
  --manifest "$HERE/AndroidManifest.xml" \
  -A "$BUILD/assets" \
  --java "$BUILD/gen" \
  "$BUILD/res.zip" \
  --min-sdk-version 24 \
  --target-sdk-version 36 \
  --version-code 1 \
  --version-name "$VERSION_NAME"

# 3. Compile Java and dex it (paths may contain spaces, so use arrays)
mapfile -d '' JAVA_FILES < <(find "$HERE/src" "$BUILD/gen" -name '*.java' -print0)
javac -encoding UTF-8 -source 8 -target 8 -classpath "$ANDROID_JAR" -d "$BUILD/classes" "${JAVA_FILES[@]}"
mapfile -d '' CLASS_FILES < <(find "$BUILD/classes" -name '*.class' -print0)
"$BT/d8" --lib "$ANDROID_JAR" --min-api 24 --output "$BUILD/dex" "${CLASS_FILES[@]}"
( cd "$BUILD/dex" && zip -q "$BUILD/base.apk" classes.dex )

# 4. Align and sign with a local debug key (not committed)
"$BT/zipalign" -f 4 "$BUILD/base.apk" "$BUILD/aligned.apk"
KEYSTORE="$HOME/.android/debug.keystore"
if [ ! -f "$KEYSTORE" ]; then
  mkdir -p "$HOME/.android"
  keytool -genkeypair -v -keystore "$KEYSTORE" -storepass android -alias androiddebugkey \
    -keypass android -keyalg RSA -keysize 2048 -validity 10000 \
    -dname "CN=Android Debug,O=Android,C=US" >/dev/null
fi
"$BT/apksigner" sign --ks "$KEYSTORE" --ks-pass pass:android --key-pass pass:android \
  --ks-key-alias androiddebugkey --out "$OUT" "$BUILD/aligned.apk"
"$BT/apksigner" verify --verbose "$OUT" | head -4
ls -lh "$OUT"
