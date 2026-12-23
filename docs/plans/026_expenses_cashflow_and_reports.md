# Plan 026 — Expenses, BRAC Kumon Commission Payable, Cash Flow & Reports (Student Fees Phase 3)

- **Plan Identifier:** `CLT-PLAN-026`
- **Revision:** 1.0 — 2026-12-17
- **Status:** `Implemented — merged to main at 27ab7d6 and live on Production & Demo via CLT-REL-007 (2026-12-18); audit CLT-T-131r2 PASS; register: docs/plans/000_TOC.md Rev 3.48`
- **Dependencies:** `024` (`Implemented` / `382640e`), `025` (`Implemented` / `2e8091d`), Owner Decisions `CLT-D-053` (`Q9=A`, `Q10=A`, `Q11=A`)
- **Authoritative Sources:** `docs/plans/dp-ledger-track-student-fees-plan.md` (§3.7–§3.8, §4, §7 Phase 3, §9 Q9–Q11), `AGENTS.md`, `docs/orchestration/DECISIONS.md` (`CLT-D-053`)

---

## 1. Purpose & Owner Decisions (`CLT-D-053`)

Deliver **Student Fees Phase 3**:
1. **Center Expenses (`expense_heads` + `expense_entries`):** Admin-editable expense categories (starter seed: `Rent`, `Electricity Bill`, `WASA Bill`, `Misc`), immutable append-only expense entries (required remark, integer poisha amount, optional VAT memo, payment method, center-borne method charge from published `rate_profiles`), void/supersede lifecycle, and offline outbox sync.
2. **BRAC Kumon Commission as a Monthly Payable (`Q11 = A`):** Extend `payables.kind` to `('vat', 'method_charge', 'commission')`, seed `commission_payable` (`BRAC Kumon Commission`, `due_day = 15`) per center, and auto-include active `entries.commission_poisha` in `generate_monthly_settlements`, `fn_entries_recalc_settlements`, statement creation/reconciliation, and month close (`Settlements` + `Reconciliation` + `Cash Flow Outflows` + Phase 4 Franchisor commission view).
3. **Configurable "This Year" Period (`Q9 = A`):** Calendar year (`Jan–Dec`) by default, plus per-center `app_settings.fiscal_year_mode` (`'calendar' | 'bd_fiscal'`, where `'bd_fiscal'` uses `Jul–Jun`).
4. **Expanded Reports & Bank Reconciliation Summary (`Q10 = A`):** Unified reporting hub (`/reports`) with period presets (`This Month`, `Last Month`, `Last 3 Months`, `Last 6 Months`, `This Year`) and 5 views:
   - **Revenue by Type** (per `fee_head` + Free-text/Other: count, gross, VAT, commission, business charges, net, override count).
   - **Expense by Type** (per `expense_head`: count, amount, VAT memo, method charges, total outflow) plus Statutory/Franchise Deductions (VAT, BRAC Kumon Commission, Method Charges).
   - **Cash Flow (Monthly Series)** (Inflows by payment method; Outflows: operating expenses + expense method charges + actual settlements paid for VAT, MFS/Card charges, and BRAC Kumon Commission; Net Cash Flow — no opening cash balance tracked in v1).
   - **Bank & Statement Reconciliation (`Q10 = A`)** (existing Mode A/Mode B statement reconciliation status plus per-method `Collected vs Method Charges vs Net Bank/MFS Expected vs Settled/Reconciled`).
   - **Pending Payments** summary & direct link to `/pending`.

---

## 2. Schema & Security (`20261217000022_expenses_commission_and_fiscal.sql`)

Brings public schema from **28 to 30 base tables** and center-write-guarded tenant tables from **18 to 20**.

### 2.1 Additive Column Extensions
1. **`app_settings.fiscal_year_mode`:**
   - `text not null default 'calendar' check (fiscal_year_mode in ('calendar', 'bd_fiscal'))`
2. **`center_counters.next_expense_number`:**
   - `bigint not null default 1 check (next_expense_number > 0)`

