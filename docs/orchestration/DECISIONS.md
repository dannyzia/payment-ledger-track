# Orchestration & Owner Decisions — Cosmo Ledger Track

Created: 2026-11-06, per `ORCHESTRATOR.md` §13 and Gate G0 of
`G0_READINESS_CHECKLIST.md` §3.

**This file records orchestrator and Owner (Zia) decisions only.** Implementer
choices where the PRD was silent stay in the root `DECISIONS.md`; the two logs
are separate on purpose (AGENTS.md §3). Do not merge them.

## 0. ID space — read before adding an entry

Decision IDs are `CLT-D-nnn` and **never reused** (AGENTS.md §6). The two logs
share that space:

- Root `DECISIONS.md` already owns `CLT-D-001` … `CLT-D-025`, `CLT-D-030` … `CLT-D-032`,
  `CLT-D-035`, `CLT-D-036`, `CLT-D-039`, `CLT-D-040`, `CLT-D-042`, `CLT-D-043`, `CLT-D-044`
  (with `042`–`044` on branch `task/CLT-T-105-students-fee-receipts`, uncommitted for `043`–`044`),
  plus the `CLT-POLICY-Q1` … `CLT-POLICY-Q4` policy headings.
- This file owns `CLT-D-026`, `CLT-D-028` … `CLT-D-030`, `CLT-D-032` … `CLT-D-035`,
  `CLT-D-037` … `CLT-D-041`, and `CLT-D-045` … `CLT-D-055`. (Note: `CLT-D-039` and `CLT-D-040`
  were historically collided between root and orchestration logs in Nov/Dec 2026; do not reuse any ID below `056`.)
- **The next free decision ID is `CLT-D-056`.**

`G0_READINESS_CHECKLIST.md` §4 originally proposed `CLT-D-001` for the G0 line;
that number was already taken, so it now points here. Numbers are assigned when
an entry is written, never reserved in advance.

## 1. Status words

`CONFIRMED` — decided by Zia, quoted or dated.
`PENDING` — awaiting Zia; the question and options are ready.
`SUPERSEDED` — replaced by a later entry, which is named.

## 2. Open — awaiting Zia

### CLT-D-026 — G0 Intake accepted

```
Status: PENDING
Date: <YYYY-MM-DD>
Decided by: Zia
Options: accept G0 as recorded in docs/orchestration/G0_READINESS_CHECKLIST.md;
         or hold G0 open
Outcome: ACCEPTED | HELD
Scope: goal, non-goals, constraints (AGENTS.md rev 8), roster (ORCHESTRATOR.md §5),
       records in docs/orchestration/
Reason: <one sentence in Zia's words>
```

Still open before this can be answered: the roster table in `ORCHESTRATOR.md`
§5 is `<fill>` for every role. `LEDGER.md`, `RISKS.md` and this file now exist,
so the "ledger created" criterion is met.

### CLT-D-035 — Governance Boundary: Owner Business Decisions vs Agent Technical Autonomy

```
Status: CONFIRMED
Date: 2026-11-13
Decided by: Zia (Owner)
Options: Require Owner approval on technical/architectural choices;
         or establish clear boundary: Owner owns business decisions exclusively,
         agents hold full autonomy and responsibility for technical execution.
Outcome: Strict division of responsibility: Owner owns business decisions exclusively;
         technical execution, correctness, architecture, and verification belong
         autonomously to agents and do not require Owner approval.
Scope: Repository-wide governance, architecture, technical execution, and approvals
Reason: Zia (chat, 2026-11-13): "ZIA-APPROVED. You may write in your decision.md that ZIA only
        take business decision. And Zia took it while replying to your answer. The technical
        part is yours, I do not know that the technical things that u had done is correct
        or not. and actually dones not require my approval on those."
```

Consequences:
1. Business scope, commercial terms, rate policy defaults (Q1–Q4), franchise rules, and release authorizations belong exclusively to Zia.
2. Technical implementation, database migrations, test harnesses, code design, refactorings, and gate verification are owned autonomously by the agent team. Technical correctness is verified by automated test suites and readiness gates, not by owner inspection.

### CLT-D-033 — Multi-Tenant Migration, Bootstrap & Test Harness Remediation (Post-076 Drift)

```
Status: CONFIRMED
Date: 2026-11-11
Decided by: Orchestrator (technical remediation; no business-policy change)
Options: Keep Nov 10 bolt-on patches (008_center_provisioning_v2.sql, session-wide
         row_security=off in 006, current_user='postgres' clauses in 004, dummy
         auth.users insert in bootstrap.ts);
         or fold canonical PRD §7.4 methods/payables cleanly into 007, remove 008 and
         RLS workarounds, remove dummy SQL auth inserts from bootstrap.ts, and fix
         schema/bootstrap/view_parity test harnesses cleanly
Outcome: Fold canonical 5-method / 4-payable seed cleanly into 007; remove 008, RLS
         workarounds, and bootstrap dummy auth SQL insert; fix schema, bootstrap, and
         view_parity test harnesses and verify on clean throwaway/isolated stacks
Scope: supabase/migrations/2026102900000{4,6,7}_*.sql, deletion of 008 and
       scripts/clt-bootstrap-verify.ts, scripts/bootstrap.ts, tests/db/{schema,bootstrap}.test.ts,
       apps/web/tests/reports/view_parity.test.ts
Reason: 1) Migration 007's single `card_charge` payable (linked to visa only) left
       mastercard un-payable in generate_monthly_settlements and broke combined_card code
       matching in tolerance.ts; folding PRD §7.4's 5 methods (cash, bkash, visa,
       mastercard, bank_transfer) and 4 payables (vat_payable, bkash_charge_payable,
       visa_charge_payable, mastercard_charge_payable) into uncommitted baseline 007 honors
       CLT-D-030's clean declarative baseline without bolt-on 008 patch debt.
       2) postgres holds rolbypassrls = true in Postgres/Supabase, making session-level
       set_config('row_security', 'off', false) in 006 (connection-pool poisoning) and
       `OR current_user = 'postgres'` clauses on TO authenticated policies in 004 unnecessary.
       3) scripts/bootstrap.ts must rely strictly on Supabase Auth Admin API without dummy
       auth.users SQL inserts; bootstrap.test.ts verifies real Auth+DB cleanly against an
       empty/isolated Supabase stack with 2-center assertions.
       4) view_parity.test.ts uses role 'staff' instead of 'owner' so running against any
       center with an existing active owner never violates uq_one_owner.
```

### CLT-D-034 — Remediation of Multi-Center Regressions Found in CLT-T-077 Audit

```
Status: CONFIRMED
Date: 2026-11-11
Decided by: Orchestrator (following A-AUD-1 CHANGES REQUESTED audit on CLT-T-077)
Options: Option A — Restore canonical HEAD / PRD / API contracts inside 004 and 006 plus
         database.types.ts and settlement_recon.test.ts / schema.test.ts before accepting
         remediation. Option B — Alter SvelteKit API routes and UI recovery map to adopt the
         mutated 006 signatures/error codes and weaken security rules.
Outcome: Option A — Restore canonical PRD, HEAD, and SvelteKit API contracts
Scope: supabase/migrations/20261029000004_security_and_rls.sql,
       supabase/migrations/20261029000006_functions_settlement_recon_month.sql,
       apps/web/src/lib/database.types.ts,
       tests/db/settlement_recon.test.ts,
       tests/db/schema.test.ts
Reason: Independent Auditor A-AUD-1 found 2 Blockers and 4 Majors left over from earlier
        multi-center rewrites and confirmed against HEAD and /api/v1/* handlers:
        1) reopen_month in 006 permitted 'admin' instead of Owner-only (PRD §3/§7.3 +
           months/reopen/+server.ts) and dropped statements/statement_payables reopening.
        2) review_entry_reconciliation_exception changed to a 7-arg signature and dropped
           active-entry and payable-applicability guards, breaking POST /api/v1/reconcile/exceptions
           at runtime (masked in TS by an `as unknown as` cast against stale database.types.ts).
        3) reconcile_statement dropped Mode A expected_poisha/lines checks and Mode B Assertion 1
           (invalid_matched_entry) & Assertion 3 (unmatched_entries_without_approved_exceptions),
           and renamed variance_exceeds_tolerance to reconciliation_tolerance_exceeded
           (breaking sync/recovery.ts and reconcile/statements/reconcile/+server.ts).
        4) close_month dropped early idempotent return, renamed unapproved_overpaid_settlement to
           409 overpayment_pending_approval (breaking months/close/+server.ts), and checked
           an unreachable status = 'pending' on entry_reconciliation_exceptions.
        5) audit_log_select_policy in 004 exposed center audit_log rows to staff (PRD §3/§7.1).
        6) tests/db/settlement_recon.test.ts had weakened assertions matching the broken 006.
```

