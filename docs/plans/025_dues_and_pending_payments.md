# 025_dues_and_pending_payments.md — Student Fees Phase 2: Monthly Dues, Pending Page & Communication

- **Plan Identifier:** `CLT-PLAN-025`
- **Parent Documents:**
  - [PRD-payment-ledger-app.md](file:///home/zia/Documents/My%20Projects/Cosmo_Ledger_Track/docs/plans/PRD-payment-ledger-app.md) (v1.27)
  - [dp-ledger-track-student-fees-plan.md](file:///home/zia/Documents/My%20Projects/Cosmo_Ledger_Track/docs/plans/dp-ledger-track-student-fees-plan.md) (v0.1, §3.6, §4, §7 Phase 2, §8, §9)
- **Registry:** [000_TOC.md](file:///home/zia/Documents/My%20Projects/Cosmo_Ledger_Track/docs/plans/000_TOC.md)
- **Depends on:** `024` (`20261213000014`–`20261214000019`, live on `main` at `382640e`)
- **Status:** `Not Implemented`
- **Revision:** `1.0` — `2026-12-16`

---

## 1. Purpose

Deliver **Student Fees Phase 2**: monthly tuition dues tracking, a single-page **Green Done / Red Pending** status screen (`/pending`), one-time mid-month half-month admission dues (`HALF_1` / `HALF_2`), one-tap payment hand-off to `/entries/new`, and parent communication (**Call**, **SMS**, **Mail**, **WhatsApp**) using center-editable Bangla/English templates and an append-only attempt log.

Every paid state remains derived from `entries` (no shadow ledger). A fee payment stays an immutable ledger entry that settles its matching due automatically via database trigger.

---

## 2. Owner Answers Recorded (`CLT-D-041` & `CLT-D-051`)

1. **Monthly due lifecycle (Q8, `CLT-D-051`):**
   - **Upcoming notice start:** Day **20** of the previous calendar month (`fee_upcoming_notice_day`, default `20`, editable `1..28` per center by Owner/Admin). Example: January tuition shows as **Upcoming** starting December 20.
   - **Due / Pending date:** Day **01** of the fee month (`YYYY-MM-01`). Platform shows it as **Pending / Due** from the 1st onward.
   - **Last date of payment:** Day **10** of the fee month (`fee_last_payment_day`, default `10`, editable `1..28` per center by Owner/Admin). From day 11 onward while unpaid, display badge shows **Overdue** (still under the Red Pending action group).
2. **Partial payments (Q7, `CLT-D-051`):**
   - No multi-installment partial payments on regular monthly dues. One active fee entry closes one due.
   - **Mid-month admission half-month due:** Strictly a **one-time** option for a student enrolling mid-month, created explicitly for that enrollment month using `HALF_1` (Half Monthly Tuition Fee for 1 Sub) or `HALF_2` (Half Monthly Tuition Fee for 2 Sub), never recurring in future months. Next month's scheduled generation uses the student's regular `students.tuition_fee_head_id` (`TUITION_1` / `TUITION_2`).
   - A discounted or overridden fee amount (with `fee_amount_override_reason`) still closes the due in full when the entry is active.
3. **SMS & Email delivery (Q13 & Q14, `CLT-D-051`):**
   - Open the staff phone's native SMS app (`sms:<phone>?body=...`) and Mail app (`mailto:<email>?subject=...&body=...`) pre-filled with the center's editable Bangla/English template (`$0/mo` vendor cost, offline-capable).
4. **WhatsApp channel (`CLT-D-051`):**
   - Include WhatsApp (`https://wa.me/<digits>?text=...` using `students.guardian_whatsapp`) as a **4th Communication button** alongside **Call** (`tel:<phone>`), **SMS**, and **Mail**. Every attempt is logged (`communication_log`) with actor, timestamp, channel, and language.

---

## 3. Scope & Non-Goals

### In Scope
- `app_settings` extension (`fee_upcoming_notice_day`, `fee_last_payment_day`).
- New tables (`fee_dues`, `message_templates`, `communication_log`), RLS policies, write revocations, center write guards, immutability triggers, and `entries` <-> `fee_dues` synchronization trigger.
- Server RPCs (`rpc_generate_monthly_dues`, `rpc_create_half_month_due`, `rpc_waive_fee_due`, `rpc_upsert_message_template`, `rpc_log_communication`, updated `admin_update_settings`).
- API routes under `/api/v1/dues/*`, `/api/v1/communications/*`, extended `/api/v1/admin/settings`, and `/api/v1/sync/pull` metadata delivery.
- Dexie v4 local cache tables (`feeDues`, `messageTemplates`, `communicationLogs`, `appSettings` new fields), `/pending` screen (month selector, summary counters, filters, Green Done -> receipt, Red Pending / Amber Upcoming -> Payment or Communication drawer), `/entries/new` pre-fill from `?dueId=...`, `/admin/settings` schedule + EN/BN template editor, `/dashboard` pending-dues card, EN/BN i18n keys, and Demo seed extension.

### Out of Scope
- Multi-installment partial payments or due splits.
- Paid Bangladesh SMS gateway APIs or transactional server-side email sending.
- Expenses & Cash-flow Reports (Plan `026`, Phase 3) and Franchisor read-only account (Plan `027`, Phase 4).

---

## 4. Technical Decisions

1. **Table count & Security Parity:** Adding `fee_dues`, `message_templates`, and `communication_log` brings the public schema from **25 to 28 tables**. All three tables get `ENABLE ROW LEVEL SECURITY`, `FORCE ROW LEVEL SECURITY`, `REVOKE INSERT, UPDATE, DELETE ON <table> FROM anon, authenticated`, center-scoped `SELECT` RLS policies, and `fn_center_write_guard()` triggers (`trg_<table>_center_writable`).
2. **Archived-Center Safe Migration Order (CRITICAL):** On Production (`DEMO`, `MHK`), archived centers exist. Default EN/BN `message_templates` MUST be backfilled for existing centers **BEFORE** attaching `trg_message_templates_center_writable`, otherwise `fn_center_write_guard()` raises `403 center_archived` mid-migration. Newly provisioned centers get default templates via an `AFTER INSERT ON centers` trigger (`trg_centers_seed_message_templates`), keeping `rpc_create_center` signature untouched.
3. **Ledger <-> Due Invariant Trigger (`trg_entries_sync_fee_due`):**
   - Fires `AFTER INSERT OR UPDATE OF status ON entries FOR EACH ROW`.
   - Applies only when `NEW.student_id IS NOT NULL AND NEW.fee_head_id IS NOT NULL AND NEW.period_month IS NOT NULL`. Free-text entries and `ADMISSION` entries (`period_month IS NULL`) never touch `fee_dues`.
   - Only `fee_heads.kind IN ('tuition', 'half')` entries match a monthly due. Normalization: for half-month `period_month` values on the 16th (`YYYY-MM-16`, `CLT-D-044`), normalize due period via `date_trunc('month', NEW.period_month)::date`.
   - When `NEW.status = 'active'`:
     - If a `fee_dues` row exists for `(center_id, student_id, date_trunc('month', period_month)::date)` with `status <> 'waived'`, update `status = 'paid'`, `paid_entry_id = NEW.id`, `paid_at = now()`.
     - If no `fee_dues` row exists yet (early payment or ad-hoc entry), insert a `'paid'` `fee_dues` row using the entry's `fee_head_id`, `gross_poisha`, center settings dates (`due_date`, `last_payment_date`, `upcoming_from`), and `is_one_time_half_month = (v_head_kind = 'half')`.
   - When `TG_OP = 'UPDATE' AND OLD.status = 'active' AND NEW.status = 'voided'`:
     - Check if any other active `tuition`/`half` entry exists for the same student & normalized month; if not, reopen `fee_dues` where `paid_entry_id = OLD.id` back to `status = 'pending'`, `paid_entry_id = null`, `paid_at = null`.
   - When `TG_OP = 'UPDATE' AND OLD.status = 'active' AND NEW.status = 'superseded'`:
     - Look up the active replacement entry (`supersedes_id = OLD.id` and `status = 'active'`); if present, transfer `paid_entry_id = replacement.id` cleanly without reopening to `'pending'`. (Note: in `rpc_supersede_entry`, the replacement row is inserted as `'active'` **before** `OLD` is updated to `'superseded'`, so the replacement already exists when `OLD` transitions!)
4. **Lock Hierarchy:** `rpc_generate_monthly_dues` takes advisory lock class **`1006`** (`(1006 << 16) | (v_center_number & 65535)`, `year * 12 + month`) before reading `app_settings`/`students` and writing `fee_dues`. Trigger `trg_entries_sync_fee_due` executes under `1001`/`1002` after `entries` lock. Never acquire `1001`/`1002`/`1003`/`1005` after `1006`.
5. **Due Date Computation (`Asia/Dhaka`):**
   - Given `p_period_month = YYYY-MM-01`, `due_date = p_period_month`.
   - `last_payment_date = make_date(extract(year from p_period_month)::int, extract(month from p_period_month)::int, v_last_day)`.
   - `upcoming_from = make_date(extract(year from (p_period_month - interval '1 month'))::int, extract(month from (p_period_month - interval '1 month'))::int, v_upcoming_day)`.
   - Because `fee_upcoming_notice_day` and `fee_last_payment_day` are constrained `BETWEEN 1 AND 28`, `make_date(...)` is valid for every month including February.
6. **Display Lifecycle State (`apps/web/src/lib/dues/state.ts`):** Pure function `computeDueDisplayState(due, todayDhaka)`:
   - `due.status === 'paid'` -> `'done'` (Green **Done**, opens receipt)
   - `due.status === 'waived'` -> `'waived'` (Neutral **Waived**, shows reason)
   - `due.status === 'pending'`:
     - `todayDhaka < due.upcoming_from` -> `'scheduled'` (not yet in upcoming notice window)
     - `due.upcoming_from <= todayDhaka && todayDhaka < due.due_date` -> `'upcoming'` (Amber **Upcoming**; still allows early Payment & Communication)
     - `due.due_date <= todayDhaka && todayDhaka <= due.last_payment_date` -> `'pending'` (Red **Pending**)
     - `todayDhaka > due.last_payment_date` -> `'overdue'` (Red **Overdue**)
7. **Money Representation:** Integer poisha (`bigint` in SQL, decimal strings over JSON wire / TypeScript types). Zero floats.
8. **Communication Immutability:** `communication_log` is append-only (`BEFORE UPDATE OR DELETE` trigger raises `403 communication_log_immutable`).
9. **Templates Placeholders & Phone Formatting:**
   - Supported tokens: `{student}`, `{roll_no}`, `{guardian}`, `{amount}`, `{month}`, `{due_date}`, `{last_date}`, `{center}`. Unknown tokens are left literal; rendering is pure string substitution (`replaceAll`, no regex/eval).
   - Bangladesh phone normalization for `wa.me`: strip non-digits; `01XXXXXXXXX` (11 digits starting with `01`) -> `8801XXXXXXXXX`; `8801...` kept; invalid numbers return `null` and disable the WhatsApp button cleanly.

---

## 5. Exact Specifications

### 5.1 Tables & Triggers (`supabase/migrations/20261216000020_dues_and_communications.sql`)

1. **`app_settings` alterations:**
   - Add `fee_upcoming_notice_day int not null default 20 check (fee_upcoming_notice_day between 1 and 28)`
   - Add `fee_last_payment_day int not null default 10 check (fee_last_payment_day between 1 and 28)`
2. **Table `fee_dues` (Table 26):**
   - `id uuid primary key default gen_random_uuid()`
   - `center_id uuid not null references centers(id)`
   - `student_id uuid not null`
   - `fee_head_id uuid not null`
   - `period_month date not null check (date_trunc('month', period_month)::date = period_month)`
   - `amount_poisha bigint not null check (amount_poisha >= 0)`
   - `due_date date not null`
   - `last_payment_date date not null`
   - `upcoming_from date not null`
   - `is_one_time_half_month boolean not null default false`
   - `status text not null default 'pending' check (status in ('pending', 'paid', 'waived'))`
   - `paid_entry_id uuid`
   - `paid_at timestamptz`
   - `waived_by uuid references profiles(id)`
   - `waive_reason text`
   - `waived_at timestamptz`
   - `created_by uuid not null references profiles(id)`
   - `created_at timestamptz not null default now()`
   - `updated_at timestamptz not null default now()`
   - Constraints:
     - `unique (center_id, id)`
     - `unique (center_id, student_id, period_month)`
     - `constraint fk_fee_dues_student foreign key (center_id, student_id) references students(center_id, id)`
     - `constraint fk_fee_dues_head foreign key (center_id, fee_head_id) references fee_heads(center_id, id)`
     - `constraint fk_fee_dues_entry foreign key (center_id, paid_entry_id) references entries(center_id, id)`
     - `constraint chk_fee_dues_dates check (upcoming_from < due_date and due_date <= last_payment_date)`
     - `constraint chk_fee_dues_paid_consistency check ((status = 'paid' and paid_entry_id is not null and paid_at is not null) or (status <> 'paid' and paid_entry_id is null))`
     - `constraint chk_fee_dues_waive_consistency check ((status = 'waived' and waived_by is not null and waived_at is not null and waive_reason is not null and length(trim(waive_reason)) >= 5) or (status <> 'waived'))`
   - Indexes: `(center_id, period_month, status)`, `(center_id, student_id, period_month)`, partial `(center_id, paid_entry_id) where paid_entry_id is not null`.
3. **Table `message_templates` (Table 27):**
   - `id uuid primary key default gen_random_uuid()`
   - `center_id uuid not null references centers(id)`
   - `channel text not null check (channel in ('sms', 'email', 'whatsapp'))`
   - `language text not null check (language in ('en', 'bn'))`
   - `subject text`
   - `body text not null check (length(trim(body)) >= 1)`
   - `updated_by uuid references profiles(id)`
   - `created_at timestamptz not null default now()`
   - `updated_at timestamptz not null default now()`
   - Constraints: `unique (center_id, id)`, `unique (center_id, channel, language)`, `check ((channel = 'email' and subject is not null and length(trim(subject)) >= 1) or (channel <> 'email'))`.
   - Seed 6 default templates per center (`sms`/`email`/`whatsapp` x `en`/`bn`) via `fn_seed_message_templates(p_center_id uuid)` for all existing centers **before** attaching `trg_message_templates_center_writable`, plus `AFTER INSERT ON centers` trigger `trg_centers_seed_message_templates`.
4. **Table `communication_log` (Table 28):**
   - `id uuid primary key default gen_random_uuid()`
   - `center_id uuid not null references centers(id)`
   - `student_id uuid not null`
   - `due_id uuid`
   - `channel text not null check (channel in ('call', 'sms', 'email', 'whatsapp'))`
   - `language text check (language in ('en', 'bn'))`
   - `recipient text not null`
   - `sent_by uuid not null references profiles(id)`
   - `sent_at timestamptz not null default now()`
   - `created_at timestamptz not null default now()`
   - Composite FKs: `(center_id, student_id) -> students(center_id, id)`, `(center_id, due_id) -> fee_dues(center_id, id)`.
   - Index: `(center_id, student_id, sent_at desc)`, `(center_id, due_id, sent_at desc)`.
   - Immutability trigger `BEFORE UPDATE OR DELETE`: `raise exception '403 communication_log_immutable';`.
5. **Security on all 3 tables:**
   - `ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY`.
   - `REVOKE INSERT, UPDATE, DELETE ON fee_dues, message_templates, communication_log FROM anon, authenticated;` and `GRANT SELECT ON ... TO authenticated;`.
   - `SELECT` RLS policies allowing same-center `authenticated` users (`staff`, `admin`, `owner`, or `super_admin` via `auth.jwt()`).
   - Attach `trg_<table>_center_writable` (`fn_center_write_guard()`) AFTER backfills.
   - Audit triggers / RPC audit logging via `log_audit_event(...)`.

### 5.2 RPCs (`supabase/migrations/20261216000021_dues_and_communications_rpcs.sql`)

All RPCs are `SECURITY DEFINER SET search_path = public, pg_temp`, granted ONLY to `service_role` (`REVOKE ALL ... FROM PUBLIC, anon, authenticated`), validate caller (`profiles` role + active check + `center_id`, admitting active `super_admin` where appropriate), enforce center status (`active`), take locks in hierarchy order (`1006` before `fee_dues` writes), and write `audit_log` inside the same transaction:

1. `rpc_generate_monthly_dues(p_center_id uuid, p_period_month date, p_actor_id uuid) returns jsonb`
   - Roles: `staff`, `admin`, `owner`, `super_admin`.
   - Validates `date_trunc('month', p_period_month)::date = p_period_month`.
   - Locks class `1006` (`year*12 + month`).
   - Resolves `app_settings` schedule (`fee_upcoming_notice_day`, `fee_last_payment_day`) and latest published `rate_profiles` as of `p_period_month` (falling back to latest published profile if effective date is later only if none <= `p_period_month`, or `0` if none published yet so generation never blocks on draft setup).
   - Iterates active students in `p_center_id` where `tuition_fee_head_id IS NOT NULL` (`TUITION_1` / `TUITION_2` or any active `kind = 'tuition'` head). Skips `inactive` / `withdrawn` students, and skips `(student_id, p_period_month)` already in `fee_dues` (e.g., one-time half-month due already created or already paid).
   - If an active `tuition`/`half` entry already exists for `(center_id, student_id, p_period_month)`, inserts with `status = 'paid'`, `paid_entry_id`, `paid_at`; otherwise `status = 'pending'`.
   - Writes `audit_log` (`fee_dues.generate`) and returns `{ createdCount, skippedCount, periodMonth }`.
2. `rpc_create_half_month_due(p_center_id uuid, p_student_id uuid, p_fee_head_id uuid, p_period_month date, p_actor_id uuid) returns fee_dues`
   - Roles: `staff`, `admin`, `owner`, `super_admin`.
   - Validates student is in `p_center_id` and `status = 'active'` (`422 student_not_active`), validates `p_fee_head_id` is in `p_center_id` with `kind = 'half'` (`HALF_1`/`HALF_2`; raises `422 invalid_half_month_head` otherwise), validates `p_period_month` is 1st of month.
   - Inserts 1 `fee_dues` row with `is_one_time_half_month = true` (rejects with `409 fee_due_already_exists` if a due already exists for that student & month), links existing active entry if present, audits `fee_due.create_half_month`.
3. `rpc_waive_fee_due(p_center_id uuid, p_due_id uuid, p_reason text, p_actor_id uuid) returns fee_dues`
   - Roles: `admin`, `owner`, `super_admin` (`staff` raises `403 unauthorized`).
   - Rejects short/blank reason (`< 5` chars -> `422 waive_reason_required`), rejects missing/other-center due (`404 due_not_found`), rejects `status = 'paid'` (`422 cannot_waive_paid_due`) or already `'waived'` (`422 due_already_waived`).
   - Sets `status = 'waived'`, `waived_by`, `waive_reason`, `waived_at`, writes `audit_log` (`fee_due.waive`).
4. `rpc_upsert_message_template(p_center_id uuid, p_channel text, p_language text, p_subject text, p_body text, p_actor_id uuid) returns message_templates`
   - Roles: `admin`, `owner`, `super_admin` (`staff` raises `403 unauthorized`).
   - Validates channel `('sms', 'email', 'whatsapp')`, language `('en', 'bn')`, non-empty body, and non-empty subject when `channel = 'email'`. Upserts on `(center_id, channel, language)` and audits `message_template.upsert`.
5. `rpc_log_communication(p_center_id uuid, p_student_id uuid, p_due_id uuid, p_channel text, p_language text, p_actor_id uuid) returns communication_log`
   - Roles: `staff`, `admin`, `owner`, `super_admin`.
   - Validates student in `p_center_id` (`404 student_not_found`); if `p_due_id` non-null, validates due belongs to `(p_center_id, p_student_id)` (`422 due_student_mismatch`).
   - Derives `recipient` server-side from the student's guardian phone/whatsapp/email based on `p_channel` (refusing with `422 missing_recipient_contact` if empty). Inserts into `communication_log` and audits `communication.log`.
6. Updated `admin_update_settings(p_center_id uuid, p_settings jsonb, p_actor_id uuid)`:
   - Backward compatible with `('net_label', 'reconcile_tolerance_poisha')` and now also accepts `fee_upcoming_notice_day` (`1..28`) and `fee_last_payment_day` (`1..28`); unknown keys raise `400 unknown_settings_key`; out-of-range days raise `422 invalid_due_schedule_day`; writes `audit_log`.

### 5.3 API Routes (Step 2 — `CLT-T-120`)
- `GET /api/v1/dues?month=YYYY-MM` — returns month dues joined with student + fee head + latest communication attempt; `POST /api/v1/dues/generate` — calls `rpc_generate_monthly_dues` (`isDemoMode()` blocked -> `403 demo_mode` or permitted on demo? **Wait:** follow existing pattern: non-sensitive read allowed, mutations check center membership & role; check `demo.ts` policy so demo remains browseable).
- `POST /api/v1/dues/half-month` — calls `rpc_create_half_month_due`.
- `POST /api/v1/dues/[id]/waive` — calls `rpc_waive_fee_due`.
- `GET/PUT /api/v1/communications/templates` — list and upsert center EN/BN templates (`admin`/`owner`/`super_admin` on `PUT`).
- `POST /api/v1/communications/log` — calls `rpc_log_communication`.
- Extend `GET/PATCH /api/v1/admin/settings` for `fee_upcoming_notice_day` and `fee_last_payment_day`.
- Extend `GET /api/v1/sync/pull` to include `feeDues`, `messageTemplates`, `communicationLogs` for offline cache hydration.

### 5.4 Client Offline Cache & UI (Step 3 — `CLT-T-121`)
- Pure helpers in `apps/web/src/lib/dues/`:
  - `state.ts` (`computeDueDisplayState`, summary counters, `Asia/Dhaka` date helpers)
  - `templates.ts` (`renderMessageTemplate`, `buildCommunicationUri` for `tel:`, `sms:`, `mailto:`, `https://wa.me/...`)
- Dexie v4 upgrade in `apps/web/src/lib/db/index.ts` adding `feeDues`, `messageTemplates`, `communicationLogs` and extending `sync/pull.ts` + `lib/db/dues.ts`.
- Routes & Navigation:
  - `/pending` (`apps/web/src/routes/(app)/pending/+page.svelte`): added to `CENTER_NAV` (`entry.create` capability -> Staff, Admin, Owner). Month picker (defaulting to the active notice month when in the 20th+ Upcoming window or current month), **Generate Month Dues** button, **One-Time Half-Month Due** modal, summary pills (**Upcoming**, **Pending / Overdue**, **Done**, **Waived**), search by student/roll/phone, status filter, and row buttons:
    - **Green Done** -> opens `/receipts/[paid_entry_id]` (supports A5 PDF/Share).
    - **Red Pending / Red Overdue / Amber Upcoming** -> opens action sheet with:
      1. **Payment** -> `/entries/new?studentId=...&feeHeadId=...&periodMonth=...&dueId=...`
      2. **Communication** (tabs/selector EN/BN + 4 buttons: **Call**, **SMS**, **Mail**, **WhatsApp** -> logs attempt via `/api/v1/communications/log` or queues offline note, then opens `tel:`/`sms:`/`mailto:`/`https://wa.me/...`, showing last-contacted timestamp & channel badge)
      3. **Waive** (Admin/Owner only) -> reason modal -> `POST /api/v1/dues/[id]/waive`.
  - `/entries/new`: honor URL query params (`studentId`, `feeHeadId`, `periodMonth`) to pre-fill Fee Payment mode cleanly from `/pending`.
  - `/admin/settings`: add **Fee Due Schedule** (`Upcoming notice day`, default `20`; `Last payment day`, default `10`) and **Parent Message Templates** (SMS/Mail/WhatsApp x EN/BN with placeholder chips).
  - `/dashboard`: add compact **Upcoming & Pending Dues** summary card linking to `/pending`.
  - `scripts/demo/seed.ts`: extend demo seed with sample `fee_dues` (`paid`, `pending`, `upcoming`) and `communication_log` rows for the demo tour.

---

## 6. Phased Implementation Steps

| Step | Task ID | Owner | Deliverables |
|---|---|---|---|
| 1 | `CLT-T-119` | `A-IMP-1` | Migrations `20` & `21`, `tests/db/dues_and_communications.test.ts`, `schema.test.ts` (`28` tables), `migration_redefinitions.test.ts` |
| 2 | `CLT-T-120` | `A-IMP-1` | Pure `lib/dues/*` helpers, `/api/v1/dues/*`, `/api/v1/communications/*`, `/api/v1/admin/settings`, `/api/v1/sync/pull`, `gate-parity.test.ts`, API unit tests |
| 3 | `CLT-T-121` | `A-IMP-1` | Dexie v4 + sync hydration, `/pending` page, `/entries/new` pre-fill, `/admin/settings` schedule + templates, `/dashboard` dues card, EN/BN i18n, `scripts/demo/seed.ts`, client tests |
| 4 | `CLT-T-122` | `A-AUD-1` + `A-OPS-1` | Independent Zero-Trust read-only audit + pre-merge prod-dump compatibility drill + live Staging Preview E2E smokes before Production release (`ZIA-APPROVED:`) |

---

## 7. Acceptance Criteria

1. All **28** public tables have `RLS` enabled, `FORCE RLS`, `0` `anon`/`authenticated` write grants, and `fn_center_write_guard()` triggers; archived-center template backfill succeeds during migration.
2. Paying a tuition or half-month fee entry updates `fee_dues` to `'paid'` (`paid_entry_id` set); voiding reopens `'pending'`; superseding transfers `paid_entry_id` without reopening; free-text and admission entries never alter `fee_dues`.
3. Upcoming status activates on `fee_upcoming_notice_day` (default `20` of previous month), Pending on the `1st`, Overdue after `fee_last_payment_day` (default `10`).
4. Half-month dues (`HALF_1` / `HALF_2`) are strictly one-time for the enrollment month and never recur on monthly batch generation.
5. Call (`tel:`), SMS (`sms:`), Mail (`mailto:`), and WhatsApp (`https://wa.me/...`) render live EN/BN templates cleanly and log append-only rows in `communication_log` with strict tenant isolation.
6. Zero floats in money paths; zero PII in logs; offline-cached data renders on `/pending` when disconnected.

---

## 8. Implementation Status Note (Steps 1–3)

- **Step 1 (`CLT-T-119`, `CLT-T-119r2`):** Migrations `20261216000020_dues_and_communications.sql` and `20261216000021_dues_and_communications_rpcs.sql` add the three tables (`28` public tables total), settings day columns, template seeding, the `entries` ↔ `fee_dues` trigger, RLS/revocations/center write guards and all five RPCs. Committed on `task/CLT-T-119-phase2-dues-schema-rpcs`.
- **Step 2 (`CLT-T-120`):** Pure helpers in `apps/web/src/lib/dues/{state,templates}.ts`, API routes under `/api/v1/dues/*`, `/api/v1/communications/*`, extended `/api/v1/admin/settings` and `/api/v1/sync/pull`, plus 34 API tests (`apps/web/tests/api/dues-and-communications.test.ts`). Committed as `dc2df0d`.
- **Step 3 (`CLT-T-121`):** Dexie v4 cache (`feeDues`, `messageTemplates`, `communicationLogs`, settings days) with sync-pull hydration and offline merge in `apps/web/src/lib/db/dues.ts`; `/pending` screen; `/entries/new` query pre-fill; `/admin/settings` fee schedule and EN/BN template editor; dashboard `DuesSummaryCard`; Sidebar/FloatingMenu/Palette navigation; EN/BN labels; demo seed extension; gate-parity declarations; client tests. Committed on the same PR branch.
