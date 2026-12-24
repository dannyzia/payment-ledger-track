=== TASK BRIEF ===
TASK ID:         CLT-T-188
TITLE:           Add dual-mode (percent or fixed BDT) rate support to calc and shared packages
ASSIGNED TO:     A-IMP-1 (Implementer)
PRIORITY:        P0
DEPENDS ON:      none (Stage 1 of CLT-D-062)
PROJECT:         dp Ledger Track | ROOT: /home/zia/Documents/My Projects/Cosmo_Ledger_Track | CONTEXT FILE: AGENTS.md
SOURCE OF TRUTH: AGENTS.md §§4–6, packages/calc/src/{types,calculate,errors,rounding}.ts, packages/shared/src/money.ts
OS / SHELL:      Linux / bash

You are A-IMP-1, role Implementer, working on the project "dp Ledger Track" at /home/zia/Documents/My Projects/Cosmo_Ledger_Track.
You have no memory of earlier work. Everything you need is in this brief and the files it lists.
1. Read the project context file (AGENTS.md) before anything else. Its hard rules override this brief. If they conflict with this brief, stop and report BLOCKED.
2. Do exactly what this brief says. Do no extra work. Do not refactor, rename, or reformat anything not listed under SCOPE.
3. Touch only the files listed under SCOPE. If you need another file, stop and report BLOCKED.
4. Do not invent facts, numbers, prices, terms, or laws. If you do not know, write UNKNOWN and say exactly what is needed.
5. Run every step under VERIFICATION and paste the real output. Never write "should work" or "tests pass" without pasted output.
6. Never print, store, or request secrets, credentials, or personal data.
7. If anything is ambiguous, stop and put exactly one question under QUESTIONS in your report. Do not guess.
8. If you cannot complete a step, report BLOCKED with the reason. Do not improvise a workaround.
9. Finish by writing the TASK REPORT in the exact format given at the end of this brief.

CONTEXT
Owner decision `CLT-D-062` (2026-12-23, approved by Zia) supersedes `CLT-D-061`:
every center sets its own Commission, VAT, and Payment Method Charge, and for ALL THREE
the center enters EITHER a fixed BDT amount OR a percentage (setting one nullifies the
other). Today `packages/calc` calculates commission and payment-method charge ONLY from
basis points (`mulBp`), and `packages/shared` has no pure-integer percentage-string parser
(to avoid floating-point math when converting UI percentage text to integer basis points).
Work in a CLEAN git worktree branched from `origin/main` (`task/CLT-T-188-dual-mode-calc`);
do NOT work in the dirty root checkout. Keep `ENGINE_VERSION = 1` and preserve 100%
backward compatibility with every existing `RateSnapshot` (omitted mode defaults to
`'percent'`). Language: ENGLISH ONLY (`CLT-D-060`).

OBJECTIVE
Extend `packages/calc` to calculate commission and payment-method charge in either
`'percent'` or `'fixed'` (poisha) mode with strict mutual-exclusivity validation, and add
pure-integer percentage-to-basis-points parsing/formatting helpers to `packages/shared`,
with exact-integer unit and `fast-check` property tests.

SCOPE (the ONLY files you may create or modify)
- `packages/calc/src/types.ts` — modify
- `packages/calc/src/calculate.ts` — modify
- `packages/calc/test/dual_mode.test.ts` — create
- `packages/shared/src/money.ts` — modify
- `packages/shared/test/percent.test.ts` — create

OUT OF SCOPE (you MUST NOT do these)
- Changing `ENGINE_VERSION` (MUST remain `1`)
- Editing any file under `supabase/`, `apps/web/`, `scripts/`, `docs/`, or existing test files
- Introducing any floating-point arithmetic (`parseFloat`, `Number(x) * 100`, `Math.round` on money/rates)
- Opening a PR or merging (push the branch only; orchestrator handles PR creation/merge)

INPUTS (read these first)
- `AGENTS.md` (§§4, 5, 6)
- `packages/calc/src/types.ts`
- `packages/calc/src/calculate.ts`
- `packages/calc/src/errors.ts`
- `packages/calc/src/rounding.ts`
- `packages/calc/test/fixtures.test.ts` and `packages/calc/test/properties.test.ts`
- `packages/shared/src/money.ts` and `packages/shared/src/index.ts`

