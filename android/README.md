# Bol Khata OG — offline Android APK

`dist/Bolkhata-Og.apk` is a self-contained Android app (package `com.bolkhata.og`,
label **Bol Khata OG**, Android 7 / API 24+, ~368 KB).

It bundles the same web app (`index.html`, `app/`, `lib/`, `styles/`, `icons/`)
in `assets/www` and serves it from a tiny loopback-only HTTP server on
`127.0.0.1` inside the app. Loading from `http://127.0.0.1` keeps ES modules,
IndexedDB, service workers and the microphone on a secure origin without any
internet connection.

## What works offline

- Typing entries, nickname matching, customer history, totals, reports
- Bank cashflow CSV (saved to Downloads via the native bridge)
- Backup export/import (export saved to Downloads via the bridge)
- Local login/password, lock screen and voice-entry password gate
- Photo selection for the paper-ledger scan; the scan itself needs internet and
  your own Gemini or OpenAI key

## Voice in the APK

Android WebView does not ship the browser `SpeechRecognition` engine. So the
free "Browser voice" engine is unavailable inside the APK — typing works, and
cloud voice works if you add your own Groq / Gemini / OpenAI / OpenCode key in
Settings → Voice and AI (WebView grants microphone access and the app records
with `MediaRecorder`). **OpenCode needs its local proxy** (`npm run opencode-proxy`);
set the proxy URL in Settings to an address the phone can reach. Spoken replies
use Android's WebView `speechSynthesis`. The APK requests only `INTERNET` and
`RECORD_AUDIO`.

## Build

Requirements: Android SDK build-tools 36.0.0 + platform `android-36`, JDK 11+
(`javac`, `keytool`), `zip`. No Gradle, Android Studio or internet downloads.

```bash
ANDROID_HOME="$HOME/Android/Sdk" ./android/build.sh
# -> dist/Bolkhata-Og.apk (signed with ~/.android/debug.keystore)
```

The script:

1. copies the web app into `android/build/assets/www`
2. compiles resources and links the base APK with `aapt2`
3. compiles `MainActivity.java` with `javac`, dexes with `d8`
4. adds `classes.dex`, zipaligns and signs with `apksigner`

## Install

```bash
adb install -r dist/Bolkhata-Og.apk
```

or copy the APK to the phone and allow install from unknown sources.

## Notes

- Saves go to **Downloads** on Android 10+ (MediaStore) or the app's external
  Downloads folder on older versions, and a toast shows the path/name.
- The local server binds only to `127.0.0.1` and reads only `assets/www`;
  `..` paths are rejected.
- `android/build/` is generated and ignored by git. The debug keystore is local
  (`~/.android/debug.keystore`) and is not committed.
