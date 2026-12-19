#!/usr/bin/env tsx
/**
 * CLT-T-096 — build the public demo centre (docs/DEMO_ENVIRONMENT_PLAN.md §1, §2).
 *
 * Everything here goes through the application's own routines: `rpc_create_center`
 * provisions the centre, its methods, its four payables and its first rate profile;
 * `create_or_update_draft_rate_profile` + `publish_rate_profile` set 40% commission
 * and 1.15% bKash; `rpc_push_sync_op` files the twelve sample entries, so audit,
 * server_seq, settlement generation and the append-only triggers all behave exactly
 * as they do for a real centre. Nothing is inserted into `entries` directly.
 *
 * Idempotent. Running it twice does not file a second copy of anything: entries are
 * matched on their `DEMO-nn` transaction reference, the statement on its month.
 *
 * Safety, because this can erase a real ledger if misconfigured:
 *   - it reads `DEMO_DATABASE_URL` only, never `DATABASE_URL`, so it has no default
 *     that could point at development;
 *   - it refuses unless `DEMO_PROJECT_REF` appears in that connection string;
 *   - it refuses a database that does not hold exactly the one DEMO center, because
 *     the reset's `delete from` statements are not center-scoped;
 *   - it never prints the host, the project ref, the keys or any email.
 *
 * `DEMO_LOCAL_STACK=1` turns the ref allowlist off for the local throwaway stack in
 * `e2e/supabase` (docs/DEMO_ENVIRONMENT_PLAN.md §2.5a). It is refused on a CI runner
 * and it only accepts a loopback database on the isolated stack's port, so neither a
 * workflow nor a hosted project can reach the ledger through it.
 *
 * Connection note (plan §0): the direct Supabase host is IPv6-only and GitHub's
 * runners are IPv4, so this expects the **Session pooler** URL
 * (`postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres`).
 *
 * Usage: pnpm demo:seed
 */
import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import pg from 'pg';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
  calculateEntry,
  ENGINE_VERSION,
  type RateSnapshot,
} from '../../packages/calc/src/index.ts';
import { computeJcsSha256 } from '../../apps/web/src/lib/sync/canonical.ts';

const { Client } = pg;

/**
 * Loads `.env.local` and `.env` for the CLI entrypoints only. Importing this module
 * (tests, `reset.ts`) must not mutate `process.env`, because DB tests read
 * `DATABASE_URL` and an import-time load would point them at a hosted project.
 */
export function loadDemoEnv(): void {
  dotenv.config({ path: path.resolve(process.cwd(), '.env.local') });
  dotenv.config({ path: path.resolve(process.cwd(), '.env') });
}

/** Same fixed UUID scripts/seed-recon-month.ts uses, so repeat runs share a device. */
const FIXTURE_DEVICE_ID = '00000000-0000-4000-8000-000000000001';

const CENTER_CODE = 'DEMO';
const CENTER_NAME = 'Demo Center';
const RUNNER_EMAIL = 'demo-runner@cosmoledger.demo';
/** Plan 027 §5: fixed demo franchisor account (head office) for the DEMO center. */
export const DEMO_FRANCHISOR_EMAIL = 'franchisor@cosmoledger.demo';
const DEMO_FRANCHISOR_NAME = 'Demo Franchisor';

/** The hand-run escape hatch. Named after what it targets, not after what it skips. */
export const LOCAL_STACK_FLAG = 'DEMO_LOCAL_STACK';
/** `e2e/supabase` (scripts/e2e/isolated-stack.ts) and the development stack. */
const LOCAL_STACK_DB_PORT = '54342';
const DEV_DB_PORT = '54322';

export interface DemoConfig {
  databaseUrl: string;
  supabaseUrl: string;
  serviceKey: string;
  ownerEmail: string;
  ownerPassword: string;
  /** True only for a hand-run against `e2e/supabase` on loopback. */
  localStack: boolean;
}

/**
 * The twelve tour entries, unchanged from marketing/tour/capture-tour.spec.ts, so the
 * demo site and the capture kit show the same ledger. `method` is the payment method
 * code that `rpc_create_center` provisions.
 */
const SEED_ENTRIES: Array<{ method: string; gross: string; name: string; ref?: string }> = [
  { method: 'cash', gross: '3000.00', name: 'Nusrat J.' },
  { method: 'bkash', gross: '4200.00', name: 'Tanvir H.', ref: 'BK7A91C2' },
  { method: 'visa', gross: '6500.00', name: 'Sadia R.', ref: 'VS20931' },
  { method: 'cash', gross: '2800.00', name: 'Mehedi A.' },
  { method: 'bkash', gross: '3600.00', name: 'Farzana K.', ref: 'BK4C77D1' },
  { method: 'mastercard', gross: '5400.00', name: 'Imran S.', ref: 'MC88120' },
  { method: 'bkash', gross: '4800.00', name: 'Rafi T.', ref: 'BK1D02E9' },
  { method: 'cash', gross: '3300.00', name: 'Anika M.' },
  { method: 'visa', gross: '7000.00', name: 'Shakib N.', ref: 'VS55012' },
  { method: 'bkash', gross: '2500.00', name: 'Lamia P.', ref: 'BK9F31A6' },
  { method: 'cash', gross: '3900.00', name: 'Arif D.' },
  { method: 'bkash', gross: '5200.00', name: 'Tasnim B.', ref: 'BK2E64B8' },
];

/**
 * Plan 024 §7 step 13: the demo's fee schedule and its fiction students. Every name and
 * phone number here is invented for the public demo; no real student data is used.
 */
const DEMO_FEE_SCHEDULE: Array<{ code: string; amount: string }> = [
  { code: 'ADMISSION', amount: '1000.00' },
  { code: 'TUITION_1', amount: '2000.00' },
  { code: 'TUITION_2', amount: '2500.00' },
  { code: 'HALF_1', amount: '1100.00' },
  { code: 'HALF_2', amount: '1400.00' },
];

const DEMO_STUDENTS: Array<{ name: string; guardian: string; phone: string; plan: string }> = [
  { name: 'Ayesha Rahman', guardian: 'Kamal Rahman', phone: '01711000001', plan: 'TUITION_1' },
  { name: 'Rafid Hasan', guardian: 'Nazma Hasan', phone: '01711000002', plan: 'TUITION_2' },
  { name: 'Sumaiya Akter', guardian: 'Jashim Uddin', phone: '01711000003', plan: 'TUITION_1' },
  { name: 'Tahmid Chowdhury', guardian: 'Shirin Chowdhury', phone: '01711000004', plan: 'HALF_1' },
  { name: 'Nusrat Jahan', guardian: 'Moinul Islam', phone: '01711000005', plan: 'TUITION_2' },
  { name: 'Fahim Reza', guardian: 'Rehana Reza', phone: '01711000006', plan: 'HALF_2' },
];

