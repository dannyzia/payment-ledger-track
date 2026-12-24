=== TASK BRIEF ===
TASK ID:         CLT-T-192
TITLE:           Squash-merge PR #56 (CLT-T-189/189r2 dual-mode DB migration)
ASSIGNED TO:     A-OPS-1 (DevOps)
PRIORITY:        P0
DEPENDS ON:      CLT-T-189r2
PROJECT:         dp Ledger Track | ROOT: /home/zia/Documents/My Projects/Cosmo_Ledger_Track | CONTEXT FILE: AGENTS.md
SOURCE OF TRUTH: AGENTS.md §6, Hard Rule 19 (`CLT-D-055`)
OS / SHELL:      Linux / bash

You are A-OPS-1, role DevOps. Read AGENTS.md first. ENGLISH ONLY (`CLT-D-060`).
No secrets in output (Hard Rule 8). No destructive git commands (Hard Rule 18).
Do NOT apply this migration to any hosted database yet — merge only.

CONTEXT
PR #56 (`https://github.com/dannyzia/payment-ledger-track/pull/56`, branch
`task/CLT-T-189-dual-mode-db`, head `5ec761d752f670dcb78cc000741981ccea47b8a5`)
is Stage 2 of `CLT-D-062`. Audit `CLT-T-191` verified schema/security/locks/dev-DB-revert
and flagged one Major finding (`public.` qualification masked the redefinition guard),
resolved in `CLT-T-189r2` (`5ec761d`, 19/19 passed).

OBJECTIVE
Wait for PR #56 CI checks to finish green, squash-merge PR #56 to `main`, delete the
task branch, and confirm CI passes on the new `main` squash SHA.

VERIFICATION (run in order; paste output)
1. `gh pr view 56 --json state,headRefOid,mergeable,statusCheckRollup` (WAIT if CI is still running; STOP if any check fails)
2. `gh pr merge 56 --squash --delete-branch --subject "feat(db): dual-mode rate schema, constraints, and RPCs (CLT-T-189)" --body "Task: CLT-T-189"`
3. `git fetch origin main && git checkout main && git pull --ff-only origin main`
4. `gh run list --workflow=ci.yml --branch main --limit 3 --json databaseId,headSha,status,conclusion,url` (wait for completion of the new `main` HEAD run)

REPORT FORMAT: standard TASK REPORT.
=== END BRIEF ===
