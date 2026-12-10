# CLT-T-103 — test and audit report

Written 2026-12-10, 11:20–12:00 +06, on the branch `task/CLT-T-103-dp-rename`.
Task: rename to dp Ledger Track with the new brand artwork. No merge, no deploy.

Disk at start: `/` 3.6G free of 46G (92% used); `/home` 6.6G free of 70G (90% used).
Disk at end: recorded in the final reply.

Temporary files were written under `/tmp` only: `/tmp/audit.apk`, `/tmp/apkx/`,
`/tmp/measure_mark.py`, `/tmp/margins.py`, `/tmp/widths.py`, `/tmp/render_compare.py`,
`/tmp/sweep.txt`, `/tmp/sweep2.txt`, the test and check logs, and the PR body payloads.

## 1. Scope

- Commit audited at the start of this session: `5f86652`. The request named `d34cfae`;
  the branch moved twice after it: `d34cfae` (review fixes) and `5f86652` (PRODUCT.md brand
  evidence). `git log --oneline -4` showed `5f86652`, `d34cfae`, `4e7d9b5`, `7e87d8c`.
- Changes made in this session, on top of `5f86652`: the PRODUCT.md brand bullet, the
  old-name fixes listed in §6.5, the icon-width measurement evidence, and this report.
  These are in the commit that carries this file; its SHA is in the final reply.
- Not changed in this session: the generator `scripts/generate-android-assets.py`, the
  APK, the release key, any migration, and any environment or Supabase data.

## 2. Claims from the last two reports

| # | Claim | How it was checked | Status |
|---|---|---|---|
| 1 | PR body section 2 states the real icon sizes (`0.431` adaptive, `0.56` maskable) | `gh pr view 22 --json body` — section 2 text read back | Verified |
| 2 | `docs/runbooks/AUTH_EMAIL_TEMPLATES.md` names `tobobydowcglgmpsrxui` | `grep -c tobobydowcglgmpsrxui` → 1; `grep -c tobobydowcglgmpsrmui` → 0 | Verified |
| 3 | `apps/web/PRODUCT.md` no longer calls Kumon branding binding | file read; sweep output shows the dp line only | Verified |
| 4 | `apps/web/PRODUCT.md` "Evidence on Hand" lists the dp sources | file read after this session's edit | Verified |
| 5 | `icon-mask-checks.png` rebuilt from the shipped adaptive layers | file is 2640×512, made from `apps/web/assets/icon-*`; served in `docs/orchestration/evidence/CLT-T-103/` | Verified |
| 6 | `icon-after-192.png` is a byte copy of `apps/web/static/icons/icon-192.png` | `cmp` → identical | Verified |
| 7 | `splash-device.png` deleted as a duplicate | `ls` → No such file or directory | Verified |
| 8 | `prettier --check` clean on the two edited Markdown files | targeted run, exit 0 | Verified |
| 9 | CI "Lint, Typecheck, and Test" green on `5f86652` | `gh pr checks 22` on that SHA, pass, 5m41s | Verified |
| 10 | "Both Vercel previews passed" — wording corrected | see §3.4: `gh pr checks 22` prints four rows, not two | Corrected |
| 11 | `0.431` is "the largest width that fits the 61% circle" — wording corrected | pixel test §4.4: the largest width is 262 px of 432 dp (`0.6065`); `0.431` is the inscribed-square width | Corrected |
| 12 | APK 6,622,658 B, sha256 `486a0ba2…` | `git show HEAD:…apk` → `ls -l`, `sha256sum` | Verified |
| 13 | APK label `dp Ledger`, package `com.cosmo.ledgertrack`, 1.0.2 / code 3 | `aapt dump badging` | Verified |
| 14 | Release key `1d80544b…` | `apksigner verify --print-certs` | Verified |
| 15 | Baked bundle carries the production ref and no old name | string counts in §5 | Verified |
| 16 | In-place install on the Redmi phone, new drawer tile, startup timings | device not authorised in this session: `adb devices` → `unauthorized` | Not run |
| 17 | Login works with real credentials | never tested; no valid password exists | Not verified, unchanged |