### CLT-D-032 — Admin Routes Alignment with Multi-Center RPC Signatures

```
Status: CONFIRMED
Date: 2026-11-09
Decided by: Orchestrator (authorized scope expansion during CLT-T-073 verification)
Options: Expand CLT-T-073 scope to include 8 admin routes (settings, devices, methods,
         payables, rates/draft, rates/publish, users, users/invite) passing p_center_id;
         or revert database.types.ts and leave admin RPCs broken until Phase 4
Outcome: Expand scope to align all 8 admin endpoints with multi-center RPC signatures
Scope: apps/web/src/routes/api/v1/admin/{settings, devices, methods, payables, rates/draft,
       rates/publish, users, users/invite}/+server.ts
Reason: Regenerating database.types.ts from the local PostgreSQL schema made p_center_id
       a required argument across all database procedures. Leaving admin handlers untouched
       prevented apps/web from typechecking. All 8 endpoints now resolve caller.centerId
       and pass p_center_id, achieving 0 errors and 0 warnings on svelte-check.
```

### CLT-D-030 — Multi-Center Row-Level Multi-Tenancy Architecture (V1 Baseline)

```
Status: CONFIRMED
Date: 2026-11-08
Decided by: Zia (chat, following EGM brainstorming and approved design specification)
Options: Multi-tenant row-level partitioning in single PostgreSQL database (V1 baseline);
         Database-per-center instance isolation;
         Defer multi-tenancy to V2 (post-launch)
Outcome: Row-level multi-tenancy in single shared PostgreSQL database for V1 launch baseline
Scope: Architectural overhaul across database schema, advisory locks, client storage, server
       mediation, Super-Admin governance, and test harnesses.
       Technical specification: docs/designs/multi_center_row_level_multitenancy.md
Key parameters:
  - Centers: Independent franchises, distinct bank and bKash merchant accounts, dedicated staff.
  - Tenancy boundary: center_id on all core tables; composite foreign keys.
  - Concurrency: 64-bit injective coordinate advisory locks using (class << 16) | center_number.
  - Numbering: E-{CENTER_CODE}-YYYYMM-XXXXXX backed by per-center atomic counters.
  - Client storage: Scoped per center (KumonLedger_{center_id}) with sync_ops preserved on logout.
  - Super-Admin: BRAC Kumon Head Office Platform Super-Admin ("God Mode") with global audit.
  - Migrations: Clean declarative baseline rewrite of migrations 001–006.
```

### CLT-D-029 — Display name is "Kumon Ledger Track"

```
Status: DECIDED
Date: 2026-11-08
Decided by: Zia (chat, asked because the code and the supplied artwork disagreed)
Options: "Kumon Ledger Track" (matches the KUMON wordmark artwork);
         "Cosmo Ledger Track" (current code and PRD naming);
         "Kumon" (wordmark only)
Outcome: "Kumon Ledger Track"
Scope: display strings only — Capacitor appName, PWA manifest name and
       short_name, HTML title, i18n brand strings, login and landing headings,
       the reports footer fallback and the install banner. The Android package
       id (com.cosmo.ledgertrack), the IndexedDB name (CosmoLedgerTrackDB), the
       repo/package name and the CLT project key are unchanged.
Why the package id stays: it is the store identity and the app's data
       namespace; renaming it would ship a different app and orphan local data.
Why the Dexie name stays: renaming the IndexedDB database would abandon every
       existing device's offline outbox.
```

### CLT-D-028 — Replace the remote's unrelated history (`origin/main`)

```
Status: DECIDED
Date: 2026-11-08
Decided by: Zia (chat, offered with three options; he chose the force-push)
Options: force-push local main over origin/main; push to a new branch and leave
         origin/main alone; merge the two unrelated histories
Outcome: force-push local main over origin/main
Scope: git history on origin/main only — no file content, no deployment,
       no other ref
```

`origin/main` held six commits with root `a4cc8ae` (PRD v1.7–v1.12 docs);
this clone held 86 with root `d0a5793` (the monorepo scaffold) and PRD v1.19.
`git merge-base` found no common ancestor, so `git push` was rejected as
non-fast-forward.

Executed as approved: the discarded tip was pinned locally as
`backup/origin-main-20261108` (`acd18d9`), then
`git push --force-with-lease origin main` moved the remote from `acd18d9` to
`83b3764`. Verified afterwards: `git ls-remote origin refs/heads/main` and
local `HEAD` both read `83b376471c119a77f755f991ef3a725916c5c1cf`.

Consequences to keep in mind:

- The six old docs commits are no longer on `origin/main`; they survive in the
  local `backup/origin-main-20261108` ref only. Delete that ref only when the
  change is no longer wanted as a rollback point.
- Any other clone made from the old remote must be re-cloned or reset; a pull
  from it would recreate the unrelated history.
- This also means the two fixes below went straight to `main`, against the
  AGENTS.md §6 branch rule (`task/CLT-T-nnn`). The owner's instruction in chat
  overrides it for this pair of commits; future tasks return to task branches.

### CLT-D-041 — Student-fees scope: five owner answers

```
Status: CONFIRMED
Date: 2026-12-13
Decided by: Zia (chat, one question at a time)
Questions: 1, 2, 3, 5 and 12 of docs/plans/dp-ledger-track-student-fees-plan.md
Outcome:
  1. Five fee heads: Admission Fee; Monthly Tuition Fee 1 Sub;
     Monthly Tuition Fee 2 Sub; Half Monthly Tuition Fee 1 Sub;
     Half Monthly Tuition Fee 2 Sub. Head (e) is not a duplicate.
  2. Order of phases 2 to 4: branch daily use first — dues (2), then
     expenses and reports (3), then the franchisor view (4).
  3. Center ID is 4 letters and 1 number (BANS2). Student ID is
     Center ID + YYMMDD + 3 digits (BANS2261213001). The super admin
     assigns the center ID; the app assigns the student ID.
  5. Commission is set per fee head.
  12. The franchisor sees all centers at once (no opt-in grants), with the
      roll number and student name only, and each branch can see every view.
Scope: fee heads, phase order, student and center identifiers, per-head
       commission, franchisor reach and visible fields
Effect: docs/plans/024_students_and_fee_receipts.md (Phase 1) records these
        and builds to them; Phase 4 must not reopen question 12
```

### CLT-D-045 — Planning and Orchestration Handover to Antigravity

```
Status: CONFIRMED
Date: 2026-12-15
Decided by: Zia (handover initiated via Claude project assistant, docs/orchestration/HANDOVER_2026-12-15.md)
Options: Continue planning/orchestration in Claude;
         or hand over planning and orchestration to Antigravity
Outcome: Antigravity assumes Planning and Orchestration under AGENTS.md and
         ORCHESTRATOR.md (plan, write briefs, verify read-only, track
         docs/orchestration/; do not write production code or merge)
Scope: Orchestration governance, ledger/decision/risk tracking, task briefs,
       independent verification discipline
Verified baseline on handover (2026-12-15):
  - main = f5886fe (1.0.2 APK 6,634,946 bytes, sha256 7cf8ccd84ebc9fdc336f488d3e3c5b9cb46c96d4455b5a8bcc39887b97199c7c)
  - .env.local points only to staging cdesmsdogwlvsyhfcabt (3 refs, 0 production refs)
  - Open PRs #24, #25, #26, #28, #29 (all CI green on pushed SHAs)
  - Uncommitted Phase 1a work present locally on task/CLT-T-105-students-fee-receipts
  - Staging credential rotation already executed in origin/task/staging-separation (9c53c4a)
```

### CLT-D-046 — Demo Offline vs Supabase Free-Tier 2-Project Slot

