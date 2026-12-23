# CLT-T-179 — Merge PR #51 (squash) and verify the field upgrade path

- Date: 2026-12-22 (merged 2026-12-21 22:57 local)
- Executor: A-OPS-1 (DevOps), relayed by Zia
- Brief: `docs/orchestration/briefs/CLT-T-179.md` (archived as sent)
- Result: merge + deployment PASS; field upgrade proof PASS with one stated structural exception

## STAGE REPORT (A-OPS-1, condensed verbatim)

- STEP 1 Pre-merge — PASS. PR #51 OPEN, CLEAN, head `b6720cc2031cc4c2c2b73815e5897472d1e37abf`; CI on that head SUCCESS (run 50746246267).
- STEP 2 Merge — PASS. Squash-merged; new `main` head `40ad966545edd14c3399e00ccd022ac917b32d41` (`Task: CLT-T-178` / `Rules: 6`); remote branch `task/CLT-T-178` deleted.
- STEP 3a CI on main — PASS. Run 50852026026 SUCCESS.
- STEP 3b Deployments — PASS. Prod `dpl_JBzSGyzbvpYQLNwBK3XHn2p8o9oK` and Demo `dpl_At7waf2Xr3LskzoFSHgjxXeqsvQf`, both READY on `40ad966`.
- STEP 3c Deployed bundle — PASS. Guard string `clt_sw_dead_backend_recovery_attempted` present in Demo `/_app/immutable/nodes/0.lPC-8M3n.js` and Prod `/_app/immutable/nodes/0.CHR7c8YD.js`; both `sw.js` contain `self.skipWaiting()` and `clientsClaim()` (workbox `workbox-250e2fb9`, 179 precache entries). Note: `sw.js` still registers `NavigationRoute(createHandlerBoundToURL("/"))` — unchanged by design.
- STEP 4 Field upgrade proof — NOT RECOVERED AUTOMATICALLY on the stuck stale shell; STOPPED per brief, no fix applied.
  - Profile: Opera default (`~/.config/opera/Default`), the exact profile stuck on the retired-host bundle for `https://demo.klt.digital-papyrus.com/` since CLT-T-177. No site data cleared.
  - First visit after deploy: new worker downloaded and installed (cache rebuilt to the new 179-entry precache, new `nodes/0.lPC-8M3n.js`, old-host string removed), but the already-open stale page never reloaded itself (150 s wait, no `[clt] dead-backend guard` line, flag `null`); sign-in on the stale page failed `ERR_NAME_NOT_RESOLVED`.
  - One manual reload then served `dp Ledger Track`; sign-in as Demo owner succeeded; second reload healthy — 2 document loads total, no loop, flag `null`.
  - Brief URL `payment-ledger-track-demo.vercel.app` (fresh origin in the same profile): loaded current bundle, sign-in succeeded, reload healthy, no auto reloads.
  - Environment factor: every first load in this Opera profile stalls ~105 s before assets complete (same stall on a fresh origin with no service worker; direct curl 0.23–0.25 s) — browser profile condition (VPN/adblocker), not the app.
- Scope: no source edits, no site data cleared, no production data changes; temp scripts/logs removed.

## ORCHESTRATOR VERIFICATION (independent, 2026-12-22)

- `gh pr view 51` → MERGED, mergeCommit `40ad966…`; `git ls-remote` → `main` at `40ad966…`, task branch absent.
- `gh run view 50852026026` → completed/success on `40ad966…`.
- `curl` Demo `sw.js` → contains skipWaiting/clientsClaim; `curl` Demo `/_app/immutable/nodes/0.lPC-8M3n.js` → contains `clt_sw_dead_backend_recovery_attempted`.

## Assessment of the field-proof exception

Structural, not a defect in the fix: the auto-reload listener ships in the NEW bundle; an already-open page running the OLD bundle cannot contain recovery code, so it cannot reload itself. What the deploy did achieve, verified in the field:

1. The stuck profile's cache silently updated to the new precache — the dead-host bundle is gone from storage.
2. One fresh navigation (manual reload, or closing/reopening the PWA) serves the new bundle with no site-data clear — the previous failure mode ("bricked until site data cleared") is gone.
3. From this deploy onward, every client runs a bundle that contains the auto-update reload, so future deploys self-recover (proven by A-IMP-1's browser proofs in `reports/CLT-T-178.md`).

Residual exposure: a device sitting on an open pre-`40ad966` stale shell shows one dead-host failure until its next reload/relaunch. Acceptable; not further fixable in code.

Verdict: CLT-T-179 DONE. CLT-R-035 → MITIGATING with the stated residual.