const DEMO_FRANCHISE_CODE = 'DEMO1';

/**
 * Plan 026 §5: synthetic demo operating expenses. Each row uses a deterministic
 * UUID derived from its `DEMO-EXP-nn` reference so repeat seeds never duplicate it.
 */
const DEMO_EXPENSES: Array<{
  ref: string;
  headCode: string;
  method: string;
  amount: string;
  vat: string;
  remark: string;
}> = [
  {
    ref: 'DEMO-EXP-01',
    headCode: 'rent',
    method: 'cash',
    amount: '8500.00',
    vat: '0.00',
    remark: 'Monthly center rent (sample)',
  },
  {
    ref: 'DEMO-EXP-02',
    headCode: 'electricity',
    method: 'bkash',
    amount: '1850.00',
    vat: '150.00',
    remark: 'Electricity bill (sample)',
  },
  {
    ref: 'DEMO-EXP-03',
    headCode: 'wasa',
    method: 'cash',
    amount: '720.00',
    vat: '0.00',
    remark: 'WASA water bill (sample)',
  },
];

/** Stable UUID v4-shaped id derived from a label (no random source). */
function deterministicUuid(label: string): string {
  const hash = crypto.createHash('sha256').update(`clt-demo-expense:${label}`).digest('hex');
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

/** Step names only: the Action log is public (plan §3.4). */
function step(name: string): void {
  console.log(`== ${name}`);
}

function count(name: string, value: number): void {
  console.log(`   ${name}: ${value}`);
}

/**
 * Any error text is funnelled through here before it is printed. pg and GoTrue can put
 * a host, a project ref or an address in `message`; the public log keeps only the code.
 */
export function safeError(error: unknown): string {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code ?? '')
      : '';
  const message = error instanceof Error ? error.message : String(error);
  if (code) return `code ${code}`;
  const scrubbed = message
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '<address>')
    .replace(/postgres(?:ql)?:\/\/\S+/g, '<connection>')
    .replace(/https?:\/\/\S+/g, '<url>')
    .replace(/[0-9a-f]{20,}/gi, '<id>');
  return scrubbed.slice(0, 200);
}

/**
 * Why this is shaped the way it is: the ref allowlist is the only thing standing
 * between a mistyped connection string and the production ledger. An override that
 * merely skips it would be a loaded gun, so this one also pins the target — loopback
 * only, the isolated stack's port only — and refuses on a CI runner outright.
 */
function assertLocalStackTarget(databaseUrl: string, env: NodeJS.ProcessEnv): void {
  // Belt: the workflows never set the flag. Braces: a workflow that sets it fails
  // here, before any connection is opened.
  if (env.GITHUB_ACTIONS || env.CI) {
    throw new Error(`${LOCAL_STACK_FLAG} is a hand-run override; it is refused in CI`);
  }

  let url: URL;
  try {
    url = new URL(databaseUrl);
  } catch {
    throw new Error(`${LOCAL_STACK_FLAG} needs a plain postgres URL`);
  }
  const host = url.hostname;
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1' && host !== '[::1]') {
    throw new Error(
      `${LOCAL_STACK_FLAG} refuses a non-loopback host; the local stack is 127.0.0.1`,
    );
  }
  if (url.port === DEV_DB_PORT) {
    throw new Error(`${LOCAL_STACK_FLAG} refuses the development database port`);
  }
  if (url.port !== LOCAL_STACK_DB_PORT) {
    throw new Error(`${LOCAL_STACK_FLAG} needs the isolated stack on port ${LOCAL_STACK_DB_PORT}`);
  }

  // Loud on purpose: this run is not covered by the project-ref allowlist.
  console.warn('');
  console.warn('!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!');
  console.warn(`!!! ${LOCAL_STACK_FLAG}=1 — THE DEMO PROJECT-REF ALLOWLIST IS OFF          !!!`);
  console.warn(`!!! Target is pinned to loopback:${LOCAL_STACK_DB_PORT} (e2e/supabase only). !!!`);
  console.warn('!!! Never a hosted project. Unset the variable to restore the check.     !!!');
  console.warn('!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!');
  console.warn('');
}

export function readConfig(env: NodeJS.ProcessEnv = process.env): DemoConfig {
  const databaseUrl = env.DEMO_DATABASE_URL ?? '';
  const supabaseUrl = env.DEMO_SUPABASE_URL ?? '';
  const serviceKey = env.DEMO_SERVICE_ROLE_KEY ?? '';
  const projectRef = env.DEMO_PROJECT_REF ?? '';
  const ownerEmail = env.DEMO_OWNER_EMAIL ?? 'demo-owner@cosmoledger.demo';
  const ownerPassword = env.DEMO_OWNER_PASSWORD ?? 'DemoLedger2026';
  const flag = env[LOCAL_STACK_FLAG] ?? '';
  const localStack = flag !== '' && flag !== '0';

  const missing = [
    ['DEMO_DATABASE_URL', databaseUrl],
    ['DEMO_SUPABASE_URL', supabaseUrl],
    ['DEMO_SERVICE_ROLE_KEY', serviceKey],
    // A local run has no project ref; the allowlist it feeds is off anyway.
    ...(localStack ? [] : [['DEMO_PROJECT_REF', projectRef]]),
  ]
    .filter(([, value]) => !value)
    .map(([name]) => name);
  if (missing.length > 0) {
    // Names, never values.
    throw new Error(`missing demo settings: ${missing.join(', ')}`);
  }

  if (localStack) {
    assertLocalStackTarget(databaseUrl, env);
  } else {
    // The whole point of asking for the ref separately: a copied production URL is
    // caught here instead of erasing the real ledger.
    if (!databaseUrl.includes(projectRef)) {
      throw new Error('DEMO_DATABASE_URL does not belong to DEMO_PROJECT_REF; refusing to run');
    }
    // The direct host is IPv6-only; a runner that resolves it writes nowhere and the
    // failure looks like a credential problem. Say the real cause (no host printed).
    if (!databaseUrl.includes('pooler.supabase.com')) {
      throw new Error(
        'DEMO_DATABASE_URL is not a Session pooler URL; the direct Supabase host is IPv6-only',
      );
    }
  }

  return { databaseUrl, supabaseUrl, serviceKey, ownerEmail, ownerPassword, localStack };
}

