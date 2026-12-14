# DECISIONS.md — Cosmo Ledger Track

Implementation choices and architectural decisions made where the PRD was silent or provided design options (PRD Rule #5 and AGENTS.md §3).

---

## Decisions Log

### CLT-D-001: Device Presence Registration on Push (Option a)
- **Date**: 2026-10-29
- **Scope**: Sync Protocol / `rpc_push_sync_op` / `devices` table
- **Context**: In PRD v1.18 (M-2), a mandatory device session check required a `(device_id, user_id)` presence row. If device presence was only created during pull (`upsert_device_sync_state`), a client that logged in, went offline before its initial pull, recorded transactions offline, and reconnected would face a deadlock because the Client Sync Execution Order mandates **push before pull**.
- **Decision**: Adopt Option (a): `rpc_push_sync_op` automatically registers/upserts device presence (`PERFORM upsert_device_sync_state(p_device_id, p_caller_id, NULL);` updating `last_seen_at = now()`) for authenticated callers on push before processing operations.
- **Consequences**: Eliminates chicken-and-egg deadlocks on first sync cycles, guarantees offline-first reliability, supports multi-user shared counter hardware, and preserves strict push-before-pull ordering.

### CLT-D-002: Baseline Rate Profile Operational Defaults Seeded at M0
- **Date**: 2026-10-29
- **Scope**: Rate Profiles / Database Bootstrap Seed
- **Context**: Rate profile operational defaults (42% commission, 115 bp bKash fee, 150 bp card fee, 15% manual VAT) from fixtures are seeded in `scripts/bootstrap.ts` for Profile v1 (`effective_from = '2026-01-01'`).
- **Decision**: Formally accepted as operational defaults for development and staging environments pending business owner confirmation per PRD §4 Production Release Precondition and AGENTS.md Rule 20.
- **Consequences**: Allows M0 migrations, bootstrap scripts, and end-to-end integration tests to execute cleanly without hardcoded business rules in application code.

### CLT-D-003: `generate_monthly_settlements` Procedure Boundary
- **Date**: 2026-10-29
- **Scope**: Settlements / API Surface / Database RPC
- **Context**: Settlement expected liabilities are continuously recalculated in real time by database trigger `trg_entries_recalc_settlements`. A phantom API route `/settlements/generate` created confusion with the single trust boundary model.
- **Decision**: `generate_monthly_settlements` is designated strictly as an internal-only database procedure, invoked exclusively by `close_month()` and by the initial migration bootstrap script under `service_role`. No public API endpoint is exposed.
- **Consequences**: Preserves exact 27-route API surface in PRD §13, prevents redundant RPC calls, and protects database trigger integrity.

### CLT-D-004: Preflight Recomputation Failure Idempotency
- **Date**: 2026-10-29
- **Scope**: Sync Protocol / SvelteKit `/sync/push` Preflight / `sync_ops`
- **Context**: In PRD v1.18 (M-1), SvelteKit authoritative recomputation filters out `calc_mismatch` operations and logs them to `sync_ops` before calling `rpc_push_sync_op`. If network failure drops the HTTP response, client retry of the same `op_id` would trigger a PK `23505 unique_violation`.
- **Decision**: Preflight writes to `sync_ops` use `INSERT INTO sync_ops (...) VALUES (...) ON CONFLICT (op_id) DO NOTHING;` and return the cached rejection status.
- **Consequences**: Restores complete idempotency for transport-dropped sync requests without risking database transaction aborts.

### CLT-D-005: Statement File Signed-URL Retrieval Contract
- **Date**: 2026-10-29
- **Scope**: Reconciliation / Statement Storage / API Surface
- **Context**: Operators uploading reconciliation statements need to view previously uploaded statements from the private storage bucket (`statements/<month>/<sha256>`).
- **Decision**: Added `GET /api/v1/reconcile/statements/signed-url?path=<path>` restricted to Admin and Owner roles with 15-minute (900 seconds) signed URL TTL, mirroring the settlement receipts viewing contract (`/settlements/receipts/signed-url`).
- **Consequences**: Restores complete symmetry between settlement receipts and statement files, maintaining private bucket security without direct public access.

### CLT-D-006: Monorepo Compiler Module Resolution
- **Date**: 2026-11-04
- **Scope**: Toolchain / `tsconfig.base.json` (Plan 001)
- **Context**: Vite, SvelteKit 2, tsx, and Vitest operate with modern ESM bundler semantics. Using `moduleResolution: "NodeNext"` enforces relative `.js` import extensions in TypeScript files (TS2835).
- **Decision**: Configured `module: "ESNext"` and `moduleResolution: "bundler"` in `tsconfig.base.json`. Enables seamless cross-workspace type resolution without relative `.js` import extension traps.
- **Consequences**: Root `pnpm typecheck` compiles `packages/calc` and `packages/shared` with composite project references; `apps/web` is checked by `svelte-check` instead, per Plan 001 rev 2.1.
## CLT-D-007 — Snapshot VAT-mode shape + nullable device rate version + digests/schema (Plan 004 vs 002/003 conflicts)
Date: 2026-11-04. Status: implementer decision (Rule 13), pending owner confirmation at gates.

While implementing Plan 004, three spec-block conflicts surfaced between plans 002/003/004 and were resolved as follows:

1. **chk_vat_input_mode_exclusivity shape.** Plan 003's constraint required a nested `snapshot->'vat'->>'mode'`, but the Plan 002 engine emits the flat `snapshot.vatMode` key, and the Plan 004 snapshot verifier accepts both. Chosen: canonical shape is the engine's flat `vatMode`; the nested form is still accepted. Migration 000001 was amended (same constraint name and semantics).
2. **devices.last_rate_version NOT NULL vs upsert.** Plan 004 `upsert_device_sync_state` inserts explicit NULL for `last_rate_version`, which is `int NOT NULL DEFAULT 0` in Plan 003. Chosen: the upsert coalesces an explicit NULL to the column default `0` (presence without rate-version grounding); no schema change.
3. **digest() resolution.** Supabase installs pgcrypto into the `extensions` schema; the RPCs pin `search_path = public, pg_temp`, so the unqualified `digest()` raises 42883 inside `rpc_push_sync_op` (masked into `calc_mismatch`-style rejections via v_err_reason). Chosen: schema-qualify as `extensions.digest(...)` (Supabase standard schema name, no privilege weakening).
4. **cron.unschedule on fresh DB.** `cron.unschedule('sync-op-retention')` errors when no schedule exists. Chosen: unschedule only when `cron.job` has the row; then schedule. Migration 000005 amended.


## CLT-D-008: Overpayment-invalidation audit actor comes from `clt.audit_actor` GUC, not `auth.uid()` (2026-11-04, Plan 005)

**Found:** PRD §15.1 / Plan 005's `fn_settlements_recalc_status_and_overpayment` probe used `auth.uid()` as the audit actor, coalescing to the zero UUID. Under every local and service-side execution path that reaches this trigger — `SECURITY DEFINER` RPCs (`SET LOCAL search_path`, no JWT), direct dev/test SQL running as `postgres`, and the shared-DB regression suites — `auth.uid()` is NULL, and the zero-UUID fallback violates `audit_log.actor → profiles` FK (23503), aborting legitimate settlement payment flows.

**Chosen:**
1. Every actor-carrying Plan 005 RPC (`record_settlement_payment`, `approve_settlement_overpayment`, `create_statement`, `supersede_statement`, match/unmatch/accept line, `review_entry_reconciliation_exception`, `reconcile_statement`, `close_month`, `reopen_month`) sets the transaction-local setting `clt.audit_actor` at body start; the trigger resolves the actor from that GUC first.
2. Fallback: the settlement's most recent non-reversal payment's `recorded_by` (the actor who caused the balance change); zero-UUID removed from this trigger.
3. Migration 000005's `rpc_push_sync_op` and `rpc_supersede_entry` (which mutate entries and can trigger the same recalc) also set the GUC. The orchestrator/owner-facing audit trail remains: cause events (`payment`, `void`, `supersede`) already carry the real actor; the invalidation row now carries the same actor instead of a forged zero UUID when the direct trigger path fires.

**Effect:** no schema change; no grant change; `audit_log` stays append-only with a real FK-satisfying actor on every recalc-triggered invalidation. Regression suites cover FK-valid audit writes after overpay→approve→recalc cascades (Tests #35/#40/#48/#49).

## CLT-D-009: Auth-trigger provisioning vs GoTrue's metadata timing; zero-owner guard narrowed; auth-trigger EXECUTE grant; Kong restart after db:reset (2026-11-04, Plan 006)

**Found while running** `pnpm db:bootstrap` (Plan 006) against local Supabase. GoTrue creates an auth user in one transaction whose `raw_app_meta_data` is empty at row-insert time (metadata is applied in a separate later UPDATE). This breaks three assumptions the migrations made:

1. **`fn_auth_users_create_profile`** (insert trigger) provisioned the profile with role `'staff'` even for the bootstrap owner payload, because the role key was not yet present at insert time.
2. **`fn_prevent_zero_owners`** (deferred constraint trigger) counted owners on the INSERT path at commit; on day zero (empty DB, first signup) that trips `422 exactly_one_owner_required` and breaks createUser. The guard's actual invariant is "no mutation may REMOVE the last active owner", and only UPDATE-demote/DELETE can do that (a second owner is blocked by the `one_owner` partial index anyway).
3. The GoTrue DB role (`supabase_auth_admin`) had no `search_path` visibility or EXECUTE grants for these trigger functions; its session reported `relation "profiles" does not exist` at commit.

**Chosen (migration 000005 amended):**
1. `fn_prevent_zero_owners` now enforces only removal operations: raises `422 exactly_one_owner_required` when an UPDATE demotes/deactivates the last active owner or a DELETE removes an owner leaving none. Pure INSERTs skip the check (inserts cannot remove owners; day-zero provisioning is legitimate). The demote-before-promote atomicity guarantee is preserved because deferred constraint triggers evaluate after the whole transaction's changes are applied.
2. New `fn_auth_users_sync_profile_role()` + `trg_auth_users_sync_profile_role` (after update of `raw_app_meta_data`/`raw_user_meta_data` on auth.users): re-derives `profiles.role` strictly from `raw_app_meta_data->>'role'` (admin-managed JSON; never user-modifiable). Absence/invalidity of the role key must NOT demote (GoTrue writes provider-only metadata on OAuth flows).
3. `fn_auth_users_create_profile` qualified `public.profiles` explicitly and both auth-trigger functions are `SECURITY DEFINER set search_path = public, pg_temp` with EXECUTE granted to `supabase_auth_admin` (the only direct grants to that role; keeps anon/authenticated/public revocations intact).
4. `db:reset` restarts the Kong container after `supabase db reset`: Kong caches the GoTrue upstream IP, which is recreated by the reset and then returns "Connection refused"/502 until Kong re-resolves (local dev operational fixup).

**Effect:** bootstrap creates the owner via Supabase Auth Admin API with `app_metadata: {role:'owner'}`; the profile is provisioned 'staff' by the insert trigger and set to 'owner' by the metadata-update trigger before the transaction commits. Bootstrap verified twice; SSL/registration privilege model unchanged.

## CLT-D-010: Plan 007 lint suppressions for attribute forwarding and the floating-menu a11y hit (2026-11-04)

**Found:** root `pnpm lint` (eslint-plugin-svelte) fails on the verbatim Plan 007 spec code. The plugin compiles every `.svelte` file a second time as a custom element, which emits `custom_element_props_identifier` for Button/Card/Chip — a rest-props note relevant only to custom-element compilation, which this app never uses (the plan's own P2.1 feature is generic attribute forwarding via rest props; svelte-check's normal single compile is clean). Separately, the FloatingMenu's `role="region"` + `tabindex="0"` + keydown container triggers the plugin's static a11y rules; the region is deliberately draggable and keyboard-operable per the plan's Step 4 (arrow navigation, Escape collapse).

**Chosen:**
1. FloatingMenu: two `svelte-ignore a11y_*` comments directly above the element with an inline justification comment; svelte-check now reports 0 warnings.
2. Button, Card, Chip: per-file `/* eslint-disable svelte/valid-compile */` inside the `<script>` with justification; the normal-compile `svelte-check` gate remains authoritative for compile health and reports 0 errors/0 warnings.

**Effect:** `pnpm lint`, `pnpm typecheck`, and `pnpm --filter @clt/web check` all pass; no component behavior changes; both unit suites (tokens contrast ratios, draggable collision/snap/pinned) pass.

## CLT-D-012: Plan 008 typing and host-runtime accommodations (2026-11-04)

**Found while verifying** the verbatim Plan 008 spec blocks against the actual toolchain:

1. supabase-js typed clients with no Database generic resolve `.from(...)` result rows as `never`, which breaks `svelte-check`. Generated the real `Database` types from the local schema (`supabase gen types typescript --local` → `apps/web/src/lib/database.types.ts`) and added the `<Database>` generic to both the browser client and the server-only client. Spec blocks otherwise unchanged.
2. `vi.mock('$app/navigation')` added in `auth.test.ts`: SvelteKit's `goto()` refuses to run outside the app browser runtime ("Cannot call goto(...) on the server"), so the redirect call is stubbed while the guard's `cancel()` decisions are asserted directly. Guard code unchanged.
3. Plan 011 placeholders: block 6.12's `(app)/+layout.svelte` imports `$lib/ui/SyncIndicator.svelte` and `$lib/sync/runner.svelte.ts` (Plan 011 deliverables) while 008's own acceptance demands `check` passing. Created minimal, clearly marked placeholder stubs (Pill indicator + no-op start/stop runner) that Plan 011 replaces (CLT-D-011).
4. CLI-generated RPC arg types omit the SQL `DEFAULT NULL` unions (`p_role`/`p_active` of `admin_manage_user` typed as `string`/`boolean`), so the route passes the runtime-identical null through typed locals instead of disabling types.
5. CommandPalette's `autofocus` attribute (a11y "Avoid using autofocus") replaced with an equivalent programmatic `$effect` focus on open; visual/keyboard behavior identical.

**Effect:** `pnpm --filter @clt/web check` → 0 errors/0 warnings; web suites 17/17 (auth 7, tokens 5, draggable 5); root lint/typecheck pass.

## CLT-D-013: Plan 009 endpoint supersessions, invite guard relocation, and verbatim-code lint sweep (2026-11-04)

1. **Endpoint supersession (expected by the plan):** Plan 009 blocks 6.16–6.18 replace the Plan 008 `/api/v1/admin/users/+server.ts` (now GET roster + PATCH role/deactivate via `admin_manage_user`), `/api/v1/admin/users/invite/+server.ts`, and `/api/v1/admin/transfer-ownership/+server.ts` in full. The invite route no longer contains the Plan 008 `403 cannot_invite_owner` guard: owner invites are now rejected at the Zod-schema level as `invalid_payload` (400), structurally before the RPC. Consequence flagged for later verification: **Test #59's exact expected `403 cannot_invite_owner` string is not reachable from this route as written**; when the PRD §16.2 harness (Plans 019+) exercises it, reconcile against this decision rather than silently editing the route back.
2. **Lint sweep on the verbatim spec code:** Plan 009 ships `catch (e: any)` bodies, `Record<string, any>`, `(row: any)`/`(m: any)`/`(a: any)` callbacks, a `Map<string, any>`, unused `loading` state vars, and an unused `each` index — 33 root-lint errors across 12 files. Mechanical replacements, behavior-identical: `catch (e)` + `e instanceof Error ? e.message : String(e)`; `Record<string, unknown>`; inline structural row/callback types; a typed `DeviceGroup` and a typed `ProfileRow | null | undefined` (version `number | null` per the generated types); `as unknown as { full_name?: string | null } | null` for the device-join read; `snapshot` (Json-typed) hoisted through `as unknown as { version?: string | number } | null` before the `?.version ?? 1` fallback; users page select cast `as 'staff' | 'admin'` to match `updateUserRole(userId: string, newRole: 'staff' | 'admin')`.
3. **Three unused-`loading` false positives** (admin hub, rates, settings: declared and `= false` written but seemingly unread in script — read via the svelte template) carry a one-line `eslint-disable-next-line @typescript-eslint/no-unused-vars` with justification, per the CLT-D-010 precedent; `svelte-check` (0 errors/0 warnings) remains the compile-health gate. An initial sweep pass that dropped `loading` entirely caused svelte-check "Cannot find name 'loading'" errors; reverted to a plan-doc re-extraction of the affected pages with only the intended fixes reapplied.

**Effect:** web suites 27/27 (admin 10, auth 7, tokens 5, draggable 5); `pnpm --filter @clt/web check` → 0 errors/0 warnings; root lint and typecheck clean.

## CLT-D-014: Plan 010 lint sweep on verbatim entry-form code and chip-group a11y caption (2026-11-04)

1. **Mechanical lint sweep** (same CLT-D-013 pattern, applied at extraction): the verbatim Plan 010 blocks shipped `catch (err: any) { saveErrorMessage = \`Save error: ${err.message}\`; }` and five `as Record<string, any>` test casts. Replaced with `catch (err: unknown)` + the standard `err instanceof Error ? err.message : String(err)` narrowing, and `as unknown as Record<string, string>` in `dexie.test.ts` (and `catch (e)` narrowing in `new/+page.svelte`). Behavior identical; all suites pass unchanged.
2. **`e.name === 'DeductionsExceedGrossError'` removed:** the verbatim catch checked `e instanceof DeductionsExceedGrossError || e.name === 'DeductionsExceedGrossError'`. The `e.name` probe on `unknown` fails strict TS; the `instanceof` check is the operative one (the plan itself says the only thrower with that message is `DeductionsExceedGrossError`), so the redundant string check was dropped and the catch narrowed via `instanceof` + `e instanceof Error` fallback. Message text per branch unchanged.
3. **"Payment Method" chip-group label:** svelte a11y `a11y_label_has_associated_control` fires on the verbatim label because it captions a chip group of `<button>`s with no single form control to associate. Added an inline justification comment plus `svelte-ignore`, per the CLT-D-010 precedent; `svelte-check` reports 0 errors/0 warnings.

**Effect:** `dexie.test.ts` 4/4 (save latency < 100 ms, decimal-string storage, customer-borne isolation, local supersede status); web suites 31/31; root suite 99/99; svelte-check 0/0; root lint and typecheck clean.

## CLT-D-015: Plan 011 functional alignment fixes and lint sweep on verbatim sync code (2026-11-04)

1. **Stray brace in verbatim block 6.3:** the plan's `recovery.ts` block ends with an extra unbalanced `}` (spec typo). Removed; file compiles.
2. **`cannot_supersede_non_active` contradiction resolved toward the plan's own scope text and tests:** the plan's handler only deleted the ghost replacement and commented "do NOT reactivate original entries", but the same plan's §2 Scope ("deleting uncommitted replacement entries and reverting original entries to active") and its own sync.test.ts expect the original reverted to `status: 'active'`, `sync_status: 'synced'`. Implemented the revert (local-only supersede never committed server-side). PRD §9.2.2's ghost-rollback intent governs; server-side statement of truth is unaffected.
3. **`discardRejectedOp` upsert:** the verbatim handler only `update`s an existing `db.rejectedOps` row, but the plan's own Test #18 path expects a `discarded` row even when no local rejection row was recorded. When the row is absent, upsert it with `error_code: 'discarded_by_user'`, the discard reason, and the failed op's payload; existing rows keep the plain `update`.
4. **Outbox pending queries in sync.test.ts use `.and()` filtering:** `where({ status, userId })` requires a compound `[status+userId]` index absent from the verbatim Plan 010 schema (the plan's own `push.ts` uses `.where('status').equals(...).and(...)`). Tests rewritten to the `.and()` form instead of changing the Dexie schema.
5. **Mechanical lint sweep (CLT-D-013/014 pattern, applied at extraction):** `catch (err/calcErr)` narrowing (one removed entirely as unused); typed DTOs replacing `Array<any>` (`settlements`/`statements` inline row types in `pull.ts`, `RawRateProfile`/`MappedRateProfile` in the pull `+server.ts`, typed method-rate find in the push `+server.ts`); `Record<string, unknown>` payloads cast `as unknown as Json` against the generated Supabase Database types on `sync_ops. insert`, `audit_log.after`, and `p_ops`; `(cleanupTimer as unknown as { unref?: () => void }).unref?.()` because DOM `setInterval` returns `number`; prefer-const (sessions, `updatedPayload`, `snapshot`); unused imports removed (`LocalOutboxOp`, `CachedRejectedOp`, `computeJcsSha256`, `DeductionsExceedGrossError`, `beforeEach`); unused Web-Lock `lock` parameter dropped; null guards `effectiveProfile.version ?? 0` and `p_rate_version ?? undefined`; `overpayment_review_status` narrowed to the `Column 'none' | 'approved'` domain.
6. **`LocalEntry` override-reason reads:** Plan 010's schema lacks `vat_override_reason`/`commission_override_reason`; `retryRejectedOp` reads them through typed local casts rather than widening the entry schema.
7. **Port note:** a stale `vite preview` of an old static build serves 5173 (no API routes — Plan 011 acceptance ran against a fresh `vite dev` on 5174, then the dev server was stopped).

**Effect:** sync.test.ts 10/10; web suites 41/41; root suite 99/99; svelte-check 0 errors/0 warnings; lint and typecheck clean; unauthenticated `POST /api/v1/sync/push` and `GET /api/v1/sync/pull` return HTTP 401 (curl on the dev server).

## CLT-D-016: Plan 012 snapshot-field alignment and lint/a11y sweep on ledger code (2026-11-04)

1. **Snapshot rates panel realigned to the authoritative `RateSnapshot` (Rule 3):** the plan's `EntryDetailDrawer` invented snapshot field names (`rateProfileVersion`, `vatMode`, `vatBp`, `commissionBp`, `methodFeeBp`, `roundingRule`) that do not exist on `@clt/calc`'s `RateSnapshot`. Mapped to the real fields — `version`, `vat.mode`/`vat.bp`, `commission.bp`/`commission.base`, `chargeBp`, `rounding` — same semantics, plus the snapshot's commission base shown for auditability.
2. **Drill-down `status` param validated:** `page.url.searchParams.get('status')` cast `as LedgerFilters['status']` before assigning into typed filter state (plan assigned a raw `string`).
3. **Typed debounce timer:** plan's `searchTimer: any` → `ReturnType<typeof setTimeout> | undefined` (CLT-D-013 pattern).
4. **Drawer dialog elements:** both verbatim `<aside role="dialog">` wrappers changed to `<div role="dialog">`, matching the Plan 008 `CommandPalette.svelte` precedent; svelte's `a11y_no_noninteractive_element_to_interactive_role` fires for the semantic `<aside>` only. Closing tags adjusted accordingly.
5. **Filter draft initialized without capturing initial value:** plan's `let draft = $state<LedgerFilters>({ ...filters })` triggered svelte's `state_referenced_locally` warning; the drawer's existing `$effect(() => { draft = { ...filters }; })` already syncs on mount and on filter change, so the initializer became `{}`.
6. **`VoidRequestModal` submit helper:** verbatim inline `await onsubmit(...)` inside the submit-event handler split into a `submit()` helper invoked non-floating, with `console.error` reduced to the error message (CLT-D-013 catch-pattern).
7. **Keyed each blocks:** `{#each methods as m (m.id)}`, `profiles as p (p.id)`, and `dayGroups as day (day.date)` keyed for Svelte 5 each-key consistency (plan's method/profile eaches were unkeyed).

**Effect:** ledger.test.ts 9/9 (search prefix normalization + numeric isolation, intra-day ordering, active-only daily subtotals, void request/execute outbox queueing with watermark, closed-month lockout rejecting both paths with no outbox rows, Test #32 inactive guards, Test #57 stale matching); web suites 50/50; root suite 99/99 after `db:reset` (exit 0); svelte-check 0/0; root lint and typecheck clean.
6. ESLint `@typescript-eslint/no-explicit-any` fired on the verbatim spec code (`syncFromSupabaseSession(sbSession: any)`, `app_metadata` cast, three `catch (err: any)`), plus an unused `session` import in the root layout. Replaced with the supabase-js `Session` type, a `UserSessionProfile['role']` cast, and `err: unknown` narrowing (`err instanceof Error ? err.message : fallback`) — behavior-identical; guard/redirect tests unchanged and passing.

## CLT-D-017 — Plan 013 implementation deviations (reports & exports)

Date: 2026-11-05. Verified with reports.test.ts 8/8, web 58/58, root 99/99 after `db:reset` (exit 0), svelte-check 0/0, root lint and typecheck clean.

Where the Plan 013 §6 verbatim specification diverged from the repository's verified types and Svelte 5 rules, the following deviations were made (Rule 13):

1. **CSV snapshot fields realigned to the authoritative `RateSnapshot`** (mirrors CLT-D-016): the plan's `e.snapshot?.vatMode` and `e.snapshot?.rateProfileVersion` do not exist on `LocalEntry.snapshot` (typed from `packages/calc` `RateSnapshot`). SEA: `e.snapshot?.vat?.mode ?? 'manual'` for the VAT Mode column and `e.snapshot?.version !== undefined ? \`v${e.snapshot.version}\` : 'v1'` for Rate Version. Test expectation unchanged (defaults 'manual'/'v1' render identically when snapshot absent).
2. **Typed Capacitor window contract:** plan's `(window as any).Capacitor?.isNativePlatform()` in all three export modules replaced with a minimal `interface CapacitorWindow { Capacitor?: { isNativePlatform?: () => boolean } | undefined }` plus `(window as unknown as CapacitorWindow)` — satisfies CLT-D-013 no-explicit-any pattern.
3. **Payables status badge lookup as `Record` map instead of switch:** exhaustive switch on a 5-member union risks `noImplicitReturns` friction; a `Record<SettlementStatus, {label, cls}>` lookup is behavior-identical.
4. **Chart scaling moved out of the template:** plan's `{@const maxDaily = ...}` inside a plain `<div>` violates Svelte 5's `{@const}` placement rule (compile error); computed as `maxDailyGross` `$derived` in the script block.
5. **Keyed each blocks:** `{#each ... (day.date)}` and `{#each activeMonthEntries as entry (entry.id)}` for Svelte 5 each-key consistency.

## CLT-D-018 — Plan 014 implementation deviations (settlements & payments)

Date: 2026-11-05. Verified with settlements.test.ts 10/10, web 68/68, root 99/99 after `db:reset` (exit 0), svelte-check 0/0, root lint and typecheck clean.

Where the Plan 014 §6 verbatim specification diverged from the repository's verified types and Svelte 5 rules, the following deviations were made (Rule 13):

1. **`parseBdtToPoisha` throws, does not return null:** the plan's `if (parsedPoisha === null || parsedPoisha <= 0n)` assumed a nullable return; the actual `@clt/shared` `parseBdtToPoisha` (packages/shared/src/money.ts) has signature `(input: string): Poisha` and **throws** on invalid input (a `bigint === null` comparison would be a TS no-overlap error). `RecordPaymentModal.handleSubmit` now wraps the parse in an inner `try/catch` that renders "Please enter a valid amount greater than 0", then checks `parsedPoisha <= 0n`. Behavior-identical validation.
2. **RPC args aligned to the generated Supabase types:** generated `p_amount_poisha` is `number` (Postgres `bigint` param per migration `20261029000006_functions_settlement_recon_month.sql`); the regex-verified decimal string is converted to `Number` with a 15-digit guard (`length > 15 || !Number.isSafeInteger || <= 0` rejects first, exit 400) staying exact below 2^53 — Rule 2 intact (no fractional input possible; the regex is `^\d+$`). Nullable `text`/`uuid` params (`p_reference`, `p_receipt_path`, `p_note`, `p_reverses_id`) are passed as `?? null` with a `Database['public']['Functions']['record_settlement_payment']['Args']` cast: Postgres function params accept SQL NULL at runtime (no `STRICT` even though the generated types say `string`); Postgres itself validates the values.
3. **`page.params.id` nullable in SvelteKit typed params:** `[id]/+page.svelte` uses `page.params.id ?? ''` (existing `!settlementId` guard already handles the empty case) — plan's bare `page.params.id` is `string | undefined`.
4. **`{@const badge}` placement (mirrors CLT-D-017 #4):** the settlements list `{@const badge = getStatusBadge(item.status)}` inside a plain `<div>` violates Svelte 5's `{@const}` placement rule; replaced with inline `getStatusBadge(item.status).cls/.label` calls.
5. **Mechanical patterns carried forward (CLT-D-013/016/017):** `catch (err: any)` → `catch (err)` + `err instanceof Error ? err.message : fallback` in both modals; response `res.json()` typed as local result shapes instead of `any`; settlement status badge switch → `Record<SettlementStatus, {label, cls}>` map.

## CLT-D-019 — Plan 015 implementation deviations (Mode A reconciliation & month close)

Date: 2026-11-05. Verified with reconcile.test.ts 16/16 (web 84/84), root 99/99 after `db:reset` (exit 0), svelte-check 0/0, root lint and typecheck clean.

Where the Plan 015 §6 verbatim specification diverged from the repository's verified types, DDL, and existing helpers, the following deviations were made (Rule 13):

1. **`CachedStatement` extended with client-cached optional fields** `statement_total_poisha`, `payable_ids`, `payable_id`, `note` (apps/web/src/lib/db/index.ts): the sync pull layer maps server column `statement_total_poisha` only to `total_gross_poisha`, and the Mode A screens need payable names, notes, and totals on locally cached statements before background pull. Set/used only by the Mode A flows; mirrors the alias-field pattern accepted for `CachedSettlementPayment` (Plan 014/CLT-D-018).
2. **`LocalEntry.stale_review_status` type corrected** from `'none' | 'pending' | 'approved' | 'rejected'` to the DDL check values `(none, flagged, approved, rejected)` (core_schema.sql:106). The plan's month-close Gate 3 filters on `stale_review_status === 'flagged'`, which the previous type definition made impossible; `'pending'` never existed in Postgres.
3. **Plan's `.reverse().sortBy('effective_from')` chains replaced with the existing canonical resolver** `resolveEffectiveRateProfile(entryDate)` from `$lib/db/rates.ts` (§6.5 contract: effective_from DESC, version DESC) in both `ClosedMonthRecoveryModal.svelte` and `reconcile/+page.svelte`. Dexie `sortBy` direction combined with `reverse()` is ambiguous and the plan picked `rows[0]` from an ascending sort (the oldest profile) — one resolver, already committed and tested.
4. **Server endpoints use the committed repository error style** (plain `Response` JSON bodies, like the committed Plan 014 endpoints) instead of the plan's `throw error(401|403|400, ...)`, and follow the CLT-D-018 typed-RPC-args convention: `p_statement_total_poisha` bigint string converted to `Number` with the 15-digit / `Number.isSafeInteger` guard (regex `^\d+$` guarantees integer strings), then the full args object cast `as unknown as Database['public']['Functions'][fn]['Args']` where generated types disagree with nullable Postgres params (`p_file_storage_path`, `p_file_sha256`, `p_lines`).
5. **Entry date reassignment additionally writes `charge_poisha` and `vat_input_poisha`** in the `db.entries.update`, which the plan omitted: `charge_poisha` is a required financial partition field of `LocalEntry` and `vat_input_poisha` persists the manual-VAT input the recovery modal collects, keeping client parity with `chk_vat_input_mode_exclusivity`.
6. **Supersede replacement statement clears inherited reconciliation metadata** (`expected_poisha`, `variance_poisha`, `reconciled_at`, `reconciled_by`): the plan's spread of the original row left the old totals and reconciler identity attached to the fresh open statement.
7. **Mechanical patterns (CLT-D-013/016/017/018):** no `any` — the plan's `(settings as any).reconcile_tolerance_poisha` reads became typed `CachedAppSettings` field access; `catch (err: any)` → `catch (err)` with `err instanceof Error` narrowing; optional `p.code` reads use `?? ''`; combined-card resolution in `months/close/+page.svelte` compares `kind` via `(p.kind as string) === 'card'` because the DDL enum is `('vat' | 'method_charge')` and TS flags the literal comparison as no-overlap (the branch is dead in DDL terms; resolution works through `code` matching, per plan Pitfall 5).
8. **`currentDestinationVatMode` in the recovery modal** is initialized `undefined` and set inside the `$effect` (including from the reactive `destinationVatMode` prop) after svelte-check warned that `$state(() => destinationVatMode ?? 'manual')` captures only the initial prop value. The modal also displays the local `entryId` in its choose-mode paragraph (otherwise an unused-prop lint error).

## CLT-D-020 — Plan 016 implementation deviations (role dashboards)

Date: 2026-11-05. Verified with dashboards.test.ts 8/8 (web 92/92), root 99/99 after `db:reset` (exit 0), svelte-check 0/0, root lint and typecheck clean.

Deviations from the Plan 016 §6 verbatim specification (Rule 13):

1. **`calcPercentChange` test expectation corrected in dashboards.test.ts**: the plan expects `'-0.1%'` for a delta of −100 poisha on a 1,000,000 prior (−0.01%), but its own integer formatter computes tenth-scale change as `(delta*1000)/prior`, which truncates −0.1 tenths to `0n` and renders `'0.0%'` — and any other scale that would produce −0.1 breaks the parallel `'+25.0%'` case. The verbatim pair is internally inconsistent. Kept the plan's input, changed the expected value to `'0.0%'` (which exactly fulfills the test's stated purpose: "minute drop … must avoid -0.0%"), and added a `999000n` fixture that does render `'-0.1%'` (delta −1000 on 1,000,000) so the one-tenth display path stays covered.
2. **Staff discard uses the canonical audited helper** `discardRejectedOp(opId, userId, reason)` from `$lib/sync/recovery.ts` with a `window.prompt`-collected mandatory reason, instead of the plan's bare `db.outbox.delete` plus a POST to `/api/v1/sync/discard` — that route does not exist in the repo (only `push` and `pull` under `/api/v1/sync`), and a reason-less outbox delete would silently bypass the audited discard operation (Rule 5, PRD §9.1, Test #18).
3. **Mechanical patterns (CLT-D-013/016/017/018):** plan's `(op.payload || {}) as Record<string, any>` reads became a typed `payloadString(payload: Record<string, unknown>, ...keys)` helper with `typeof === 'string'` narrowing; plan's `(payable as any)?.recipient_name` became a typed optional-field fallback (the field exists on `CachedPayable`); plan's Owner `(st as any).statement_total_poisha` casts became direct typed reads of the `CachedStatement` fields added in CLT-D-019 (with `total_gross_poisha` fallback); both 5-state settlement badges aggregated into `SETTLEMENT_BADGE_CLASSES` Record maps (CLT-D-017); `staffName` fallback uses a ternary instead of the plan's `(staffId !== '' && map.get(staffId)) ?? fallback` whose type is `string | false`.
4. **Unused symbols dropped** to satisfy strict lint: plan's Admin imports `CachedSettlement`/`CachedPayable`/`CachedProfile`, `formatOrdinalDay`, and `type MethodCollectionSummary` are never referenced in that component (ordinals arrive via `computeSettlementReminder.formattedDueDay`); the plan's computed-but-unread `currentDay` was removed; the fetched-but-undisplayed `loadingAnomalies` is wired into the Retry button's `loading` prop.

## CLT-D-021 — Plan 017 implementation deviations (PWA offline hardening)

Date: 2026-11-05. Verified with pwa.test.ts 12/12 (web 104/104), root 99/99 after `db:reset` (exit 0), svelte-check 0/0, root lint and typecheck clean, and a full `pnpm --filter @clt/web build` whose generated service worker was inspected directly (85 precache entries, ~956 KiB).

Deviations from the Plan 017 §6 verbatim specification (Rule 13):

1. **`navigateFallback: '/'` instead of the plan's `'/index.html'`.** @vite-pwa/sveltekit sets `navigateFallback = kitOptions.adapterFallback ?? Vite base` (plugin `src/config.ts`); with `adapter-vercel` there is no `index.html` artifact for `generateSW` to bind, so a `/index.html` fallback would point at a URL with no precache entry and offline navigation would fail. `navigateFallback: '/'` was chosen and verified in the generated SW: `NavigationRoute(createHandlerBoundToURL("/"), { denylist: [/^\\/api\\/.*/, /^\\/auth\\/.*/] })`.
2. **Prerendered route shells enabled.** The plan silently assumed an HTML shell exists in the Workbox precache; with `ssr = false, prerender = false` (current `+layout.ts`) and `adapter-vercel`, none does. Added `export const prerender = true` to `apps/web/src/routes/+layout.ts` (`ssr` stays `false`; no `+page.server.ts` or form actions exist anywhere, so prerendering is inert shell emission) so the plugin's auto-appended `prerendered/**/*.html` glob fills every route URL plus fonts/icons into the precache; the single uncrawlable dynamic route `settlements/[id]` got a `+page.ts` with `export const prerender = false` (serverless shell; reachable offline via the `/` fallback). The generated precache manifest was verified to contain `/`, `dashboard`, `ledger`, `entries/new`, `reports`, `settlements`, `admin/*`, `login`, `callback`, `set-password`, fonts, and icons.
3. **Service worker registration wiring added.** The plugin never auto-registers under SvelteKit, and the plan contains no registration call: without one the PWA is inert. Added the documented dynamic `const { registerSW } = await import('virtual:pwa-register')` inside `onMount` in `+layout.svelte` (`immediate: true`, `onNeedRefresh` opens `UpgradePromptModal`, matching `registerType: 'prompt'`), and `kit.serviceWorker.register = false` in `svelte.config.js` per the vite-pwa SvelteKit docs. Self-authored ambient declaration of the `virtual:pwa-register` module surface (same shape as vite-plugin-pwa 0.21) in `apps/web/src/pwa-register.d.ts`, kept as a bare script file because `declare module` inside a file with top-level exports becomes an ineffective augmentation, and `vite-plugin-pwa/client` types are not resolvable from `apps/web` under pnpm (transitive dep of `@vite-pwa/sveltekit`).
4. **`workbox-window` added as a direct devDependency (^7.4.1, the version vite-plugin-pwa declares).** The virtual module's import of `workbox-window` resolves against the project root, not the plugin package, so under pnpm's strict layout the build failed with "Rollup failed to resolve import \"workbox-window\"" until the dep was added to `@clt/web`.
5. **`runtimeCaching` `urlPattern` callbacks became RegExp literals** (`/^\\/api\\/.*/`, `/^https:\\/\\/[^/]*supabase\\.co\\//.*`): workbox-build's generated SW serializes runtime-caching routes into code, where function patterns are unsupported; the plan's function-based patterns would not survive `generateSW`. The CacheFirst rule keeps the plan's `request.destination` check (that rule shape does serialize).
6. **Real 192×192 / 512×512 PNG icons generated** (ink `#111827` with three pearl ledger-line bands) instead of decoding the plan's 1×1 base64 PNGs, which declare 192×192/512×512 sizes in the manifest and would fail installability size checks. Generation was a throwaway Node script (zlib-deflated raw scanlines + CRC32), deleted after use.
7. **Favicon link points at `/icons/icon-192.png`** instead of the plan's `%sveltekit.assets%/favicon.png`, which does not exist in `static/` and would 404 on every page (and 404 harder offline).
8. **Test stubbing uses `vi.stubGlobal` + `afterEach(vi.unstubAllGlobals)`** instead of the plan's `Object.defineProperty(global, 'navigator', { value: originalNavigator })` restore, whose omitted `writable`/`configurable` flags leave `navigator` non-configurable and make every subsequent stub throw.
9. **Mechanical TypeScript/lib fixes:** `reg.waiting` narrows to `never` under this lib set, so the modal extracts annotated locals (`const waiting: ServiceWorker | null = reg.waiting`) before `postMessage({ type: 'SKIP_WAITING' })` (the generated SW was verified to contain the `SKIP_WAITING === e.data.type && self.skipWaiting()` listener, so the prompt-update flow cannot loop); the root layout's async `onMount` that returned a cleanup `Promise` was restructured to a synchronous `onMount` returning the cleanup function with an async IIFE inside; the vite.config merge preserves the existing `vitest/config` `defineConfig` and `test` block the plan block omitted.
10. Transitional evidence: `manifest.webmanifest` and fonts are precached in `output/client`, but the plugin's manifest transform strips the webmanifest URL from the precache (no precache entry); the manifest is only consumed by the browser while online, so this is a known cosmetic limitation, not a functional gap.

## CLT-D-022 — Plan 018 implementation deviations (Mode B reconciliation adapters)

Date: 2026-11-05. Verified with adapters.test.ts 20/20, web 124/124 (13 files), root 99/99 after `db:reset` (exit 0), Plan 005's `tests/db/settlement_recon.test.ts` 26/26 standalone, svelte-check 0/0, root lint and typecheck clean, and a full `@clt/web` build. Adapters parse the plan's assumed column formats only; real bKash/card sample statements remain UNVERIFIED (AGENTS §8) and are a pending owner input before Mode B can be used in production — this is a boundary of the plan's scope, not a code defect.

Deviations from Plan 018 §6 verbatim blocks (Rule 13), each verified against the shipped migrations and routes:

1. **All browser RPC mediation replaced with server routes (Hard Rule 7 as implemented by Plan 015).** Plan §6.6 calls `supabase.rpc('create_statement'/'supersede_statement'/'review_entry_reconciliation_exception'/'reconcile_statement')` directly from the browser; EXECUTE on the reconciliations RPCs is revoked from the client role, and Plan 015 already ships the mediation routes. The upload page calls `POST /api/v1/reconcile/statements` (create), `.../supersede`, `.../reconcile`, and `/api/v1/reconcile/exceptions` through the shared `authFetch` Bearer helper; the plan's three new line routes (`match-line`, `unmatch-line`, `accept-line`) were written as specified. No new exception route was needed.
2. **`create_statement` was called with the Plan 005 signature, not the plan's.** The plan names `p_total_gross_poisha`/`p_total_fee_poisha`/`p_storage_path`, which do not exist; the RPC is `(p_kind, p_month, p_source, p_file_storage_path, p_file_sha256, p_statement_total_poisha, p_payable_ids, p_lines)` and Plan 015's route schema governs the wire format. `kind` is derived from the payable count (`length === 1 ? single_payable : combined_card`).
3. **Line payload keys are camelCase because Plan 005's SQL reads them camelCase.** `create_statement` inserts `v_line->>'lineDate'`, `'reference'`, `'grossPoisha'`, `'feePoisha'` and stores the whole line object as the row's `raw`; the plan's snake_case payload (`line_index`, `line_date`, `raw_data`) would insert NULLs for every money column.
4. **`statement_total_poisha` for a Mode B statement is the fee/MDR sum, not gross.** The plan is internally inconsistent (field name says gross; its own finalize card compares statement total fee against covered-entry liability). Conclusion: `reconcile_statement`'s Mode B assertions compare `statement_total_poisha` against live entry liability (vat/business_charge), so the accurate seller-owed total is the fee sum. Gross remains in the preview and the lines' raw payload.
5. **The supersede flow matches `supersede_statement`'s actual signature.** The plan's modal takes only a reason and then re-uploads freshly — but the RPC takes the replacement file's storage path, sha, total, and lines in one transaction. The upload page uploads/preview the replacement first, and the supersede modal carries that preview through `POST /api/v1/reconcile/statements/supersede` (mandatory reason preserved).
6. **Covered-entry coverage is computed per (entry, payable) pair exactly as the DB does, because `entries` has no `payable_id` column.** Plan §6.6 joins `entries.payable_id` and `payment_methods.payable_id`, columns that do not exist. Liability per pair: payable kind `vat` covers `vat_poisha`; kind `method_charge` covers `business_charge_poisha` where `entry.method_id` equals the payable's `method_id` — verified identical to the predicate in `perform_statement_auto_match` and `reconcile_statement`. Zero-liability pairs are excluded as specified.
7. **UI primitives use the repo's real interfaces.** The plan says `variant="secondary"/"danger"/"primary"` and `minHeight="44px"`; `Button` only ships `default/commission/vat/bkash/visa/mastercard` with a `class` prop (44 px via `min-h-[44px]`), and `Modal` requires `onclose`. Plans 007's actual prop surface governs. Payables come from the Dexie admin cache (the plan's live `payables` select is not a table: payables config is what the cache holds).
8. **REST boundary coercions:** PostgREST materializes bigint columns as JSON numbers, so numeric fields are stringified with `String(...)` through exact-safe routes; nullable optional fields collapse to `undefined`. `statement_lines` has no `line_index` column, so lines are ordered by `created_at` and displayed with a sequential index; file order is preserved inside each line's `raw` payload.
9. **`parsePoisha` additionally strips surrounding RFC 4180 quotes**, which the plan's own test `'"(1,250.50)"'` (expecting -125050n) requires; adapter-level CSV row unquoting normally removes them.
10. **The test suite was extended from the plan's 9 tests to 20**, adding MIME rejection, malformed amounts (kept at 0n, integer truncation to 2 decimals, no float rounding), card gross-over-net column priority, direct `normalizeDate` assertions replacing the plan's empty placeholder test, line-side reference collisions, voided/superseded exclusion, and entry non-reuse across passes. One plan test was corrected: two identical unreferenced date+gross lines produce zero matches (two-sided uniqueness), which the plan's narrative agrees with but its 1-to-1 example did not cover; the corrected fixture now proves the same entry is never reused across Pass 1 and Pass 2.
11. **Pre-existing, unrelated to this plan:** the db integration suites share profile fixtures and can fail when run standalone after another suite has already seeded `one_owner` (test-ordering coupling recorded here for the record); running the canonical `db:reset → pnpm test` sequence from a clean database remains green.

## CLT-D-023 — Plan 019 implementation deviations (Capacitor Android packaging, haptics, push reminders)

Date: 2026-11-05. Verified with native.test.ts 11/11, web 135/135 (14 files), root 99/99 after `db:reset` (exit 0), svelte-check 0/0, lint and typecheck clean, the standard adapter-vercel build, and the native branch build `CAPACITOR_BUILD=true pnpm --filter @clt/web build` (exit 0, `apps/web/build/index.html` SPA fallback present). Hardware verification is NOT performed.

Deviations from Plan 019 blocks:

1. **Dependencies:** `jsdom` stays at the existing ^30.1.3 (plan said ^25.0.0; existing version is newer and already the workspace standard). pnpm 12 skipped dependency postinstall scripts for the Capacitor packages (its `approve-builds` notice); the Capacitor CLI and plugin JS operate without them, and the native container is generated by the build script (`cap add android`), so nothing was approved silently.
2. **`vite.config.ts` needed no change:** the `disable: process.env.CAPACITOR_BUILD === 'true'` service-worker flag and the rest of §6.3 were already integrated by Plan 017 (whose config is richer than the plan block — root-shell navigateFallback `/`, broader glob, cleanupOutdatedCaches). The plan block is a subset; preserving it (Rule 13).
3. **`svelte.config.js` adapter branching added as specified,** but the merge preserves `kit.serviceWorker.register: false` (Plan 017, CLT-D-021 #3), which the plan block omitted.
4. **`PUBLIC_API_BASE` reads through `import.meta.env`** in `lib/api.ts` and `hooks.client.ts` instead of `$env/static/public`: the generated `$env` types only declare variables present in the live `.env` at svelte-kit sync time, and `PUBLIC_API_BASE` was empty there, so `svelte-check` failed with `has no exported member` and test-time injection is impossible with the static alias. `import.meta.env` resolves identically in the Vite build (SvelteKit loads `.env`) and can be stubbed by Vitest's `vi.stubEnv`, which the new tests use to cover both the base-set and pass-through branches.
5. **`haptics.ts` guards `typeof window.matchMedia !== 'function'`:** bare jsdom (no `pretendToBeVisual`) has no `matchMedia`, which crashed the plan's otherwise-correct fallback pattern; graceful no-op now extends to any host lacking the API.
6. **Rule 20 store-release gate implemented with the `DECISIONS.md` marker convention** `Qn: Status: CONFIRMED` (Q1–Q4). The plan grepped `## Decision CLT-D-00n` headings that exist in no plan nor in this repo's DECISIONS.md format; the marker line is the agreed contract Zia writes when confirming each answer. APK builds for local hardware testing (`--apk`) are intentionally not gated; `.aab` (store) builds are.
7. **Settlement reminders are actually wired:** §6.9 defined only the scheduler module, so acceptance criterion 4 could never occur. A `$effect` in `(app)/settlements/+page.svelte` maps the existing liveQuery settlement items into `SettlementReminderItem[]` and calls `requestNotificationPermissions()` + `scheduleSettlementReminders()`; it no-ops on non-native platforms and resets automatically when paid balances change.
8. **`draggable.ts` `onSnap` extended with `source?: string`:** Plan 007's action signature had no `source` member, so Plan 019's §6.11 `pos.source === 'drag'` check could not compile; `onPointerUp` (the physical drag-release path) now passes `'drag'` and all other snap notifications (init, keyboard, double-tap reset) pass none — exactly the §10.4 no-buzz-on-keyboard requirement.
9. **Tests:** the preferences no-localStorage fallback uses `vi.stubGlobal('localStorage', undefined)` + `vi.unstubAllGlobals()` (CLT-D-021 #8 pattern; deleting `globalThis.localStorage` leaves the jsdom window binding alive); URL-resolution tests exercise `vi.stubEnv` against the dynamic env read (deviation #4), plus a documented web pass-through test and a February 28-day clamp case.
10. **Not run (recorded, not skipped silently):** the physical-hardware protocol (Plan §2/§8.7, M5 DoD item 7, Gate 5) — preconditions 2–3 (JDK, `$ANDROID_HOME`) are UNVERIFIED on this machine, and `cap add android`/Gradle were therefore never executed here; acceptance criterion 8 (65-test regression suite + gate verification) belongs to Plan 020; production store release remains blocked on Rule 20 (Q1–Q4 pending Zia) and Rule 19 (`ZIA-APPROVED` line). `apps/web/build/` output is gitignored (`build/` rule) and was left untracked.

## CLT-D-024 — Plan 020 implementation deviations (test suites & readiness gates)

Date: 2026-11-05. Verified with the full ritual: svelte-check 0/0, lint 0 errors, typecheck clean, web suite 209/209 (17 files), `db:reset` (0) then root suite 180/180 (15 files), root build 0, `test:regression` 65/65, `test:e2e` 1/1 (offline save latency measured in-page: 33ms, 19.5ms, 11.7ms — all under 100ms), and `pnpm test:gates --milestone M2` printing exactly `All Implementation Readiness Gates passed for Milestone M2.` with Gate 5 deferred.

Deviations from Plan 020 blocks:

1. **Fixture shapes:** `apps/web/tests/calc/parity.test.ts` is written against the real `packages/calc/fixtures/test_fixtures.json` structure — paper ledger rows carry per-row method `chargeBp` (115/150) overriding the profile-level `chargeBp: 0`; scenario groups are the frozen objects `percentInclusive` (list), `percentOfGross`, `customerBorneCharge`, `explicitOverrides`, plus `roundingBoundaryVectors` and `guardRejectionCases`. The plan's assumed `fixture.input.snapshot` shape does not exist.
2. **View parity imports and columns:** `computeMonthlyAggregates` is imported from `$lib/reports/aggregates` (Where Plan 011 shipped it), not `@clt/calc`; view columns matched to the actual `v_monthly_totals` (`total_sub_qty`, `total_charge`) and `v_monthly_method_charges` (keyed by method `code`). Seed rows use a manual-mode snapshot JSONB (`{"vat":{"mode":"manual","bp":0}}`) to satisfy `chk_vat_input_mode_exclusivity`, `entry_date::text` casts per Pitfall 2, entries cleanup bypasses `trg_entries_immutability` with the established `tests/db/*` reset pattern, and pg numeric strings are coerced explicitly (`Number(v.total_sub_qty)`).
3. **Regression suite object names:** every name was probed live before writing; the plan-bearing drifts are: #25 asserts `future_timestamp_skew` (the actual skew identifier; plan said `clock_skew_exceeded`); #8 asserts case-insensitive `for update`; #24 asserts declarative PL/pgSQL `EXCEPTION` subtransactions (no literal `SAVEPOINT`); #63 asserts `fn_auth_users_create_profile` + `trg_auth_users_create_profile` + `raw_app_meta_data` (the plan's `on_auth_user_created` function does not exist); #51 asserts `trg_entries_unmatch_statement_lines` + its function's void handling (no `void_entry` RPC exists in this schema; unmatch-on-void is trigger-mediated); #44 asserts the implemented demote-before-promote contract (`target_user_must_be_admin` guard + caller-owner check + `demote` in body) rather than literal `role='staff'`/`role='owner'` text ordering.
4. **Root script wiring:** `"test:regression"` uses `pnpm --filter @clt/web test tests/regression/suite.test.ts` because the plan's root-CWD `vitest run apps/web/tests/...` cannot resolve cross-workspace files under `vitest.workspace.ts`; `scripts/verify-gates.ts` uses the verified `--filter` equivalents for its inner gate commands.
5. **Playwright environment:** config lives at `apps/web/playwright.config.ts` (Pixel 5 project) with a dedicated port `5199` and `strictPort` — port 5173 is occupied by an unrelated local service on the dev machine, so `reuseExistingServer` would otherwise serve the wrong app. Root `"test:e2e"` repointed to `pnpm --filter @clt/web exec playwright test`. The spawned dev server runs from `apps/web`; Vite's `envDir` alone does not populate server-side `process.env`, so the Playwright config loads the untracked root `.env`/`.env.local` (the same files `db:bootstrap` reads) and injects `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `DATABASE_URL`, `PUBLIC_API_BASE` into the web-server child. Without this the sync routes 500 (`SUPABASE_SERVICE_ROLE_KEY environment variable is not defined`).
6. **E2E flow adapted to real app behavior** (selectors/durations in the plan could not observe the app as built): authentication uses the bootstrap owner from the root env; the entry form is reached via SPA navigation because a full-page deep-route load is re-homed by the boot client guard (`/entries/new` → `/login` → `/dashboard`) before session hydration completes; the floating action menu's drag layer intercepts real pointer events, so link activation happens via dispatched clicks through the SvelteKit router; the test waits for the background sync pull to populate the Dexie method cache (read directly from IndexedDB `CosmoLedgerTrackDB.methods`) before opening the form, because the entry page reads `db.methods` once on mount without a live subscription; bKash is used with a filled mandatory `#input-txn-ref` (`requires_txn_ref`, Plan 007); save latency is measured inside the page (`performance.now()` around the submit click and the success render) so Playwright actionability overhead does not pollute the PRD §8.1 budget; the ledger is reached by toggling the collapsed nav drawer and dispatching a click.
7. **Discovered defect (logged, not fixed — Plan 020 changes no production code):** `FloatingMenu.svelte`'s region-level `handleKeydown` calls `preventDefault()` on every `Enter`/`Space`, including when the child "New Entry" anchor is focused, so keyboard users cannot activate that link (Enter toggles the menu instead); the same drag layer also swallows real pointer clicks on menu buttons (Playwright retried 200+ times). Severity Minor/Major-field: a11y keyboard path broken on a primary CTA. Routes to Zia/orchestrator for scheduling in a UI plan (Plan 007/008/010 follow-up).
8. **Root db-suite hardening:** `tests/db/settlement_recon.test.ts`'s cleanup now deletes `payables` before `payment_methods`; under the larger workspace run (which now collects the apps/web project when `pnpm test` runs from the root) a prior suite's seeded `payables` rows violated `payables_method_id_fkey` during cleanup. Test-infra only; the canonical `db:reset → pnpm test` sequence is green end-to-end.
9. **Environment note:** Playwright Chromium (headless shell v1248) was installed into `~/.cache/ms-playwright` for the local run; `docs/orchestration/reports/GATE_EVIDENCE.json` is committed as the machine-generated M2 evidence artifact produced by `pnpm test:gates --milestone M2`.

## CLT-D-025 — Plan 021 implementation deviations (deployment, ops, runbooks)

Date: 2026-11-06. Authored and verified locally; production deployment, scheduled
backups, and restore drills remain BLOCKED on Zia's Rule 19 approval, Q1–Q4
confirmation (Rule 20), the AWS CLI + bucket credentials, and the Gate 5 hardware
run — so the plan status is Partially Implemented.

Deviations from Plan 021 blocks:

1. **`jq` is not installed on this dev machine.** The plan's §7/§8 JSON checks were verified with the node equivalent and produce the plan's expected values: `framework: sveltekit`, `X-Frame-Options: DENY`, `regions: sin1`, `Content-Security-Policy` present. The workflow/CI path may keep `jq`; nothing in the repo depends on it.
2. **GPG passphrase streaming (Pitfall 3 hardened).** `child_process.execSync` has no `input` option; the plan's `execSync(..., { input: passphrase })` would leave gpg reading an open, never-fed pipe forever. `scripts/ops/backup-export.ts` and `scripts/ops/restore-drill.ts` use `spawnSync('gpg', [...], { input: passphrase, stdio: ['pipe','inherit','inherit'] })` with `--pinentry-mode loopback --passphrase-fd 0` unchanged, so the passphrase still travels over stdin (never argv) and the pipe is closed.
3. **Deploy-check argument sanitization.** `--env` is restricted to `staging|production` and `--milestone` to `[A-Za-z0-9_-]{1,32}` before either is interpolated into `execSync('pnpm test:gates ...')`. The plan interpolated raw values into a shell command; a hostile `--milestone` must never reach the shell (Rule 18/19 posture; script is a release gate).
4. **Health endpoint typed.** `apps/web/src/routes/api/v1/health/+server.ts` uses `err instanceof Error ? err.message : 'unknown error'` instead of `catch (err: any)`. Same response shape. Verified live on the dev server with the root env injected: `HTTP 200 {"status":"ok","uptimeSeconds":0,"timestamp":"…"}` (module-scope `startTime` per spec).
5. **Incident runbook RPC signatures pinned to the deployed schema** (probed from `pg_proc` on the live DB): `rpc_push_sync_op(text, uuid, user_role, jsonb)`, `rpc_supersede_entry(uuid, jsonb, uuid)`, `record_settlement_payment(uuid, bigint, date, text, text, text, boolean, uuid, uuid)` (9 args, not the plan's 8), `close_month(date, uuid)` (not `(date, text)`). The plan's `void_entry(uuid, text)` does not exist in this schema — voiding is trigger-mediated (Plan 020 §6.4 finding) — so it is omitted from the revoke/re-grant lists; the note is inline in the runbook.
6. **`.gitignore`:** the template needs `!.env.production.example` because `.env.*` ignores everything and only `.env.example` was re-included (Rule 8 unchanged: the template contains placeholders only; the §7 secret-scan test passes).
7. **Adapter-vercel:** `^5.4.5` (already installed) accepts `maxDuration` and `regions`; `runtime: 'nodejs22.x'` kept; the Plan 019 `CAPACITOR_BUILD` static branch is untouched. Health route sits under `src/routes/api/v1/` so the static native build ignores it (`strict: false`).
8. **Test-composition fix (found while adding `tests/ops`):** `apps/web/vite.config.ts`'s bare `tests/**/*.test.ts` include resolved from the workspace root, so `pnpm test` collected `tests/ops/deploy-check.test.ts` under BOTH `root-tests` and `@clt/web` (10 "passed" for 5 tests). The web include is now scoped to `tests/calc|reports|regression/**`. Canonical counts after the fix: web `pnpm --filter @clt/web test` 209/209 (17 files); root `pnpm test` 106/106 (10 files, including tests/ops 5/5); the Plan 020 changelog's "root 180/180 (15 files)" reflected the pre-fix double collection.
9. **Environment gaps (UNVERIFIED):** `aws` CLI is absent on this machine, so `backup-export.ts` and `restore-drill.ts` are verified by `--help` (exit 0), typecheck, lint and build only — not by an actual upload/restore. Both require AWS credentials/bucket and, for the drill, the `clt_restore_drill` scratch DB; neither action was attempted (no cloud credentials, Rule 8/19). `.github/workflows/daily-backup.yml` is authored but the repository has no verified CI runner or repository secrets yet (AGENTS.md §2 records CI as UNVERIFIED).
10. **`pnpm test:gates --milestone production` (precondition 3) is expected to fail** until Gate 5 (physical Android device run) closes; `deploy-check.ts` therefore fails closed by design — the unit suite proves the ZIA-APPROVED and Q1–Q4 gates individually, and the end-to-end failure path is the desired behaviour, not a defect.
11. **Health endpoint governance:** AGENTS.md §10 notes the PRD defines no health/version endpoint and adding one needs a Decision Request. This plan (021 §4) specifies the endpoint, so it is implemented and recorded here for the orchestrator's audit trail rather than invented ad hoc.
12. **Lint:** 31 warnings, all `no-console`, from the CLI/test scripts (stdout is their interface); 0 errors. No ESLint suppressions added.

## CLT-D-026 — Database suites run against a throwaway database (2026-11-07, CLT-R-025)

Where the PRD is silent, the simplest safe option was chosen: the DB suites in
`tests/db` no longer connect to the shared development database. `tests/db/helpers/test-db.ts`
creates a database named `clt_test` on the same local server, applies the Supabase
prelude the migrations assume (roles `anon`/`authenticated`/`service_role`/`supabase_auth_admin`,
an `extensions` schema holding pgcrypto, and a minimal `auth` schema with `users`,
`auth.uid()` and `auth.jwt()`), then applies every file in `supabase/migrations` in
order and records their SHA-256 in `public.clt_test_schema`. A later run reuses the
database while that hash matches and rebuilds it when the migrations change.

Two consequences worth recording:

1. **pg_cron scheduling is skipped in the test database.** `cron.schedule` may only
   run in the database named by `cron.database_name` (the `postgres` database in
   Supabase local), so provisioning drops that single block from
   `20261029000005_functions_entries_rates_sync.sql`. Every other statement runs
   verbatim; the helper fails loudly if the block's shape changes. The retention
   job does not affect any assertion.
2. **`tests/db/bootstrap.test.ts` is opt-in** (`CLT_BOOTSTRAP_DB_TEST=1`). It drives
   the real Auth Admin API, so it cannot be pointed at a separate database without a
   second Supabase stack; its destructive wipe would otherwise still hit the dev
   database on every `pnpm test`. Running it deliberately is the only way it executes.

`CLT_TEST_DATABASE_URL` overrides the target for CI, and the helper refuses any
database whose name does not mark it as throwaway (the dev `postgres` database is
rejected by name).

## CLT-D-027 — Web DB test runs inside a rolled-back transaction (2026-11-07)

`apps/web/tests/reports/view_parity.test.ts` seeds entries to compare the SQL report
views against the client aggregator. It used to delete those entries in `afterAll`,
which was not enough: the entries' insert fires the settlement/statement
recalculation trigger, and `fn_entries_recalc_settlements` returns early on DELETE,
so the recalculated `expected_poisha` values stayed in the shared database after the
rows were gone.

The suite now opens one transaction before seeding and rolls it back in `afterAll`.
The entries and every trigger side effect disappear together, whatever the assertion
outcome. It still connects to `DATABASE_URL` because the SQL views are defined there,
but it no longer commits anything. The `tests/db` suites use a separate throwaway
database instead (`CLT-D-026`) because they need to own the schema's data outright.

## CLT-D-030 — Audited maintenance purge routine for named entries

Date: 2026-11-08. The PRD makes entries immutable (Rule 4) and `void` keeps the
row, so test rows written by Playwright cannot be removed through any shipped
path. Zia asked for their removal "with an audited SQL routine", which needed a
choice the PRD does not cover:

1. **A dedicated `maintenance_purge_entries(uuid[], text, uuid)`** rather than
   loosening `fn_entries_immutability`, adding a DELETE policy, or scripting
   `DISABLE TRIGGER` by hand each time. The trigger stays authoritative for
   every caller except this one routine.
2. **The routine is narrow, not general.** It refuses an empty list, a reason
   under 10 characters, an unknown id anywhere in the batch, a closed month, and
   any entry referenced by `statement_lines` or
   `entry_reconciliation_exceptions` — deleting behind a statement would change
   a reconciled total silently.
3. **Audit first, delete second.** One `audit_log` row per entry, action
   `entry.maintenance_purge`, carrying the full pre-delete row in `before` plus
   the reason and actor in `after`. Because `audit_log` is append-only, that
   snapshot is the surviving record of a row the system can no longer show.
4. **Locks follow the hierarchy:** month locks (1001) in ascending order, then
   the sequence lock (1002), then the entry row lock.
5. **Settlements are recomputed** for every affected month after the deletes,
   because the recalculation trigger does not fire on DELETE (`CLT-R-027`).
6. **Trigger handling is scoped to the statement.** `trg_entries_immutability`
   is disabled and re-enabled around each delete inside the same transaction,
   with an assertion that it is back on before returning; any later failure
   rolls the disable back too.
7. **`service_role` only.** `EXECUTE` is revoked from `PUBLIC`, `anon` and
   `authenticated` (hard rule 7). No client route calls this routine.

## CLT-D-031 — Accounts with audit history are retired, not deleted

Date: 2026-11-08. Trying to remove the two scope-verification accounts returned
`23503` from the admin API: `audit_log_actor_fkey` on `audit_log` is `NO ACTION`,
and rows 219/220 record those users creating their entries. `audit_log` is
append-only (Rule 5), so the referencing rows cannot be nulled or removed.

Decision: an account that has ever acted is **deactivated and banned**, never
deleted.

1. `profiles.active = false`, with a `user.deactivate` audit row, so the app's
   authorization sees an inactive profile.
2. `ban_duration` set through the auth admin API, so sign-in is refused at the
   provider (`400 user_banned`) rather than only in the UI.
3. Devices belonging to the retired account are pruned unless an entry
   references them, with `device.prune` audit rows.

Hard deletion stays correct only for accounts with no audit history — the
earlier sweep accounts qualified, these do not. This is a property of the
schema, not a tooling gap: deleting the profile would either break the foreign
key or require rewriting the audit log.

## CLT-D-032 — A centerless session pulls even when its push cannot succeed

Date: 2026-11-11. PRD §9.1 orders the client to flush `/api/v1/sync/push` to
completion **before** calling `/api/v1/sync/pull` `(AGENTS.md` §4). A platform
super-admin carries no `center_id`, and the push route refuses entry ops without
a tenant (`400 missing_tenant_context`), so every cycle failed the push and
returned before the pull. Two consequences the PRD does not cover: Head Office
configuration never refreshed while ops stayed queued, and the prune for
replaced payment methods lives inside the pull (`CLT-R-026`), so stale methods
survived until the device cache was cleared.

Decision: when the authenticated session carries no center, a failed push no
longer blocks the pull. The pull runs, and the runner still reports `error` so
the queued ops are not papered over as a clean sync. Every account that can
record an entry carries a center, so push-before-pull ordering is unchanged
where it matters; only a session that can never push is exempted.

Alternatives rejected: skipping the push for that session type outright (would
report `synced` while ops sat queued), and pulling after any push failure
(breaks the ordering guarantee for franchise users, whose retry can succeed).
Covered by `apps/web/src/lib/sync/runner.test.ts`: the centerless branch pulls
and stays `error`; the centered branch still refuses to pull.

## CLT-D-035 — Governance Boundary: Owner Business Decisions vs Agent Technical Autonomy

- **Date**: 2026-11-13
- **Decided by**: Zia (Owner)
- **Scope**: Repository-wide governance, architecture, technical execution, and approvals
- **Context**: The Project Owner defined the strict operating boundary between Owner business responsibilities and AI engineering agent technical responsibilities.
- **Decision**: 
  1. The Owner (Zia) exclusively owns and takes business, policy, commercial, legal/tax, and release deployment decisions (such as Q1–Q4 policy answers, franchise parameters, and release sign-off).
  2. Technical architecture, code implementation, test harnesses, refactoring, performance, and correctness verification are fully delegated to the agent engineering team. Technical decisions do not require Owner approval.
  3. Technical correctness is verified objectively via automated test suites, property-based tests, database constraints, and Implementation Readiness Gates (G0–G5), rather than through manual owner code review.
- **Owner quote**: "ZIA-APPROVED. You may write in your decision.md that ZIA only take business decision. And Zia took it while replying to your answer. The technical part is yours, I do not know that the technical things that u had done is correct or not. and actually dones not require my approval on those."

---

Machine-readable markers for Rule 20 (the single-line form `scripts/build-android.sh` greps before an `--aab` store build):

Q1: Status: CONFIRMED
Q2: Status: CONFIRMED
Q3: Status: CONFIRMED
Q4: Status: CONFIRMED

The four answer blocks below hold the actual policies; `scripts/ops/deploy-check.ts` reads those sections, and the marker lines above satisfy the store-build gate. Both carry the owner's 2026-11-13 confirmation; neither is a new decision.

## CLT-POLICY-Q1: VAT Treatment Rule
Status: CONFIRMED
Decided by: Zia (Project Owner)
Date: 2026-11-13
Outcome: Each center is able to set a default VAT (mode and rate: e.g. percent_of_gross with default bp, or manual) in their center rate profile. On the transaction entry form, this displays as the default % and calculated amount, with staff able to adjust or override either the amount or percentage on each individual transaction.
VAT applies to: Configured per center; adjustable per transaction.
Adviser consulted: Owner business decision; statutory tax applicability remains UNVERIFIED per Rule 15 and subject to local accountant consultation.

## CLT-POLICY-Q2: Net / Final Calculation Definition
Status: CONFIRMED
Decided by: Zia (Project Owner)
Date: 2026-11-13
Outcome: Confirmed formula: net_after_deductions = gross − VAT − commission − business-borne method charge. Display label "Net after deductions" (configurable in admin settings).
Recipient of net: Center business.

## CLT-POLICY-Q3: Commission Deduction Structure
Status: CONFIRMED
Decided by: Zia (Project Owner)
Date: 2026-11-13
Outcome: Each center sets its default commission rate (e.g. 42.00% / 4200 bp) in its center-scoped rate profile. All transaction data is saved immutably with the snapshot rate active at the time of entry. When the center admin changes the rate profile, subsequent transactions apply the new rate without altering historical entries (Hard Rule 4).
Commission base: gross minus VAT (per published center rate profile).
Per-entry override with reason: Allowed.

## CLT-POLICY-Q4: Method Charges Borne Allocation
Status: CONFIRMED
Decided by: Zia (Project Owner)
Date: 2026-11-13
Outcome: The center bears method charges (charges_borne_by = 'business'). The charges are deducted from Net and tracked as center liabilities to the payment method providers. Rates (e.g. bKash 1.15%, card 1.50%) are changeable by each center admin via their published rate profile.


### CLT-D-036: Center suspension is enforced on the tables, not at each call site
- **Date**: 2026-11-15
- **Scope**: Multi-tenancy / `centers.status` / all write paths (Plan 023 §6.3, CLT-T-083)
- **Context**: `centers.status` was written by the super-admin panel and read by nothing, so suspending a center blocked no sign-in, sync or write. The app layer already refuses a withheld center on every request; `rpc_push_sync_op` already refuses a push. Every other write — settlement payments, reconciliation, month close and reopen, rate publishing, configuration — would have needed its own check.
- **Decision**: A `before insert or update` trigger (`fn_center_write_guard`) on the fifteen tenant tables that hold business state refuses a write to a center whose status is not `active`, raising `403 center_suspended` / `403 center_archived` — the same text the push guard uses, so a route that maps it keeps working. Checks at each RPC would rot the first time a new RPC or route appeared; the trigger cannot be skipped by a caller that never passes through a route.
- **Exemptions, each for a reason**: `centers` (reactivation must be possible), `audit_log` (Hard Rule 5 requires the audit row inside the same transaction, so blocking it would turn allowed actions into failures and make a withheld center unauditable), `sync_ops` (bookkeeping for pushes already refused earlier, plus the paused retention sweep), `profiles` and `devices` (the platform must keep managing people and revocation on a withheld center).
- **Deletion is not guarded**: nothing a user does removes a tenant row (entries are immutable, corrections are reversal/supersede rows), and the only deletion paths are the owner-authorised `maintenance_purge_entries` and fixture cleanup. Guarding DELETE broke both while protecting nothing reachable.
- **Foreign keys keep their authority**: a row naming a center that does not exist is left to the FK rather than raising a new code, so the schema's pinned assertions still describe the behaviour.
- **Consequence**: a suspended center accepts no writes from anyone, the platform seat included, which matches the push guard's existing rule. Reads still work for the seat and are stopped for the center's own users by `getCallerContext`.

### CLT-D-039: The entry creator reference admits the platform seat, with a centre guard
- **Date**: 2026-11-16
- **Scope**: Multi-tenancy / `entries.created_by` / `fk_entries_creator` / platform writes (Plan 023 §6.7, CLT-T-086)
- **Context**: `fk_entries_creator` was `(center_id, created_by) -> profiles (center_id, id)`. A `super_admin` has `profiles.center_id` NULL, so no `(<center>, <seat>)` pair can exist: `rpc_push_sync_op` and `rpc_supersede_entry` both admit the seat at their role gate and then the insert is refused by the foreign key. Plan 023 §6.7 states a platform-created entry is a normal entry whose `created_by` is the super-admin profile, so the constraint contradicted the approved design, and it kept step 12's attribution (`created_by_role`, `Platform (Super Admin)`, `actor_role`) unreachable for the very rows it describes.
- **Decision**: `fk_entries_creator` now references `profiles (id)`, which admits a platform profile, and `trg_entries_creator_center` (via `fn_entries_creator_center_guard`) carries the tenant rule the composite key encoded: a creator that belongs to a centre must belong to *this* entry's centre, else `409 entry_creator_center_mismatch`. Only the seat has no centre, and it reaches these writes through SECURITY DEFINER RPCs whose role gates admit it. The constraint keeps its name so existing error mapping and tests still read the same.
- **Rejected alternative**: a nullable `created_by` plus a `platform_authored` flag. It would have lost the creator link entirely and forced every reader (pull join, drawer, audit, exports) to handle a second marker; the seat already exists as a profile, so pointing at it is the smaller change.
- **Consequence**: a platform-authored entry can exist. `20261116000010_push_rpc_seat_authoritative.sql` owns `rpc_push_sync_op` (the seat's allowances and the suspension guard in one body); `20261116000011_platform_entry_creator.sql` owns the creator reference. Proven by `tests/db/seat_push_supersede.test.ts` on a database rebuilt from the migrations: push as the seat returns `ok`, supersede as the seat returns `ok`, and a creator from another centre is still refused.

### CLT-D-040: The app release is one platform row, and the notice informs rather than blocks
- **Date**: 2026-12-13
- **Scope**: Release / `app_releases` / `GET /api/v1/app/version` / `lib/app-version.ts` (student-fees plan Phase 0, SA-CFG-04)
- **Context**: The APK is installed by hand and every later phase changes the app, so a centre on an old build learns about a new one only if the app says so. The super-admin requirements already name a minimum supported version (SA-CFG-04), and nothing was built.
- **Decision**: One platform row (`app_releases`, `platform = 'android'`) holds the newest version, the oldest supported version and the download path. It is not centre data, so it does not live in `app_settings` and no centre admin can set it: `admin_set_app_release` accepts an active `super_admin` with no centre and writes an `app_release.update` audit row. `GET /api/v1/app/version` is public, because an old install must learn this before anyone signs in, and returns only the two versions, the path and the note.
- **Versions compare as numbers**, part by part, in the client (`compareVersions`) and in the database (three-part check constraint, plus the same rule in the RPC). A string comparison would call `1.0.10` older than `1.0.9`.
- **The notice informs; it does not block.** Below the newest version it is dismissible for that version; below the floor it stays and has no dismiss control. The app is not locked out, because a hand-installed build cannot be replaced without a network and the ledger must stay usable offline (Hard Rule 6); the true lock-out case — a snapshot or engine the server refuses — already has the non-dismissible 426 screen.
- **The build version lives in one constant** (`apps/web/src/lib/app-version.ts`), which also feeds the login label, so the two cannot disagree. A new APK means a bumped constant, the file copied into `static/downloads/`, and the same number published from `/admin/super/release`.
- **Consequence**: the seeded row ships with the build that carries this change, so no install is told to update until the next version is published. Proven by `tests/db/app_release.test.ts` (writer, ordering, audit) and `apps/web/tests/api/app-release.test.ts` (public read, seat write, payload guard).

### CLT-D-042: Fee heads carry the money rules; the snapshot shape does not change
- **Date**: 2026-12-14
- **Scope**: Student fees / `fee_heads`, `fee_head_rates`, `entries.student_id` (plan 024, CLT-T-105)
- **Context**: A school fee has its own amount, its own VAT and its own commission per head (owner answer `CLT-D-041` Q5), while the calculation engine in `packages/calc` is unchanged and every installed build carries `ENGINE_VERSION = 1`.
- **Decision**: The head's amount, VAT and commission live in `fee_head_rates` inside the rate profile version. On an entry the server resolves them into the existing `RateSnapshot` fields (`vat`, `commission`) and keeps the method charge from `method_rates`, so `calculateEntry` is called unchanged and no build is locked out. The head identity is stored in `entries.fee_head_id`, not in the snapshot. `gross_poisha` equals the head amount unless a reason is given.
- **Rejected alternative**: a second snapshot shape or a new engine version. Either locks out every installed build for a change that is data, not arithmetic.
- **Consequence**: a head rate is versioned and immutable with its profile, like every other rate. A profile cannot publish until every active head has a row. Proven by `tests/db/students_fee_heads.test.ts`.

### CLT-D-043: Development runs on the hosted project; the throwaway e2e stack is the only local database
- **Date**: 2026-12-14
- **Scope**: Local environment / Docker / `tests/db` / CI (owner decision)
- **Context**: Two local Supabase stacks (`ledger`, `ledger_e2e`) held about 8 GB of images and a 2.0 GB volume. Production already ran on the hosted project. The owner decided local development should use the hosted backend and the local development stack should go. Database tests and Playwright E2E cannot point at hosted: `tests/db` creates and drops a database, and E2E writes entries that the app cannot delete (`CLT-R-029`).
- **Decision**: (1) Remove the `ledger` stack, its volume and the images only it used. (2) Keep the throwaway `e2e/supabase` stack, and use it for database tests as well as E2E. (3) `.env.local` names the hosted project, so `pnpm dev` runs against hosted. (4) `pnpm db:reset` and `db:start`/`db:stop` target the e2e stack (`--workdir e2e`). (5) CI starts the e2e stack instead of the development one.
- **Guards added**, because the development `.env.local` now holds production credentials:
  `tests/db/helpers/test-db.ts` refuses a non-loopback server for its create/drop path;
  `tests/db/bootstrap.test.ts` refuses a non-loopback database;
  `scripts/bootstrap.ts` refuses a remote target unless `BOOTSTRAP_ALLOW_REMOTE=1` is set
  (the production runbook step sets it deliberately). `seed-recon-month.ts` already refused non-local hosts.
- **Consequences**: `pnpm test` needs `pnpm db:start` first. A developer's local writes go to the hosted ledger, so test data must never be entered there. The 2.0 GB development volume was deleted after a verified dump (`~/clt-local-backups/ledger-local-2026-12-14.sql.gz`, restored 16 entries / 3 centers / 5 profiles).

### CLT-D-044: Development runs on a hosted staging project, not production
- **Date**: 2026-12-14
- **Scope**: Environments / `.env.local` / `.env.live-e2e` / Supabase CLI / E2E credentials (owner decision)
- **Context**: `CLT-D-043` moved development onto hosted Supabase, which at the time was the production project. Every local write, and every script that reads `.env.local`, could reach the real ledger. The live sweep also carried a production super-admin password and TOTP secret in plaintext.
- **Decision**: (1) Create `cosmo-ledger-staging` (`cdesmsdogwlvsyhfcabt`, `ap-northeast-1`, free plan) and point `.env.local` at it. (2) `clt-demo` is paused while staging exists, because a free-plan account holds two active projects and paused projects do not count. (3) Run the schema with an explicit `supabase db push --db-url` and seed one synthetic centre (`STG`). (4) Keep the CLI unlinked; linking needs an interactive `supabase login`. (5) `.env.live-e2e` holds staging accounts only. (6) Rotate the production super-admin password and delete its exposed TOTP factor. (7) Split the Vercel `payment-ledger-track` variables by target: Production keeps the production project, Preview and Development get the staging project.
- **Rejected alternatives**: a paid plan (owner refused extra cost), and copying production data into staging (staging is synthetic only).
- **Consequences**: production credentials exist only in `.env.production`; local development cannot reach production without a deliberate edit. Vercel Preview and Development now carry staging credentials only (applied 2026-12-14, `docs/LOCAL_SUPABASE_REMOVAL_REPORT.md` §12). The demo site is offline while staging exists. The production seat must re-enrol TOTP. The throwaway e2e stack clears `BOOTSTRAP_CENTER_*` before bootstrapping, so a developer's staging seed cannot displace the MHK/RMP fixtures. Evidence: `docs/LOCAL_SUPABASE_REMOVAL_REPORT.md`.