```
Status: CONFIRMED
Date: 2026-12-16
Decided by: Zia
Decision needed: How to restore https://demo.klt.digital-papyrus.com (clt-demo,
  iqvkylawsjsbbhaugvjz) while cosmo-ledger-staging (cdesmsdogwlvsyhfcabt) occupies
  the second free-tier slot.
Options:
  A) Upgrade Supabase org to Pro: USD 25/mo base (includes $10 compute credit for
     1 Micro project) + ~$10/mo per extra active Micro project = ~$45/mo ESTIMATE
     for 3 active projects (source: https://supabase.com/pricing, captured
     2026-12-15; confirm in Billing UI). Keeps Prod + Demo + Staging all live;
     adds 7-day managed backups and custom auth email templates on Demo.
  B) Pause cosmo-ledger-staging and unpause clt-demo ($0/mo). Restores Demo for
     outreach, but takes Staging and Vercel Preview offline until slots are
     swapped back (local DB/E2E tests still run on local Docker ledger_e2e).
  C) Keep Demo paused and hold all outreach ($0/mo) until Staging work finishes.
Outcome: Option 1 (2026-12-16) — Zia confirmed using
  https://evdcovnjzzbjbszqlngn.supabase.co as the new Demo database, keeping
  rotated Staging (cdesmsdogwlvsyhfcabt), .env.local, and Vercel
  Preview/Development untouched. Cutover runs via the browser click path in
  docs/runbooks/DEMO_ENVIRONMENT.md §10 (demo-reset applies migrations and
  seeds; payment-ledger-track-demo redeployed; demo-keepalive verified).
Brief issued (2026-12-16): docs/orchestration/briefs/CLT-T-107.md (autonomous
  Demo technical cutover under CLT-D-049).
Verified (2026-12-16, Orchestrator independent check after CLT-T-107r2):
  https://demo.klt.digital-papyrus.com/api/v1/health = 200; live bundle
  (23 JS assets) references evdcovnjzzbjbszqlngn.supabase.co (1) with 0 refs
  to iqvkylawsjsbbhaugvjz or tobobydowcglgmpsrxui; demo banner and
  demo-owner@cosmoledger.demo present; demo-reset 49619636729 and
  demo-keepalive 49619399571 passed; production health = 200 and staging
  .env.local untouched.
Recommendation: Use evdcovnjzzbjbszqlngn as the new Demo database (keeps rotated
  staging cdesmsdogwlvsyhfcabt untouched and restores Demo without paid Pro tier).
Default if no answer: Keep Demo paused, Staging active, and hold all outreach.
```

### CLT-D-047 — Re-enrol Production Super Admin 2FA (TOTP)

```
Status: CONFIRMED
Date: 2026-12-15
Decided by: Zia
Decision needed: Confirm Zia will manually re-enrol TOTP 2FA on
  admin@klt.digital-papyrus.com at https://klt.digital-papyrus.com/admin/super/security.
Options:
  A) Re-enrol now and save recovery codes offline (secures super-admin seat and
     unblocks aal2 actions including CLT-D-048).
  B) Defer (leaves production super-admin password-only and blocks CLT-D-048).
Outcome: Option A — Zia confirmed 2026-12-15 ("Yes. Tell me what I need to do.");
  exact step-by-step re-enrolment instructions delivered for
  https://klt.digital-papyrus.com/admin/super/security.
Verified (2026-12-15, read-only on tobobydowcglgmpsrxui): admin@klt.digital-papyrus.com
  has verified_totp = 1, unverified_totp = 0, recovery_hashes_count = 10.
Recommendation: Option A immediately.
Default if no answer: Leave account untouched; all aal2 production actions stay blocked.
```

### CLT-D-048 — Archive Production Test Centers (DEMO, MHK, RMP)

```
Status: CONFIRMED (DEMO & MHK archived; RMP deferred to CLT-T-106)
Date: 2026-12-15
Decided by: Zia
Decision needed: Confirm Zia will manually archive DEMO, MHK, and RMP on
  production (in that order) once CLT-D-047 is complete.
Options:
  A) Archive all three (DEMO -> MHK -> RMP) and verify owners land on /withheld
     with row counts preserved (>= 14 entries, 54 audit rows, 14 sync ops,
     2 stored files).
  B) Archive DEMO and RMP only, leaving MHK active.
  C) Leave all three active for now.
Outcome: Option A — Zia confirmed archiving DEMO -> MHK -> RMP on 2026-12-15
  ("Yes. prompt the builder agent."). Pushback issued against prompting a builder
  agent to press Archive (Handover §2: second-factor super-admin actions are pressed
  by Zia himself; Hard Rule 8: production super-admin password/TOTP must not be
  passed to agents; ORCHESTRATOR.md §5: roster still unfilled and a read-only
  Auditor, not a Builder, runs post-archive verification). Exact UI steps delivered
  for Zia to execute right after CLT-D-047.
Verified (2026-12-15, read-only on tobobydowcglgmpsrxui): DEMO = archived
  (13 entries, 1 profile), MHK = archived (1 entry, 1 profile), RMP = active
  (0 entries, 0 profiles, 5 methods, 1 rate profile, 1 audit row). Totals intact:
  14 entries, 57 audit rows, 14 sync ops, 2 stored files. owner.mhk untouched per
  Handover §3.
RMP resolution (2026-12-16): Zia selected Option A — do not delete RMP
  (Hard Rule 5, Handover §2, SA-CTR-05); leave RMP active for now (0 users,
  0 entries) and queue CLT-T-106 (1-line UI bugfix removing HTML required on
  Center Owner Email in centers/+page.svelte when a center has no owner), then
  archive RMP via UI once deployed.
Recommendation: Option A immediately after CLT-D-047 (reversible, cleans
  production before real pilots).
Default if no answer: Leave all three centers unchanged; no agent touches production.
```

### CLT-D-049 — Technical Autonomy & Owner Role Boundary

```
Status: CONFIRMED
Date: 2026-12-16
Decided by: Zia
Owner quotes:
  - "For any technical implementation and decision and planning, you and the
     builder agent will never requirement my approval. If any confusion, if needed
     edit the Orchestrator and agents.md file."
  - "I am only here to take business decision, relay ur message to the builder
     agent and do anything only a human involvement is needed."
Outcome: Reaffirms CLT-D-035 and supersedes the expanded demo/merge approval
  wording in HANDOVER_2026-12-15.md §2. Zia's role is strictly (1) business
  decisions, (2) relaying briefs/reports, and (3) human-only actions. Technical
  planning, technical decisions, implementation, PR merges for approved scope, and
  local/staging/demo migrations and deployments run autonomously between
  Orchestrator and agents with zero Zia approval required. Updated AGENTS.md
  (Rules 14, 18, 19) and ORCHESTRATOR.md (§3, §11.2) per Zia's written
  authorization.
```

### CLT-D-050 — Production Release of PR #28 (Student Fees Phase 1 + Phase 0, Migrations 14–19)

```
Status: CONFIRMED (Executed & Verified 2026-12-16)
Date: 2026-12-16
Decided by: Zia
Decision needed: Approve migrating Production Supabase (tobobydowcglgmpsrxui)
  and Demo Supabase (evdcovnjzzbjbszqlngn) with PR #28 migrations
  20261213000014–20261214000019 (after taking a fresh pre-migration production
  backup), merging PR #28 (33bebb4e33e9deb1353f4370a6f6857b7d176350) to main
  (which auto-deploys Production https://klt.digital-papyrus.com and Demo
  https://demo.klt.digital-papyrus.com), and running demo-reset.yml on main.
Options:
  A (Recommended): Approve Production + Demo migration (migrations 14–19) with
     pre-migration backup, merge PR #28 (33bebb4) to main, and run demo-reset.
     Zero real customer centers exist on Production yet (DEMO and MHK archived,
     RMP empty); all technical gates passed (independent audit CLT-T-112r3 PASS,
     scratch live-prod dump upgrade + 1.0.2 compatibility CLT-T-115 PASS, live
     Staging + Vercel Preview E2E smokes CLT-T-116/116r2 PASS).
  B: Hold Production release of PR #28 until Zia runs a physical Redmi
     acceptance test first against a local-LAN Staging debug APK (synthetic
     data only).
Outcome: Option A — Zia authorized CLT-REL-005 on 2026-12-16; A-OPS-1 executed
  the rollout (CLT-T-118).
Verified (2026-12-16, Orchestrator independent read-only check): Fresh Production
  encrypted backup run 49737701303 (f5886fe) succeeded before migrations; Demo
  (evdcovnjzzbjbszqlngn) and Production (tobobydowcglgmpsrxui) migrated 14–19
  with 25/25 FORCE RLS and 0 anon/auth write grants (Production 3 centers, 14
  active entries, 14 sync ops, 0 students, 15 fee heads, 72 audit rows intact);
  PR #28 (33bebb4) merged to main at 382640e8fa0567f3c4135a5b9991774d4d67feff
  (CI run 49738447908 success); Production (dpl_DivTSMEzqZBQ6ZVStDN8zJwFGV3z)
  and Demo (dpl_9skFUMwSLRo4DVKsfZVknFz1eNBf) READY and healthy (200),
  /api/v1/app/version 200, /api/v1/students 401, live bundles strictly isolated
  (prod_ref=1/demo_ref=0 and demo_ref=1/prod_ref=0); demo-reset run 49738748155
  success (6 synthetic students, 12 fee entries, 1 statement).
Recommendation: Option A. Unblocks live HTTPS testing of Student Fees Phase 1
  on Production (with synthetic test data only until lawyer consent approval)
  and updates public Demo immediately.
Default if no answer: Hold PR #28 unmerged; do not migrate or deploy Production.
Required approval line for Option A (must be written by Zia, never by an agent):
  ZIA-APPROVED: CLT-REL-005 production 2026-12-16 — migrate production (tobobydowcglgmpsrxui) and demo (evdcovnjzzbjbszqlngn) with migrations 14-19, merge PR #28 (33bebb4) to main, and run demo-reset
```