### 2.2 Payables Kind Extension (`commission`)
1. Drop & replace `payables_kind_check` on `payables`:
   - `kind in ('vat', 'method_charge', 'commission')`
2. Replace `chk_payable_method_consistency`:
   - `((kind in ('vat', 'commission') and method_id is null) or (kind = 'method_charge' and method_id is not null))`
3. Add unique partial index:
   - `create unique index uq_active_commission_payable on payables (center_id, kind) where kind = 'commission' and active = true;`
4. Seed canonical `commission_payable` (`name = 'BRAC Kumon Commission'`, `code = 'commission_payable'`, `kind = 'commission'`, `method_id = null`, `due_day = 15`, `remind_days_before = 3`, `active = true`) for every existing center (idempotent `on conflict do nothing` **before** any center-write guard trigger runs on archived centers!) plus `AFTER INSERT ON centers` trigger `trg_centers_seed_commission_payable` (`fn_seed_commission_payable(uuid)` / `fn_centers_seed_commission_payable()`, `security definer set search_path = public, pg_temp`, `service_role` execute only) so newly provisioned centers get it without changing `rpc_create_center` signature.
   - Note: Each center now has **5 canonical payables** (`vat_payable`, `bkash_charge_payable`, `visa_charge_payable`, `mastercard_charge_payable`, `commission_payable`). Update `tests/db/bootstrap.test.ts` accordingly.

### 2.3 Table 29: `expense_heads`
Columns:
- `id uuid primary key default gen_random_uuid()`
- `center_id uuid not null references centers(id)`
- `code text not null check (length(btrim(code)) between 1 and 32)`
- `name text not null check (length(btrim(name)) between 1 and 120)`
- `sort_order int not null default 100`
- `active boolean not null default true`
- `created_at timestamptz not null default now()`
- `updated_at timestamptz not null default now()`
- `unique (center_id, id)`
- `unique (center_id, code)`
- `create unique index uq_expense_heads_center_lower_name on expense_heads (center_id, lower(btrim(name)));`

Seeding (archived-center safe — backfill BEFORE attaching `trg_expense_heads_center_writable`):
- `fn_seed_expense_heads(p_center_id uuid)` inserts 4 starter heads (`on conflict (center_id, code) do nothing`):
  1. `rent` — `Rent` (`sort_order = 10`)
  2. `electricity` — `Electricity Bill` (`sort_order = 20`)
  3. `wasa` — `WASA Bill` (`sort_order = 30`)
  4. `misc` — `Misc` (`sort_order = 90`)
- Attach `AFTER INSERT ON centers` trigger `trg_centers_seed_expense_heads`.

### 2.4 Table 30: `expense_entries`
Append-only ledger of center operating expenses:
- `id uuid primary key` (client-generated UUID for offline idempotency)
- `center_id uuid not null references centers(id)`
- `expense_number bigint not null check (expense_number > 0)`
- `expense_head_id uuid not null`
- `entry_date date not null`
- `amount_poisha bigint not null check (amount_poisha > 0)`
- `vat_poisha bigint not null default 0 check (vat_poisha >= 0 and vat_poisha <= amount_poisha)`
- `method_id uuid not null`
- `rate_profile_id uuid not null`
- `charge_bp int not null default 0 check (charge_bp between 0 and 10000)`
- `charge_poisha bigint not null check (charge_poisha >= 0)`
- `total_outflow_poisha bigint not null check (total_outflow_poisha = amount_poisha + charge_poisha)`
- `remark text not null check (length(btrim(remark)) > 0)`
- `txn_ref text`
- `status entry_status not null default 'active'`
- `void_requested_by uuid references profiles(id)`
- `void_requested_at timestamptz`
- `void_request_reason text`
- `voided_by uuid references profiles(id)`
- `voided_at timestamptz`
- `void_reason text`
- `supersedes_id uuid`
- `superseded_at timestamptz`
- `created_by uuid not null`
- `created_at timestamptz not null default now()`
- `updated_at timestamptz not null default now()`
- Unique constraints & FKs:
  - `unique (center_id, id)`
  - `unique (center_id, expense_number)`
  - `uq_active_superseding_expense` unique partial index on `(center_id, supersedes_id) where status = 'active'`
  - `fk_expense_entries_head` foreign key `(center_id, expense_head_id) references expense_heads(center_id, id)`
  - `fk_expense_entries_method` foreign key `(center_id, method_id) references payment_methods(center_id, id)`
  - `fk_expense_entries_rate_profile` foreign key `(center_id, rate_profile_id) references rate_profiles(center_id, id)`
  - `fk_expense_entries_creator` foreign key `(center_id, created_by) references profiles(center_id, id)`
  - `fk_expense_entries_supersedes` foreign key `(center_id, supersedes_id) references expense_entries(center_id, id)`
