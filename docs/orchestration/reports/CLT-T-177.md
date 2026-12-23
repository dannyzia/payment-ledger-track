# CLT-T-177 — Merge PR #50 (squash) and verify live Demo

- Date: 2026-12-21
- Executor: A-OPS-1 (DevOps), relayed by Zia
- Brief: `docs/orchestration/briefs/CLT-T-177.md` (archived as sent)
- Report: archived below as received

## STAGE REPORT (A-OPS-1, verbatim)

- STEP 1: Pre-merge check — PASS. PR #50 was OPEN, MERGEABLE, mergeStateStatus CLEAN, head `34892d1fa0d625870b999423cf2ac619b80fd6e5`. CI on that SHA: SUCCESS, https://github.com/dannyzia/payment-ledger-track/actions/runs/50649235958

- STEP 2: Squash merge and branch delete — PASS. PR #50 merged at 2026-12-21T04:29:25Z. Squash commit on `main`: `9c322f4826af0cb7101bd7438716bfbc122d90b5` with the requested message. Remote branch `task/CLT-T-176-commission-franchisor-set` now returns HTTP 404.

- STEP 3a: Post-merge CI — PASS. CI run on `9c322f4826af0cb7101bd7438716bfbc122d90b5`: SUCCESS, https://github.com/dannyzia/payment-ledger-track/actions/runs/50728426632

- STEP 3b: Vercel production deployment — PASS. Production project `payment-ledger-track` deployment `dpl_BFmqNdYmp1DTXeDUr4nhYa6oTrSB` is READY with git SHA `9c322f4826af0cb7101bd7438716bfbc122d90b5`. Demo project `payment-ledger-track-demo` deployment `dpl_2uuHLKDhfTydMT2M7ogySnAL54eu` is also READY with the same SHA.

- STEP 3c: Live Demo verification — PASS with one known gap.
  - (i) Sign-in: PASS. Signed in as the Demo owner account printed on `https://payment-ledger-track-demo.vercel.app/login`; landed on `/dashboard`. Note: the default browser profile first served a stale PWA service-worker bundle that pointed at the retired Supabase project `iqvkylawsjsbbhaugvjz` and failed with "Failed to fetch". A fresh incognito tab loaded the current deployment (dp Ledger Track v1.2.0) and the live bundle references only `evdcovnjzzbjbszqlngn.supabase.co`.
  - (ii) Formatted money input: PASS. Entered `1,200.50` in Admin → Rates, Admission Fee Amount (BDT). Panel computed Gross `৳1,200.50` and read-only Commission `৳480.20` (40%). Save Draft succeeded: no error, status `Synced`, and the value round-tripped as `৳1,200.50` (decimal string `120050` poisha server-side per payload path).
  - (iii) No commission inputs: PASS. Admin → Rates shows `COMMISSION (PLATFORM-SET) 40% (Gross Total)` with text "Set by the platform/franchisor and shown read-only." Fee-head rows have inputs only for Amount (BDT) and VAT (BDT); Commission (BDT) is read-only text.
  - (iv) Percent VAT mode read-only: NOT VERIFIED LIVE (unit-tested only). Active profile v2 and all five Demo fee heads are `manual` VAT, so no percent-mode head exists on Demo to view. This matches the brief's known gap.
  - (v) Audit log and restore: PASS. First save wrote `rate_profile.create` at 12/21/2026 10:39:34 AM (local) on draft profile `04e62a16...`, details `{"status":"draft","vat_bp":0,"version":3,"vat_mode":"manual","commission_bp":4000,"effective_from":"2026-12-21"}`. Restored Admission Fee to `1,000.00`, saved again (Synced, no error, value round-tripped `৳1,000.00`, Commission `৳400.00`). Second audit row: `rate_profile.update` at 12/21/2026 10:41:17 AM on the same draft profile, details `{"vat_bp":0,"vat_mode":"manual","commission_bp":4000,"effective_from":"2026-12-21"}`. Leftover state: unpublished draft v3 exists with the original v2 values (not published; active profile remains Version 2).

Screenshots were viewed in the live browser session (Admin → Rates draft after save, and the Rates panel). No screenshot files were written to the repository; the local checkout was not modified.

## STAGE REPORT summary (A-OPS-1)

- Merge → PASS → squash commit `9c322f4826af0cb7101bd7438716bfbc122d90b5` on `main`; branch deleted.
- CI on new main → PASS → run 50728426632 SUCCESS.
- Vercel SHA match → PASS → production `dpl_BFmqNdYmp1DTXeDUr4nhYa6oTrSB` READY on same SHA.
- Demo formatted money save/round-trip → PASS → `1,200.50` accepted, `৳1,200.50` round-trip, Synced; audit row `rate_profile.create`.
- Demo no commission inputs → PASS → read-only platform-set commission 40%; Commission BDT read-only column.
- Demo percent-mode read-only → NOT VERIFIED LIVE (unit-tested only) → all Demo heads are manual VAT.
- Demo restore → PASS → Admission Fee back to `1,000.00`, audit row `rate_profile.update`; draft v3 remains unpublished.
- Secrets → none printed. Local checkout untouched.

## ORCHESTRATOR VERIFICATION (independent, 2026-12-21)

Not accepted on the executor's report alone. Re-checked by the orchestrator:

- `gh pr view 50` → `state: MERGED`, `mergeCommit: 9c322f4826af0cb7101bd7438716bfbc122d90b5`.
- `git ls-remote origin refs/heads/main refs/heads/task/CLT-T-176-commission-franchisor-set` → `main` at `9c322f4…`, task branch absent (deleted).
- `gh run view 50728426632` → `status: completed`, `conclusion: success`, `headSha: 9c322f4826af0cb7101bd7438716bfbc122d90b5`.

Findings carried forward:

1. `CLT-R-035` (Major, OPEN): a stale PWA service worker in the default browser profile served a bundle pinned to the retired Supabase project `iqvkylawsjsbbhaugvjz`; sign-in failed on DNS until a fresh profile loaded the current bundle. Mitigation task `CLT-T-178`.
2. Percent-mode read-only text still has no live-Demo coverage (all Demo heads manual VAT); remains a standing verification gap.
3. Demo leftover: unpublished rate-profile draft v3 with original v2 values; harmless, may be discarded during the next Demo housekeeping pass.

Verdict: CLT-T-177 DONE. Evidence complete, no secrets in the record.
