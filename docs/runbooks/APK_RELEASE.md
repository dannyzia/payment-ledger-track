# APK Release Runbook — dp Ledger Track

How a release-signed Android APK is produced and published. Written for the person who
has to ship `apps/web/static/downloads/dp-ledger-track.apk` again in three months and
does not remember what was done last time (CLT-T-102).

---

## 1. The signing identity

| | |
| --- | --- |
| Keystore | `~/.config/cosmo-ledger/release/clt-release.jks` (mode `600`, directory `700`) |
| Certificate (public) | `~/.config/cosmo-ledger/release/clt-release.crt` |
| Alias | `clt-release` |
| Certificate SHA-256 | `1D:80:54:4B:2A:BA:A7:3C:70:9E:AB:58:1C:09:35:A2:29:ED:8E:37:ED:1E:27:79:6A:A5:77:A9:B7:5A:3A:4F` |
| Password variables | `RELEASE_KEYSTORE_PASSWORD` (store), `RELEASE_KEY_PASSWORD` (key) |
| Other variables | `RELEASE_KEYSTORE_PATH`, `RELEASE_KEY_ALIAS` |

The four `RELEASE_*` variables live in an environment file outside the repository
(`~/.config/cosmo-ledger/release/release-signing.env`, mode `600`) and in the untracked
`.env.local` the build script sources. They are never written to a commit, a brief, a
report, a log or a chat.

**The keystore must never be committed.** `.gitignore` does not protect it: it lives
outside the repository on purpose. Android treats the signing key as the app's identity —
a second key can never update an install of the first, and Play Console refuses uploads
signed with a different key. Losing it means every installed copy must be uninstalled
(and unsynced offline entries lost) before a new build can be installed.

Back both up in **two** physically separate places before publishing a build that
replaces a shipped APK. Each backup must hold, as a unit:

1. `clt-release.jks`
2. `release-signing.env` (the four variables, which is where the passwords are)
3. `clt-release.crt` and the certificate SHA-256 above, so a restored copy can be
   compared without the password

Suggested pair: an encrypted archive in a password manager's file store **and** an
encrypted USB key held off-site. Do not store a backup inside `~/Documents` next to the
working copy, and never in the git working tree.

Verify a restored copy by fingerprint, not by use:

```bash
keytool -list -v -keystore clt-release.jks -alias clt-release | grep SHA256
# must print the 1D:80:54:4B:…:4F fingerprint above
```

---

## 2. Prerequisites

- Android SDK at `/home/zia/android-sdk` (`platforms;android-34`,
  `build-tools;34.0.0`) — not exported by default, the command below sets it.
- `apps/web/android/local.properties` containing `sdk.dir=/home/zia/android-sdk`, or
  `ANDROID_HOME` exported.
- JDK that Gradle 8.2.1 accepts (JDK 17 is the documented safe choice; JDK 21 is what
  the 2026-12 builds used successfully).
- `pnpm install` already done at the repository root.
- The release variables sourced from `.env.local` (section 1).

---

## 3. Build

```bash
cd "/home/zia/Documents/My Projects/Cosmo_Ledger_Track"
export ANDROID_HOME=/home/zia/android-sdk ANDROID_SDK_ROOT=/home/zia/android-sdk
export PATH="$PATH:/home/zia/android-sdk/build-tools/34.0.0:/home/zia/android-sdk/platform-tools"
set -a; . ./.env.local; set +a
unset PUBLIC_DEMO_MODE                      # the app must NOT be the demo build

export ANDROID_VERSION_CODE=3                # integer, increments every release
export ANDROID_VERSION_NAME=1.0.2            # shown in Settings → Apps
export PUBLIC_API_BASE=https://payment-ledger-track.vercel.app
export PUBLIC_DEMO_URL=https://demo.klt.digital-papyrus.com

# The Supabase origin is baked in too. `.env.local` carries the LOCAL stack
# (http://127.0.0.1:54321); a release built with it cannot sign in on a phone, because
# every auth call resolves to the handset's own loopback.
export PUBLIC_SUPABASE_URL=https://tobobydowcglgmpsrxui.supabase.co
export PUBLIC_SUPABASE_ANON_KEY="<anon key from the deployed site's bundle>"

./scripts/build-android.sh --apk
```

`ANDROID_VERSION_CODE` / `ANDROID_VERSION_NAME` are stamped by the script because
`apps/web/android/` is generated and git-ignored: a version bump cannot live in a
committed edit to `app/build.gradle`.

