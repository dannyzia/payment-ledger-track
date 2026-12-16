# 024_students_and_fee_receipts.md — Students and Fee Receipts (Student-Fees Phase 1)

- Plan Identifier: CLT-PLAN-024
- Phase: Student-fees Phase 1 (the first product layer after Phase 0)
- Milestone: none in PRD §17. This plan extends the tenant layer that is already built; it does not renumber a milestone.
- Parent Document: `docs/plans/PRD-payment-ledger-app.md` (v1.27)
- Requirements source: `docs/plans/dp-ledger-track-student-fees-plan.md` v0.1 (2026-12-13), §2, §3, §4, §7 Phase 1, §8
- PRD sections touched: §3 (roles), §6 (calculation engine, unchanged formulas), §7.1 (table writes), §7.2 (lock hierarchy), §7.3 (RPCs), §9.1 (sync), §15.1 (audit)
- Depends on: 002, 003, 004, 008, 009, 010, 011, 012, 013, 014; Phase 0 of the student-fees plan (the release notice, already committed on `task/app-update-notice`)
- Current Status: Not Implemented. This document is for review; no code is written until Zia approves it.
- Revision: 1.1 — 2026-12-14

## 1. Purpose

Turn a payment ledger that records a free-text customer name into a school-fee ledger without building a second ledger. A fee payment stays an ordinary entry: it keeps the local-first save, offline sync, immutable snapshot, void and supersede chain, settlements, reconciliation and month close. This plan adds the four things that make it a student-fee ledger: fee heads with per-head rates, students with roll numbers, fee entries linked to a student and a head, and printable admission and tuition receipts.

The plan also records the five owner answers Zia gave on 2026-12-13, so the later phases (dues, expenses, franchisor view) build on one agreed set of decisions.

## 2. Owner answers recorded (2026-12-13)

| # | Question | Answer |
|---|---|---|
| 1 | Fee head (e), and the repeated "Monthly Tuition Fee, 2 Sub" | Five head names, in this order: **Monthly Tuition Fee for 1 Sub**, **Monthly Tuition Fee for 2 Sub**, **Half Monthly Tuition Fee for 1 Sub**, **Half Monthly Tuition Fee for 2 Sub**, plus **Admission Fee**. Head (e) is the half monthly fee for 2 subjects; it is not a duplicate. |
| 2 | Order of phases 2 to 4 | **Branch daily use first.** Phase 2 (dues and the pending page), then Phase 3 (expenses and reports), then Phase 4 (franchisor view). |
| 3 | Acronym format and who assigns it | **Center ID: 4 letters and 1 number (for example `BANS2`). Student ID: Center ID + YYMMDD + 3 digits (for example `BANS2261213001`).** The super admin assigns the center ID. The app assigns the student ID. |
| 5 | Commission per fee head or per center | **Per fee head.** |
| 12 | Franchisor reach, fields, and notice to branches | **All centers at once, not opt-in grants. Roll number and student name only. Branches can see each view.** This belongs to Phase 4; it is recorded here so no later plan reopens it. |

Answers 4 and 6 to 21 stay as the source plan assumed them. The buildable one that matters here is answer 4: the roll counter **resets each day, maximum 999**.

## 3. Scope

- IN:
  - Four new tenant tables: `students`, `roll_counters`, `fee_heads`, `fee_head_rates`; plus `entries` columns for the student, the head and the month paid for; plus `centers.franchise_code`.
  - Five fee heads per center, created with the center and editable in name only.
  - A per-head fee amount, VAT (mode, rate or fixed amount) and commission percentage inside the rate profile version, so the draft, publish, effective-date and immutability rules apply unchanged.
  - Student registration with guardian details, an optional compressed photo in a private bucket, and a server-assigned roll number that is pending until sync.
  - Admission and tuition entry paths on the existing entry screen: student search by name or guardian phone, head, month paid for, amount, reason when the amount differs from the schedule.
  - Admission and tuition receipts, printed A5 from local data, with a `Duplicate` stamp on a reprint and a `Void` stamp on a voided entry, and Bangla labels.
  - Two new sync operation types: `create_student`, and `create_entry` extended for fee fields.
  - Bangla message keys for the new screens and the receipts.
  - The demo seed gains students, heads and fee entries; the tour note is updated after the phase ships.

- OUT:
  - Dues, the pending page, SMS, mail and WhatsApp (Phase 2).
  - Expenses, revenue by type, expense by type, cash flow, commission as a payable (Phase 3).
  - The `franchisor` role, grants, access log (Phase 4).
  - Partial payments, fiscal-year reporting, a paid SMS gateway, a parent portal (later phases or never).
  - Any change to the calculation formula, the money type, or the entry lifecycle.
  - Any change to how a non-fee entry behaves.

## 4. Preconditions

1. Phase 0 is on the starting branch: the release table, the public version route and the in-app notice exist.
   - Verify with: `grep -c "app_releases" supabase/migrations/20261213000014_app_release_notice.sql`, expected `1`.
2. 21 public tables exist and RLS is forced on all of them.
   - Verify with: `grep -h "^create table" supabase/migrations/*.sql | wc -l`, expected `21`.
3. The entry path is green: `pnpm typecheck`, `pnpm test` and `pnpm build` pass on the starting commit.
4. Local Supabase is running (`supabase status`) and `clt_test` can be rebuilt from the migrations by `tests/db/helpers/test-db.ts`.
5. The customer name on an entry stays required. A fee entry sets it to the student name, so old readers (ledger, reports, exports, pull) need no change.