- Arithmetic & void check constraints:
  - `chk_expense_charge_math`: `charge_poisha = ((amount_poisha * charge_bp::bigint) + 5000) / 10000`
  - `chk_expense_void_request_reason`, `chk_expense_void_fields`, `chk_expense_superseded_fields` (mirroring `entries`)
- Immutability trigger `trg_expense_entries_immutability` (`BEFORE UPDATE OR DELETE`):
  - `DELETE` raises `'403 expense_entries_are_immutable'`.
  - `UPDATE` rejects changing any financial/head/method/date/remark/creator/number/id/center column; only allows `active -> voided|superseded` or void-request columns on `active` rows.
- Indexes: `(center_id, entry_date)`, `(center_id, expense_head_id)`, `(center_id, method_id)`, `(center_id, created_by, entry_date)`.

### 2.5 Security Parity (RLS, Grants, Center-Write Guards)
- Enable and **FORCE RLS** on both `expense_heads` and `expense_entries` (`30/30` tables).
- `REVOKE ALL ON expense_heads, expense_entries FROM PUBLIC, anon, authenticated; GRANT SELECT ON expense_heads, expense_entries TO authenticated; GRANT ALL ON expense_heads, expense_entries TO service_role;`
- Center-scoped `SELECT` RLS policies (`center_id = current_center_id() or is_super_admin()`), matching Plan 025 tables.
- Attach `fn_center_write_guard()` triggers `trg_expense_heads_center_writable` and `trg_expense_entries_center_writable` (after starter head backfill), bringing guarded tenant tables from **18 to 20**.

---

## 3. PL/pgSQL RPCs & Lock Hierarchy (`20261217000023_expenses_and_commission_rpcs.sql`)

All functions `SECURITY DEFINER`, `SET search_path = public, pg_temp`, `REVOKE ALL` from `PUBLIC`/`anon`/`authenticated`, `GRANT EXECUTE` to `service_role` only, writing `audit_log` atomically.

Lock hierarchy extension:
- Class `1007` = Expense sequence lock (`pg_advisory_xact_lock((1007 << 16) | (center_number & 65535), 1)`).
- Always acquire `1001` (month lock, ascending if two months) **before** `1007` (expense sequence) **before** `expense_entries` row lock (`1001 -> 1007 -> expense_entries` — strictly disjoint from `1002` / `entries`, zero cycle).

### 3.1 Re-issued Functions (preserving every existing role/security invariant)
1. **`admin_update_settings(...)`:** Add trailing optional parameter `p_fiscal_year_mode text default null`, validate `in ('calendar', 'bd_fiscal')` when non-null, persist on `app_settings`, include in audit `before`/`after`. Preserve `super_admin` (`center_id is null`) + `owner`/`admin` role check and `fn_ensure_center_writable(p_center_id)`.
2. **`admin_upsert_payable(...)`:** Allow `p_kind = 'commission'` (requiring `p_method_id is null`).
3. **`generate_monthly_settlements(...)`:** Add Stream 3 (`BRAC Kumon Commission`): sums `coalesce(sum(commission_poisha), 0)` from active `entries` for `(p_center_id, v_month)` and upserts `settlements` for the center's `kind = 'commission'` payable.
4. **`fn_entries_recalc_settlements()`:** Include `p.kind = 'commission'` (`e.commission_poisha`) in both settlement recalculation and `statement_payables` dirty/reopen cascade.
5. **`create_statement(...)`, `supersede_statement(...)`, `reconcile_statement(...)`, `review_entry_reconciliation_exception(...)`:** Include `when p.kind = 'commission' then e.commission_poisha` in live expected calculations and entry-level exception coverage checks so Commission Payables reconcile identically through Mode A totals or future statement lines.

