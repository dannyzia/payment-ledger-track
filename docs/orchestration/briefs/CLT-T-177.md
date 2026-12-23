=== TASK BRIEF ===
TASK ID:         CLT-T-177
TITLE:           Merge PR #50 (commission franchisor-set, SQUASH) and verify live on Demo
ASSIGNED TO:     A-OPS-1 (DevOps, separate IDE session)
PRIORITY:        P1
DEPENDS ON:      CLT-T-176 (DONE - PR #50 head 34892d1fa0d625870b999423cf2ac619b80fd6e5)
PROJECT:         dp Ledger Track | ROOT: /home/zia/Documents/My Projects/Cosmo_Ledger_Track | CONTEXT FILE: /home/zia/Documents/My Projects/Cosmo_Ledger_Track/AGENTS.md
SOURCE OF TRUTH: docs/orchestration/DECISIONS.md `CLT-D-055`/`CLT-D-061`; precedent: docs/orchestration/reports/CLT-T-146.md
OS / SHELL:      Linux / bash; gh CLI authenticated; Playwright (headed, DISPLAY=:0)

AUTHORIZATION
`CLT-REL-028` (commission-franchisor release) is authorized by the Orchestrator under `CLT-D-055`: merge PR #50 (head 34892d1fa0d625870b999423cf2ac619b80fd6e5) to `main` - **SQUASH merge (`gh pr merge 50 --squash`); `main` has required_linear_history and merge commits are BLOCKED** - then verify the redesigned rate panel live on the Demo deployment.

MANDATORY SAFETY ENVELOPE
- No force-push, no history rewrite beyond the squash merge. No repository file edits.
- `.env.local` checksum unchanged; no bypasses.
- Production: health-GET and bundle-fetch only. Demo: health-GET, bundle-fetch, the read-only owner session, and the rate-panel VIEW only - **no rate data changes on Demo** (view-only verification).

STEPS (paste real output/screenshots for each)
S1. Confirm PR #50 OPEN/MERGEABLE at head `34892d1fa0d625870b999423cf2ac619b80fd6e5` with all 4 checks SUCCESS; merge with `gh pr merge 50 --squash`; record the squash SHA on `main`; confirm `main` CI SUCCESS (web-suite step: ~71 files / ~902 tests).
S2. Vercel Production and Demo deployments on the squash SHA -> READY (commit statuses); both healths 200; `/api/v1/students` 401 both.
S3. LIVE rate-panel verification (authenticated read-only, Demo deployment): sign in as the demo owner fixture (demo credentials in `docs/runbooks/DEMO_ENVIRONMENT.md`) -> open Admin -> Rate panel -> the redesigned per-head columns render: Fee Head | Amount (BDT) | VAT (BDT) | Gross | Commission % | Commission (BDT); a percent-mode head renders VAT read-only as mode text; NO VAT-mode dropdown; NO basis-points column. Screenshots desktop + mobile. Change nothing - view only.
S4. Bundle isolation: Production `prod >= 1 / demo 0 / staging 0`; Demo mirror (paste counts).
S5. T+10m monitoring: both healths 200.
S6. Final: `.env.local` checksum unchanged; no bypasses; report.

ACCEPTANCE
A1 - squash merge commit on `main` + CI green incl. web-suite step.
A2 - both deployments READY on the squash SHA; health 200; `/students` 401.
A3 - LIVE: the redesigned rate panel renders the new columns; percent-mode head read-only; no VAT-mode dropdown; no basis-points column (screenshots desktop + mobile).
A4 - bundle isolation holds.
A5 - monitoring clean; checksums unchanged.

STOP CONDITIONS: PR not MERGEABLE at 34892d1 (report); CI red on the squash SHA (paste); the rate panel does not render the new columns on Demo (FAIL, rollback per runbook, then report); deployment/health anomalies (rollback, then report).

REPORT FORMAT: TASK REPORT (below). Return it to the Orchestrator via Zia.
=== END BRIEF ===

=== TASK REPORT ===
TASK ID:         CLT-T-177
AGENT ID:
STATUS:          DONE | PARTIAL | BLOCKED | FAILED
SUMMARY:         <max 5 lines>
MERGE:           <squash SHA; main CI run id + result incl. web counts>
DEPLOYMENTS:     <READY confirmations; health; /students 401>
LIVE PANEL:       <new columns render; percent head read-only; screenshots desktop + mobile>
BUNDLE:          <isolation counts>
MONITORING:      <T+10m readings>
POST:            <checksums; no bypasses>
ACCEPTANCE:      A1-A5 each PASS|FAIL with evidence
DEVIATIONS:      <list; "none" if none>
ASSUMPTIONS:     <list; "none" if none>
OPEN ISSUES:     <list; "none" if none>
QUESTIONS:       <exactly one, or "none">
=== END REPORT ===