## 5. Decisions this plan makes

These are implementer choices inside Zia's answers and the PRD. They go into root `DECISIONS.md` as `CLT-D-042` when step 1 lands. The owner answers themselves are `CLT-D-041` in `docs/orchestration/DECISIONS.md`.

1. **The snapshot shape does not change.** A fee head carries a fee amount, a VAT setting and a commission percentage. The entry resolves those into the existing `RateSnapshot` fields (`vat.mode`, `vat.bp`, `commission.bp`) and the existing `chargeBp` from the method rate. `ENGINE_VERSION` stays `1`, so no installed build is locked out (Hard Rule 6, source plan §5). The head identity is stored in `entries.fee_head_id`, not in the snapshot.
2. **The head's fee amount is the gross.** `gross_poisha` equals the head amount for a fee entry unless a reason is given. The amount is never recomputed later: it is an immutable entry snapshot like every other entry.
3. **`centers.franchise_code` is a new nullable column.** It is the 4-letters-and-1-number center ID, unique across the platform, immutable after it is set, and writable only by the super admin through `PATCH /api/v1/admin/super/centers/[id]`. A center without one cannot register a student (`409 center_id_not_set`). Demo and fixture centers get `DEMO1`, `MOHK1` and `RAMP1` from the seed, not from the migration.
4. **Roll numbers use a new advisory lock class `1005`**, keyed by the center number: `pg_advisory_xact_lock(1005, center_number)`. It is taken before the row insert and after the month lock, so it never inverts the existing order and never serializes two centers against each other.
5. **A student is created offline with a client UUID.** The server keeps that UUID as the primary key, so a fee entry written offline in the same batch can point at it. The roll number is assigned when the student syncs; until then the app shows `#PENDING` in place of the student ID, exactly as an unsynced entry shows `#LOCAL-…`.
6. **The receipt reprint stamp is local.** The first print on a device writes a `receipt_prints` row in Dexie; a later print shows `Duplicate`. This is not authoritative across devices in Phase 1; a server print record is deferred and recorded as a known gap in §9.
7. **The photo is optional and never printed on the receipt.** It is compressed on the device to about 150 KB, stored in the private `student-photos` bucket, and read through a short-lived signed URL.

## 6. Files

| Path | Action | Step |
|---|---|---|
| `supabase/migrations/20261214000015_students_fee_heads.sql` | create | 1 |
| `supabase/migrations/20261214000016_students_fee_head_rpcs.sql` | create | 2 |
| `supabase/migrations/20261214000017_fee_entries_sync.sql` | create | 3 |
| `packages/shared/src/students.ts` | create | 4 |
| `packages/shared/src/wire.ts` | modify (student id parse/format) | 4 |
| `apps/web/src/lib/fees/fee-snapshot.ts` | create | 5 |
| `apps/web/src/lib/fees/fee-snapshot.test.ts` | create | 5 |
| `apps/web/src/lib/db/index.ts` | modify (Dexie v-bump, `localStudents`, `receiptPrints`) | 6 |
| `apps/web/src/lib/sync/canonical.ts` | modify (`create_student`) | 7 |
| `apps/web/src/lib/sync/push.ts` | modify (student ops first) | 7 |
| `apps/web/src/routes/api/v1/students/+server.ts` | create | 8 |
| `apps/web/src/routes/api/v1/students/[id]/+server.ts` | create | 8 |
| `apps/web/src/routes/api/v1/students/photo/upload/+server.ts` | create | 8 |
| `apps/web/src/routes/api/v1/students/photo/signed-url/+server.ts` | create | 8 |
| `apps/web/src/routes/api/v1/admin/fee-heads/+server.ts` | create | 8 |
| `apps/web/src/routes/api/v1/admin/rates/draft/+server.ts` | modify (head rates) | 9 |
| `apps/web/src/routes/(app)/students/+page.svelte` | create | 10 |
| `apps/web/src/routes/(app)/students/new/+page.svelte` | create | 10 |
| `apps/web/src/routes/(app)/entries/new/+page.svelte` | modify (fee path) | 10 |
| `apps/web/src/lib/ui/StudentPicker.svelte` | create | 10 |
| `apps/web/src/routes/(app)/admin/rates/+page.svelte` | modify (heads) | 9 |
| `apps/web/src/lib/receipts/AdmissionReceipt.svelte` | create | 11 |
| `apps/web/src/lib/receipts/TuitionReceipt.svelte` | create | 11 |
| `apps/web/src/lib/receipts/print.ts` | create | 11 |
| `apps/web/src/routes/(app)/ledger/[id]/receipt/+page.svelte` | create | 11 |
| `apps/web/src/lib/i18n/messages.ts` | modify (Bangla keys) | 12 |
| `scripts/demo/seed.ts` | modify (students, heads, fee entries) | 13 |
| `apps/web/src/lib/database.types.ts` | modify | 2, 3 |
| `tests/db/students_fee_heads.test.ts` | create | 2, 14 |
| `tests/db/fee_entries_sync.test.ts` | create | 3, 14 |
| `apps/web/tests/api/students.test.ts` | create | 8, 14 |
| `apps/web/tests/receipts/receipt.test.ts` | create | 11, 14 |
| `apps/web/src/lib/server/fees-rpc.ts` | create | 8 |
| `apps/web/src/routes/api/v1/students/+server.ts` | create | 8 |
| `apps/web/src/routes/api/v1/students/[id]/+server.ts` | create | 8 |
| `apps/web/src/routes/api/v1/admin/fee-heads/+server.ts` | create | 8 |
| `apps/web/src/routes/api/v1/admin/super/centers/[id]/+server.ts` | modify (`franchise_code` once) | 2 |
| `apps/web/src/routes/(app)/admin/super/centers/+page.svelte` | modify (center ID field) | 2 |
| `packages/shared/src/students.ts`, `packages/shared/test/students.test.ts` | create | 4 |
| `tests/db/students_fee_heads.test.ts` | create | 2, 3, 14 |
| `docs/runbooks/BACKUP_RESTORE.md` | modify (§9: photos are not backed up) | 14 |
| `tests/db/schema.test.ts`, `tests/db/bootstrap.test.ts`, `apps/web/tests/regression/suite.test.ts`, `scripts/ops/restore-drill.ts`, `tests/ops/restore-drill-tables.test.ts`, `AGENTS.md` | modify (table count 21 → 25) | 14 |