### 3.2 New Functions
1. **`admin_manage_expense_head(p_actor_id uuid, p_center_id uuid, p_action text, p_head_id uuid default null, p_code text default null, p_name text default null, p_sort_order int default null, p_active boolean default null) returns jsonb`**
   - Roles: `owner`, `admin`, or `super_admin` (`center_id is null`). `staff` -> `403`.
   - Actions: `'create' | 'update' | 'toggle'`.
   - Enforces non-empty name, unique code/lower(name) (`409 expense_head_exists`), writes `expense_head.create` / `expense_head.update` / `expense_head.toggle` audit row.
2. **`rpc_create_expense(p_center_id uuid, p_actor_id uuid, p_id uuid, p_expense_head_id uuid, p_entry_date date, p_amount_poisha bigint, p_vat_poisha bigint, p_method_id uuid, p_remark text, p_txn_ref text default null) returns jsonb`**
   - Roles: `owner`, `admin`, `staff` (`center_id = p_center_id`), or `super_admin` (`center_id is null`).
   - Idempotent if `(center_id, id)` already exists (returns existing row with `duplicate: true`).
   - Acquires `1001` month lock -> checks month is NOT closed (`409 month_closed`) -> resolves active `expense_head`, active `payment_method` (validating `txn_ref` if `requires_txn_ref`), and latest published `rate_profile` effective on or before `p_entry_date` (`422 no_rate_profile_for_date`) -> computes `charge_bp` & `charge_poisha = ((amount_poisha * charge_bp) + 5000) / 10000` -> acquires `1007` sequence lock & increments `center_counters.next_expense_number` -> inserts `expense_entries` + writes `expense.create` audit row.
3. **`rpc_request_void_expense(...)`, `rpc_void_expense(...)`, `rpc_supersede_expense(...)`**
   - Mirror `entries` authorization: `staff` may only request void on own active expense (`rpc_request_void_expense`); `owner`/`admin`/`super_admin` may void (`rpc_void_expense`) or supersede (`rpc_supersede_expense`) any active expense in an open month.
   - Closed-month writes raise `409 month_closed`; lock hierarchy `1001` (ascending month(s)) -> `1007` (supersede) -> `expense_entries FOR UPDATE`.

---

## 4. API Routes & Offline Sync (Step 2 — `CLT-T-129`)

1. **`/api/v1/expenses` (`GET`, `POST`):** List/create expenses. Every `super_admin` handler calls `requireAssurance(caller, 'aal2')` immediately after role validation; JSON serializes all poisha as decimal strings (no raw numeric `bigint`).
2. **`/api/v1/expenses/[id]/request-void`, `void`, `supersede` (`POST`):** Role-gated wrappers (`staff` own request-void only; `owner`/`admin`/`super_admin`+`aal2` void/supersede).
3. **`/api/v1/admin/expense-heads` (`GET`, `POST`, `PATCH`):** Owner/Admin/SuperAdmin(`aal2`) management + authenticated center read.
4. **Extended `/api/v1/admin/payables`, `/api/v1/admin/settings`, `/api/v1/sync/pull`:** Support `'commission'` payable kind, `'fiscal_year_mode'`, `expenseHeads`, `expenseEntries`.
5. **Client offline expense queue (`Dexie v5`):** `expenseHeads` & `expenseEntries` tables (no money/boolean indexes!), `sync_status: 'pending' | 'synced'`, flushed before pull in `SyncRunner`, cleared in `clearSuperCenterCache()`.

