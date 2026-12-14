#!/usr/bin/env bash
set -euo pipefail

# scripts/build-android.sh — Automated Android AAB & APK packaging and release signing
# Usage: ./scripts/build-android.sh [--apk | --aab]

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
WEB_DIR="${PROJECT_ROOT}/apps/web"
ANDROID_DIR="${WEB_DIR}/android"
DECISIONS_FILE="${PROJECT_ROOT}/DECISIONS.md"
BUILD_MODE="aab" # Default to Google Play Store Android App Bundle (.aab)

if [[ "${1:-}" == "--apk" ]]; then
  BUILD_MODE="apk"
elif [[ "${1:-}" == "--aab" ]]; then
  BUILD_MODE="aab"
fi

echo "=== dp Ledger Track: Android Packaging Pipeline [Mode: ${BUILD_MODE^^}] ==="

# 1. Enforce strict configuration of PUBLIC_API_BASE for native builds
if [[ -z "${PUBLIC_API_BASE:-}" ]]; then
  echo "ERROR: PUBLIC_API_BASE environment variable is mandatory for native builds (e.g. https://api.cosmo-ledger.com)." >&2
  echo "Aborting build to prevent shipping an application with an unresolvable backend." >&2
  exit 1
fi

echo "API Base URL configured: ${PUBLIC_API_BASE}"

# 1b. The Supabase origin is baked into the bundle the same way, and `.env.local`
# carries the local stack (`http://127.0.0.1:54321`). A release build carrying that
# origin cannot sign in on a phone: every auth call resolves to the handset's own
# loopback. Require an explicitly configured, non-loopback, HTTPS origin.
if [[ -z "${PUBLIC_SUPABASE_URL:-}" || -z "${PUBLIC_SUPABASE_ANON_KEY:-}" ]]; then
  echo "ERROR: PUBLIC_SUPABASE_URL and PUBLIC_SUPABASE_ANON_KEY are mandatory for native builds." >&2
  echo "Set them to the hosted project before building; .env.local holds the local stack values." >&2
  exit 1