## 7. Steps

Shell: bash. Working directory for all steps is `/home/zia/Documents/My Projects/Cosmo_Ledger_Track`.

1. **Schema.** Create migration `20261214000015_students_fee_heads.sql` per Specification 8.1: the four tables, `entries` columns, `centers.franchise_code`, indexes, composite foreign keys, RLS enabled and forced, direct writes revoked from `anon` and `authenticated`, the immutability trigger widened to guard the new `entries` columns, and an audit trigger on every new table.
   - Check: `pnpm db:reset`
   - Expected: reset applies every migration with no error.

2. **Heads, students and roll assignment.** Create migration `20261214000016_students_fee_head_rpcs.sql` per Specification 8.2: seed the five heads for every existing center, add the five heads to `rpc_create_center`, and add `admin_manage_student`, `admin_set_student_photo`, `admin_manage_fee_head` and `next_student_roll`. All are `SECURITY DEFINER` with `search_path = public, pg_temp`, granted to `service_role` only, and each writes an `audit_log` row in the same transaction.
   - Check: `pnpm --filter @clt/web exec vitest run tests/db/students_fee_heads.test.ts`
   - Expected: roll format, daily reset, 999 refusal, one-roll-per-student, and center isolation pass.

3. **Per-head rates in the profile.** Extend `create_or_update_draft_rate_profile` and `publish_rate_profile` in the same migration file per Specification 8.3, and extend `rpc_push_sync_op` (`20261214000017_fee_entries_sync.sql`) with the `create_student` op and the fee fields on `create_entry`. Publish refuses a draft that does not cover all five active heads (`422 fee_head_rates_incomplete`). `rpc_clone_center_rates` copies the head rates too.
   - Check: `pnpm --filter @clt/web exec vitest run tests/db/fee_entries_sync.test.ts`
   - Expected: a fee entry is accepted with its head snapshot, a mismatched head is refused, and an entry for another center's student returns `403`.

4. **Shared types and IDs.** Add `packages/shared/src/students.ts`: `StudentStatus`, `FeeHeadKind`, the five head codes, `formatStudentId(franchiseCode, day, seq)` and `parseStudentId`, with the pattern `^[A-Z]{4}[0-9][0-9]{6}[0-9]{3}$`. Unit tests cover a valid id, a wrong center id and a short counter.
   - Check: `pnpm --filter @clt/shared test`
   - Expected: the student-id suite passes.

5. **Fee snapshot resolver.** Add `apps/web/src/lib/fees/fee-snapshot.ts`: `resolveFeeSnapshot({ profile, headRate, methodRate, head })` returns the existing `RateSnapshot` shape, so `calculateEntry` is called unchanged. Tests use the PRD §6.6 fixtures plus the source plan §3.2 illustration (Tk 2,500, VAT 0, commission 42%, bKash 1.15% → commission 1,050.00, charge 28.75, net 1,421.25), in integer poisha.
   - Check: `pnpm --filter @clt/web exec vitest run src/lib/fees/fee-snapshot.test.ts`
   - Expected: all cases pass, with exact integer amounts.

6. **Local database.** Bump the Dexie version, add `localStudents` (indexed by center, status and guardian phone) and `receiptPrints`. A student stored offline carries `roll_no: null` and shows `#PENDING`.
   - Check: `pnpm --filter @clt/web test tests/db`
   - Expected: the Dexie suite passes, including save under 100 ms.

7. **Sync.** Add `create_student` to the canonical op builder and the push type union, and make the runner send student ops before entry ops in the same batch. On pull, students arrive with their assigned roll numbers and update the local row.
   - Check: `pnpm --filter @clt/web exec vitest run tests/sync`
   - Expected: a batch of one student and one fee entry syncs in order; a retry is idempotent by `opId`.

8. **API and storage.** Add the student routes and the fee-head route per Specification 8.4. Photo upload enforces 5 MB, image magic bytes and the path `{center_id}/{student_id}.jpg`; the signed URL lives 60 seconds, as settlement receipts do. The rate draft route accepts an optional `feeHeadRates` array.
   - Check: `pnpm --filter @clt/web exec vitest run tests/api/students.test.ts`
   - Expected: owner/admin/staff allowed, franchise-less center refused, oversize photo refused, signed URL scope enforced.

9. **Rate screen.** The admin rates screen gains a fee-head table inside the draft: amount, VAT mode and value, commission percentage per head. A draft cannot publish until all five rows are present. Money is entered as BDT with at most two decimals and stored as poisha.
   - Check: `pnpm typecheck && pnpm lint`
   - Expected: zero errors.