`PUBLIC_API_BASE`, `PUBLIC_SUPABASE_URL` and `PUBLIC_SUPABASE_ANON_KEY` are mandatory and
are baked into the bundle at build time (the anon key is public: it is already in every
deployed page). A phone that is not in Bangladesh still talks to these origins, so they
must be the deployed ones, not the values `.env.local` holds for the local stack. Export
them AFTER sourcing `.env.local` so they win.

Output: `apps/web/android/app/build/outputs/apk/release/app-release-signed.apk`.

The script itself refuses to finish if:

- an `.apk` is still present in `apps/web/build` (the static build copies
  `static/downloads/` wholesale, which would nest the whole APK inside the app), or
- an `.apk` reached `android/app/src/main/assets`, or
- the signed APK contains any nested `.apk`, or
- `PUBLIC_SUPABASE_URL`/`PUBLIC_SUPABASE_ANON_KEY` are unset, or the URL points at
  `localhost` / `127.0.0.1` / `[::1]`, or
- the configured `PUBLIC_API_BASE` or `PUBLIC_SUPABASE_URL` string is absent from the
  built bundle (proof the app actually carries the backends it was built for).

---

## 4. Verify before publishing

```bash
APK=apps/web/android/app/build/outputs/apk/release/app-release-signed.apk

aapt dump badging "$APK" | grep -E "^package|application-label:"
# package com.cosmo.ledgertrack, versionCode 3, versionName 1.0.2,
# application-label 'dp Ledger Track'

aapt dump xmltree "$APK" AndroidManifest.xml | grep -ci debuggable   # must print 0
unzip -Z1 "$APK" | grep -ciE '\.apk$'                                # must print 0

apksigner verify --verbose --print-certs "$APK" | grep -i 'sha-256'
# must start 1d80544b — the same key, or the update path is broken

sha256sum "$APK"; stat -c '%s bytes' "$APK"
```

Then check the built assets (they are what the user actually sees):

```bash
unzip -q "$APK" 'assets/*' -d /tmp/apkassets
A=/tmp/apkassets/assets/public
grep -rlF 'demo.klt.digital-papyrus.com' "$A"                 # present
grep -rlF 'Web-only: not part of the Android app' "$A"        # present
grep -rlF 'DemoLedger2026' "$A"                               # must be empty
grep -rlF 'payment-ledger-track-demo' "$A"                    # must be empty

# The backends the app will actually call (a missing Supabase origin = no sign-in):
grep -rlF 'tobobydowcglgmpsrxui.supabase.co' "$A"             # present
```

The Supabase origin line is the check that matters most in practice: supabase-js
falls back to a loopback URL, so an APK built from the local `.env.local` values
installs, launches and then fails sign-in with `Failed to fetch` on the phone.

`PUBLIC_DEMO_MODE` must not be set: it turns the app into the demo deployment, prints
demo credentials and hides the APK block on the login page.

---

## 5. Publish

1. Copy the verified file over the served one:
   `cp "$APK" apps/web/static/downloads/dp-ledger-track.apk`
2. Nothing to edit by hand: the size printed on the login page (`login.apkMeta`) and on
   `/download` (two places) comes from `virtual:apk-size`, which `apps/web/vite.config.ts`
   fills from this file's byte count at build time (decimal MB, one decimal place).
3. Commit the APK binary on a `task/CLT-T-nnn` branch, open a PR, wait for CI, and merge
   only on the owner's word.
4. Deploying `main` publishes the new file at
   `https://payment-ledger-track.vercel.app/downloads/dp-ledger-track.apk`. No
   deployment without an owner line: `ZIA-APPROVED: <release id> <environment> <date>`.

### Key change = no update path

The APK published before 2026-12-07 was **debug-signed** (`CN=Android Debug`). Android
rejects an install of a differently signed package over an existing one with
`INSTALL_FAILED_UPDATE_INCOMPATIBLE`. A phone carrying that build must:

1. Uninstall the app (this deletes its local storage, including entries saved offline
   while signed out of sync),
2. install the new APK fresh (also `adb install -r` fails; use `adb uninstall` first, or
   `adb install` with `-d` will still refuse a different signer).

Any release from here on shares the `1d80544b…` key, so later versions install over it
normally.

---

## 6. Physical check (optional but preferred)

With a handset attached:

```bash
adb devices -l
adb uninstall com.cosmo.ledgertrack || true      # only for a pre-release debug install
adb install apps/web/static/downloads/dp-ledger-track.apk
adb shell am start -n com.cosmo.ledgertrack/.MainActivity
```

Then run the Maestro flows in `tests/maestro/run-live-device.sh` (needs `.env.live-e2e`
with a real account) and tap the demo link on the login page: it must open the phone's
browser, not load inside the WebView.