fi
if [[ "${PUBLIC_SUPABASE_URL}" =~ ^https?://(localhost|127\.0\.0\.1|\[::1\])(:|/|$) ]]; then
  echo "ERROR: PUBLIC_SUPABASE_URL points at loopback ('${PUBLIC_SUPABASE_URL}')." >&2
  echo "A release APK must bake the hosted Supabase origin, not the local dev stack." >&2
  exit 1
fi
echo "Supabase origin configured: ${PUBLIC_SUPABASE_URL}"

# 2. Gate production store release on AGENTS.md Rule 20
# DECISIONS.md convention (CLT-D-022): each of Q1-Q4 needs a marker line of the form
#   Q1: Status: CONFIRMED
# written by Owner Zia before an .aab (store) build is allowed. APK builds for
# local hardware testing are not gated.
if [[ "${BUILD_MODE}" == "aab" ]]; then
  echo "Verifying AGENTS.md Rule 20 precondition: Owner confirmation of Q1-Q4..."
  for qn in Q1 Q2 Q3 Q4; do
    if ! grep -Eq "^#*\s*${qn}.*Status: CONFIRMED" "${DECISIONS_FILE}"; then
      echo "ERROR: AGENTS.md Rule 20 violation: ${qn} is not confirmed in DECISIONS.md" >&2
      echo "(expected a marker line like '${qn}: Status: CONFIRMED')." >&2
      echo "Owner Zia must confirm business rules Q1-Q4 prior to production store release." >&2
      exit 1
    fi
  done
  echo "AGENTS.md Rule 20 confirmed: All baseline policies approved by Owner."
fi

# 3. Check Java JDK version (JDK 17 or JDK 21)
JAVA_VER=$(javac -version 2>&1 | awk '{print $2}')
echo "Java compiler detected: ${JAVA_VER}"

# 4. Compile static web distribution using adapter-static
echo "Compiling static SvelteKit distribution for Android container..."
export CAPACITOR_BUILD="true"
pnpm --filter @clt/web build

# Verify build output exists
if [[ ! -f "${WEB_DIR}/build/index.html" ]]; then
  echo "ERROR: Static build output not found at ${WEB_DIR}/build/index.html" >&2
  exit 1
fi

# 4b. Keep the downloadable APK out of the app bundle (CLT-T-102).
# `static/downloads/` holds the APK the website hands out, and the static build copies
# `static/` wholesale into `build/`. Packaged as-is, that nests the whole 28 MB APK
# inside the app (the download page is never reachable from inside the shell anyway),
# so every APK file is dropped here and the build fails if one survives.
echo "Removing downloadable APKs from the app bundle..."
mapfile -t BUNDLED_APKS < <(find "${WEB_DIR}/build" -type f -iname '*.apk' -print)
if (( ${#BUNDLED_APKS[@]} > 0 )); then
  printf '  dropping %s\n' "${BUNDLED_APKS[@]#${WEB_DIR}/}"
  rm -f -- "${BUNDLED_APKS[@]}"
fi
if [[ -n "$(find "${WEB_DIR}/build" -type f -iname '*.apk' -print -quit)" ]]; then
  echo "ERROR: an .apk file is still present under ${WEB_DIR}/build" >&2
  exit 1
fi

# 4c. Prove the configured backends actually reached the bundle. A SPA that ships
# without them silently falls back to relative paths and cannot authenticate.
if ! grep -rqF -- "${PUBLIC_API_BASE}" "${WEB_DIR}/build"; then
  echo "ERROR: PUBLIC_API_BASE ('${PUBLIC_API_BASE}') is not present in the built bundle." >&2
  exit 1
fi
if ! grep -rqF -- "${PUBLIC_SUPABASE_URL}" "${WEB_DIR}/build"; then
  echo "ERROR: PUBLIC_SUPABASE_URL ('${PUBLIC_SUPABASE_URL}') is not present in the built bundle." >&2
  exit 1
fi
echo "Baked backends verified in the bundle: API ${PUBLIC_API_BASE}, Supabase ${PUBLIC_SUPABASE_URL}"

# 4d. The receipt PDF embeds this font (CLT-T-105). jsPDF reads TrueType, so the woff2
# the screens use is not enough; without the TTF in the bundle the PDF loses its text.
if [[ ! -f "${WEB_DIR}/build/fonts/NotoSansBengali-Regular.ttf" ]]; then
  echo "ERROR: apps/web/static/fonts/NotoSansBengali-Regular.ttf is missing from the bundle." >&2
  echo "The receipt PDF embeds it; without it the receipt cannot print Bangla." >&2
  exit 1
fi
echo "Receipt font verified in the bundle: fonts/NotoSansBengali-Regular.ttf"

# 5. Initialize Android container if not present
cd "${WEB_DIR}"
if [[ ! -d "${ANDROID_DIR}" ]]; then
  echo "Initializing Capacitor Android native container..."
  pnpm exec cap add android
fi

# 6. Generate adaptive icons and splash assets (AFTER container exists).
# The repo's own generator writes the 108dp adaptive layers with no inset; the
# @capacitor/assets CLI emits 48-192 px layers with a 16.7% inset on the
# background, which leaves a transparent ring inside the mask.
if [[ -f "${WEB_DIR}/assets/icon.png" && -f "${WEB_DIR}/assets/splash.png" ]]; then
  echo "Generating adaptive launcher icons and splash screens..."
  python3 "${PROJECT_ROOT}/scripts/generate-android-assets.py"
fi

# 7. Apply AndroidManifest.xml template
echo "Applying native Android manifest configuration..."
cp "${WEB_DIR}/android-config/AndroidManifest.xml" "${ANDROID_DIR}/app/src/main/AndroidManifest.xml"

# 7b. Repair the shell identity (app_name label, debug cleartext, Android 12 splash
# theme) from the committed config, because `cap sync` does not rewrite those files.
echo "Repairing the Android shell identity..."
node "${WEB_DIR}/scripts/prepare-android.mjs"

# 8. Synchronize web assets and native plugins
echo "Synchronizing web assets and plugins to Android project..."
pnpm exec cap sync android

# 8a. Prove the copy Capacitor packaged carries no APK either.
if [[ -n "$(find "${ANDROID_DIR}/app/src/main/assets" -type f -iname '*.apk' -print -quit 2>/dev/null)" ]]; then
  echo "ERROR: an .apk file was packaged into ${ANDROID_DIR}/app/src/main/assets" >&2
  exit 1
fi

# 8b. The receipt's "Share PDF" button only works if `cap sync` registered both
# plugins in the native project. They arrive from apps/web/package.json, so a dropped
# dependency is caught here instead of on the phone.
PLUGINS_JSON="${ANDROID_DIR}/app/src/main/assets/capacitor.plugins.json"
for plugin in Share Filesystem; do
  if ! grep -q "${plugin}Plugin" "${PLUGINS_JSON}"; then
    echo "ERROR: the ${plugin} plugin is not registered in ${PLUGINS_JSON}" >&2
    echo "Check that @capacitor/$(echo "${plugin}" | tr '[:upper:]' '[:lower:]') is a dependency, then re-run cap sync." >&2
    exit 1
  fi
done
echo "Receipt share plugins registered: Share, Filesystem"

# 8c. Stamp the version. `android/` is generated and git-ignored, so the release
# version cannot live in a committed edit to app/build.gradle: the caller passes
# ANDROID_VERSION_CODE / ANDROID_VERSION_NAME (see docs/runbooks/APK_RELEASE.md).
GRADLE_FILE="${ANDROID_DIR}/app/build.gradle"
if [[ -n "${ANDROID_VERSION_CODE:-}" ]]; then
  if [[ ! "${ANDROID_VERSION_CODE}" =~ ^[0-9]+$ ]]; then
    echo "ERROR: ANDROID_VERSION_CODE must be a positive integer, got '${ANDROID_VERSION_CODE}'" >&2
    exit 1
  fi
  sed -i -E "s/^([[:space:]]*versionCode[[:space:]]+).*/\1${ANDROID_VERSION_CODE}/" "${GRADLE_FILE}"
fi
if [[ -n "${ANDROID_VERSION_NAME:-}" ]]; then
  sed -i -E "s/^([[:space:]]*versionName[[:space:]]+).*/\1\"${ANDROID_VERSION_NAME}\"/" "${GRADLE_FILE}"
fi
echo "Android version: $(grep -E '^[[:space:]]*(versionCode|versionName)' "${GRADLE_FILE}" | tr -s ' ' | tr '\n' ' ')"

# 9. Execute Gradle compilation
cd "${ANDROID_DIR}"
if [[ "${BUILD_MODE}" == "aab" ]]; then
  echo "Building Google Play Android App Bundle (.aab)..."
  ./gradlew bundleRelease

  AAB_OUTPUT="${ANDROID_DIR}/app/build/outputs/bundle/release/app-release.aab"
  if [[ ! -f "${AAB_OUTPUT}" ]]; then
    echo "ERROR: AAB output file not generated at ${AAB_OUTPUT}" >&2
    exit 1
  fi

  # Sign AAB if keystore credentials are provided
  if [[ -n "${RELEASE_KEYSTORE_PATH:-}" && -f "${RELEASE_KEYSTORE_PATH}" ]]; then
    echo "Signing Android App Bundle with release keystore..."
    jarsigner -verbose -sigalg SHA256withRSA -digestalg SHA-256 \
      -keystore "${RELEASE_KEYSTORE_PATH}" \
      -storepass:env RELEASE_KEYSTORE_PASSWORD \
      -keypass:env RELEASE_KEY_PASSWORD \
      "${AAB_OUTPUT}" "${RELEASE_KEY_ALIAS}"
    echo "AAB signing complete."
  else
    echo "NOTICE: Keystore credentials not provided; generated unsigned AAB at ${AAB_OUTPUT}."
  fi

  echo "SUCCESS: Android App Bundle ready for Google Play Console submission: ${AAB_OUTPUT}"
  sha256sum "${AAB_OUTPUT}"
else
  echo "Building release APK for physical hardware testing..."
  ./gradlew assembleRelease

  UNSIGNED_APK="${ANDROID_DIR}/app/build/outputs/apk/release/app-release-unsigned.apk"
  SIGNED_APK="${ANDROID_DIR}/app/build/outputs/apk/release/app-release-signed.apk"

  if [[ ! -f "${UNSIGNED_APK}" ]]; then
    echo "ERROR: APK output file not generated at ${UNSIGNED_APK}" >&2
    exit 1
  fi

  if [[ -n "${RELEASE_KEYSTORE_PATH:-}" && -f "${RELEASE_KEYSTORE_PATH}" ]]; then
    echo "Signing APK via apksigner..."
    apksigner sign --ks "${RELEASE_KEYSTORE_PATH}" \
      --ks-pass "env:RELEASE_KEYSTORE_PASSWORD" \
      --ks-key-alias "${RELEASE_KEY_ALIAS}" \
      --key-pass "env:RELEASE_KEY_PASSWORD" \
      --out "${SIGNED_APK}" "${UNSIGNED_APK}"
    # 10. A signed APK must not ship another APK inside its assets.
    if unzip -Z1 "${SIGNED_APK}" | grep -qiE '\.apk$'; then
      echo "ERROR: the signed APK contains a nested .apk:" >&2
      unzip -Z1 "${SIGNED_APK}" | grep -iE '\.apk$' >&2
      exit 1
    fi
    echo "Nested-APK check: no .apk inside ${SIGNED_APK##*/}."
    echo "SUCCESS: Signed APK ready for installation: ${SIGNED_APK}"
    sha256sum "${SIGNED_APK}"
  else
    echo "SUCCESS: Unsigned APK generated at ${UNSIGNED_APK}"
    sha256sum "${UNSIGNED_APK}"
  fi
fi