10. **Student screens and the fee entry path.** Add `/students` (search, status filter, roll or `#PENDING`) and `/students/new` (name, guardian name, primary phone, second phone, WhatsApp, email, address, optional photo, enrolment date, tuition plan). On `/entries/new`, a `Fee payment` mode adds the student picker, the head, the month paid for, and a required reason when the amount differs from the schedule. The customer name is filled from the student and stays editable only with the reason.
    - Check: `pnpm --filter @clt/web exec vitest run tests/entries`
    - Expected: fee mode saves offline, the breakdown uses the head rates, and a duplicate student-head-month shows a warning.

11. **Receipts.** Add the two A5 layouts, `print.ts`, and the ledger receipt route. The receipt is generated from the stored entry: center name, legal entity, address, receipt number (the entry number, or `#LOCAL-…` before sync), date, student name and roll number, guardian name, head and month, amount, VAT, method and reference, and who issued it. A second print adds `Duplicate`; a voided entry adds `Void`. Bangla text uses the self-hosted Noto Sans Bengali already in `static/fonts/`.
    - Check: `pnpm --filter @clt/web exec vitest run tests/receipts/receipt.test.ts`
    - Expected: totals match `calculateEntry`, the duplicate stamp appears only on the second print, and a voided entry cannot print as valid.

12. **Bangla labels.** Add the new screens' and receipts' strings to the message catalog in Bangla and English. No string is hardcoded in a component.
    - Check: `grep -c "'students\.\|'receipt\." apps/web/src/lib/i18n/messages.ts`
    - Expected: equal counts for `en` and `bn`.

13. **Demo seed.** Add five heads, at least six students with different plans, and admission and tuition entries for them to `scripts/demo/seed.ts`, all through the app's own routines so the snapshot is real. Note in `docs/DEMO_ENVIRONMENT_PLAN.md` that the tour must be re-shot after this phase.
    - Check: `pnpm demo:seed --help`
    - Expected: exit code 0; a full seed is run against the demo stack, not the dev database.

14. **Counts and tests.** Update the table count 21 → 25 in `tests/db/schema.test.ts`, `tests/db/bootstrap.test.ts`, `apps/web/tests/regression/suite.test.ts`, `scripts/ops/restore-drill.ts`, `tests/ops/restore-drill-tables.test.ts` and the `AGENTS.md` "21 public tables" text. Record `CLT-D-042`.
    - Check: `pnpm typecheck && pnpm build && pnpm test`
    - Expected: zero type errors; the build succeeds; every suite passes on a database rebuilt from the migrations.

15. **Gate parity.** Declare every new capability gate for the two student screens, the receipt route and the fee-head controls in `apps/web/tests/admin/gate-parity.test.ts`, and add the links to `lib/ui/nav.ts` and `FloatingMenu.svelte`.
    - Check: `pnpm --filter @clt/web exec vitest run tests/admin/gate-parity.test.ts`
    - Expected: passes.

## 8. Specifications

### 8.1 Tables (`20261214000015_students_fee_heads.sql`)

```
alter table centers add column franchise_code text;
create unique index uq_centers_franchise_code on centers (franchise_code) where franchise_code is not null;
alter table centers add constraint chk_centers_franchise_code check (franchise_code is null or franchise_code ~ '^[A-Z]{4}[0-9]$');

create table fee_heads (
  id uuid primary key default gen_random_uuid(),
  center_id uuid not null references centers(id),
  code text not null,
  name text not null,
  kind text not null check (kind in ('admission', 'tuition', 'half')),
  subjects int check (subjects in (1, 2)),
  active boolean not null default true,
  sort_order int not null default 0,
  unique (center_id, id),
  unique (center_id, code)
);

create table students (
  id uuid primary key,
  center_id uuid not null references centers(id),
  roll_no text,
  name text not null,
  guardian_name text not null,
  guardian_phone_1 text not null,
  guardian_phone_2 text,
  guardian_whatsapp text,
  guardian_email text,
  guardian_address text,
  photo_path text,
  tuition_fee_head_id uuid,
  enrolled_on date not null,
  status text not null default 'active' check (status in ('active', 'inactive', 'withdrawn')),
  withdrawn_at timestamptz,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (center_id, id),
  unique (center_id, roll_no),
  constraint fk_students_head foreign key (center_id, tuition_fee_head_id) references fee_heads (center_id, id)
);

create table roll_counters (
  center_id uuid not null references centers(id),
  day date not null,
  next_seq int not null default 1 check (next_seq between 1 and 1000),
  primary key (center_id, day)
);

create table fee_head_rates (
  center_id uuid not null references centers(id),
  rate_profile_id uuid not null,
  fee_head_id uuid not null,
  amount_poisha bigint not null check (amount_poisha >= 0),
  vat_mode text not null default 'manual' check (vat_mode in ('manual', 'percent_of_gross', 'percent_inclusive')),
  vat_bp int not null default 0 check (vat_bp between 0 and 10000),
  vat_poisha bigint not null default 0 check (vat_poisha >= 0),
  commission_bp int not null default 0 check (commission_bp between 0 and 10000),
  primary key (rate_profile_id, fee_head_id),
  constraint fk_fee_head_rates_profile foreign key (center_id, rate_profile_id)
    references rate_profiles (center_id, id) on delete cascade,
  constraint fk_fee_head_rates_head foreign key (center_id, fee_head_id)
    references fee_heads (center_id, id) on delete restrict
);

alter table entries
  add column student_id uuid,
  add column fee_head_id uuid,
  add column period_month date,
  add column fee_amount_override_reason text;

alter table entries
  add constraint fk_entries_student foreign key (center_id, student_id) references students (center_id, id),
  add constraint fk_entries_fee_head foreign key (center_id, fee_head_id) references fee_heads (center_id, id),
  add constraint chk_entries_period_month check (period_month is null or date_trunc('month', period_month)::date = period_month),
  add constraint chk_entries_fee_shape check (
    (student_id is null and fee_head_id is null and period_month is null and fee_amount_override_reason is null)
    or (student_id is not null and fee_head_id is not null)
  );
```

