# Marketing tour kit

Run end to end against the live DEMO centre on 2026-11-29. The spec's waits are now the
signals the app actually emits, not guesses (see *What STAMP & FILE does*). Every still in
`shots/` is from that run. `preview/` holds the 1080x1920 frame checks of `tour.html`.

## Files

| File | What it is |
|---|---|
| `../outreach/whatsapp.txt` | WhatsApp message. Replace `{{Name}}`, `{{Your name}}`, `{{VIDEO_LINK}}` |
| `../outreach/email.txt` | Email with 3 subject lines. Same placeholders plus `{{Phone}}` |
| `capture-tour.spec.ts` | Playwright: seeds a demo centre, then shoots every screen at phone size |
| `playwright.tour.config.ts` | Config for the above (the root config only runs `tests/e2e`) |
| `tour.html` | 45 s, 1080x1920 timeline built from the stills. This is what html-video renders |
| `maestro-tour.yaml` | Optional real-phone clip. Needs a demo-pointed APK |

## Run order

1. **Use the demo site, not production.** The demo project is reset and re-seeded on the 1st of every month by `docs/runbooks/DEMO_ENVIRONMENT.md`, so this step no longer needs a Super Admin click: the `DEMO` / `Demo Center` centre and its 12 sample entries already exist.
2. **Name the demo site once:** `TOUR_DEMO_SITE_URL=https://<your-demo-site>`. That one variable is the target for the spec and for this file. Without it the kit falls back to `TOUR_BASE_URL` (default `http://localhost:5173`), which is only for local work.
3. **Get the demo login from the demo site's own login page.** It is printed there on purpose and is the same every month; never put it in this file.
4. **Capture** (from the repo root):
   ```
   TOUR_DEMO_SITE_URL=https://<your-demo-site> TOUR_EMAIL=<demo email> TOUR_PASSWORD=<demo password> \
   pnpm exec playwright test -c marketing/tour/playwright.tour.config.ts --headed
   ```
   Stills land in `marketing/tour/shots/`. **Look at every one** before using it.

### Env vars

| Var | Default | What it does |
|---|---|---|
| `TOUR_DEMO_SITE_URL` | unset | **The target.** The demo site; the DEMO-centre assertion applies to it |
| `TOUR_BASE_URL` | `http://localhost:5173` | Local/dev target, used only when `TOUR_DEMO_SITE_URL` is unset |
| `TOUR_EMAIL`, `TOUR_PASSWORD` | required | Owner login of the demo centre |
| `TOUR_ALLOW_PRODUCTION` | unset | Must be `demo-center-only` for the live host |
| `TOUR_SEED_LIMIT` | `all` | How many seed entries to file (`1` = trial) |
| `TOUR_FILE_LIVE_ENTRY` | `1` | `0` fills the 5,000.00 bKash entry and shoots the breakdown, but never stamps it or goes offline |

### Phased live run

Entries are permanent (CLT-R-029: the app cannot delete them), so the live run is done in
phases and each one is checked before the next:

1. **Trial:** `TOUR_SEED_LIMIT=1 … -g "seed the demo ledger"`. Files exactly one entry and
   proves the post-save signals.
2. **Seed:** no limit. The ledger check skips anything already there, so the trial entry is
   not filed twice.
3. **Tour dry:** `TOUR_FILE_LIVE_ENTRY=0 -g "capture the tour"`. Re-shoots every read-only
   screen; files nothing.
4. **Tour final:** `TOUR_FILE_LIVE_ENTRY=1`. Files the one live 5,000.00 bKash entry while
   the browser is offline, then reconnects and syncs.

Do not re-run step 4: it files another entry each time, and they cannot be removed.

### What STAMP & FILE does

No toast, no redirect. The page stays on `/entries/new` and:

1. a green banner appears: `Saved offline as #LOCAL-xxxxxx — pending background sync.`
2. the form resets (customer, gross, reference, notes cleared) and focus returns to
   Customer Name;
3. the header pill goes `Offline (1 pending)` → `Syncing...` → `Synced`, then settles on
   `Online`. While offline it stays `Offline`.

Offline the saved entry is a `#LOCAL-…` with a `Pending Sync` chip in the ledger; after
reconnect it becomes `E-YYYYMM-000NNN`. The banner is not updated afterwards, so a still
taken post-sync still reads "pending background sync" — do not use that for the video.

### Capturing against the demo site

The kit writes entries it cannot delete, so it checks the target before filing anything.
On the demo site (and on the live production host) sign-in must land in the DEMO centre:
the sidebar centre badge (`apps/web/src/routes/(app)/+layout.svelte`) must read
`DEMO - Demo Center`. The badge is read through its `textContent`, so it works at phone
width where the sidebar is hidden; if the badge is absent the spec reads the same value
from `/api/v1/auth/session`.