REQUIREMENTS (numbered; each is testable)
R1. In `packages/calc/src/types.ts`:
    - Export `export type RateMode = 'percent' | 'fixed';`
    - Extend `RateSnapshot.commission` to:
      `{ mode?: RateMode | undefined; bp: number; fixedPoisha?: SerializedPoisha | undefined; base: CommissionBase }`
    - Extend `RateSnapshot` with optional method-charge dual-mode fields:
      `chargeMode?: RateMode | undefined;`
      `chargeFixedPoisha?: SerializedPoisha | undefined;`
    - Keep `ENGINE_VERSION = 1` unchanged. All existing `RateSnapshot` literals without `mode`/`fixedPoisha`/`chargeMode`/`chargeFixedPoisha` MUST continue to typecheck identically under `strict` + `exactOptionalPropertyTypes` (check `tsconfig`).

R2. In `packages/calc/src/calculate.ts` (mutual exclusivity & calculation):
    - Validate `commissionMode = snapshot.commission.mode ?? 'percent'`. If not `'percent'` or `'fixed'`, throw `InvalidCalcInputError`.
    - When `commissionMode === 'fixed'`:
      - `snapshot.commission.bp` MUST be `0` (otherwise throw `InvalidCalcInputError`).
      - `snapshot.commission.fixedPoisha` MUST be defined and match `/^\d+$/` (non-negative integer decimal string; otherwise throw `InvalidCalcInputError`).
      - Unless `input.commissionOverridePoisha` is supplied, `commissionPoisha = BigInt(snapshot.commission.fixedPoisha)`.
    - When `commissionMode === 'percent'`:
      - `snapshot.commission.fixedPoisha`, if defined, MUST be `'0'` (otherwise throw `InvalidCalcInputError`).
      - Existing `bp` validation (`0..10000` integer) and `mulBp(commissionBase, snapshot.commission.bp)` behavior MUST stay unchanged.
    - Validate `chargeMode = snapshot.chargeMode ?? 'percent'`. If not `'percent'` or `'fixed'`, throw `InvalidCalcInputError`.
    - When `chargeMode === 'fixed'`:
      - `snapshot.chargeBp` MUST be `0` (otherwise throw `InvalidCalcInputError`).
      - `snapshot.chargeFixedPoisha` MUST be defined and match `/^\d+$/` (otherwise throw `InvalidCalcInputError`).
      - `chargePoisha = BigInt(snapshot.chargeFixedPoisha)`.
    - When `chargeMode === 'percent'`:
      - `snapshot.chargeFixedPoisha`, if defined, MUST be `'0'` (otherwise throw `InvalidCalcInputError`).
      - Existing `chargeBp` validation (`0..10000` integer) and `mulBp(grossPoisha, snapshot.chargeBp)` behavior MUST stay unchanged.
    - Partitioning (`businessChargePoisha` vs `customerChargePoisha` by `chargesBorneBy`), guard order (`DeductionsExceedGrossError` evaluated FIRST when `vatPoisha + commissionPoisha + businessChargePoisha > grossPoisha`, before non-negativity checks), and balancing identity (`netAfterDeductionsPoisha = grossPoisha - vatPoisha - commissionPoisha - businessChargePoisha`) MUST hold in every mode.

R3. In `packages/shared/src/money.ts` (exported via existing `packages/shared/src/index.ts`):
    - Export `parsePercentToBp(input: string): number`:
      - Pure integer string parsing (ZERO floats — no `parseFloat`, no `Number(s) * 100`).
      - Trims whitespace and strips a single optional trailing `%` (plus any whitespace before `%`).
      - Accepts `0` to `100` inclusive with at most 2 decimal places (examples: `'0'` → `0`, `'0.01'` → `1`, `'1.15'` → `115`, `'1.5'` → `150`, `'42'` → `4200`, `'42.5'` → `4250`, `'100'` → `10000`, `'100.00'` → `10000`, `'15%'` → `1500`).
      - Rejects (throws `Error`) empty string, negative values, values `> 100` (e.g. `'100.01'`, `'101'`), more than 2 decimal digits (e.g. `'1.155'`), multiple decimals, or non-numeric strings.
    - Export `formatBpToPercent(bp: number): string`:
      - Throws `RangeError` if `bp` is not an integer in `0..10000`.
      - Pure integer formatting (no float division): `0` → `'0'`, `1` → `'0.01'`, `10` → `'0.1'`, `115` → `'1.15'`, `150` → `'1.5'`, `4200` → `'42'`, `4250` → `'42.5'`, `10000` → `'100'`.