Rules that hold for every one of the four tables:

- `center_id` is present and every reference is composite, as on the existing tenant tables.
- RLS is enabled and forced. There is no policy for `anon` or `authenticated`; the service role bypasses RLS.
- `insert`, `update` and `delete` are revoked from `anon` and `authenticated`.
- An audit trigger writes `student.create`, `student.update`, `student.withdraw`, `fee_head.create` and `fee_head.update` with before and after values.
- `fn_entries_immutability` treats `student_id`, `fee_head_id`, `period_month` and `fee_amount_override_reason` as insert-only.
- A student row is never deleted. `status = 'withdrawn'` and `withdrawn_at` are set instead.

### 8.2 Roll numbers (`20261214000016_students_fee_head_rpcs.sql`)

`next_student_roll(p_center_id uuid, p_day date) returns text`:

1. Read `centers.franchise_code`; if null, raise `409 center_id_not_set`.
2. `perform pg_advisory_xact_lock(1005, v_center_number);`
3. Upsert `roll_counters` for `(center_id, day)` with `next_seq = 1` on first use.
4. Read `next_seq`; if it is greater than 999, raise `409 roll_range_exhausted`.
5. Update the counter to `next_seq + 1`.
6. Return `franchise_code || to_char(p_day, 'YYMMDD') || lpad(next_seq::text, 3, '0')`.

`admin_manage_student(p_actor_id uuid, p_center_id uuid, p_action text, p_student_id uuid, p_payload jsonb)`:

- Actor must be active staff, admin or owner of that center (`403 unauthorized` otherwise).
- `create`: insert with the client UUID, assign `roll_no` by `next_student_roll` using `enrolled_on` in Asia/Dhaka, and validate that `tuition_fee_head_id` is an active tuition head of the same center (`422 invalid_fee_head`).
- `update`: name, guardian fields, address, photo path, plan and `active`/`inactive`. It never changes `roll_no` or `center_id`.
- `withdraw`: sets `status = 'withdrawn'` and `withdrawn_at`; owner and admin only.
- A `roll_no` can never be reassigned; a withdrawn student keeps theirs.

`admin_manage_fee_head(p_actor_id, p_center_id, p_action, p_head_id, p_payload)`: owner and admin only; `name` and `active` are editable; `code`, `kind` and `subjects` are not. A head with fee entries cannot be deactivated, only renamed.

### 8.3 Per-head rates and the fee entry

`create_or_update_draft_rate_profile` gains an optional `p_fee_head_rates jsonb` array of `{fee_head_id, amount_poisha, vat_mode, vat_bp, vat_poisha, commission_bp}`. Every `fee_head_id` must belong to the center and be active. The draft is written with its `method_rates` as today, plus the head rows.

`publish_rate_profile` refuses (`422 fee_head_rates_incomplete`) unless every active head of the center has a row in the draft. `rpc_clone_center_rates` copies head rates by matching head `code`, and writes `amount_poisha = 0` for a head the source does not have, so the clone is publishable but visibly incomplete.

`create_entry` inside `rpc_push_sync_op` accepts `student_id`, `fee_head_id`, `period_month` and `fee_amount_override_reason`. The server:

1. Loads the student and head for the caller's center; a mismatch returns `403`.
2. Refuses a withdrawn or inactive student (`422 student_inactive`).
3. Resolves the head rate in the entry-date-effective published profile and re-derives the snapshot (`vat`, `commission`) and the method `chargeBp`. A `snapshot` that does not match returns `422 invalid_snapshot_rules`, as today.
4. If `gross_poisha` differs from the head's `amount_poisha`, requires `fee_amount_override_reason` (`422 fee_amount_override_reason_required`).
5. Requires `period_month` for a `tuition` or `half` head (`422 period_month_required`), forbids it for `admission`.
6. Sets `customer_name` to the student name when the payload leaves it blank or equals the local name.
7. Writes the entry through the existing sequence lock (`1002`) and insert path, so the entry number, `server_seq`, settlement recalculation and audit behaviour are unchanged.

### 8.4 Routes

| Route | Method | Who | Purpose |
|---|---|---|---|
| `/api/v1/students` | GET | staff, admin, owner | Search by name, roll number or guardian primary phone |
| `/api/v1/students` | POST | staff, admin, owner | Create through `admin_manage_student` |
| `/api/v1/students/[id]` | PATCH | staff (plan only), admin, owner | Update or withdraw |
| `/api/v1/students/photo/upload` | POST | staff, admin, owner | Private bucket upload, 5 MB, image magic bytes |
| `/api/v1/students/photo/signed-url` | GET | staff, admin, owner | 60-second signed URL, same center only |
| `/api/v1/admin/fee-heads` | GET | staff, admin, owner | The center's heads (staff needs the list to record a fee) |
| `/api/v1/admin/fee-heads` | PUT | admin, owner | Rename or deactivate |

Every route runs `getCallerContext`, then Zod, then the RPC under the service role. Read-only routes never write an audit row; writes always do.