## 3. Tests run in this session

### 3.1 Prettier

- Targeted: `npx prettier --check apps/web/PRODUCT.md apps/web/DESIGN.md apps/web/.impeccable/design.json "apps/web/.impeccable/surfaces/src-routes-app-entries-new-page-svelte.md" "apps/web/src/routes/(app)/admin/super/centers/+page.svelte" tests/e2e/sanity.spec.ts marketing/tour/tour.html docs/cutomer_preserntation.html`
  → `All matched files use Prettier code style!`, exit 0.
- `scripts/build-android.sh` was left out of the targeted list: `prettier --check scripts/build-android.sh` exits 0 but prints `No parser could be inferred` for `.sh`; the file is not formatted by this repo's Prettier. CI's `pnpm format` (`prettier --check .`) passed on the previous head with the same file present.
- Whole tree: `npx prettier --check .` → `Code style issues found in 18 files`, exit 1. All 18 are untracked local files: `apps/web/.impeccable/capture-*.mjs`, `probe-super.mjs`, `hook.cache.json`, `live/roots.json`, `mocks/decision/*.html`, `questions/*.json`, `apps/web/vite.config.ts.timestamp-*.mjs`, `.claude/settings.local.json`. No tracked file is in the list. CI checks a fresh checkout, so these files are not in CI.

### 3.2 Typecheck

- `pnpm typecheck` → `svelte-check found 0 errors and 0 warnings`, exit 0.

### 3.3 Vitest

- `pnpm test`, first run, with the local `clt_test` database:
  `Test Files 2 failed | 26 passed | 1 skipped (29)`, `Tests 2 failed | 296 passed | 33 skipped (331)`, exit 1.
- The same two files alone, `npx vitest run tests/db/schema.test.ts tests/db/seat_push_supersede.test.ts`:
  `Test Files 2 failed (2)`, `Tests 4 failed | 1 passed | 23 skipped (28)`, exit 1. Errors: `422 exactly_one_owner_required`, `expected 'duplicate' to be 'ok'`, `422 cannot_supersede_non_active`.
- State of that database: `psql …/clt_test` → `entries 0`, `audit_log 500`, `profiles 15`, `centers 11`, `clt_test_schema.migrations_sha256 3dd5aea0…`. `tests/db/helpers/test-db.ts` reuses `clt_test` when this stamp matches, and drops and recreates it only when it does not. The seeded rows from earlier runs stay in place.
- `pnpm test` again with a new throwaway database, `CLT_TEST_DB_NAME=clt_test_audit_20261210 pnpm test`:
  `Test Files 28 passed | 1 skipped (29)`, `Tests 321 passed | 10 skipped (331)`, exit 0, duration 60.72s.
- Conclusion from the runs: the two failures come from the reused local `clt_test` database, not from this branch. No file under `tests/db` or `supabase/migrations` differs between `5f86652` and `d34cfae` (`git diff --stat 5f86652..HEAD -- tests/db supabase/migrations` printed nothing).
- The database `clt_test_audit_20261210` was created by that run and is still on the local Postgres server. I did not drop it; that is a destructive command and needs your word.
- `apps/web`: `npx vitest run tests/api/demo-link.test.ts` → `1 passed`, `8 passed (8)`, exit 0.

### 3.4 CI

- `gh pr checks 22` prints four rows: `Lint, Typecheck, and Test  pass  5m41s`, `Vercel Preview Comments  pass  0`, `Vercel – payment-ledger-track  pass  0  Deployment has completed`, `Vercel – payment-ledger-track-demo  pass  0  Deployment has completed`. These are two GitHub checks (`Lint, Typecheck, and Test`, `Vercel Preview Comments`) plus two Vercel deployment statuses, which is the reading I should have given last time.
- The run link for the previous head: https://github.com/dannyzia/payment-ledger-track/actions/runs/48477900411/job/148917898894
- The run for the head that carries this report is recorded in the final reply.

### 3.5 Playwright and Maestro

