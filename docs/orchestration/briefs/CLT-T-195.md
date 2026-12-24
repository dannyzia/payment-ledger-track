=== TASK BRIEF ===
TASK ID:         CLT-T-195
TITLE:           Squash-merge PR #57 and run local dual-mode rates click-through
ASSIGNED TO:     A-OPS-1 (DevOps)
PRIORITY:        P0
DEPENDS ON:      CLT-T-194 (PASS)
PROJECT:         dp Ledger Track | ROOT: /home/zia/Documents/My Projects/Cosmo_Ledger_Track | CONTEXT FILE: AGENTS.md
SOURCE OF TRUTH: AGENTS.md §§4–6, Hard Rule 19 (`CLT-D-055`), CLT-D-062
OS / SHELL:      Linux / bash

You are A-OPS-1, role DevOps. Read AGENTS.md first. ENGLISH ONLY (`CLT-D-060`).
No secrets in output (Hard Rule 8). No hosted DB writes or migrations in this task.

CONTEXT
PR #57 (`https://github.com/dannyzia/payment-ledger-track/pull/57`, branch
`task/CLT-T-193-dual-mode-web`, head `e10f314`) passed Zero-Trust audit `CLT-T-194`
(0 Blocker / 0 Major / 2 Minor). Stage 1 (`6d3793e`) and Stage 2 (`bf551dc`) are
already on `main`. This task merges PR #57 and proves the rendered dual-mode UI works
in a real browser on the local stack before we roll out migrations 28 & 29 to hosted DBs.

SCOPE
1. Confirm PR #57 CI is green (`gh pr view 57`); WAIT if running, STOP if red.
2. Squash-merge PR #57 with `--delete-branch`, subject
   `feat(web): dual-mode rate API, sync, and UI (CLT-T-193)`, body `Task: CLT-T-193`.
3. Confirm CI passes on the new `main` squash SHA; fast-forward local `main`.
4. Clean worktree `/tmp/clt-195-wt` of `origin/main` → `pnpm install --frozen-lockfile`.
   Using LOCAL Supabase overrides (`127.0.0.1:54321/54322`, empty `BOOTSTRAP_CENTER_CODE`),
   run `pnpm db:reset` + `pnpm db:bootstrap`, recreate MHK owner locally, start dev
   server on a free port (record it).
5. Real-browser click-through as MHK owner on `/admin/rates`:
   - Confirm no "Platform-Set / Read-Only" copy and no raw basis-points inputs.
   - Enter fixed BDT Amount on a fee head's VAT (e.g. `100`), confirm `%` clears.
   - Enter `%` on Commission (e.g. `40`), confirm Amount clears; save draft.
   - Enter fixed BDT Charge on one payment method (e.g. `20`), switch its
     `charges_borne_by` dropdown, save draft & publish.
   - Reload page: confirm published version shows all saved modes & per-method bearer.
   - Open `/entries/new` for that fee head: confirm `Gross = Base + VAT` and exact
     calculated commission & method charge.
   - Capture screenshots + logs in `docs/orchestration/evidence/CLT-T-195/`.
6. Remove `/tmp/clt-195-wt`. Do NOT write to Demo or Prod.

REPORT FORMAT: standard TASK REPORT.
=== END BRIEF ===