### 8.5 Receipt contents

Both layouts print: center name, legal entity name, address and phone; receipt number; entry date; student name and roll number (or `#PENDING`); guardian name; fee head and, for tuition, the month paid for as `Month YYYY`; amount in BDT with South Asian grouping; VAT; commission where the center shows it; payment method and reference; issued by; and the footer line the center sets in `app_settings`.

- Print uses `window.print()` on an A5 portrait page with `@page { size: A5; margin: 10mm; }`.
- The entry is read from Dexie first, so printing works offline. A local entry prints `#LOCAL-…` as its number and says the number is pending.
- Print events are appended to `receiptPrints` (entry id, printed at, device id). Any print after the first shows `Duplicate`.
- A voided entry prints with `Void` across the page and no amount emphasis.
- Every label comes from the message catalog, in Bangla or English.

### 8.6 Bangla

The message catalog gains the `students.*` and `receipt.*` keys in both languages. The receipt embeds Noto Sans Bengali from `static/fonts/` so a Bangla name prints correctly. Input fields accept Bangla text unchanged; the database stores UTF-8.

## 9. Known gaps accepted for Phase 1

1. The `Duplicate` stamp is per device, because the print record is local (decision 6, §5).
2. A student photo taken offline uploads after sync; until then the row shows a placeholder.
3. The franchisor field restriction (roll number and name only) is a Phase 4 rule; Phase 1 stores the fields that Phase 4 must hide.
4. Consent wording is not written here. A lawyer reviews it before real student data is stored (source plan §6, question 20).
5. Erasure (anonymise a student and the copied customer names) is not built. It is required before real data at scale and stays a named risk.

## 10. Acceptance criteria

All of the source plan §8 items that belong to Phase 1:

1. A center registers a student offline, takes an admission fee and a tuition fee, prints both receipts, and the numbers match the ledger.
2. A student ID is `4 letters + 1 digit` (center) followed by `YYMMDD` and `NNN`, unique within the center, never reused, and resets each day at 999.
3. A fee entry calculates with the head's fee amount, VAT and commission and the method's charge; the snapshot is stored on the entry; old entries never change when a head rate changes.
4. The commission percentage is per fee head and publishes with the rate profile.
5. An amount that differs from the schedule needs a reason, and the entry is flagged in reports.
6. A student and a fee taken offline sync without loss or duplication, in one batch, in the right order.
7. A receipt prints from local data, shows `#PENDING` for an unsynced roll, prints `Duplicate` on a reprint, and prints `Void` for a voided entry.
8. Bangla names print correctly and the new labels exist in both languages.
9. The demo seed holds students and fee entries, and the monthly reset recreates them.

## 11. Tests

| Test | Covers |
|---|---|
| `tests/db/students_fee_heads.test.ts` | Roll format, daily reset, 999 refusal, uniqueness, center isolation, withdrawal keeps the roll, head immutability of `code`/`kind`/`subjects` |
| `tests/db/fee_entries_sync.test.ts` | Fee entry snapshot, per-head rates, publish incompleteness refusal, withdrawn-student refusal, override reason, `period_month` rules, cross-center refusal, idempotent retry, concurrent roll allocation under class `1005` |
| `apps/web/tests/api/students.test.ts` | Role gates, Zod refusals, photo size and type, signed-URL scope, fee-head rename by staff refused |
| `apps/web/tests/receipts/receipt.test.ts` | Totals parity with `calculateEntry`, `Duplicate` on the second print, `Void` stamp, Bangla label parity |
| `src/lib/fees/fee-snapshot.test.ts` | Snapshot resolution against the PRD fixtures and the source-plan illustration |
| `tests/admin/gate-parity.test.ts` | Every new capability gate declared |

Nothing here changes the 65 mandatory regression tests; the fee entry path runs through the same functions, so their existing coverage still applies.

## 12. Open items for the orchestrator