/**
 * The wipe deletes rows from tables that carry no center predicate, so only a
 * database holding the one DEMO center is a demo database. An empty database is
 * allowed (the first seed creates that center); anything else is a real ledger.
 */
export async function assertDemoDatabase(
  client: pg.Client,
): Promise<{ centers: number; code: string | null }> {
  const total = await client.query<{ n: number }>(`select count(*)::int as n from centers`);
  const centers = Number(total.rows[0]?.n ?? 0);
  if (centers > 1) {
    throw new Error(
      `refusing to run: the database holds ${centers} centers; the demo carries exactly one (${CENTER_CODE})`,
    );
  }
  if (centers === 0) return { centers, code: null };

  const first = await client.query<{ code: string }>(`select code from centers limit 1`);
  const code = first.rows[0]?.code ?? null;
  if (code !== CENTER_CODE) {
    throw new Error(
      `refusing to run: the only center is not ${CENTER_CODE}; this is not the demo database`,
    );
  }
  return { centers, code };
}

function dhakaToday(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Dhaka',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function dhakaMonthStart(): string {
  return `${dhakaToday().slice(0, 7)}-01`;
}

/** First day of the month after the current Asia/Dhaka month. */
function nextMonthStart(): string {
  const [yearPart, monthPart] = dhakaToday().slice(0, 7).split('-');
  const year = Number(yearPart);
  const month = Number(monthPart);
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  return `${String(nextYear).padStart(4, '0')}-${String(nextMonth).padStart(2, '0')}-01`;
}

function poisha(decimal: string): bigint {
  const [whole, fraction = ''] = decimal.split('.');
  return BigInt(whole ?? '0') * 100n + BigInt((fraction + '00').slice(0, 2));
}