- Playwright: not run. `pnpm test:e2e:isolated` starts a second Supabase stack and needs a build plus a free port; 6.6G of free space and no change to app behaviour made it out of scope for a text and evidence change. This includes `tests/e2e/sanity.spec.ts`, whose expected heading I changed in §6.5: the edit is not exercised by any run in this session.
- Maestro: not run. The phone is not authorised (§7).

## 4. Asset audit

All paths below are from the repository root.

### 4.1 Files and dimensions

| File | Size px | Mode |
|---|---|---|
| `apps/web/static/favicon.png` | 64×64 | RGB |
| `apps/web/static/icons/icon-192.png` | 192×192 | RGB |
| `apps/web/static/icons/icon-512.png` | 512×512 | RGB |
| `apps/web/static/icons/icon-192-maskable.png` | 192×192 | RGB |
| `apps/web/static/icons/icon-512-maskable.png` | 512×512 | RGB |
| `apps/web/static/icons/apple-touch-icon.png` | 180×180 | RGB |
| `apps/web/static/images/brand-logo-group.png` | 1100×787 | RGB |
| `apps/web/static/images/brand-logo.png` | 966×688 | RGB |
| `apps/web/static/images/brand-logo-transparent.png` | 966×688 | RGBA |
| `apps/web/static/images/og-preview.png` | 1200×630 | P |
| `apps/web/assets/icon-foreground.png` | 1024×1024 | RGBA |
| `apps/web/assets/icon-background.png` | 1024×1024 | RGBA |
| `apps/web/assets/splash.png` | 2732×2732 | P |

Evidence images:

| File | Size px |
|---|---|
| `docs/orchestration/evidence/CLT-T-103/artwork/icon-48-72-before-after.png` | 820×340 |
| `…/artwork/icon-48-zoom.png` | 384×384 |
| `…/artwork/icon-72-zoom.png` | 432×432 |
| `…/artwork/favicon-16-32.png` | 240×120 |
| `…/artwork/link-preview-1200x630.png` | 1200×630 |
| `…/artwork/launcher-drawer-device.png` | 1080×2340 |
| `…/artwork/login-device.png` | 1080×2340 |
| `…/artwork/splash-system-device.png` | 1080×2340 |
| `…/artwork/splash-inapp-device.png` | 1080×2340 |
| `…/artwork/icon-mark-fit-0431-vs-0609.png` | 1808×964 (new) |
| `…/icon-after-192.png` | 192×192 |
| `…/icon-before-192.png` | 192×192 |
| `…/icon-mask-checks.png` | 2640×512 |
| `…/login-after-390px.png` | 390×844 |
| `…/login-before-390px.png` | 390×844 |
| `…/demo-link-chrome.png` | 760×1647 |

### 4.2 Colours