### CLT-D-051 — Student Fees Phase 2 Scope & Vendor Decisions (Dues, Partial Payments, SMS/Mail/WhatsApp)

```
Status: CONFIRMED
Date: 2026-12-16
Decided by: Zia
Questions: 7, 8, 13, 14 (plus WhatsApp channel) of docs/plans/dp-ledger-track-student-fees-plan.md §3.6 & §9
Decision needed: Confirm the 4 business/vendor rules for Phase 2 (Plan 025: Monthly Dues, Green/Red Pending Payments Page, and Parent Communication):
  1. Monthly due date (Q8): Default 10th of each month, configurable per center by Owner/Admin.
  2. Partial payments (Q7): Not in Phase 2 — one fee entry closes one monthly due (a discounted/custom amount still closes the due with a required reason).
  3. SMS & Email delivery (Q13 & Q14): Open the staff phone's own SMS app (`sms:`) and Mail app (`mailto:`) pre-filled with the center's editable Bangla/English template ($0/mo vendor cost, zero SMS gateway registration, works offline) instead of a paid BD SMS gateway or server-sent email.
  4. WhatsApp channel: Include WhatsApp (`wa.me` link pre-filled with template using the guardian's captured WhatsApp number) as a 4th Communication option alongside Call, SMS, and Mail, with every attempt logged.
Outcome (Zia 2026-12-16):
  1. Due lifecycle (Q8): Monthly tuition becomes Upcoming starting on day 20 of the previous month (`fee_upcoming_notice_day`, default `20`, per-center configurable), becomes Due / Pending on day 01 of the month, and Last Date of Payment is day 10 of the month (`fee_last_payment_day`, default `10`, per-center configurable; overdue from day 11 onward).
  2. Partial payments (Q7): No multi-installment partial payments on regular monthly dues (one active fee entry closes one due). Partial/half-month payment is strictly a one-time option for students taking admission mid-month (using `HALF_1` or `HALF_2` fee heads), never recurring.
  3. SMS & Mail (Q13 & Q14): As recommended — native phone SMS app (`sms:`) and Mail app (`mailto:`) pre-filled with center-editable Bangla/English templates (`$0/mo` vendor cost, offline-capable).
  4. WhatsApp channel: As recommended — 4th Communication button (`wa.me` pre-filled using guardian WhatsApp number) alongside Call (`tel:`), SMS, and Mail, with every attempt logged.
Scope: Plan 025 (`025_dues_and_pending_payments.md`) due lifecycle, mid-month one-time half-month due, and parent communication channels.
```

### CLT-D-052 — Production & Demo Batch Rollout (`CLT-REL-006`: PR #30, PR #31, PR #32 — Plan 025)

```
Status: CONFIRMED (Executed & Verified 2026-12-17)
Date: 2026-12-17
Decided by: Zia
Release ID: CLT-REL-006
Options:
  A (Recommended): Approve production rollout — fresh off-Supabase Production backup,
     migrate Production (tobobydowcglgmpsrxui) and Demo (evdcovnjzzbjbszqlngn)
     with Plan 025 migrations 20–21 (`20261216000020`, `20261216000021`),
     batch-merge PR #30 (`899fdbc`), PR #31 (`d77caf0`), and PR #32 (`34bef55`)
     to `main`, wait for Production & Demo deployments READY, and run `demo-reset`
     (which now cleanly wipes & reseeds Plan 024/025 dues, templates, and logs).
     Zero real customer centers exist on Production yet (`DEMO` and `MHK` archived,
     `RMP` unblocked to archive once PR #30 ships); all technical gates passed
     (`CLT-T-122r3` PASS, `CLT-T-125` Prod-dump scratch drill PASS, `CLT-T-126`
     Staging + live Preview Smokes 1–6 verified).
  B: Hold PRs #30, #31, #32 unmerged; do not migrate or deploy Production or Demo yet.
Outcome: Option A — Zia authorized CLT-REL-006 on 2026-12-17; A-OPS-1 executed
  the rollout (CLT-T-127).
Verified (2026-12-17, Orchestrator independent check): Pre-migration encrypted backup
  run 50039372440 (382640e) succeeded; Demo (evdcovnjzzbjbszqlngn) and Production
  (tobobydowcglgmpsrxui) migrated 20–21 with 28/28 FORCE RLS and 0 anon/auth write
  grants (Production 3 centers, 14 entries, gross 5970000, audit_log 72, sync_ops 14,
  0 students, 15 fee_heads, 18 templates, 20/10 schedule preserved); PR #30 merged
  (428b413), PR #31 merged (a1a6c0f), PR #32 merged (2e8091d), main CI run 50040329142
  succeeded; Production (dpl_2kBLSmj8qUcqUTKqi469FE3bJrpf) and Demo
  (dpl_yCQX8vBCqEKArJSjeaquCFTebR48) READY and healthy (200), /api/v1/dues 401 on both,
  live bundles strictly isolated; demo-reset run 50041251327 succeeded (6 students,
  10 fee_dues, 6 message_templates, 1 communication_log, 24 entries, 1 statement).
Recommendation: Option A. Delivers Student Fees Phase 2 (`/pending` Green Done / Red
  Pending screen, monthly auto-dues, one-time half-month dues, Call/SMS/Mail/WhatsApp
  templates & logging) plus owner-less `RMP` archive support (`PR #30`) and supersede
  error-mapping + demo runbook alignment (`PR #31`).
Default if no answer: Hold PRs #30, #31, #32 unmerged; do not migrate Production/Demo.
Required approval line for Option A (must be written by Zia, never by an agent):
  ZIA-APPROVED: CLT-REL-006 production 2026-12-17 — migrate production (tobobydowcglgmpsrxui) and demo (evdcovnjzzbjbszqlngn) with migrations 20-21, merge PR #30 (899fdbc), PR #31 (d77caf0), and PR #32 (34bef55) to main, and run demo-reset
```

### CLT-D-053 — Phase 3 (Expenses & Reports) & Phase 4 (Franchisor View) Business Rules (Q9–Q12)

```
Status: CONFIRMED
Date: 2026-12-17
Decided by: Zia
Questions: 9, 10, 11, 12 of docs/plans/dp-ledger-track-student-fees-plan.md §3.7–§3.9 & §9
Decision needed: Confirm the 4 business/product rules before drafting Plans 026 (Phase 3) and 027 (Phase 4):
  1. Q9 ("This Year" period on Reports & Cash Flow):
     - A (Recommended): Calendar Year (Jan–Dec) by default, with a per-center Fiscal Year (Jul–Jun) toggle in Settings.
     - B: Always Bangladesh Fiscal Year (Jul–Jun).
     - C: Calendar Year (Jan–Dec) only.
  2. Q10 ("Bank Reconciliation" requirement vs existing Statement Reconciliation):
     - A (Recommended): Use our existing Statement Reconciliation (Mode A totals & Mode B statement file adapters) as the Bank Reconciliation report, adding a clear per-method Collected-vs-Settled-vs-Pending summary.
     - B: Require separate manual bank deposit slip entry on top of Statement Reconciliation.
  3. Q11 (BRAC Kumon Commission as a Monthly Payable):
     - A (Recommended): Auto-track total BRAC Kumon commission earned each month as a monthly payable (settled & reconciled just like VAT and MFS/Card charges, and counted in Cash Flow outflows + Franchisor commission view).
     - B: Display BRAC Kumon commission on reports only (do not track monthly settlement payments against it).
  4. Q12 (Franchisor / BRAC Kumon Read-Only Account Rules):
     - A (Recommended): Per-center opt-in grants managed by Super Admin (can grant all or selected centers and revoke anytime); Franchisor sees revenue & fee history down to student roll number + name ONLY (guardian phones, WhatsApp, email, address, and student photo ALWAYS hidden); every Franchisor view/export is logged and visible to Super Admin + the respective center Owner.
     - B: Single toggle granting all active centers automatically (still hiding guardian PII/photo, with access log).
