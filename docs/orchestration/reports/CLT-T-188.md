# CLT-T-188 — Dual-mode (percent or fixed BDT) rate support in calc and shared packages

- Date: 2026-12-23
- Executor: A-IMP-1 (Implementer), branch `task/CLT-T-188-dual-mode-calc`, commit `37e385ee920998b0df922aef54c76e7b36d17d59`
- Brief: `docs/orchestration/briefs/CLT-T-188.md`
- Result: DONE — exact 5 SCOPE files (`+579/−1`), `ENGINE_VERSION = 1` unchanged, pure integer math.
- Executor test evidence: `@clt/calc` 21/21 (`fixtures` 8, `dual_mode` 7, `properties` 6); `@clt/shared` 22/22 (`students` 5, `wire` 12, `percent` 5); `typecheck` 0/0; `lint` 0 errors (80 pre-existing warnings); `format` clean; web vitest 74 files / 934 tests passed.

## ORCHESTRATOR VERIFICATION (independent, 2026-12-23)

- `git show --stat 37e385e` → exact 5 SCOPE files: `packages/calc/src/calculate.ts`, `packages/calc/src/types.ts`, `packages/calc/test/dual_mode.test.ts`, `packages/shared/src/money.ts`, `packages/shared/test/percent.test.ts`.
- `ENGINE_VERSION` confirmed `1`.
- Pure integer check on `packages/shared/src/money.ts`: no `parseFloat`, no `Math.round`, only `Number(bpBig)` converting validated integer bigint to JS number.
- PR opened for CI on `37e385e`.