---

## 5. UI Screens & Reports Hub (Step 3 — `CLT-T-130`)

1. **`/expenses` + navigation:** Expense entry form (head picker, amount, optional VAT, method, required remark, txn ref when needed), searchable expense ledger, request-void / void / supersede controls.
2. **`/admin/expense-heads` & `/admin/payables` & `/admin/settings`:** Expense head manager, Commission Payable support (`kind = 'commission'`), Fiscal Year mode toggle (`calendar` vs `bd_fiscal`).
3. **Upgraded `/reports`:** Period selector (`This Month`, `Last Month`, `3 Months`, `6 Months`, `This Year` honoring `fiscal_year_mode`) + 5 views (Revenue by Type, Expense by Type, Cash Flow monthly series, Bank & Statement Reconciliation summary, Pending Payments summary + link to `/pending`), CSV/XLSX/Print exports, EN/BN i18n labels, Demo seed & reset updates (`expense_heads` + synthetic demo expenses + commission settlement).

---

## 6. Execution Breakdown

1. **Step 1 (`CLT-T-128`, Database & Tests):** Plan 026 + TOC + Migrations `22` & `23` + repo table/guard/bootstrap/demo-reset contract updates + DB test suite (`tests/db/expenses_and_commission.test.ts`).
2. **Step 2 (`CLT-T-129`, API & Offline Sync):** Expenses/Heads APIs, extended Admin/Sync APIs, Dexie v5 expense cache + pre-pull flush + `clearSuperCenterCache()`, API & client tests.
3. **Step 3 (`CLT-T-130`, UI, Reports & Demo Seed):** `/expenses`, `/admin/expense-heads`, `/admin/payables`, `/admin/settings`, 5-tab `/reports` + pure TypeScript cashflow/report aggregators + exports + EN/BN i18n + demo seed + gate-parity tests.
4. **Zero-Trust Audits & Rollout (`CLT-T-131` -> Scratch Prod-Dump Drill -> Staging Live Smoke -> `ZIA-APPROVED:`).**

---

## 7. Implementation Summary

- **Step 1 (`CLT-T-128`, Database & Tests, commit `77cad55`):** Added Plan 026; migrations `20261217000022_expenses_commission_and_fiscal.sql` and `20261217000023_expenses_and_commission_rpcs.sql` (30 base tables, 20 center-write-guarded tables, `expense_heads`, `expense_entries`, `commission` payable seed, `fiscal_year_mode`, re-issued settlement/statement/settings RPCs and new expense RPCs); updated repo table/guard/bootstrap/demo-reset contracts; added DB tests.
- **Step 2 (`CLT-T-129`, API & Offline Sync, commit `c5cb61d`):** Shared expense/payable types and pure expense/period helpers; API routes `/api/v1/expenses`, `/api/v1/expenses/[id]/{request-void,void,supersede}`, `/api/v1/admin/expense-heads`; extended `/api/v1/admin/payables`, `/api/v1/admin/settings`, `/api/v1/sync/pull` and `impact-preview` for `commission`, `fiscal_year_mode`, expense heads and expenses; Dexie v5 expense tables, offline save/flush, pre-pull flush and cache clearing; API and client tests.
- **Step 3 (`CLT-T-130`, UI, Reports & Demo Seed, this commit):** Pure `lib/reports/phase3.ts` aggregators (Revenue by Type, Expense by Type, Cash Flow monthly series, Bank & Statement Reconciliation) with `BigInt` money and Phase 3 CSV/XLSX exports; `/expenses` offline-first form + ledger with request-void/void/supersede; `/admin/expense-heads`; `/admin/payables` commission stream; `/admin/settings` fiscal year mode; `/settlements` commission badges/descriptions; upgraded 5-tab `/reports` hub with period presets and fiscal-year-aware `This Year`; nav, EN/BN i18n, gate-parity declarations and Demo seed/reset-safe synthetic expenses with commission settlement.