Options: Per-question choices A (Recommended) or B/C above.
Outcome (Zia 2026-12-17):
  - Q9: Option A — Calendar Year (Jan–Dec) by default, with per-center Bangladesh Fiscal Year (Jul–Jun) setting.
  - Q10: Option A — Existing Statement Reconciliation (Mode A + Mode B) as Bank Reconciliation report, plus per-method Collected vs Settled vs Pending summary.
  - Q11: Option A — BRAC Kumon Commission auto-tracked as a monthly payable (`kind = 'commission'`, settled/reconciled alongside VAT & MFS/Card charges, included in Cash Flow outflows and Franchisor commission view).
  - Q12: Option A — Per-center opt-in grants managed by Super Admin (revocable anytime), student roll number + name only (guardian PII & photo always hidden), every view/export logged for Super Admin & center Owner.
Scope: Plan 026 (Phase 3: Expenses, Revenue/Expense by Type, Net Cash Flow, Commission Payable) and Plan 027 (Phase 4: Read-Only Franchisor Account & Access Audit).
```

### CLT-D-055 — Full Release Autonomy for the Orchestrator + Standing Design-System Directive

```
Status: CONFIRMED
Date: 2026-12-18
Decided by: Zia
Owner quotes (chat, 2026-12-18):
  - "You do not need any production release decision. You are orchestrator, I as a owner of
     this project deployed you as orchestrator to build the app. So, building and releases
     needs no further approval. Your job is to take right technical decision towards a
     working app building."
  - "One thing to note, for any new page and changes, make sure that the new pages or changes
     follow the same theme the app is built with, has to look same."
Outcome:
  1. Production releases are authorized autonomously by the Orchestrator (no `ZIA-APPROVED`
     line). Supersedes the release-approval wording of `CLT-D-049`, AGENTS.md Rule 19
     (amended same day), and ORCHESTRATOR.md §11.2. Order stays local → staging →
     production; every release still requires recorded technical evidence (independent
     audit PASS, production-dump drill PASS, Staging smokes PASS) before rollout.
  2. Destructive production data changes and matters of law/safety remain Zia's (unchanged
     from `CLT-D-035`/`CLT-D-049`); releases of code are not in that category.
  3. Standing directive: every new page and change must follow the existing design system
     (frosted-glass/pearl-grain tokens, Plan 007/022) and look consistent with the app —
     enforced through briefs and review.