If the centre does not match, the spec throws right after sign-in, before any entry is
filed. Production (`payment-ledger-track.vercel.app`) still additionally requires
`TOUR_ALLOW_PRODUCTION=demo-center-only`, so a forgotten variable cannot write into real
centre data.

```
TOUR_DEMO_SITE_URL=https://<your-demo-site> \
TOUR_EMAIL=<demo email> TOUR_PASSWORD=<demo password> \
  pnpm exec playwright test -c marketing/tour/playwright.tour.config.ts --headed
```

### The "Application Update Required" gate

Playwright opens an empty profile per test, and the app can raise this non-dismissible modal
on any first load. The spec reloads once through it (`dismissUpdateGate`) and fails loudly
if it survives. It has two independent triggers, both wired to the same modal in
`apps/web/src/routes/+layout.svelte`:

1. `registerSW`'s `onNeedRefresh` from vite-plugin-pwa (`registerType: 'prompt'`): a newer
   service worker is installed and waiting, i.e. a deploy landed under a browser that still
   runs the old build.
2. the `clt:upgrade-required` event dispatched by `$lib/sync/recovery.ts` when a pushed op
   is rejected with reason `upgrade_required`. That reason means the op's
   `payload.snapshot.engineVersion` was not `1`: the SQL push RPC hard-codes
   `if ... engineVersion != 1 then raise exception 'upgrade_required'`, and the client
   always writes `ENGINE_VERSION = 1` from `packages/calc`.

A genuinely clean first visit gets neither — there is no old worker to update and no pending
op to reject — so it does not always appear; it shows up after a deploy, or on a client whose
cached build is behind. Its Reload button posts `SKIP_WAITING` to a waiting worker and
reloads on `controllerchange`; when none is waiting it does a plain reload, which cannot
clear an engine mismatch because the code is unchanged — that needs a new build.

The live DEMO centre is already set up for capture: published rate profile version 2
(effective 2026-11-29) with 40% commission on gross, VAT manual at 0%, and the five
provisioned methods (cash 0%, bKash 1.15%, Visa 1.50%, Mastercard 1.50%, bank transfer 0%).
5. **Preview** `tour.html` in a browser (serve the folder: `python3 -m http.server` from
   `marketing/tour`, then open `/tour.html?t=1000`). A missing still shows a labelled
   placeholder.
6. **Render** with html-video at 1080x1920, 30 fps. Hooks: `window.DURATION_MS`, `window.seek(ms)`, `?t=`. If your tool expects a different contract, paste me its README and I will adapt.

## Known gaps

Found by reviewing the live run's stills. The first two are app-side and cannot be fixed
from this folder.

- **`05-ledger` is fixed (2026-11-29).** `LedgerRow.svelte` now stacks below `sm`, so the entry
  number, customer name, method chip and amounts each get their own line at 390 px. The still in
  `shots/` is from the fixed production build.
- **`07-reconcile` is populated (2026-11-29).** One Mode A statement was filed on DEMO for
  2026-11 (Combined Card Fees, ৳283.50, reconciled at zero variance). The overview opens on the
  current month, which has no statements, so the capture deep-links `/reconcile?month=2026-11`
  (override with `TOUR_RECONCILE_MONTH`) and waits for the `Reconciled` chip before shooting.
  Filing another statement for a month that already has one is refused by the RPC; supersede
  from the overview instead.
- **`10-admin-hub` counts are real but odd:** "15 active" payment methods (the stale
  duplicate method rows in CLT-R-026) against 5 configured channels. Fix the duplicates or
  drop that card from the scene.
- **`04b-reconnected` contradicts itself:** the pill reads `Online`, the banner still reads
  "pending background sync". The app never clears that banner until the next save. Not used
  by `tour.html` — leave it out of the video.
- The floating `+ NEW ENTRY` pill docks over the bottom of most screens (it is the app's
  real chrome). It covers part of the trend chart on `02-dashboard`.
- `02-dashboard` shows "+100.0% vs 2025-10" because the comparison month is empty.
- All seeded entries are dated today, so the ledger shows one day group. Backdating needs a DB-level seed.
- Mobile Safari / iPhone is not covered. The distribution is an Android APK.
- The live run keeps whatever it files: the DEMO centre's ledger and reports now hold 13
  entries (12 seeded plus the tour's 5,000.00 bKash entry).

## Sending

- WhatsApp: send the `.mp4` directly if under 16 MB. 720x1280 H.264 at roughly 45 s fits.
- Email: link to the video, do not embed it.
- `shots/` is tracked in this repo; keep rendered videos out of it.