1. ~~No `CLT-T-nnn` task ID is assigned to this plan.~~ Assigned: **`CLT-T-105`** — branch `task/CLT-T-105-students-fee-receipts`, based on `task/app-update-notice` (Phase 0, PR #27).
2. Question 20 (consent wording and retention for minors) needs a lawyer. It blocks real student data, not the build.
3. Question 4 (daily roll reset, maximum 999) is still an assumption; this plan builds the daily reset. If the owner wants a running counter, the change is one function and one test.

## 13. Changelog

| Rev | Date | Change |
|---|---|---|
| 1.4 | 2026-12-15 | Student photos: CLT-T-110 adds the upload and 60-second signed-URL API routes; CLT-T-111 adds optional capture, ~150 KB compression, offline-safe upload after sync, and signed-URL thumbnails on the student screens (§14.8). |
| 1.3 | 2026-12-14 | Phase 1a completion: the admission and tuition duplicate rules are enforced in the database (§14.7), a rejected student registration recovers, an old admin build can still publish, and the receipt font is awaited and precached. |
| 1.2 | 2026-12-14 | Second build pass: steps 5–7, 9–13 and 15 are built (§14.6), the staff catalog decision is recorded as `CLT-D-043`, and the remaining gaps are named. |
| 1.1 | 2026-12-14 | Adds the 2026-12-14 build instruction, the PDF spike result (no print dialog in the Android WebView), the center-ID route and screen work, the duplicate warning, the photo backup decision, the new files and §14 status. |
| 1.0 | 2026-12-13 | First issue. Records Zia's answers to questions 1, 2, 3, 5 and 12, fixes the Phase 1 scope, and writes the implementation steps for review before any code. |

## 14. Implementation status — CLT-T-105 (rev 1.1, 2026-12-14)

This revision records the owner's build instruction of 2026-12-14 and the state of the
work. It changes no decision in §5.

### 14.1 Done and checked in this revision

| Item | Evidence |
|---|---|
| The three migrations (`20261214000015`, `..16`, `..17`) apply to a database rebuilt from the migrations | `tests/db/schema.test.ts` 23/23, `tests/db/students_fee_heads.test.ts` 11/11 |
| Five heads per center, seeded for existing centers and by `rpc_create_center` | `students_fee_heads.test.ts` "creates the five heads …" |
| Roll numbers: format, daily reset, 999 refusal, one roll per student, never reused | same file, three tests |
| Per-head amount, VAT and commission in the rate profile; publish refuses an incomplete draft (`422 fee_head_rates_incomplete`) | same file, "publishes a draft …" and the DB call `publish_rate_profile` |
| A fee entry takes the head snapshot and the method charge; an amount that differs needs a reason; a head with no rate in the profile answers `fee_head_rate_missing` | same file, three tests |
| A free-text entry is unchanged and a mixed fee shape is refused (`chk_entries_fee_shape`) | same file |
| Center ID in `rpc_create_center`, in `PATCH /api/v1/admin/super/centers/[id]` and in the super-admin screen | code; `franchise_code_immutable` on a later change |
| Registration warns when the same name and guardian phone exist | `admin_manage_student` action `duplicate_check`, returned as `duplicateWarning` by `POST /api/v1/students` |
| Student and fee-head routes | `GET`/`POST /api/v1/students`, `PATCH /api/v1/students/[id]`, `GET`/`PUT /api/v1/admin/fee-heads` |
| Table count 21 → 25 in the six places §7 step 14 names | `pnpm typecheck`, `tests/ops/restore-drill-tables.test.ts` 3/3 |

### 14.2 Not built yet

The list is the remaining part of §7: the Dexie stores and the local save path (step 6),
the client sync op `create_student` (step 7), the rate screen and the student screens
(steps 9 and 10), the fee-specific receipt rows, the full Bangla message catalog (step 12),
the demo seed (step 13) and the gate parity entries (step 15). The API routes exist, but no
screen calls them yet. The free-text receipt and its PDF share **are** built (§14.5).

### 14.3 The PDF spike (item 1 of the 2026-12-14 instruction)

On the Redmi (M2004J19C, Android, Chromium WebView inside the Capacitor app),
`window.print()` exists and returns, and Android raises nothing: no print dialog, no
`com.android.printspooler` activity, no log line. The same test prints correctly in a
desktop browser. **A receipt must therefore be produced as a real PDF file and shared
from the app**, not printed with `window.print()`. Step 11 is rewritten by this finding:
the receipt page keeps a browser print for desktop, and the native path builds a PDF
with the Bengali font embedded and hands it to the Android share sheet.

### 14.4 Photos and the backup (item 4)

Photos are **not** in the archive. `docs/runbooks/BACKUP_RESTORE.md` §9 says so, and says
why: a photo is not a money record, the student row keeps everything a receipt needs,
and adding a second bucket to the archive needs its own drill. The alternative — extend
the drill now — was rejected because it would ship an untested change to the backup path.

### 14.5 The receipt PDF and the share (item 4 of the 2026-12-14 instruction, step 11)

Step 11 is built for the free-text entry path: `/receipts/[id]` reads the entry from Dexie,
shows the A5 sheet, and `Share PDF` writes `receipt-<entry number>.pdf` to the app cache and
opens the Android share sheet (WhatsApp, Gmail, `Copy to…`, a printer app). `receiptPrints`
(Dexie v2) records each print, so a reprint stamps `Duplicate`; a voided entry stamps `Void`.

Where the plan asked for one embedded font and one text path, the build has two:

- Latin, digits and amounts are real PDF text with Noto Sans Bengali embedded as a CID
  TrueType subset (`pdffonts` reports `NotoBengali … emb yes`).
- Bangla is rasterised from a canvas at about 500 dpi. jsPDF places one glyph per code point
  and does no OpenType shaping, so an embedded-font run printed `শিক্ষার্থীর` as
  `শকিষার্থীর`. Only the WebView shapes Bengali correctly. A receipt that is a picture in
  places prints right everywhere, which matters more than selectable text.

Verified on the Redmi (2026-12-14, APK `1.1.0-receipt`, versionCode 5): entry
`E-202612-000001`, share sheet opened with the PDF, `Copy to…` saved it to Download, and the
pulled file renders correct Bangla with the font embedded. The fee-specific rows (head,
period, guardian, roll) print once the student screens exist (§14.2); until then they are
absent and the roll reads `#PENDING`.

### 14.6 Steps 5–7, 9–13 and 15 built (second pass, 2026-12-14)

| Step | Built | Evidence |
|---|---|---|
| 5 | `lib/fees/fee-snapshot.ts` maps a head rate onto the existing `RateSnapshot`, so `calculateEntry` is unchanged | `src/lib/fees/fee-snapshot.test.ts` 6/6, including ৳2,500 → commission 1,050.00, charge 28.75, net 1,421.25 |
| 6 | Dexie v3 adds `localStudents`, `feeHeads`, `feeHeadRates`; a local student carries `roll_no: null` | `svelte-check` 0 errors; `db/index.ts` |
| 7 | `create_student` op, student ops pushed before entry ops, result writes the roll number; pull delivers students, heads and head rates, and entries keep their fee fields | `lib/sync/push.ts`, `lib/sync/pull.ts`, `apps/web/src/routes/api/v1/sync/pull/+server.ts` |
| 8 (part) | Staff read the head list and the catalog (`CLT-D-043`); photo upload and signed URL are **not** built | migration `20261214000018`, `GET /api/v1/fees/catalog` |
| 9 | The rate screen carries a fee-head table (amount, VAT mode and value, commission) and publishes only when every active head has a row | `admin/rates/+page.svelte`, `api/v1/admin/rates/draft` |
| 10 | `/students`, `/students/new`, `StudentPicker`, and a `Fee payment` mode on `/entries/new` with a student-head-month duplicate warning | screens; `?student=<id>` opens the form ready |
| 11 | The receipt prints the student, roll (or `#PENDING`), guardian, head and month from the stored entry | `tests/receipts/fee-receipt.test.ts` 6/6 |
| 12 | `messages.students` exists in English and Bangla with the same keys; the receipt labels were already bilingual | test asserts key parity |
| 13 | The demo seed sets the demo schedule on the five heads, `DEMO1` as the center ID, six fiction students and an admission plus tuition entry each, all through the app's routines | `scripts/demo/seed.ts` |
| 15 | `/students` is in `lib/ui/nav.ts` and the mobile menu, gated by `entry.create` | `tests/admin/gate-parity.test.ts` 53/53 |

Still open in this phase:

1. The photo upload and signed-URL routes (plan §8.4). The registration form stores every
   text field; the photo is optional and is not captured yet.
2. The `?student=` fee form and the receipt have not been run on the Redmi.
3. The plan's §7 step 14 checks against a restored production dump — a scratch restore of a
   production dump and a sync from the installed 1.0.2 APK — are not run. They need a fresh
   `ZIA-APPROVED` line, because they read production data.

### 14.7 Phase 1a completion (2026-12-14)

Zia confirmed the admission and tuition rules. They are enforced in the database, not only
in the client warning.

| Rule | Where it is enforced |
|---|---|
| One admission fee per student, for ever. A voided admission still counts. | `fn_entries_fee_guard` and `uq_entries_admission_once` (migration `20261214000019`) |
| One active monthly charge per student, head and month. | `fn_entries_fee_guard` and `uq_entries_fee_period_active` |
| One active half-monthly charge per student, head and half. | the same guard and index |
| A voided monthly charge may be taken again; a superseded one is replaced, not duplicated. | the guard reads `status` |
| Two offline devices cannot both win. | the guard takes the centre's sequence lock (1002) before it checks |

Period representation (`CLT-D-044`): `period_month` holds the first day of the period —
the 1st for a monthly or first-half fee, the 16th for a second-half fee.
`chk_entries_period_month` accepts those two days, and the guard refuses a 16th on a
monthly head.

Student registration: a rejected `create_student` marks the local student `rejected`,
keeps the server reason, and the register offers **Retry sync**. A retry reuses the same
student id, so it cannot create a second student or take a second roll number.

Old clients: `create_or_update_draft_rate_profile` copies the latest published head rates
when `p_fee_head_rates` is absent, so an installed 1.0.2 admin build can still publish.
The completeness gate is unchanged, and a new client that sends head rates still sets them.

Receipt: the Bengali face is awaited (`document.fonts.load`) and the TrueType file is
precached (`ttf` in the workbox glob). A missing font is an error the counter can see, not
a silent fallback to a system font.

Still open after Phase 1a:

1. Photo capture and upload (Phase 1b).
2. A supersede cannot change a fee entry's period; it keeps the original student, head and
   period. A wrong period needs a void and a new entry.
3. A voided admission is terminal: the guard refuses a second admission, and the recovery is
   a platform correction. This is the confirmed rule, not a defect.
4. The `?student=` form, the half selector and the receipt have not been run on the Redmi.
5. The restored-dump drill (step 14) still needs a `ZIA-APPROVED` line.

### 14.8 Student photos — API and client (2026-12-15)

CLT-T-110 (plan §7 step 8, §8.4) adds the server side. `POST /api/v1/students/photo/upload`
takes `studentId` and an image file for staff, admin and owner, validates 5 MB, MIME and
magic bytes (JPEG, PNG, WebP only; PDF refused), checks the student belongs to the caller's
center before any Storage call, stores the file in the private `student-photos` bucket at
`<centerId>/<studentId>.<ext>`, and persists `photoPath` through `admin_manage_student`
so `audit_log` keeps the change. `GET /api/v1/students/photo/signed-url` validates the
path format, accepts only the caller's center prefix (404 otherwise), and returns a
60-second signed URL.

CLT-T-111 adds the client side. `/students/new` offers an optional photo input
(JPEG, PNG, WebP), compresses the selected image on the device to about 150 KB and at
most 800x800 JPEG, keeps a local preview with a Remove button, and saves the compressed
bytes on the local student row without putting them in the `create_student` outbox op.
Save stays local and offline-safe (Hard Rule 6). After sync, `flushPendingStudentPhotos`
uploads queued photos for synced rows; the sync runner calls it after a successful pull.
`/students` shows a 40x40 thumbnail from a 60-second signed URL (cached in memory for
45 seconds), falls back to initials when there is no photo or the device is offline,
marks pending photos, and lets synced non-withdrawn rows add or update a photo with
inline feedback for offline and demo-mode refusals. Photo labels are in English and
Bangla. Photos are never printed on receipts.
