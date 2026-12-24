=== TASK BRIEF ===
TASK ID:         CLT-T-187
TITLE:           Squash-merge PR #54 and return root checkout to main
ASSIGNED TO:     A-OPS-1 (DevOps)
PRIORITY:        P1
DEPENDS ON:      CLT-T-186
PROJECT:         dp Ledger Track | ROOT: /home/zia/Documents/My Projects/Cosmo_Ledger_Track | CONTEXT FILE: AGENTS.md
SOURCE OF TRUTH: AGENTS.md §6, Hard Rule 19 (`CLT-D-055`)
OS / SHELL:      Linux / bash

You are A-OPS-1, role DevOps, working on the project "dp Ledger Track" at /home/zia/Documents/My Projects/Cosmo_Ledger_Track.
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
PR #54 (`task/CLT-T-186-orch-records`, head `11e8e98b275b166bff19112c8ad049fa3950c123`)
commits the verified orchestration records (43 docs/evidence files, zero code changes).
All 4 checks on PR #54 are SUCCESS (`Lint, Typecheck, and Test` run `51247853155`,
Vercel prod/demo previews, Preview Comments) and the PR is MERGEABLE. The root checkout
is currently on `task/CLT-T-186-orch-records` and holds unrelated untracked files that
must be left untouched.
Authority: `CLT-D-055` / Hard Rule 19 (autonomous merge for verified scope).
Language: ENGLISH ONLY (`CLT-D-060`).

OBJECTIVE
Squash-merge PR #54 into `main`, delete the remote and local task branch, confirm CI
passes on the new `main` squash SHA, and leave the root checkout on `main` at that SHA.

SCOPE (the ONLY actions permitted)
- Squash-merge GitHub PR #54 (`11e8e98b275b166bff19112c8ad049fa3950c123`) into `main`
- Delete remote and local branch `task/CLT-T-186-orch-records`
- Switch the root checkout at `/home/zia/Documents/My Projects/Cosmo_Ledger_Track` back to `main` and fast-forward to `origin/main`

OUT OF SCOPE (you MUST NOT do these)
- Editing, staging, deleting, or resetting any tracked or untracked files (leave all untracked files, including `docs/orchestration/briefs/CLT-T-187.md` and `CLT-T-188.md`, intact)
- Running `git clean`, `git reset --hard`, or `git checkout -- .`
- Touching any hosted database or running manual deployments

INPUTS (read these first)
- `AGENTS.md` (§6 Conventions, Hard Rules 8, 18, 19)

REQUIREMENTS (numbered; each is testable)
R1. Confirm PR #54 head SHA is `11e8e98b275b166bff19112c8ad049fa3950c123` and all checks are `SUCCESS` before merging.
R2. Squash-merge PR #54 with `--delete-branch`, commit title `docs(orch): archive CLT-T-177..185 records and handover (CLT-T-186)` and body `Task: CLT-T-186`.
R3. Wait for GitHub Actions `CI` (`Lint, Typecheck, and Test`) on the new `main` squash SHA and confirm `conclusion: success` (record run URL and SHA).
R4. Switch the root checkout to `main`, run `git pull --ff-only origin main`, and delete local branch `task/CLT-T-186-orch-records`. Confirm `git status -s` shows zero modified tracked files and that `docs/orchestration/briefs/CLT-T-187.md` and `CLT-T-188.md` are still present.

HARD RULES THAT APPLY
- Rule 8: No secrets in output or reports.
- Rule 18: No destructive git commands (`reset --hard`, `clean`, force-push).
- Rule 19: Autonomous merge under `CLT-D-055` with recorded CI evidence.

ACCEPTANCE CRITERIA
A1. PR #54 state is `MERGED` and `origin/main` points to the new squash commit — verified by: `gh pr view 54` and `git ls-remote origin refs/heads/main`.
A2. `CI` workflow succeeds on the exact new `main` squash SHA — verified by: `gh run list --branch main --limit 3`.
A3. Root checkout is on `main` at the exact squash SHA with zero modified tracked files and local branch `task/CLT-T-186-orch-records` deleted — verified by: `git rev-parse --abbrev-ref HEAD && git rev-parse HEAD && git diff --name-only`.

VERIFICATION (run in order; paste output)
1. `gh pr view 54 --json state,headRefOid,mergeable,statusCheckRollup`
2. `gh pr merge 54 --squash --delete-branch --subject "docs(orch): archive CLT-T-177..185 records and handover (CLT-T-186)" --body "Task: CLT-T-186"`
3. `git fetch origin main && git checkout main && git pull --ff-only origin main && git branch -D task/CLT-T-186-orch-records`
4. `git rev-parse --abbrev-ref HEAD && git rev-parse HEAD && git diff --name-only`
5. `ls -la docs/orchestration/briefs/CLT-T-187.md docs/orchestration/briefs/CLT-T-188.md`
6. `gh run list --workflow=ci.yml --branch main --limit 3 --json databaseId,headSha,status,conclusion,url` (wait until the run for the new `main` HEAD completes)

STOP CONDITIONS (stop and report BLOCKED if)
- PR #54 head SHA is not `11e8e98b275b166bff19112c8ad049fa3950c123` or any check is not `SUCCESS`.
- `git checkout main` or `git pull --ff-only` reports conflicts or modified tracked files.
- CI on the new `main` squash SHA fails.

REPORT FORMAT: TASK REPORT (below). Return it to the Orchestrator via Zia.

=== TASK REPORT ===
TASK ID:         CLT-T-187
AGENT ID:        A-OPS-1
STATUS:          DONE | PARTIAL | BLOCKED | FAILED
SUMMARY:         <max 5 lines>
FILES CHANGED:   <path — create/modify/delete — one-line reason, or "none">
COMMANDS RUN:    <each command, then the real output>
ACCEPTANCE:      A1 PASS|FAIL — evidence | A2 PASS|FAIL — evidence | A3 PASS|FAIL — evidence
DEVIATIONS:      <list or "none">
ASSUMPTIONS:     <list or "none">
OPEN ISSUES:     <list or "none">
QUESTIONS:       <exactly one, or "none">
=== END REPORT ===
=== END BRIEF ===