async function adminClient(config: DemoConfig): Promise<SupabaseClient> {
  return createClient(config.supabaseUrl, config.serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

async function findAuthUserByEmail(
  admin: SupabaseClient,
  email: string,
): Promise<{ id: string } | null> {
  for (let page = 1; page <= 20; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw error;
    const users = data?.users ?? [];
    const match = users.find((u) => u.email?.toLowerCase() === email.toLowerCase());
    if (match) return { id: match.id };
    if (users.length < 200) return null;
  }
  return null;
}

/**
 * The platform seat that `rpc_create_center` requires (its only caller check is
 * `role = 'super_admin'` on an active profile with a NULL center; the second factor
 * lives in the route layer, not the RPC, so a script does not need it).
 *
 * Plan item 2 chose: create it for the run, then delete it. `audit_log.actor`
 * references `profiles` without a cascade, so if the delete is refused because the
 * RPC audited the creation, the approved fallback applies: keep the seat but rotate
 * its password to a fresh random value that is never stored or printed.
 */
async function ensureRunnerSeat(
  client: pg.Client,
  admin: SupabaseClient,
): Promise<{ id: string; created: boolean }> {
  const existing = await client.query<{ id: string }>(
    `select id from profiles where role = 'super_admin' and center_id is null order by created_at limit 1`,
  );
  if (existing.rowCount && existing.rows[0]) return { id: existing.rows[0].id, created: false };

  const { data, error } = await admin.auth.admin.createUser({
    email: RUNNER_EMAIL,
    password: crypto.randomBytes(32).toString('base64url'),
    email_confirm: true,
    app_metadata: { role: 'super_admin', full_name: 'Demo Runner' },
  });
  if (error || !data?.user) throw error ?? new Error('runner seat was not created');

  for (let attempt = 0; attempt < 10; attempt++) {
    const profile = await client.query<{ id: string }>(`select id from profiles where id = $1`, [
      data.user.id,
    ]);
    if (profile.rowCount) return { id: data.user.id, created: true };
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error('runner seat has no profile row');
}

async function retireRunnerSeat(
  admin: SupabaseClient,
  seat: { id: string; created: boolean },
): Promise<'deleted' | 'kept'> {
  if (!seat.created) return 'kept';
  const { error } = await admin.auth.admin.deleteUser(seat.id);
  if (!error) return 'deleted';
  // Fallback: a random password nobody holds, not written anywhere.
  await admin.auth.admin.updateUserById(seat.id, {
    password: crypto.randomBytes(32).toString('base64url'),
  });
  return 'kept';
}

async function ensureCenter(
  client: pg.Client,
  seatId: string,
  config: DemoConfig,
): Promise<string> {
  const found = await client.query<{ id: string; franchise_code: string | null }>(
    `select id, franchise_code from centers where code = $1`,
    [CENTER_CODE],
  );
  if (found.rowCount && found.rows[0]) {
    // Plan 024 §5 decision 3: the demo center ID comes from the seed. Setting it once
    // is allowed; changing it later is refused by the immutability trigger.
    if (!found.rows[0].franchise_code) {
      await client.query(`update centers set franchise_code = $2 where id = $1`, [
        found.rows[0].id,
        DEMO_FRANCHISE_CODE,
      ]);
    }
    return found.rows[0].id;
  }

  await client.query(
    `select rpc_create_center($1::uuid, $2, $3, $4, null, null, $5, $6, $7, $8, $9)`,
    [
      seatId,
      CENTER_CODE,
      CENTER_NAME,
      CENTER_NAME,
      'House 1, Road 1, Dhanmondi, Dhaka',
      '+8801700000000',
      config.ownerEmail,
      'Demo Owner',
      DEMO_FRANCHISE_CODE,
    ],
  );

  const created = await client.query<{ id: string }>(`select id from centers where code = $1`, [
    CENTER_CODE,
  ]);
  if (!created.rowCount || !created.rows[0]) throw new Error('center was not created');
  return created.rows[0].id;
}

async function ensureOwner(
  client: pg.Client,
  admin: SupabaseClient,
  centerId: string,
  config: DemoConfig,
): Promise<string> {
  const existingUser = await findAuthUserByEmail(admin, config.ownerEmail);
  let userId = existingUser?.id;

  if (userId) {
    const { error } = await admin.auth.admin.updateUserById(userId, {
      password: config.ownerPassword,
      email_confirm: true,
      app_metadata: { role: 'owner', center_id: centerId, full_name: 'Demo Owner' },
    });
    if (error) throw error;
  } else {
    const { data, error } = await admin.auth.admin.createUser({
      email: config.ownerEmail,
      password: config.ownerPassword,
      email_confirm: true,
      app_metadata: { role: 'owner', center_id: centerId, full_name: 'Demo Owner' },
    });
    if (error || !data?.user) throw error ?? new Error('demo owner was not created');
    userId = data.user.id;
  }

  await client.query(
    `update profiles set role = 'owner', center_id = $2, active = true, full_name = 'Demo Owner'
     where id = $1`,
    [userId, centerId],
  );

  const owner = await client.query<{ id: string }>(
    `select id from profiles where center_id = $1 and role = 'owner' and active limit 1`,
    [centerId],
  );
  if (!owner.rowCount || !owner.rows[0]) throw new Error('demo owner profile is missing');
  return owner.rows[0].id;
}

/**
 * Plan 024 §8.3: the demo schedule, one row per active head. The seed writes it as demo
 * data; a real center sets the same rows on the rates screen.
 */
async function demoHeadRates(
  client: pg.Client,
  centerId: string,
): Promise<
  Array<{
    fee_head_id: string;
    amount_poisha: number;
    vat_mode: string;
    vat_bp: number;
    vat_poisha: number;
    commission_bp: number;
  }>
> {
  const heads = await client.query<{ id: string; code: string }>(
    `select id, code from fee_heads where center_id = $1 and active order by sort_order`,
    [centerId],
  );
  const amountByCode = new Map(DEMO_FEE_SCHEDULE.map((row) => [row.code, row.amount]));
  return heads.rows.map((head) => ({
    fee_head_id: head.id,
    amount_poisha: Number(poisha(amountByCode.get(head.code) ?? '0.00')),
    vat_mode: 'manual',
    vat_bp: 0,
    vat_poisha: 0,
    commission_bp: 4000,
  }));
}

async function writeDemoHeadRates(
  client: pg.Client,
  centerId: string,
  profileId: string,
  rates: Awaited<ReturnType<typeof demoHeadRates>>,
): Promise<void> {
  for (const rate of rates) {
    await client.query(
      `insert into fee_head_rates (
         center_id, rate_profile_id, fee_head_id, amount_poisha, vat_mode, vat_bp, vat_poisha, commission_bp
       ) values ($1, $2, $3, $4, $5, $6, $7, $8)
       on conflict (rate_profile_id, fee_head_id) do update set
         amount_poisha = excluded.amount_poisha,
         vat_mode = excluded.vat_mode,
         vat_bp = excluded.vat_bp,
         vat_poisha = excluded.vat_poisha,
         commission_bp = excluded.commission_bp`,
      [
        centerId,
        profileId,
        rate.fee_head_id,
        rate.amount_poisha,
        rate.vat_mode,
        rate.vat_bp,
        rate.vat_poisha,
        rate.commission_bp,
      ],
    );
  }
}

/**
 * 40% commission on gross and 1.15% bKash (plan §1). `rpc_create_center` writes
 * version 1 at 42% effective the day the centre was created, and a published profile
 * is immutable, so on the very first seed the one row dated today is corrected in
 * place with the same disable/verify pattern the purge routine uses. Every later
 * reset publishes a new version dated the 1st, which has no such conflict.
 */
async function ensureRates(
  client: pg.Client,
  centerId: string,
  ownerId: string,
): Promise<{ profileId: string; version: number }> {
  const latest = await client.query<{
    id: string;
    version: number;
    effective_from: string;
    commission_bp: number;
  }>(
    `select id, version, effective_from::text as effective_from, commission_bp
     from rate_profiles where center_id = $1 and status = 'published'
     order by effective_from desc, version desc limit 1`,
    [centerId],
  );
  const current = latest.rows[0];
  if (!current) throw new Error('center has no published rate profile');
  const headRates = await demoHeadRates(client, centerId);
  if (current.commission_bp === 4000) {
    // The first seed leaves the five heads at zero (rpc_create_center writes the day-zero
    // rows), so the tour needs the demo amounts written here.
    await writeDemoHeadRates(client, centerId, current.id, headRates);
    return { profileId: current.id, version: current.version };
  }

  const today = dhakaToday();
  if (current.effective_from === today) {
    await client.query('alter table rate_profiles disable trigger user');
    try {
      await client.query(
        `update rate_profiles
         set commission_bp = 4000, commission_base = 'gross', vat_mode = 'manual', vat_bp = 0
         where id = $1 and center_id = $2`,
        [current.id, centerId],
      );
    } finally {
      await client.query('alter table rate_profiles enable trigger user');
    }
    // `tgenabled` is on pg_trigger, not pg_class (see scripts/demo/reset.ts).
    const verified = await client.query<{ enabled: boolean }>(
      `select coalesce(bool_and(tgenabled = 'O'), true) as enabled
       from pg_trigger where tgrelid = 'rate_profiles'::regclass and not tgisinternal`,
    );
    if (verified.rows[0]?.enabled !== true)
      throw new Error('rate_profiles triggers not re-enabled');
    await writeDemoHeadRates(client, centerId, current.id, headRates);
    return { profileId: current.id, version: current.version };
  }

  const rates = await client.query<{ method_id: string; charge_bp: number }>(
    `select method_id, charge_bp from method_rates where rate_profile_id = $1`,
    [current.id],
  );
  // Plan 024 §8.3: publication refuses a draft that does not cover all five heads, so
  // the head rates travel with the draft that replaces this one.
  const draft = await client.query<{ id: string }>(
    `select create_or_update_draft_rate_profile($1::uuid, null, $2::date, 'manual', 0, 'gross', 4000, $3::jsonb, $4::uuid, $5::jsonb) as id`,
    [centerId, today, JSON.stringify(rates.rows), ownerId, JSON.stringify(headRates)],
  );
  const draftId = draft.rows[0]?.id;
  if (!draftId) throw new Error('draft rate profile was not created');
  await client.query(`select publish_rate_profile($1::uuid, $2::uuid, $3::uuid)`, [
    centerId,
    draftId,
    ownerId,
  ]);

  await writeDemoHeadRates(client, centerId, draftId, headRates);

  const published = await client.query<{ version: number }>(
    `select version from rate_profiles where id = $1`,
    [draftId],
  );
  return { profileId: draftId, version: published.rows[0]?.version ?? 0 };
}

async function resolvedMethod(
  client: pg.Client,
  profileId: string,
  centerId: string,
  code: string,
): Promise<{ id: string; chargeBp: number }> {
  const method = await client.query<{ id: string; charge_bp: number }>(
    `select pm.id, mr.charge_bp
     from payment_methods pm
     join method_rates mr on mr.method_id = pm.id and mr.rate_profile_id = $1
     where pm.center_id = $2 and pm.code = $3 and pm.active
     limit 1`,
    [profileId, centerId, code],
  );
  const row = method.rows[0];
  if (!row) throw new Error(`method ${code} is not provisioned under this rate profile`);
  return { id: row.id, chargeBp: row.charge_bp };
}

async function ensureEntries(
  client: pg.Client,
  centerId: string,
  ownerId: string,
  profile: { profileId: string; version: number },
): Promise<{ filed: number; already: number }> {
  const profileRow = await client.query<{
    vat_mode: RateSnapshot['vat']['mode'];
    vat_bp: number;
    commission_base: RateSnapshot['commission']['base'];
    charges_borne_by: RateSnapshot['chargesBorneBy'];
  }>(
    `select vat_mode, vat_bp, commission_base, charges_borne_by from rate_profiles where id = $1`,
    [profile.profileId],
  );
  const p = profileRow.rows[0];
  if (!p) throw new Error('rate profile vanished');

  const entryDate = dhakaToday();
  let filed = 0;
  let already = 0;

  for (const [index, seed] of SEED_ENTRIES.entries()) {
    const txnRef = `DEMO-${String(index + 1).padStart(2, '0')}`;
    const exists = await client.query<{ id: string }>(
      `select id from entries where center_id = $1 and txn_ref = $2 limit 1`,
      [centerId, txnRef],
    );
    if (exists.rowCount) {
      already++;
      continue;
    }

    const method = await resolvedMethod(client, profile.profileId, centerId, seed.method);
    const grossPoisha = poisha(seed.gross);
    const snapshot: RateSnapshot = {
      rateProfileId: profile.profileId,
      version: profile.version,
      engineVersion: ENGINE_VERSION,
      vat: { mode: p.vat_mode, bp: p.vat_bp },
      commission: { bp: 4000, base: p.commission_base },
      chargeBp: method.chargeBp,
      chargesBorneBy: p.charges_borne_by,
      rounding: 'half_up',
    };
    const calc = calculateEntry({
      grossPoisha,
      snapshot,
      vatInputPoisha: p.vat_mode === 'manual' ? 0n : undefined,
    });

    const entryId = crypto.randomUUID().toLowerCase();
    const clientCreatedAt = new Date().toISOString();
    const payload = {
      id: entryId,
      entryId,
      entryDate,
      customerName: seed.name,
      subQty: 1,
      subDescription: 'Demo sample entry',
      methodId: method.id,
      grossPoisha: grossPoisha.toString(),
      snapshot,
      rateSnapshot: snapshot,
      vatInputPoisha: p.vat_mode === 'manual' ? '0' : null,
      vatOverridePoisha: null,
      commissionOverridePoisha: null,
      vatPoisha: calc.vatPoisha.toString(),
      commissionPoisha: calc.commissionPoisha.toString(),
      chargePoisha: calc.chargePoisha.toString(),
      businessChargePoisha: calc.businessChargePoisha.toString(),
      customerChargePoisha: calc.customerChargePoisha.toString(),
      netPoisha: calc.netAfterDeductionsPoisha.toString(),
      netAfterDeductionsPoisha: calc.netAfterDeductionsPoisha.toString(),
      txnRef: seed.ref ?? txnRef,
      notes: 'Sample entry for the public demo.',
      rateProfileId: profile.profileId,
    };

    const serverHash = await computeJcsSha256({
      type: 'create_entry',
      payload,
      supersedesRejectedOpId: null,
      clientCreatedAt,
      maxKnownRateVersion: profile.version,
    });
    const op = {
      opId: crypto.randomUUID().toLowerCase(),
      type: 'create_entry',
      payload,
      clientCreatedAt,
      payloadHash: serverHash,
      serverHash,
      maxKnownRateVersion: profile.version,
    };

    // Current signature (20261116000010): center, device, caller, role, ops.
    const pushed = await client.query<{ result: unknown }>(
      `select rpc_push_sync_op($1::uuid, $2, $3::uuid, 'owner'::user_role, $4::jsonb) as result`,
      [centerId, FIXTURE_DEVICE_ID, ownerId, JSON.stringify([op])],
    );
    const result = pushed.rows[0]?.result as
      { results?: Array<{ status?: string; reason?: string }> } | undefined;
    const first = result?.results?.[0];
    if (first?.status !== 'ok') {
      throw new Error(`entry ${index + 1} was rejected: ${first?.reason ?? 'unknown'}`);
    }
    filed++;
  }

  return { filed, already };
}

interface SeedStudent {
  id: string;
  name: string;
  headId: string;
  headCode: string;
}

/**
 * Plan 024 §7 step 13: six fiction students with different tuition plans, filed through
 * `admin_manage_student` so the roll number, the audit row and the tenant scope are the
 * same as a real registration.
 */
async function ensureStudents(
  client: pg.Client,
  centerId: string,
  ownerId: string,
): Promise<SeedStudent[]> {
  const students: SeedStudent[] = [];
  const enrolledOn = dhakaMonthStart();

  for (const seed of DEMO_STUDENTS) {
    const head = await client.query<{ id: string }>(
      `select id from fee_heads where center_id = $1 and code = $2`,
      [centerId, seed.plan],
    );
    const headId = head.rows[0]?.id;
    if (!headId) throw new Error(`fee head ${seed.plan} is missing`);

    const existing = await client.query<{ id: string }>(
      `select id from students where center_id = $1 and guardian_phone_1 = $2 limit 1`,
      [centerId, seed.phone],
    );

    let id = existing.rows[0]?.id;
    if (!id) {
      id = crypto.randomUUID().toLowerCase();
      await client.query(
        `select admin_manage_student($1::uuid, $2::uuid, 'create', $3::uuid, $4::jsonb)`,
        [
          ownerId,
          centerId,
          id,
          JSON.stringify({
            name: seed.name,
            guardianName: seed.guardian,
            guardianPhone1: seed.phone,
            tuitionFeeHeadId: headId,
            enrolledOn,
          }),
        ],
      );
    }

    students.push({ id, name: seed.name, headId, headCode: seed.plan });
  }

  return students;
}

/**
 * Plan 024 §7 step 13: an admission fee and this month's tuition for every demo student.
 * The push is the same `rpc_push_sync_op` path as a device, so the server re-derives the
 * snapshot from the head rate and refuses a mismatch here, before the tour sees it.
 */
async function ensureFeeEntries(
  client: pg.Client,
  centerId: string,
  ownerId: string,
  profile: { profileId: string; version: number },
  students: SeedStudent[],
): Promise<{ filed: number; already: number }> {
  const profileRow = await client.query<{
    commission_base: RateSnapshot['commission']['base'];
    charges_borne_by: RateSnapshot['chargesBorneBy'];
  }>(`select commission_base, charges_borne_by from rate_profiles where id = $1`, [
    profile.profileId,
  ]);
  const p = profileRow.rows[0];
  if (!p) throw new Error('rate profile vanished');

  const admission = DEMO_FEE_SCHEDULE.find((row) => row.code === 'ADMISSION')?.amount ?? '0.00';
  const amountByCode = new Map(DEMO_FEE_SCHEDULE.map((row) => [row.code, row.amount]));
  const periodMonth = dhakaMonthStart();
  const entryDate = dhakaToday();
  let filed = 0;
  let already = 0;

  for (const [index, student] of students.entries()) {
    const jobs = [
      { headCode: 'ADMISSION', period: null as string | null, gross: admission },
      {
        headCode: student.headCode,
        period: periodMonth,
        gross: amountByCode.get(student.headCode) ?? '0.00',
      },
    ];

    for (const [jobIndex, job] of jobs.entries()) {
      const txnRef = `DEMO-FEE-${index + 1}-${jobIndex + 1}`;
      const exists = await client.query<{ id: string }>(
        `select id from entries where center_id = $1 and txn_ref = $2 limit 1`,
        [centerId, txnRef],
      );
      if (exists.rowCount) {
        already++;
        continue;
      }

      const head = await client.query<{
        id: string;
        name: string;
        amount_poisha: string;
        vat_mode: RateSnapshot['vat']['mode'];
        vat_bp: number;
        vat_poisha: string;
        commission_bp: number;
      }>(
        `select fh.id, fh.name, fhr.amount_poisha::text, fhr.vat_mode, fhr.vat_bp,
                fhr.vat_poisha::text, fhr.commission_bp
         from fee_heads fh
         join fee_head_rates fhr on fhr.fee_head_id = fh.id and fhr.rate_profile_id = $2
         where fh.center_id = $1 and fh.code = $3 limit 1`,
        [centerId, profile.profileId, job.headCode],
      );
      const headRow = head.rows[0];
      if (!headRow) throw new Error(`head rate for ${job.headCode} is missing`);

      const method = await resolvedMethod(
        client,
        profile.profileId,
        centerId,
        index % 2 === 0 ? 'cash' : 'bkash',
      );
      const grossPoisha = poisha(job.gross);
      const snapshot: RateSnapshot = {
        rateProfileId: profile.profileId,
        version: profile.version,
        engineVersion: ENGINE_VERSION,
        vat: {
          mode: headRow.vat_mode,
          bp: headRow.vat_mode === 'manual' ? 0 : headRow.vat_bp,
        },
        commission: { bp: headRow.commission_bp, base: p.commission_base },
        chargeBp: method.chargeBp,
        chargesBorneBy: p.charges_borne_by,
        rounding: 'half_up',
      };
      const calc = calculateEntry({
        grossPoisha,
        snapshot,
        vatInputPoisha: headRow.vat_mode === 'manual' ? BigInt(headRow.vat_poisha) : undefined,
      });

      const entryId = crypto.randomUUID().toLowerCase();
      const clientCreatedAt = new Date().toISOString();
      const payload = {
        id: entryId,
        entryId,
        entryDate,
        customerName: student.name,
        subQty: 1,
        subDescription: headRow.name,
        methodId: method.id,
        grossPoisha: grossPoisha.toString(),
        snapshot,
        rateSnapshot: snapshot,
        vatInputPoisha: headRow.vat_mode === 'manual' ? headRow.vat_poisha : null,
        vatOverridePoisha: null,
        commissionOverridePoisha: null,
        vatPoisha: calc.vatPoisha.toString(),
        commissionPoisha: calc.commissionPoisha.toString(),
        chargePoisha: calc.chargePoisha.toString(),
        businessChargePoisha: calc.businessChargePoisha.toString(),
        customerChargePoisha: calc.customerChargePoisha.toString(),
        netPoisha: calc.netAfterDeductionsPoisha.toString(),
        netAfterDeductionsPoisha: calc.netAfterDeductionsPoisha.toString(),
        txnRef,
        notes: 'Sample fee entry for the public demo.',
        rateProfileId: profile.profileId,
        studentId: student.id,
        feeHeadId: headRow.id,
        periodMonth: job.period,
        feeAmountOverrideReason: null,
      };

      const serverHash = await computeJcsSha256({
        type: 'create_entry',
        payload,
        supersedesRejectedOpId: null,
        clientCreatedAt,
        maxKnownRateVersion: profile.version,
      });
      const op = {
        opId: crypto.randomUUID().toLowerCase(),
        type: 'create_entry',
        payload,
        clientCreatedAt,
        payloadHash: serverHash,
        serverHash,
        maxKnownRateVersion: profile.version,
      };

      const pushed = await client.query<{ result: unknown }>(
        `select rpc_push_sync_op($1::uuid, $2, $3::uuid, 'owner'::user_role, $4::jsonb) as result`,
        [centerId, FIXTURE_DEVICE_ID, ownerId, JSON.stringify([op])],
      );
      const result = pushed.rows[0]?.result as
        { results?: Array<{ status?: string; reason?: string }> } | undefined;
      const first = result?.results?.[0];
      if (first?.status !== 'ok') {
        throw new Error(`fee entry ${txnRef} was rejected: ${first?.reason ?? 'unknown'}`);
      }
      filed++;
    }
  }

  return { filed, already };
}

/**
 * The statement must be reconciled, not just filed: the tour's reconcile still waits
 * for the `Reconciled` chip, and a January visitor should see the same thing without
 * anyone pressing the button. Total equals the month's bKash charge, so variance is 0.
 */
async function reconcileStatement(
  client: pg.Client,
  centerId: string,
  statementId: string,
  ownerId: string,
): Promise<void> {
  await client.query(`select reconcile_statement($1::uuid, $2::uuid, $3, $4::uuid)`, [
    centerId,
    statementId,
    'Demo seed: statement total equals the month bKash charge; reconciled at zero variance.',
    ownerId,
  ]);
}

/**
 * One bKash statement for the current month (plan §1), left reconciled. `manual_total`
 * keeps Storage out of it: the demo needs a statement on screen, not a file, and the
 * upload route is blocked anyway. The total is the month's bKash charge total, so the
 * statement reconciles to a zero variance in the tour screenshots.
 */
async function ensureStatement(
  client: pg.Client,
  centerId: string,
  ownerId: string,
): Promise<{ created: boolean }> {
  const month = dhakaMonthStart();
  const existing = await client.query<{ id: string; status: string }>(
    `select id, status from statements where center_id = $1 and month = $2 and status in ('open','reconciled') limit 1`,
    [centerId, month],
  );
  const present = existing.rows[0];
  if (present) {
    // An earlier seed left it open; finish the job without filing a second statement.
    if (present.status === 'open') {
      await reconcileStatement(client, centerId, present.id, ownerId);
    }
    return { created: false };
  }

  const payable = await client.query<{ id: string }>(
    `select p.id from payables p
     join payment_methods m on m.id = p.method_id
     where p.center_id = $1 and m.code = 'bkash' and p.active limit 1`,
    [centerId],
  );
  const payableId = payable.rows[0]?.id;
  if (!payableId) throw new Error('bKash payable is not provisioned');

  const total = await client.query<{ total: string }>(
    `select coalesce(sum(e.business_charge_poisha), 0)::text as total
     from entries e
     where e.center_id = $1 and e.status = 'active'
       and date_trunc('month', e.entry_date)::date = $2::date
       and e.method_id = (select method_id from payables where id = $3)`,
    [centerId, month, payableId],
  );

  const created = await client.query<{ id: string }>(
    `select create_statement($1::uuid, 'single_payable', $2::date, 'manual_total', null, null, $3::bigint, array[$4::uuid], '[]'::jsonb, $5::uuid) as id`,
    [centerId, month, total.rows[0]?.total ?? '0', payableId, ownerId],
  );
  const statementId = created.rows[0]?.id;
  if (!statementId) throw new Error('statement was not created');
  await reconcileStatement(client, centerId, statementId, ownerId);
  return { created: true };
}

/**
 * Plan 025 §5.4: generate current-month and next-month dues so the demo shows a mix
 * of Green Done, Red Pending and Upcoming, then log one synthetic parent reminder.
 * Idempotent: generation skips existing dues and the log is matched by center/channel.
 */
async function ensureDuesAndCommunications(
  client: pg.Client,
  centerId: string,
  ownerId: string,
  students: SeedStudent[],
): Promise<{ created: number; skipped: number; logged: boolean }> {
  // A demo reset wipes `message_templates`; recreate the 6 default EN/BN templates
  // before any reminder is generated or logged. Idempotent on a seeded centre.
  await client.query('select fn_seed_message_templates($1::uuid)', [centerId]);

  let created = 0;
  let skipped = 0;

  for (const month of [dhakaMonthStart(), nextMonthStart()]) {
    const result = await client.query<{
      result: { createdCount?: number; skippedCount?: number } | null;
    }>(`select rpc_generate_monthly_dues($1::uuid, $2::date, $3::uuid) as result`, [
      centerId,
      month,
      ownerId,
    ]);
    const counts = result.rows[0]?.result;
    created += Number(counts?.createdCount ?? 0);
    skipped += Number(counts?.skippedCount ?? 0);
  }

  let logged = false;
  const existing = await client.query<{ id: string }>(
    `select id from communication_log where center_id = $1 and channel = 'sms' limit 1`,
    [centerId],
  );
  if (!existing.rowCount) {
    const student = students[0];
    if (student) {
      const due = await client.query<{ id: string }>(
        `select id from fee_dues
         where center_id = $1 and student_id = $2
         order by period_month asc, created_at asc limit 1`,
        [centerId, student.id],
      );
      const dueId = due.rows[0]?.id;
      if (dueId) {
        await client.query(
          `select rpc_log_communication($1::uuid, $2::uuid, $3::uuid, 'sms', 'en', $4::uuid)`,
          [centerId, student.id, dueId, ownerId],
        );
        logged = true;
      }
    }
  }

  return { created, skipped, logged };
}

/**
 * Plan 026 §5: three synthetic expenses through `rpc_create_expense`, so the
 * public demo shows real Expense by Type and Cash Flow data. Idempotent on the
 * `DEMO-EXP-nn` reference and the deterministic UUID.
 */
async function ensureExpenses(
  client: pg.Client,
  centerId: string,
  ownerId: string,
): Promise<{ filed: number; already: number; commissionSettlement: boolean }> {
  let filed = 0;
  let already = 0;

  for (const seed of DEMO_EXPENSES) {
    const exists = await client.query<{ id: string }>(
      `select id from expense_entries where center_id = $1 and txn_ref = $2 limit 1`,
      [centerId, seed.ref],
    );
    if (exists.rowCount) {
      already += 1;
      continue;
    }

    const head = await client.query<{ id: string }>(
      `select id from expense_heads where center_id = $1 and code = $2 limit 1`,
      [centerId, seed.headCode],
    );
    const headId = head.rows[0]?.id;
    if (!headId) throw new Error(`expense head ${seed.headCode} is missing`);

    const method = await client.query<{ id: string }>(
      `select id from payment_methods where center_id = $1 and code = $2 and active limit 1`,
      [centerId, seed.method],
    );
    const methodId = method.rows[0]?.id;
    if (!methodId) throw new Error(`payment method ${seed.method} is missing`);

    const expenseId = deterministicUuid(seed.ref);
    const result = await client.query<{ result: { duplicate?: boolean } | null }>(
      `select rpc_create_expense($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::date,
                                 $6::bigint, $7::bigint, $8::uuid, $9, $10) as result`,
      [
        centerId,
        ownerId,
        expenseId,
        headId,
        dhakaToday(),
        poisha(seed.amount).toString(),
        poisha(seed.vat).toString(),
        methodId,
        seed.remark,
        seed.ref,
      ],
    );
    if (result.rows[0]?.result?.duplicate) already += 1;
    else filed += 1;
  }

  // Re-derive the current month's settlements so the BRAC Kumon commission
  // stream exists even on a demo seeded before Plan 026 (idempotent upsert).
  const month = dhakaMonthStart();
  await client.query(`select generate_monthly_settlements($1::uuid, $2::date)`, [centerId, month]);
  const commission = await client.query<{ id: string }>(
    `select s.id from settlements s
     join payables p on p.id = s.payable_id
     where s.center_id = $1 and s.month = $2::date and p.kind = 'commission'
     limit 1`,
    [centerId, month],
  );

  return { filed, already, commissionSettlement: Boolean(commission.rowCount) };
}

/**
 * Plan 027 §5: one fixed franchisor (head-office) login with an active grant for the
 * DEMO center. Idempotent on the fixed email and the active-grant check, so repeat
 * resets reuse the same account and never insert a second active grant.
 */
async function ensureFranchisor(
  client: pg.Client,
  admin: SupabaseClient,
  centerId: string,
  ownerId: string,
  config: DemoConfig,
): Promise<{ profileId: string; grantCreated: boolean }> {
  const existingUser = await findAuthUserByEmail(admin, DEMO_FRANCHISOR_EMAIL);
  let userId = existingUser?.id;

  if (userId) {
    const { error } = await admin.auth.admin.updateUserById(userId, {
      password: config.ownerPassword,
      email_confirm: true,
      app_metadata: { role: 'franchisor', full_name: DEMO_FRANCHISOR_NAME },
    });
    if (error) throw error;
  } else {
    const { data, error } = await admin.auth.admin.createUser({
      email: DEMO_FRANCHISOR_EMAIL,
      password: config.ownerPassword,
      email_confirm: true,
      app_metadata: { role: 'franchisor', full_name: DEMO_FRANCHISOR_NAME },
    });
    if (error || !data?.user) throw error ?? new Error('demo franchisor was not created');
    userId = data.user.id;
  }

  await client.query(
    `insert into profiles (id, center_id, full_name, role, active)
     values ($1, null, $2, 'franchisor', true)
     on conflict (id) do update
     set center_id = null, full_name = excluded.full_name, role = 'franchisor', active = true, updated_at = now()`,
    [userId, DEMO_FRANCHISOR_NAME],
  );

  const profile = await client.query<{ id: string }>(
    `select id from profiles where id = $1 and role = 'franchisor' and center_id is null limit 1`,
    [userId],
  );
  const profileId = profile.rows[0]?.id;
  if (!profileId) throw new Error('demo franchisor profile is missing');

  const existingGrant = await client.query<{ id: string }>(
    `select id from franchisor_grants
     where franchisor_profile_id = $1 and center_id = $2 and revoked_at is null limit 1`,
    [profileId, centerId],
  );
  let grantCreated = false;
  if (!existingGrant.rowCount) {
    await client.query(
      `insert into franchisor_grants (franchisor_profile_id, center_id, granted_by)
       values ($1, $2, $3)`,
      [profileId, centerId, ownerId],
    );
    grantCreated = true;
  }

  return { profileId, grantCreated };
}

export interface SeedSummary {
  centerId: string;
  ownerId: string;
  franchisorEmail: string;
  franchisorGrantCreated: boolean;
  filed: number;
  already: number;
  statementCreated: boolean;
  runner: 'deleted' | 'kept';
  duesCreated: number;
  duesSkipped: number;
  communicationLogged: boolean;
  expensesFiled: number;
  expensesAlready: number;
  commissionSettlement: boolean;
}

export async function seedDemo(client: pg.Client, config: DemoConfig): Promise<SeedSummary> {
  // Before anything is written: a second center means this is not the demo.
  step('demo database check');
  const target = await assertDemoDatabase(client);
  count('centers present', target.centers);

  const admin = await adminClient(config);

  step('platform seat');
  const seat = await ensureRunnerSeat(client, admin);
  count('seat created for this run', seat.created ? 1 : 0);

  let centerId: string;
  let runner: 'deleted' | 'kept' = 'kept';
  step('centre');
  try {
    centerId = await ensureCenter(client, seat.id, config);
  } finally {
    runner = await retireRunnerSeat(admin, seat);
    count('seat deleted', runner === 'deleted' ? 1 : 0);
    count('seat kept with an unheld password', runner === 'kept' && seat.created ? 1 : 0);
  }

  step('owner');
  const ownerId = await ensureOwner(client, admin, centerId, config);

  step('franchisor');
  const franchisor = await ensureFranchisor(client, admin, centerId, ownerId, config);
  count('franchisor account ready', franchisor.profileId ? 1 : 0);
  count('franchisor grant created', franchisor.grantCreated ? 1 : 0);

  step('rates');
  const profile = await ensureRates(client, centerId, ownerId);
  count('rate profile version', profile.version);

  step('entries');
  const entries = await ensureEntries(client, centerId, ownerId, profile);
  count('entries filed', entries.filed);
  count('entries already present', entries.already);

  step('students');
  const students = await ensureStudents(client, centerId, ownerId);
  count('students present', students.length);

  step('fee entries');
  const feeEntries = await ensureFeeEntries(client, centerId, ownerId, profile, students);
  count('fee entries filed', feeEntries.filed);
  count('fee entries already present', feeEntries.already);

  step('dues and communications');
  const dues = await ensureDuesAndCommunications(client, centerId, ownerId, students);
  count('dues created', dues.created);
  count('dues already present', dues.skipped);
  count('communication logged', dues.logged ? 1 : 0);

  step('statement');
  const statement = await ensureStatement(client, centerId, ownerId);
  count('statements created', statement.created ? 1 : 0);

  step('expenses');
  const expenses = await ensureExpenses(client, centerId, ownerId);
  count('expenses filed', expenses.filed);
  count('expenses already present', expenses.already);
  count('commission settlement present', expenses.commissionSettlement ? 1 : 0);

  return {
    centerId,
    ownerId,
    franchisorEmail: DEMO_FRANCHISOR_EMAIL,
    franchisorGrantCreated: franchisor.grantCreated,
    filed: entries.filed,
    already: entries.already,
    statementCreated: statement.created,
    runner,
    duesCreated: dues.created,
    duesSkipped: dues.skipped,
    communicationLogged: dues.logged,
    expensesFiled: expenses.filed,
    expensesAlready: expenses.already,
    commissionSettlement: expenses.commissionSettlement,
  };
}

async function main(): Promise<void> {
  loadDemoEnv();
  const config = readConfig();
  const client = new Client({ connectionString: config.databaseUrl });
  await client.connect();
  try {
    const summary = await seedDemo(client, config);
    step('done');
    count('entries in the demo month', summary.filed + summary.already);
  } finally {
    await client.end();
  }
}

const invokedDirectly =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (invokedDirectly) {
  main().catch((error: unknown) => {
    console.error(`demo seed failed: ${safeError(error)}`);
    process.exitCode = 1;
  });
}