R4. Tests:
    - `packages/calc/test/dual_mode.test.ts`:
      - Exact-integer unit tests covering all combinations of `(VAT: manual | percent_of_gross | percent_inclusive) × (commission: percent | fixed) × (charge: percent | fixed)`.
      - Customer-borne vs business-borne fixed method charge (proving customer-borne fixed charge creates `0n` business liability and does not reduce `netAfterDeductionsPoisha`, while `chargePoisha === customerChargePoisha`).
      - Commission override taking precedence over `commission.mode === 'fixed'`.
      - Mutual-exclusivity rejection tests (`InvalidCalcInputError`) for every invalid combination (fixed commission with non-zero `bp`, percent commission with non-zero `fixedPoisha`, missing/negative/non-integer `fixedPoisha`, fixed charge with non-zero `chargeBp`, percent charge with non-zero `chargeFixedPoisha`, invalid mode string).
      - `DeductionsExceedGrossError` precedence when fixed commission and/or fixed business charge exceeds `grossPoisha`.
      - `fast-check` property tests (at least 500 runs) across random valid fixed/percent combinations verifying `vat + commission + businessCharge + net === gross`, `businessCharge + customerCharge === charge`, and all outputs `>= 0n`.
    - `packages/shared/test/percent.test.ts`:
      - Exact unit tests for every `parsePercentToBp` and `formatBpToPercent` case, round-trip across all integers `0..10000` (`parsePercentToBp(formatBpToPercent(bp)) === bp`), and rejection cases.

R5. Commit and push on branch `task/CLT-T-188-dual-mode-calc` using Conventional Commits (`feat(calc): ...` / `feat(shared): ...`) with trailers `Task: CLT-T-188` and `Rules: 1, 2, 3, 4`.

HARD RULES THAT APPLY
- Rule 1: Never hardcode any business rate.
- Rule 2: Integer poisha / integer basis points everywhere; no floats in money or rate paths; poisha values are decimal strings on wire/snapshot.
- Rule 3: `packages/calc` is the sole authoritative calculation engine; pure functions only.
- Rule 4: Zero breaking changes to existing `RateSnapshot` records (`ENGINE_VERSION` stays `1`).
- Rule 8: No secrets printed.

ACCEPTANCE CRITERIA
A1. `packages/calc` tests (existing `fixtures.test.ts`, `properties.test.ts`, plus new `dual_mode.test.ts`) all pass — verified by: `pnpm --filter @clt/calc test`.
A2. `packages/shared` tests (existing + new `percent.test.ts`, including full `0..10000` round-trip) all pass — verified by: `pnpm --filter @clt/shared test`.
A3. Monorepo typecheck, lint, format check, and web vitest suite pass with zero regressions — verified by: `pnpm --filter @clt/web exec svelte-kit sync && pnpm typecheck && pnpm lint && pnpm format && pnpm --filter @clt/web test`.
A4. Only the 5 SCOPE files are modified/created on `task/CLT-T-188-dual-mode-calc`, pushed to `origin` — verified by: `git diff --stat origin/main...HEAD`.

VERIFICATION (run in order in the clean worktree; redirect test logs if long, never pipe `pnpm test | tail` without capturing exit code; paste real output)
1. `git worktree add /tmp/clt-188-wt -b task/CLT-T-188-dual-mode-calc origin/main && cd /tmp/clt-188-wt && pnpm install --frozen-lockfile`
2. Implement R1–R4 inside `/tmp/clt-188-wt`.
3. `pnpm --filter @clt/calc test`
4. `pnpm --filter @clt/shared test`
5. `pnpm --filter @clt/web exec svelte-kit sync && pnpm typecheck`
6. `pnpm lint`
7. `pnpm --filter @clt/web exec vitest run --no-file-parallelism`
8. `git diff --stat origin/main...HEAD` (after committing) and `git push -u origin task/CLT-T-188-dual-mode-calc`
9. Clean up `/tmp/clt-188-wt` (`git worktree remove /tmp/clt-188-wt`) after pushing.

STOP CONDITIONS (stop and report BLOCKED if)
- Any existing test in `packages/calc`, `packages/shared`, or `apps/web` requires modifying a file outside SCOPE.
- `packages/shared/src/index.ts` does not re-export `./money.js` (check first; if not, report BLOCKED).

REPORT FORMAT: TASK REPORT (below). Return it to the Orchestrator via Zia.

=== TASK REPORT ===
TASK ID:         CLT-T-188
AGENT ID:        A-IMP-1
STATUS:          DONE | PARTIAL | BLOCKED | FAILED
SUMMARY:         <max 5 lines>
FILES CHANGED:   <path — create/modify/delete — one-line reason>
COMMANDS RUN:    <each command, then the real output (trim to 40 lines)>
ACCEPTANCE:      A1 PASS|FAIL — evidence | A2 PASS|FAIL — evidence | A3 PASS|FAIL — evidence | A4 PASS|FAIL — evidence
DEVIATIONS:      <anything done differently from the brief, and why; "none" if none>
ASSUMPTIONS:     <list; "none" if none>
OPEN ISSUES:     <list; "none" if none>
QUESTIONS:       <exactly one, or "none">
=== END REPORT ===
=== END BRIEF ===
