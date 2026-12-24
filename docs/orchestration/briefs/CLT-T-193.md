=== TASK BRIEF ===
TASK ID:         CLT-T-193
TITLE:           Implement Stage 3 of CLT-D-062 (dual-mode rates API, sync, and UI)
ASSIGNED TO:     A-IMP-1 (Implementer)
PRIORITY:        P0
DEPENDS ON:      CLT-T-190 (`6d3793e`), CLT-T-192 (`bf551dc`)
PROJECT:         dp Ledger Track | ROOT: /home/zia/Documents/My Projects/Cosmo_Ledger_Track | CONTEXT FILE: AGENTS.md
SOURCE OF TRUTH: AGENTS.md §§4–6, docs/orchestration/DECISIONS.md (CLT-D-062), docs/runbooks/GATE_PARITY.md
OS / SHELL:      Linux / bash

You are A-IMP-1, role Implementer. Read AGENTS.md and docs/runbooks/GATE_PARITY.md first.
Work in a clean git worktree branched from `origin/main` (`bf551dc`):
`task/CLT-T-193-dual-mode-web`. ENGLISH ONLY (`CLT-D-060`).
No floats in money/rate paths (Hard Rule 2) — use `parseBdtToPoisha` / `formatPoishaToBdt`
and `parsePercentToBp` / `formatBpToPercent` from `@clt/shared`. No secrets (Hard Rule 8).

CONTEXT
Stages 1 & 2 of `CLT-D-062` are merged on `main` (`bf551dc`):
- `@clt/calc` supports `RateMode` (`'percent' | 'fixed'`) on commission and method charge.
- `@clt/shared` exports pure-integer `parsePercentToBp` and `formatBpToPercent`.
- Migration `20261223000028_dual_mode_rates.sql` adds dual-mode columns and
  per-method `charges_borne_by` to Postgres and updates all 7 rate/sync/expense RPCs.
Now wire the web app end to end so every center owns and edits its own Commission,
VAT, and Payment Method Charge in EITHER fixed BDT OR `%` (setting one nullifies the
other). Also keep `/admin/super/rates` as an optional Super Admin support override
(Option A), and fix the `resolveFeeSnapshot()` Gross = Base + VAT bug.

OBJECTIVE
Wire dual-mode (`percent` / `fixed` BDT) rates through `apps/web` APIs, sync, Dexie,
fee snapshot, expenses, entry form, `/admin/rates`, `/admin/super/rates`, and tests.

REQUIREMENTS
R1. Center Rates API (`apps/web/src/routes/api/v1/admin/rates/draft/+server.ts`):
    - Restore center-editable commission (reverse `CLT-T-176` strip).
    - Accept dual-mode fields with strict mutual-exclusivity Zod validation for:
      - profile default VAT (`vat.mode`, `vat.rateBp`, `vat.amountPoisha`),
      - profile default commission (`commission.mode`, `commission.rateBp`, `commission.amountPoisha`, `commission.base`),
      - fee-head VAT & commission (`vat_mode`, `vat_bp`, `vat_poisha`, `commission_mode`, `commission_bp`, `commission_poisha`),
      - method charges (`charge_mode`, `fee_bp`, `charge_poisha`, `charges_borne_by`).
    - Return all dual-mode fields in `GET`.

R2. Sync, Dexie, Fee Snapshot, Expenses & Entries:
    - Update `apps/web/src/lib/db/index.ts`, `apps/web/src/lib/sync/pull.ts`, `apps/web/src/routes/api/v1/sync/pull/+server.ts`, `apps/web/src/routes/api/v1/sync/push/+server.ts`, `apps/web/src/lib/fees/catalog.ts`, `apps/web/src/lib/fees/fee-snapshot.ts`, `apps/web/src/lib/db/expenses.ts`, `apps/web/src/routes/(app)/entries/new/+page.svelte`, and `apps/web/src/lib/ui/ReceiptBreakdown.svelte`.
    - Fix `resolveFeeSnapshot()`: fee-head `grossPoisha = amount_poisha + vat_poisha` in fixed VAT mode (not `amount_poisha` alone).
    - Update `saveExpenseOffline()` to compute fixed charge directly when `charge_mode === 'fixed'`.
    - Keep `entries/new` and `ReceiptBreakdown` showing either `%` or fixed BDT label cleanly.

R3. Center Rates UI (`apps/web/src/routes/(app)/admin/rates/+page.svelte`):
    - Follow the existing Jet-Age Coupon Wallet design system (`app.css` tokens, 44px touch targets). EN-only labels (`CLT-D-060`).
    - Remove all "Platform-Set / Read-Only" commission copy and remove raw basis-points inputs.
    - Give Commission, VAT, and Payment Method Charge TWO inputs each: **Amount (BDT)** and **Rate (%)** — entering a value in Amount clears `%` (`fixed` / `manual`), entering a value in `%` clears Amount (`percent`).
    - Persist per-method `charges_borne_by` dropdown (`business` / `customer`).
    - Show computed `Gross = Base + VAT` and computed Commission (BDT) clearly.

R4. Super Admin Rates UI (`apps/web/src/routes/(app)/admin/super/rates/+page.svelte` and `apps/web/src/routes/api/v1/admin/super/rates/+server.ts`):
    - Option A: keep `/admin/super/rates` as an optional Super Admin support override using the same dual-mode BDT-or-`%` rules (no raw basis points).

R5. Copy & Tests:
    - Update `docs/guides/dp-ledger-guide.html` (remove "commission is platform-set/read-only" wording).
    - Update/add API, sync, fee-snapshot, expense, and component tests (`apps/web/tests/admin/rates-panel.test.ts`, `apps/web/tests/admin/seat-rates-save.test.ts`, etc.) covering dual-mode save/publish, mutual-exclusivity cross-clearing, center commission editing (replacing the `CLT-T-176` strip test), per-method `charges_borne_by` persistence, and `resolveFeeSnapshot` `Gross = Base + VAT`.

R6. Commit and push on `task/CLT-T-193-dual-mode-web` (`feat(web): ...`, `Task: CLT-T-193`, `Rules: 1, 2, 3, 4, 5, 9, 11`). Do NOT open a PR or merge.

VERIFICATION (in clean worktree `/tmp/clt-193-wt`)
1. `pnpm --filter @clt/web exec svelte-kit sync && pnpm typecheck`
2. `pnpm lint`
3. `pnpm format`
4. `pnpm --filter @clt/web exec vitest run --no-file-parallelism`
5. `CLT_TEST_DB_NAME=clt_test_193 pnpm test`
6. `git push -u origin task/CLT-T-193-dual-mode-web` and remove `/tmp/clt-193-wt`.

REPORT FORMAT: standard TASK REPORT.
=== END BRIEF ===