| Where | Sampled this session | Value in code / PR body |
|---|---|---|
| `apps/web/assets/brand/launcher-tile.webp`, mode | `#47C6FD` (next: `#47C6FE`) | `#47C6FD` — match |
| `launcher-mark.webp`, mode of pixels with luminance < 60 | `#0D1B32` | `#0D1B32` — match |
| `launcher-mark.webp`, mode of pixels with luminance < 100 (generator's rule) | `#0D1B32` | `#0D1B32` — match |
| `apps/web/assets/brand/splash-screen.webp`, mode | `#004E98` (next: `#014D98`) | `#004E98` — match |
| `apps/web/assets/icon-background.png`, mode | `#47C6FD` | match |
| `apps/web/assets/icon-foreground.png`, fully opaque pixels | `(13, 27, 50)` = `#0D1B32`, 28,717 px | match |
| `icon-512-maskable.png`, pixel (2,2) | `(71, 198, 253)` = `#47C6FD` | match |
| `icon-512.png`, pixel (2,2) | `(71, 198, 255)` = `#47C6FF` | tile scaled to 512 with Lanczos; 1 LSB from the source `#47C6FD`/`#47C6FE` pair |
| `og-preview.png`, pixel (2,2) | `(0, 78, 152)` = `#004E98` | match |

### 4.3 Mark width in the shipped files

Measured with a luminance < 110 test on the dark mark pixels:

| File | Mark bbox | Width as a fraction |
|---|---|---|
| `icon-192.png` | 32,50 → 159,141 | 0.6667 |
| `apple-touch-icon.png` | 30,46 → 149,132 | 0.6667 |
| `favicon.png` | 11,16 → 52,47 | 0.6562 |
| `icon-192-maskable.png` | 42,57 → 148,133 | 0.5573 |
| `icon-512-maskable.png` | 113,152 → 398,358 | 0.5586 |
| `apps/web/assets/icon-foreground.png` (1024) | 291,352 → 732,672 | 0.4307 |

### 4.4 Pixel containment of the adaptive mark

Method: import `scripts/generate-android-assets.py` without running its `main()`, rebuild the
mark with its own `mark_from_white()` from `launcher-mark.webp` and the sampled navy, place it
with its own `place()` on a 432 px canvas (xxxhdpi = 108 dp), and for every pixel with alpha > 40
measure the distance from the canvas centre. Circle radius = `0.61 × 432 / 2` = 131.760 px.

| Canvas width | Fraction | Max pixel radius | Pixels outside the circle |
|---|---|---|---|
| 186 px | 0.4306 | 92.890 | 0 |
| 216 px | 0.5000 | 107.919 | 0 |
| 242 px | 0.5602 | 120.957 | 0 |
| 250 px | 0.5787 | 124.942 | 0 |
| 258 px | 0.5972 | 128.928 | 0 |
| **262 px** | **0.6065** | **131.006** | **0** |
| 263 px | 0.6088 | 131.919 | 6 (0.159 px past the circle) |

- Largest width with every mark pixel inside the 61% circle: **262 px of 432 dp = 0.6065**
  (margin 0.754 px).
- At the shipped `0.431` the margin is 38.870 px, 29.50% of the radius.
- Same test on a 1024 canvas: largest 0.610351 (margin 0.368 px); at 0.431 the margin is 91.344 px.
- So `0.431` is not the largest width. It is the width of the square inscribed in the circle,
  which is conservative for this 702×516 mark box.
- The 108 dp safe zone (72 dp centred) is 0.6667 of the canvas; the mark at 0.431 sits well inside it.

### 4.5 Mask, favicon, apple-touch, link preview

- `icon-mask-checks.png`: circle, squircle and rounded-square crops of the real adaptive layers plus the 72 dp safe zone, 2640×512. Regenerated in the earlier commit from `apps/web/assets/icon-*`.
- `artwork/icon-mark-fit-0431-vs-0609.png` (new): two rows of four panels at 432 px each — circle, squircle, rounded square, 72 dp safe zone — for `0.431` and for `0.609`. In the `0.609` row the widest bowl edges touch the circle.
- `apps/web/static/images/og-preview.png`: 1200×630, `#004E98` ground, logo group from `SplashScreen.webp`.
- `favicon.png` 64×64 and `apple-touch-icon.png` 180×180 are the tile itself; the mark reads at 0.6562 and 0.6667 of the file.

## 5. APK audit

Source: `git show HEAD:apps/web/static/downloads/dp-ledger-track.apk > /tmp/audit.apk`.

| Check | Command | Result | Status |
|---|---|---|---|
| Size | `ls -l` | 6,622,658 B | Verified, matches the PR body |
| SHA-256 | `sha256sum` | `486a0ba2aaf1345c59a4dae0b8be1dae5727d16e051afe799edd069b09144a90` | Verified, matches the PR body |
| Package, versions | `aapt dump badging` | `com.cosmo.ledgertrack`, `versionCode='3'`, `versionName='1.0.2'`, `sdkVersion:'22'`, `targetSdkVersion:'34'` | Verified |
| Label | `aapt dump badging` | `application-label:'dp Ledger'` | Verified |
| Debuggable | `aapt dump badging \| grep -c application-debuggable` | 0 | Verified |
| Certificate | `apksigner verify --print-certs` | SHA-256 `1d80544b2abaa73c709eab581c0935a229ed8e37ed1e27796aa577a9b75a3a4f`, DN `CN=Cosmo Ledger Track, O=Cosmo Ledger Track, L=Dhaka, ST=Dhaka, C=BD` | Verified |
| Signature warning | `apksigner` | `WARNING: META-INF/com/android/build/gradle/app-metadata.properties not protected by signature` | Present, from the Gradle packaging step |
| Nested `.apk` | `unzip -l \| grep -ci "\.apk$"` | 1 line, which is `Archive: /tmp/audit.apk`; no nested archive | Verified |
| `tobobydowcglgmpsrxui` | `grep -raoF` over the 81 extracted `assets/public/*.js` | 1 | Present, as required |
| `iqvkylawsjsbbhaugvjz` | same | 0 | Absent, as required |
| `DemoLedger2026` | same | 0 | Absent, as required |
| `Kumon Ledger Track` | same | 0 | Absent |
| `Cosmo Ledger Track` | same | 0 | Absent |
| `dp Ledger Track` | same | 183 | Present |
| `v1.0.2 Production` | same | 1 | Present |

## 6. Repo audit

### 6.1 Tracked secrets

`git ls-files | grep -E -i "(^|/)(\.env|.*\.env|.*\.keystore|.*\.jks|.*\.p12|.*\.pem|.*\.key|.*secret|id_rsa|credentials)"`
→ `.env.example`, `.env.production.example` only. No `.env`, no keystore, no certificate, no key.
Status: Verified.

### 6.2 PR file list

`gh pr diff 22 --name-only` → 75 files. Groups: 8 Markdown docs, 4 brand sources, 5
`apps/web/assets` outputs, the APK (old file deleted, new file added), the web icons and images,
`manifest.webmanifest`, `app.html`, `messages.ts`, 4 routes, `prepare-android.mjs`,
`app.css`, the generator and build script, 2 tests, the tour and outreach files, and 16 evidence
files. Nothing outside the rename and rebrand scope. Status: Verified.

### 6.3 Evidence referenced in the PR body

Every evidence `.png` named in the body exists under
`docs/orchestration/evidence/CLT-T-103/`: `icon-48-72-before-after.png`, `icon-48-zoom.png`,
`icon-72-zoom.png`, `launcher-drawer-device.png`, `splash-system-device.png`,
`splash-inapp-device.png`, `login-device.png`, `favicon-16-32.png`,
`link-preview-1200x630.png`, `icon-mask-checks.png`. The other `.png` names in the body
(`favicon.png`, `icon-192.png`, `icon-512.png`, `icon-192-maskable.png`, `icon-512-maskable.png`,
`apple-touch-icon.png`, `og-preview.png`, `splash.png`) are code paths under
`apps/web/static/` and `apps/web/android/.../res/`, not evidence. Status: Verified.

### 6.4 Stale files in `evidence/CLT-T-103`

- `icon-before-192.png`, `login-before-390px.png`, `login-after-390px.png`, `demo-link-chrome.png`: the before/after pair and the demo-link capture from the first pass. Their content is still current for what they show; the login pair predates the latest artwork, so `artwork/login-device.png` is the current login capture.
- `splash-device.png` was removed (duplicate of `artwork/splash-inapp-device.png`).
- `icon-after-192.png` and `icon-mask-checks.png` were replaced with the current layers.
- `icon-before-192.png` is the old Kumon icon, kept as the "before" baseline. No file in the folder claims the old artwork as current.

### 6.5 Old-name sweep

`git grep -n -I -i -E "kumon|cosmo ledger|\bKLT\b|kumon-ledger-track" -- .` → 202 hits before this
session, 189 after.

Fixed in this session:

| File | Line | Before | After |
|---|---|---|---|
| `tests/e2e/sanity.spec.ts` | 5 | `toContainText('Cosmo Ledger Track')` | `toContainText('dp Ledger Track')` |
| `marketing/tour/tour.html` | 217 | intro slide `Kumon<br><em>Ledger Track</em>` | `dp<br><em>Ledger Track</em>` |
| `docs/cutomer_preserntation.html` | 4 places | `Cosmo Ledger Track` | `dp Ledger Track` |
| `apps/web/DESIGN.md` | 2, 127 | `Kumon Ledger Track` | `dp Ledger Track` |
| `apps/web/.impeccable/design.json` | 4 | `Design System: Kumon Ledger Track` | `Design System: dp Ledger Track` |
| `apps/web/.impeccable/surfaces/src-routes-app-entries-new-page-svelte.md` | 28, 38, 48 | `Kumon Ledger Track`, `Kumon logo` | `dp Ledger Track`, `Logo-group` |
| `apps/web/src/routes/(app)/admin/super/centers/+page.svelte` | 562 | `Default (42% Kumon baseline)` | `Default (42% baseline)` |
| `scripts/build-android.sh` | 20 | banner `Cosmo Ledger Track` | banner `dp Ledger Track` |
| `apps/web/PRODUCT.md` | 52–53 | old Kumon files as "Brand assets" | dp sources; Kumon files labelled historical |

Kept, with the reason:

| Where | Hits | Why it stays |
|---|---|---|
| `apps/web/src/lib/db/index.ts`, `dexie.test.ts`, `tests/e2e/*`, `scripts/e2e/test-device-journey.ts`, `docs/runbooks/DEVICE_JOURNEY.md` | 15 | Dexie database prefix `KumonLedger_` and `CosmoLedgerTrackDB` — renaming them orphans every staff member's offline data. Intentional. |
| `apps/web/src/app.html`, `login/+page.svelte`, `static/backup/index.html`, `docs/runbooks/APK_RELEASE.md`, `docs/runbooks/AUTH_EMAIL_TEMPLATES.md` | 10 | Domain and email `klt.digital-papyrus.com`. Intentional. |
| `scripts/bootstrap.ts`, `tests/scripts/device-fixtures.test.ts`, `docs/runbooks/DEVICE_JOURNEY.md`, `docs/designs/…`, `design_draft.md`, `apps/web/PRODUCT.md` | 20 | Centre names (`Kumon Mohakhali Center`, `Kumon Rampura Center`) and wording about customers ("Kumon franchise centres"). Intentional. |
| `docs/runbooks/BACKUP_RESTORE.md`, `BACKUP_SETUP_CHECKLIST.md` | 2 | The live Supabase project's display name is still "Kumon Ledger Track". Renaming it is a dashboard action outside this task. Kept. |
| `AGENTS.md`, `README.md`, `DECISIONS.md`, `docs/orchestration/DECISIONS.md`, `apps/web/PRODUCT.md:45`, `concepts_brief.md`, `docs/plans/*`, `docs/orchestration/LEDGER.md`, `docs/orchestration/briefs/*`, `docs/orchestration/reports/*`, `docs/design/stitch_html/*` | 122 | The internal name "Cosmo Ledger Track", the record of the rename, and historical records (log rows, briefs, reports, plans, design mockups) that describe what was true at the time. Not rewritten. |
| `docs/orchestration/RISKS.md`, `docs/orchestration/GATE5_EVIDENCE*.json` | 2 | Records; internal name in a header and in a past gate artefact. |

## 7. Device test

- `adb devices` → `10da9ab10408  unauthorized`. The phone is attached but has not accepted this
  machine's debug key, so no install, launch or capture was possible.
- Status: Not run. To repeat it, unlock the phone, tap "Allow USB debugging", then run
  `adb install -r apps/web/static/downloads/dp-ledger-track.apk`.

## 8. Not done, not verifiable, and open decisions

Not done:

- Playwright and Maestro: not run (reasons in §3.5 and §7).
- A real credential sign-in on the device: no valid password exists.
- Post-deploy checks: no deploy, and none is approved.
- The full vitest run is green only against a fresh throwaway database. The local `clt_test`
  database holds 500 audit rows, 15 profiles and 11 centres from earlier runs and makes
  `tests/db/schema.test.ts` and `tests/db/seat_push_supersede.test.ts` fail. I did not drop it.
- `clt_test_audit_20261210` is left on the local Postgres server; dropping it needs your word.

Not verifiable from here:

- The Android 12 system-splash icon phase on this MIUI phone: it does not draw
  `windowSplashScreenAnimatedIcon`.
- The favicon in a real browser tab (no window opened on your desktop).

Open decision for you (icon size, measured, nothing changed):

- The shipped adaptive mark is `0.431` of the 108 dp canvas; every mark pixel sits 38.870 px
  inside the 61% circle. The largest width that keeps every mark pixel inside the circle is
  `0.6065` (262 px of 432 dp), but the mark then touches the circle edge with no margin.
- My recommendation: `0.56`. It matches the maskable PWA icons, adds 10.886 px of margin to
  the circle, and makes the launcher mark 30% wider than today (`0.56 / 0.431`). It needs a
  generator change, a rebuild, a reinstall and new captures, so I have not touched it.

---

## 9. Amendment, 2026-12-10: mark width `0.56` and the final APK

Zia chose `0.56`. The sections above record the earlier build and stay as written; this
section records what changed after them.

| Item | Command | Result | Status |
| --- | --- | --- | --- |
| Generator mark width | `scripts/generate-android-assets.py` line 53 | `ADAPTIVE_MARK_W = 0.56` | Verified |
| Assets rebuilt | `python3 scripts/generate-android-assets.py` | exit 0, `adaptive width 0.560` | Verified |
| Pixel test, 432 px foreground | `mipmap-xxxhdpi/ic_launcher_foreground.png`, alpha > 0 | farthest mark pixel 121.912 px, circle radius 131.760 px, 0 pixels outside, margin 9.848 px (2.280% of canvas) | Verified |
| Pixel test, 108 px foreground | `mipmap-mdpi/ic_launcher_foreground.png` | farthest mark pixel 30.992 px, circle radius 32.940 px, 0 pixels outside, margin 1.948 px | Verified |
| APK build | `./scripts/build-android.sh --apk` | exit 0, `SUCCESS: Signed APK ready` | Verified |
| APK size and hash | `stat -c %s`, `sha256sum` | 6,634,946 B, `7cf8ccd84ebc9fdc336f488d3e3c5b9cb46c96d4455b5a8bcc39887b97199c7c` | Verified |
| `aapt` badging | `aapt dump badging` | `com.cosmo.ledgertrack`, code 3, `1.0.2`, label `dp Ledger`, no debuggable attribute | Verified |
| Signature | `apksigner verify --print-certs` | `1d80544b2abaa73c709eab581c0935a229ed8e37ed1e27796aa577a9b75a3a4f` | Verified |
| Nested APK | `unzip -Z1 … \| grep -iE '\.apk$'` | no match | Verified |
| Baked Supabase origin | grep over `assets/public` | `tobobydowcglgmpsrxui.supabase.co` in 1 file | Verified |
| Old project ref | same grep | `iqvkylawsjsbbhaugvjz` in 0 files | Verified |
| Demo password | same grep | `DemoLedger2026` in 0 files | Verified |
| Old names | same grep | `Kumon Ledger Track` 0, `Cosmo Ledger Track` 0; `dp Ledger Track` 41, `v1.0.2 Production` 1 | Verified |
| Install over 1.0.2 | `adb install -r` | `Success`; version 1.0.2 / code 3; `firstInstallTime 2026-12-07 20:50:50` kept, `lastUpdateTime 2026-12-10 16:49:38` | Verified |
| Maestro flows 01-04 | `tests/maestro/run-live-device.sh` | every step COMPLETED, exit 0, 22 screenshots in `test-results/maestro-device/` | Verified |
| Screenshots | `adb exec-out screencap` | `artwork/launcher-drawer-device.png`, `artwork/splash-inapp-device.png`, `artwork/login-device.png` | Verified |

Evidence refreshed from the shipped layers: `icon-mask-checks.png` (five masks at `0.56`),
`artwork/icon-48-zoom.png` and `artwork/icon-72-zoom.png` (the 48 px and 72 px launcher PNGs at
8x and 6x), `artwork/icon-mark-fit-056-vs-0609.png` (replaces the `0.431` comparison).

Not run in this amendment: Playwright, the vitest suite and the browser favicon check. The
flows were run as they are; no flow was edited.