Scope: release governance, AGENTS.md Rule 19, ORCHESTRATOR.md §11.2, all future rollout briefs
Releases under this delegation:
  - `CLT-REL-008` (Plan 027, PR #34 at 4963686): authorized 2026-12-18 by the Orchestrator
    after independent audit PASS (CLT-T-139), production-dump drill PASS (CLT-T-140), and
    Staging + browser smokes PASS (CLT-T-141r3). Execution CLT-T-143.
    EXECUTED & VERIFIED 2026-12-19: backup 50410695082, migrations 24–26 on Demo and
    Production (zero data deltas), PR #34 merged at 15b8444 (main CI 50412107252 green),
    deployments READY with isolated bundles, demo-reset 50413516920 with the franchisor
    seed, T+16m monitoring clean.
```

### CLT-D-054 — Production & Demo Batch Rollout (`CLT-REL-007`: PR #33 — Plan 026 Phase 3)

```
Status: CONFIRMED (Executed & Verified 2026-12-18)
Date: 2026-12-18
Decided by: Zia
Release ID: CLT-REL-007
Options:
  A (Recommended): Approve production rollout — fresh off-Supabase Production backup,
     migrate Production (tobobydowcglgmpsrxui) and Demo (evdcovnjzzbjbszqlngn) with
     Plan 026 migrations 22–23 (20261217000022, 20261217000023), merge PR #33
     (e43b68e5f913d62cd43c34e3f2b7ce5a73c5153a) to `main` (auto-deploys Production
     https://klt.digital-papyrus.com and Demo https://demo.klt.digital-papyrus.com),
     and run `demo-reset` (which wipes & reseeds including the new expense tables).
     Zero real customer centers exist on Production (DEMO/MHK archived, RMP empty);
     every technical gate is green: independent audit CLT-T-131r2 PASS (0/0/0 on the
     exact head), prod-dump scratch drill CLT-T-133 PASS (migrations exit 0 on a real
     production copy, all money sums digit-identical), Staging migration + live
     Preview smokes CLT-T-134 complete (30/30 FORCE RLS, 0 write grants, bundle
     isolated staging 1/prod 0/demo 0, SM1–SM5 live-pass, invalid-value refusal
     proven at the Zod edge), CI + all Vercel checks SUCCESS on e43b68e, MERGEABLE.
     Documented data effect: migration 22 backfills 1 commission payable per center
     (Production +3, Demo +1); no existing money or row changes (drill-verified).
  B: Hold PR #33 unmerged; do not migrate or deploy Production or Demo yet.
Outcome: Option A — Zia wrote the verbatim approval line on 2026-12-18:
  "ZIA-APPROVED: CLT-REL-007 production 2026-12-18 — migrate production (tobobydowcglgmpsrxui) and demo (evdcovnjzzbjbszqlngn) with migrations 22-23, merge PR #33 (e43b68e) to main, and run demo-reset"
  Execution issued as CLT-T-135 to A-OPS-1.
Verified (2026-12-18, Orchestrator independent check after CLT-T-135): backup run
  50256420629 succeeded before migrations; Demo and Production migrated 22–23 with
  30/30 FORCE RLS and 0 anon/auth write grants (Production payables 12→15 with
  3 commission rows, money sums digit-identical, gross 5970000 / net 3519555
  preserved); PR #33 merged to main at 27ab7d6408628ced341e379eb64056653512031a
  (main CI run 50257435287 success); Production (dpl_Ca17UWmpDZDAXzAGjmUQA4a2UJ1L)
  and Demo (dpl_353dQAA7PDYP8F3gj7F29ZoDzVBX) READY and healthy (200), /students 401,
  Orchestrator bundle sweep strictly isolated both ways; demo-reset run 50258655643
  success; T+15 monitoring clean.
Recommendation: Option A. Delivers Student Fees Phase 3 (expense heads & immutable
   expense entries with method charges, BRAC Kumon commission monthly payable,
   fiscal year mode calendar/bd_fiscal, Dexie v5 offline expenses, /expenses screen,
   5-tab /reports hub with Cash Flow and per-method reconciliation summary).
Default if no answer: Hold PR #33 unmerged; do not migrate Production/Demo.
Required approval line for Option A (must be written by Zia, never by an agent):
  ZIA-APPROVED: CLT-REL-007 production 2026-12-18 — migrate production (tobobydowcglgmpsrxui) and demo (evdcovnjzzbjbszqlngn) with migrations 22-23, merge PR #33 (e43b68e) to main, and run demo-reset
```

## 3. Recorded elsewhere — index only

These decisions are binding but were not written here; the authoritative
location is named so nothing is duplicated or restated in the wrong voice.

| Subject | Where recorded | Date | Status |
|---|---|---|---|
| Project key **CLT**; IDs like `CLT-T-014` | AGENTS.md §1 | 2026-10-29 | CONFIRMED |
| Both orchestration systems in force: `ORCHESTRATOR.md` for tracking, Rhizome for agent transport | AGENTS.md §10 | 2026-10-29 | CONFIRMED |
| Admin changes rates alone (no Owner approval); single Owner; fixed monthly due date per payable; reconciliation in v1; transaction reference mandatory only where `methods.requires_txn_ref = true`; all percentages from the admin panel | AGENTS.md §4, "Decided by the owner" | undated | CONFIRMED |
| Q1 VAT rule, Q2 net/"Final" definition, Q3 commission structure, Q4 charge bearer | root `DECISIONS.md`, `CLT-POLICY-Q1`…`Q4` | 2026-11-13 | **CONFIRMED** (Rule 20 satisfied) |
| Implementer deviations: `CLT-D-001`…`CLT-D-025` (plan-level choices where the PRD was silent) | root `DECISIONS.md` | to 2026-11-06 | CONFIRMED as recorded |

The Q1–Q4 marker lines must be written in **root** `DECISIONS.md`, not here:
`scripts/build-android.sh` greps `Qn.*Status: CONFIRMED` in the root file before
an `.aab` store build (CLT-D-022). Verified 2026-11-13: `CLT-POLICY-Q1` through `CLT-POLICY-Q4` recorded in root `DECISIONS.md` with `Status: CONFIRMED`.

## 4. Decision requests to raise (unassigned IDs)

Not yet answered by Zia; listed so they are not lost. Each gets a `CLT-D-nnn`
when answered.

| # | Question | Source | Default if Zia says nothing |
|---|---|---|---|
| DR-1 | PRD §14.5 requires screens < 640 px to "dock cleanly into a bottom sheet bar"; the implementation only clamps and dodges (`snapToEdge`, `calculateAvoidance`) and no bottom-sheet bar exists anywhere in `apps/web/src` | `GATE5_PHYSICAL_DEVICE_CHECKLIST.md` GS-5 | keep dodge-only, record as accepted divergence before Gate 5 sign-off |
| DR-2 | Gate 5 needs the physical-device proof this checklist supplies; outside M2 the automated gate scores only `pnpm test:e2e` | `GATE5_PHYSICAL_DEVICE_CHECKLIST.md` GS-4, `CLT-R-008` | manual checklist remains the evidence; extend the script in a later task |
| DR-3 | Seeded `bank_transfer` has `requires_txn_ref = true`, while PRD §4 Q15 lists mandatory references only for bKash, Visa, Mastercard | `OWNER_DECISION_PACKET_Q1_Q4.md` "Adjacent observations" 1 | leave seeded value; it is an admin edit, not code |

## 5. Changelog

| Rev | Date | Change |
|---|---|---|
| 31 | 2026-12-18 | Recorded `CLT-D-055` (`CONFIRMED`): Zia delegates production-release authorization to the Orchestrator outright ("building and releases needs no further approval") — no `ZIA-APPROVED` lines going forward; AGENTS.md Rule 19 amended same day; ORCHESTRATOR.md §11.2 amended; destructive production data changes and law/safety remain Zia's. Standing directive recorded: every new page/change must follow the existing design system and look consistent (frosted-glass/pearl-grain, Plan 007/022), enforced through briefs and review. Next free ID `CLT-D-056`. |---|
| 30 | 2026-12-18 | `CLT-D-054` updated to `CONFIRMED (Executed & Verified 2026-12-18)` after independent verification of the `CLT-T-135` rollout (backup `50256420629`, migrations `22`–`23` on Production & Demo with digit-identical money sums, PR `#33` merged at `27ab7d6`, deployments READY, bundle isolation confirmed by Orchestrator sweep, `demo-reset` `50258655643`). |---|
| 29 | 2026-12-18 | Closed `CLT-D-054` as `CONFIRMED`: Zia wrote the verbatim `ZIA-APPROVED: CLT-REL-007 production 2026-12-18` line authorizing migrations `22`–`23` on Production & Demo, PR `#33` (`e43b68e`) merge to `main`, and `demo-reset`. Execution issued as `CLT-T-135`. |---|
| 28 | 2026-12-18 | Opened `CLT-D-054` (`PENDING`, `CLT-REL-007`) for Zia's Production & Demo batch release decision on PR `#33` (`e43b68e`, Plan 026 Phase 3): migrate Production & Demo with migrations `22`–`23`, merge PR `#33` to `main`, run `demo-reset`. All technical gates green (audit `131r2` PASS, drill `133` PASS, staging/smokes `134` complete, CI + Vercel green). Updated next free ID to `CLT-D-055`. |---|
| 27 | 2026-12-17 | Closed `CLT-D-053` as `CONFIRMED` with Zia's 4 Option A decisions (`Q9` Calendar default + optional BD Fiscal Year toggle; `Q10` Statement Reconciliation + per-method summary; `Q11` BRAC Kumon commission monthly payable; `Q12` per-center Franchisor opt-in grants, roll+name only, audit log). Unblocks Plans `026` (Phase 3) and `027` (Phase 4). |
| 26 | 2026-12-17 | Closed `CLT-D-052` (`CLT-REL-006`) as `CONFIRMED (Executed & Verified 2026-12-17)` after independent verification of `CLT-T-127` rollout (PRs `#30`, `#31`, `#32` merged; Prod & Demo at migrations `20`–`21` & `28/28` `FORCE RLS`; `demo-reset` `50041251327` green); opened `CLT-D-053` (`PENDING`) for Phase 3 & 4 business rules (`Q9`–`Q12`); updated next free ID to `CLT-D-054`. |
| 25 | 2026-12-17 | Opened `CLT-D-052` (`PENDING`, `CLT-REL-006`) for Zia's explicit `ZIA-APPROVED:` decision to migrate Production & Demo (`20`–`21`), merge PRs `#30` (`899fdbc`), `#31` (`d77caf0`), `#32` (`34bef55`), and run `demo-reset`; updated next free ID to `CLT-D-053`. |
| 24 | 2026-12-16 | Closed `CLT-D-051` as `CONFIRMED` with Zia's 4 Phase 2 rules (Upcoming 20th prev month, Due 1st, Last payment date 10th; one-time mid-month half-month due only; native phone SMS/Mail; WhatsApp 4th button + attempt log). |
| 23 | 2026-12-16 | Opened `CLT-D-051` (`PENDING`) for Zia's 4 Phase 2 business/vendor defaults (due date Q8, partial payments Q7, phone SMS/Mail apps Q13/Q14 vs paid gateway, WhatsApp channel) before authoring `Plan 025`; updated next free ID to `CLT-D-052`. |
| 22 | 2026-12-16 | Closed `CLT-D-050` (`CLT-REL-005`) as `CONFIRMED (Executed & Verified 2026-12-16)` after independent verification of `CLT-T-118` rollout across Production (`tobobydowcglgmpsrxui`), Demo (`evdcovnjzzbjbszqlngn`), PR `#28` merge (`382640e`), and `demo-reset` (`49738748155`). |
| 21 | 2026-12-16 | Opened `CLT-D-050` as `PENDING` for Zia's Production migration + PR `#28` (`33bebb4`) merge approval after `CLT-T-116r2` passed all live Staging Preview smokes; updated next free ID to `CLT-D-051`. |
| 20 | 2026-12-16 | Closed `CLT-D-046` as verified live on `evdcovnjzzbjbszqlngn` after Orchestrator independent verification of `CLT-T-107r2`. |
| 19 | 2026-12-16 | Recorded `CLT-D-049` (Technical Autonomy & Owner Role Boundary): Zia's role is business decisions, relaying briefs/reports, and human-only actions; updated `AGENTS.md` (Rules 14, 18, 19) and `ORCHESTRATOR.md` (§3, §11.2), added `CLT-T-107` reference to `CLT-D-046`, and updated next free ID to `CLT-D-050`. |
| 18 | 2026-12-16 | Confirmed `CLT-D-046` Option 1: Zia chose `https://evdcovnjzzbjbszqlngn.supabase.co` as the new Demo database (keeping staging `cdesmsdogwlvsyhfcabt` untouched); delivered browser click-by-click cutover steps per `docs/runbooks/DEMO_ENVIRONMENT.md` §10 so no secrets enter chat. |
| 17 | 2026-12-16 | Updated `CLT-D-048` with verified production state (`DEMO` and `MHK` archived; totals 14 entries, 57 audit rows, 14 sync ops, 2 stored files) and Zia's Option A decision to leave `RMP` untouched until UI bugfix `CLT-T-106` ships. |
| 16 | 2026-12-15 | Verified `CLT-D-047` complete via read-only query on production (`tobobydowcglgmpsrxui`): `admin@klt.digital-papyrus.com` now has 1 verified TOTP factor, 0 unverified factors, and 10 recovery code hashes. |
| 15 | 2026-12-15 | Recorded Zia's replies to `CLT-D-046`–`048`: `CLT-D-046` stays `PENDING` pending confirmation whether `evdcovnjzzbjbszqlngn` is Demo (recommended) or Staging plus DevOps roster and `ZIA-APPROVED:` line; `CLT-D-047` and `CLT-D-048` marked `CONFIRMED (awaiting Zia's manual execution)` with rule pushback recorded against delegating production Archive to a builder agent (Handover §2, Hard Rule 8, `ORCHESTRATOR.md` §5). |
| 14 | 2026-12-15 | Recorded `CLT-D-045` (Planning and Orchestration handover from Claude to Antigravity), opened `CLT-D-046`–`CLT-D-048` as `PENDING` (demo slot vs Pro plan, production super-admin TOTP re-enrolment, archiving production test centers `DEMO`/`MHK`/`RMP`), and updated §0 ID space to mark `CLT-D-049` as next free (accounting for `CLT-D-042`–`044` in root `DECISIONS.md`). |
| 7 | 2026-11-13 | `CLT-D-035` recorded: Owner (Zia) established governance boundary — Zia exclusively takes business decisions (Q1–Q4, commercial scope, release approvals); technical execution, correctness, and architecture belong autonomously to the agent engineering team and do not require Owner approval. |
| 6 | 2026-11-13 | Q1–Q4 confirmed by Zia: recorded in root `DECISIONS.md` (`CLT-POLICY-Q1`..`Q4`). Center admins configure default VAT (% and amount with transaction override), standard Net formula confirmed, center-scoped default commission with immutable snapshot rate profiles, and center bears method charges. |
| 5 | 2026-11-11 | `CLT-D-034` recorded: restore Owner-only `reopen_month` + statement invalidation, 6-arg `review_entry_reconciliation_exception` + `database.types.ts`, full `reconcile_statement` Mode A/B guards and canonical error codes, `close_month` idempotency + `unapproved_overpaid_settlement`, and Admin/Owner/super_admin restriction on `audit_log_select_policy`. |
| 4 | 2026-11-11 | `CLT-D-033` recorded: technical remediation removing Nov 10 session RLS workarounds (`004`/`006`), folding PRD §7.4 5-method / 4-payable seed cleanly into `007` and removing `008`, removing dummy `auth.users` insert from `scripts/bootstrap.ts`, and fixing `schema.test.ts`, `bootstrap.test.ts`, and `view_parity.test.ts`. |
| 3 | 2026-11-08 | `CLT-D-029` recorded: the app's display name is **Kumon Ledger Track**, matching the KUMON artwork. Applied to Capacitor, the PWA manifest (`short_name` "Kumon Ledger"), titles, brand strings and the Android `app_name`; package id and Dexie database name deliberately untouched. |
| 1 | 2026-11-06 | File created. `CLT-D-026` (G0) opened as PENDING; decisions recorded in AGENTS.md and root `DECISIONS.md` indexed in §3; three decision requests listed in §4. No approval is fabricated: nothing here is marked accepted. |
| 2 | 2026-11-08 | `CLT-D-028` recorded: on Zia's chat decision, the unrelated `origin/main` history (six commits, root `a4cc8ae`) was replaced by this clone's `main` (`83b3764`) with `--force-with-lease`, after pinning the discarded tip as `backup/origin-main-20261108`. The ID space note is unchanged: the record states what was done and why, it does not create a task. |
| 13 | 2026-11-14 | Release signing identity created at Zia's instruction: a new 4096-bit RSA key (`clt-release`, valid to 2054-04-01) held at `~/.config/cosmo-ledger/release/` with 700/600 modes, outside the repository, with the password in a 600 env file and in the gitignored `.env.local`. Fingerprint `SHA-256 1D:80:54:4B:…:5A:3A:4F`. An APK was signed and verifies (v1/v2/v3). Consequence to keep in view: this is a **new** identity — the app has no earlier Play identity to inherit — so the key must be backed up before anything is published, and losing it ends same-identity updates. The signed APK is not distributable: its baked API origin is the localhost debug origin and release builds refuse cleartext, so a real release waits on a deployed HTTPS backend. |
| 12 | 2026-11-14 | `admin.e2e@cosmoledger.local` added to the dev stack at Zia's instruction, so the local fixture set matches the isolated runner's trio (admin @ MHK, staff @ MHK, staff @ RMP). Created with `scripts/e2e/create-staff.ts` (`E2E_FIXTURE_ROLE=admin`), so the role arrives through `app_metadata` and the profile trigger — the production path — not a table write. Financial rows untouched (entries 19, audit 31, centers 3); profiles 8 → 9; the per-center one-owner invariant still holds. Local throwaway password, not recorded in the repo. |
| 11 | 2026-11-14 | Dev-stack fixture repair after the row-55 incident, at Zia's instruction. `staff.e2e@cosmoledger.local` had been left at role `admin` by the mistaken run; its intended role is `staff` on `MHK`. The role was restored through `scripts/e2e/create-staff.ts` against the dev stack (Admin API `app_metadata`, profile trigger mirrors it) instead of a direct `profiles` UPDATE, so the account follows the production path. Both accounts had zero entries, audit rows, devices and sync ops, and the data counts were unchanged before and after (entries 19, audit 31, centers 3). Nothing deleted; `admin.e2e@cosmoledger.local` was never created in dev and was not invented. |
| 10 | 2026-11-14 | `CLT-D-039` completed on Zia's instruction to run the Gate 5 automated checks through the isolated stack and keep a real result. `reports/GATE_EVIDENCE_production_2026-11-14.json` now holds a genuine `--milestone production` run against the throwaway stack: Gates 1–5 automated `true` (`Gate 5 automated_checks_passed`), `Gate 5 (Physical Device)` `not_run_no_environment` (no `adb`), `allSatisfied: false` for that one reason. `reports/GATE5_EVIDENCE.json` holds the Gate 5-only pass. The tracked `reports/GATE_EVIDENCE.json` remains byte-identical to HEAD. `reports/GATE5_EVIDENCE_2026-11-12.json` preserves the previous Gate 5 record. Deviation recorded: one intermediate attempt used the development stack's env by mistake and created test fixture accounts there (no entries); see `LEDGER.md` row 55. |
| 9 | 2026-11-14 | `CLT-D-039` decided by Zia: split the gate evidence instead of overwriting it. Option A — the 2026-11-14 production run is kept as `reports/GATE_EVIDENCE_production_2026-11-14.json` (milestone `production`, `allSatisfied: false`: Gates 1–4 satisfied, Gate 5 automated red because the E2E guard refused a non-throwaway database, Gate 5 physical `not_run_no_environment` — no adb), and the tracked `reports/GATE_EVIDENCE.json` is restored byte-for-byte to the committed 2026-11-11 M2 record (`allSatisfied: true`). `git diff --exit-code` on the tracked file returns 0. That substitute copy was itself replaced the same day by a real isolated-stack run (rev 10). Rejected: B (the repo's only gate evidence would read false and Gate 4 audit would need the ledger to explain it) and C (loses the run). |
| 8 | 2026-11-14 | `CLT-D-038` decided by Zia: amend the source of truth before registering any panel plan. Option A chosen over B — a Planner amends PRD §3 and adds the tenant/super-admin sections, `AGENTS.md` §2/§4 are corrected to match the code, then plan 023 is registered against real references. Reason: the multi-tenant layer already landed in code without entering the PRD or the registry, so any plan citing PRD sections today would cite nothing. Edits: `CLT-T-083` (documents) then `CLT-T-084` (registration, depends on 083). Also opened `CLT-D-037` (audit visibility: attributable-unnamed vs silent) PENDING, default B per `super-admin-panel-requirements-v0.4.md`. Session evidence: `reports/super-admin-panel-goldfish-brief.md`. |
| 9 | 2026-11-14 | `CLT-D-040` decided by Zia: return to the Super Admin panel. The document work is committed in task-scoped commits, then `CLT-T-085`'s three remaining stale counts close and plan 023 is registered. Android packaging and the Gate 5 physical chain are frozen until a handset and a deployed HTTPS origin exist; the signed APK and AAB artifacts and the release key stay in place, unchanged. Rejected: packaging first (stalls at Rule 19 anyway) and an open-ended split. |

### CLT-D-056 — Customer Receipts All-Charges-Inclusive; Commission Basis Confirmed

```
Status: CONFIRMED
Date: 2026-12-19
Decided by: Zia
Owner quotes (chat, 2026-12-19):
  - On customer-facing receipts showing a separate VAT line: "no, it should mention
    inclusive every charges."
  - On commission basis: "yes net of vat."
Outcome:
  1. Customer-facing receipts (screen + shared PDF) show the fee amount INCLUSIVE of
     all charges (VAT, method charge) with a short "all charges inclusive" note (EN/BN).
     No VAT row, no commission/charge breakdown on the customer receipt.
  2. The stored ledger math is UNCHANGED: VAT remains computed and stored per entry,
     commission remains net of VAT (CLT-POLICY-Q3), and internal reports keep showing
     VAT. This is a receipt-presentation decision only.
  3. Launch VAT posture (internal, per-center configurable per CLT-POLICY-Q1) re-asked
     with the policy text shown — Zia's YES/NO pending; statutory confirmation by a
     qualified accountant remains outstanding per CLT-POLICY-Q1/Rule 15.
Scope: receipts screen + PDF (CLT-T-150); no migration; no math change
```

### CLT-D-057 — VAT Posture at Launch (Q1 answer; head names standardized)

```
Status: CONFIRMED
Date: 2026-12-19
Decided by: Zia
Owner quote (chat, 2026-12-19): "every rate and amount for each center is to be fixed
by the center admin in their admin panel. only the revenue and cost heads are same."
Outcome:
  1. Launch proceeds with the internal per-center-configurable VAT posture exactly as
     built (CLT-POLICY-Q1): VAT mode/rate per center in the rate profile, adjustable
     per transaction.
  2. Rates and amounts per center are fixed by that center's admin in the admin panel;
     only the revenue and cost HEAD NAMES are standardized across centers.
  3. Statutory confirmation by a qualified accountant remains a recorded standing
     follow-up (owner risk acceptance; non-blocking for launch per CLT-D-055).
Related: CLT-D-056 (receipts all-charges-inclusive; commission net of VAT confirmed).
Scope: launch governance; no code change
```

### CLT-D-058 — Launch Readiness Declaration (dp Ledger Track)

```
Status: DECLARED READY FOR COMMERCIAL LAUNCH
Date: 2026-12-19
Decided by: Orchestrator, under Zia's delegation (CLT-D-035/CLT-D-049/CLT-D-055) and
Zia's explicit direction ("hand over the app ready for launch by 12:00 today").
Evidence chain (all PASS, all Orchestrator-verified):
  - Plans 001–027 Implemented; 10 releases (CLT-REL-001..008 + maintenance 009/010)
  - Independent audit PASS (CLT-T-139); prod-dump drill PASS (CLT-T-140)
  - Staging + browser smokes PASS (CLT-T-141r3) incl. live TOTP self-enrollment
  - Launch journeys PASS on Production: desktop (headed Playwright) and Redmi device
    (Maestro) — student RAMP1261219001, entries E-202612-000001/2, receipts
    all-charges-inclusive, sync resolved (CLT-T-152r3)
  - Backup nightly green; restore drilled twice on real dumps
Recorded owner risk acceptances (post-launch obligations, non-blocking):
  - Accountant statutory confirmation of VAT treatment (CLT-D-057)
  - Counsel review of the data-protection pack
    (docs/runbooks/COUNSEL_DATA_PROTECTION_PACK.md) before real student data at scale
Real-center onboarding REQUIREMENT learned from the launch test: setting the center's
  Center ID (franchise_code) is part of first-center setup.
Scope: commercial launch of the current Production build
```

### CLT-D-059 — VAT Final Posture, Distribution Model, Real-Center Onboarding Status

```
Status: CONFIRMED
Date: 2026-12-19
Decided by: Zia
Owner quotes (chat, 2026-12-19):
  - VAT: "no specific rate. each center will have specific vat (amount) which they are
    entering as a default from their admin panel. Do not try to find any specific rate."
  - Data: "all the data we collect through form are being stored."
  - Real center: "already communicating with one real center.... lets see."
  - Play Store: "only if the more than one center is interested to use this app, will
    go for play store ... else ... not."
Outcome:
  1. VAT is FINAL: no statutory rate is sought and no external confirmation is required
    pre-launch. Each center's admin enters their own default VAT amount per fee head
    from the admin panel; the software records VAT as entered and prints receipts
    all-charges-inclusive (CLT-D-056). This closes the CLT-D-057 standing follow-up
    (owner risk acceptance recorded; optional post-launch accountant review at the
    owner's discretion).
  2. Distribution model: direct-install APK (Android), MSI (Windows), web (all browsers).
    Play Store is DEFERRED until more than one center wants the app. The landing page's
    APK/MSI download links are the distribution channel.
  3. Real center #1 onboarding is IN MOTION (a real center is in communication). Onboarding
    briefs will be issued when Zia provides the center's details (name, license, owner
    email) and the real fee amounts per head. ONBOARDING REQUIREMENT (learned from the
    launch test): set the center's Center ID (franchise_code) — student sync breaks
    without it.
  4. Data-protection counsel review: pack prepared
    (docs/runbooks/COUNSEL_DATA_PROTECTION_PACK.md); Zia acknowledged that all form
    data is stored. Per AGENTS.md §9 the counsel sign-off remains the recorded gate
    before real student data is stored at scale — owner-informed, owner's call on timing.
Scope: launch governance, distribution, onboarding sequence
```

### CLT-D-060 — App UI English-Only

```
Status: CONFIRMED
Date: 2026-12-19
Decided by: Zia
Owner quote (chat, 2026-12-19): "everything ha to be in eng;ish"
Outcome:
  1. All app UI strings are English-only going forward. The Bangla-translation work
     track is CLOSED: the ~117 CLT-T-158 catalog keys stay as shipped (harmless), no
     further BN translations are made, and the Bangla-catalog-skim task is CANCELLED.
  2. EXCEPTION kept unless the owner says otherwise: the customer receipt keeps its
     Bangla lines beside English (parent-facing shipped feature from the A5 receipt
     work; parents read the receipt).
  3. The HTML guide for centers stays bilingual (distribution document for Bangladeshi
     staff, not app UI).
  4. UI polish pass (CLT-T-159, PR #41) is unaffected — visual only.
Scope: app UI strings; cancels the Bangla-catalog-skim item; does not touch receipts,
  the HTML guide, or the stored per-center data
```

### CLT-D-061 — Rate Panel: Amounts Only (No VAT Mode, No Basis Points, Single Commission %)

```
Status: CONFIRMED
Date: 2026-12-20
Decided by: Zia
Owner quote (chat, 2026-12-20): "My clear instruction was that there is no % for
commission and vat. only amout to be fixed. Base+vat= gross, and commission is from
base amount for further calculations."
Outcome:
  1. Per fee head, the center admin fixes ONLY amounts: Base (BDT) and VAT (BDT).
     Gross = Base + VAT (what the parent pays). No VAT-mode dropdown; VAT is always a
     fixed amount for new/edited heads.
  2. Commission: a single % of Base (one input column); the computed commission amount
     (BDT) is displayed. The Basis-points column and the duplicate derived-% display
     are removed from the panel.
  3. Engine and schema unchanged: VAT stored as mode 'manual' + amount; commission
     stored as basis points internally (% x 100). Stored profiles that use a percent
     VAT mode are rendered READ-ONLY for VAT (mode shown as text) — no silent
     conversion of a percent profile to manual.
Scope: admin rate panel UI (centers/rates); no engine, API-schema, or migration change.
Note: the Super Admin Centers page stays English-only for its notes (operator-facing).
```

### CLT-D-061 — Commission Is Franchisor-Set; Center Admin Fixes Amounts Only

```
Status: CONFIRMED
Date: 2026-12-20
Decided by: Zia
Owner quote (chat, 2026-12-20): "My clear instruction was that there is no % for
commission and vat. only amout to be fixed. Base+vat= gross, and commission is from
base amount for further calculations."
Outcome:
  1. The center admin's rate panel fixes ONLY: Base amount (BDT) and VAT amount (BDT)
     per fee head. Gross = Base + VAT (what the parent pays). No VAT-mode dropdown,
     no basis-points column, no Commission % input in the center panel.
  2. The commission rate is FRANCHISOR-SET (BRAC Kumon's cut): stored per fee head as
     basis points, edited only by the platform admin (super admin seat) via the
     Super Admin panel. The center sees the computed commission amount (BDT,
     read-only) on the rate panel and in reports.
  3. This supersedes the per-head-center-set commission reading of CLT-POLICY-Q3
     (2026-11-13). The stored schema (fee_head_rates.commission_bps) is unchanged;
     only WHO can write it changes (center owner/admin: never; platform seat: yes).
  4. Engine unchanged: commission = base x (bps/10000), net of VAT, per entry.
Scope: rate panel UI, rates API write rules, Super Admin commission editor
```

### CLT-D-062 — Center-Owned Dual-Mode Rates (Fixed BDT OR Percent for Commission, VAT, and Method Charge)

```
Status: CONFIRMED
Date: 2026-12-23
Decided by: Zia
Supersedes: both CLT-D-061 entries (2026-12-20) — specifically reversing the
  "platform-set / read-only commission" interpretation.
Owner quote (chat, 2026-12-23): "Commission (Platform-Set) --- Exactly opposit of my
  instruction. every rate is different for each center. THe center should be able to
  either set a number or percetage (setting number should nullyfy % adn vice versa)
  this is trure for commission, vat, Payment method rate."
Outcome:
  1. Every center owns and edits its own Commission, VAT, and Payment Method Charge
     on `/admin/rates`.
  2. For ALL THREE (commission, VAT, and payment method charge), the center enters
     EITHER a fixed BDT amount OR a percentage (`%`). Entering one nullifies the other
     (mutual exclusivity enforced in UI, Zod, calc engine, and Postgres CHECK constraints).
  3. Option A approved for `/admin/super/rates`: keep it as an optional Super Admin
     support/override screen (matching Plan 023's `Owner ⊆ SuperAdmin`), updated to
     the same dual-mode rules.
  4. Math semantics: Fee head `Gross = Base + VAT` (fixed bug in `resolveFeeSnapshot`);
     percent commission applied to Base (`Gross - VAT`); fixed values stored as integer
     poisha; percent values stored as integer basis points. No floats (Hard Rule 2).
  5. `ENGINE_VERSION` remains `1` with backward-compatible optional fields defaulting
     to `'percent'` so historical entries are untouched (Hard Rule 4).
Scope: packages/calc, packages/shared, supabase migrations/RPCs, apps/web API/sync/UI,
  docs/guides/dp-ledger-guide.html.
```
