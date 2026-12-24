=== TASK BRIEF ===
TASK ID:         CLT-T-190
TITLE:           Squash-merge PR #55 (CLT-T-188 dual-mode calc & shared)
ASSIGNED TO:     A-OPS-1 (DevOps)
PRIORITY:        P0
DEPENDS ON:      CLT-T-188
PROJECT:         dp Ledger Track | ROOT: /home/zia/Documents/My Projects/Cosmo_Ledger_Track | CONTEXT FILE: AGENTS.md
SOURCE OF TRUTH: AGENTS.md §6, Hard Rule 19 (`CLT-D-055`)
OS / SHELL:      Linux / bash

You are A-OPS-1, role DevOps. Read AGENTS.md first. ENGLISH ONLY (`CLT-D-060`).
No secrets in output (Hard Rule 8). No destructive git commands (Hard Rule 18).

CONTEXT
PR #55 (`https://github.com/dannyzia/payment-ledger-track/pull/55`, branch
`task/CLT-T-188-dual-mode-calc`, head `37e385ee920998b0df922aef54c76e7b36d17d59`)
is Stage 1 of `CLT-D-062` (5 files in `packages/calc` and `packages/shared`,
orchestrator-verified).

OBJECTIVE
Wait for PR #55 CI checks to finish green, squash-merge PR #55 to `main`, delete the
task branch, and confirm CI passes on the new `main` squash SHA.

VERIFICATION (run in order; paste output)
1. `gh pr view 55 --json state,headRefOid,mergeable,statusCheckRollup` (WAIT if CI is still running; STOP if any check fails)
2. `gh pr merge 55 --squash --delete-branch --subject "feat(calc): add dual-mode percent or fixed rate support (CLT-T-188)" --body "Task: CLT-T-188"`
3. `git fetch origin main && git checkout main && git pull --ff-only origin main`
4. `gh run list --workflow=ci.yml --branch main --limit 3 --json databaseId,headSha,status,conclusion,url` (wait for completion of the new `main` HEAD run)

REPORT FORMAT: standard TASK REPORT (TASK ID, AGENT ID, STATUS, SUMMARY, FILES CHANGED, COMMANDS RUN, ACCEPTANCE, DEVIATIONS, ASSUMPTIONS, OPEN ISSUES, QUESTIONS).
=== END BRIEF ===
