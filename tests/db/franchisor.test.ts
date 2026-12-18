import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import { ensureTestDatabase, testDatabaseUrl } from './helpers/test-db';

const { Client } = pg;

/**
 * Plan 027 Step 1 (CLT-T-136): franchisor role, grants, access log, RPCs and RLS.
 *
 * Runs on the throwaway database built from supabase/migrations.
 * CLT-T-142: the franchisor RPCs take an explicit leading `p_actor_id uuid`
 * parameter validated in-RPC from profiles. request.jwt.claims is still set for
 * RLS checks and for the older RPCs that resolve the actor from auth.uid().
 */
describe('Franchisor role, grants, access log and read RPCs', () => {
  let db: pg.Client;

  const CENTER_1 = 'fa000000-0000-4000-8000-000000000001';
  const CENTER_2 = 'fa000000-0000-4000-8000-000000000002';
  const CENTER_SUSPENDED = 'fa000000-0000-4000-8000-000000000003';
  const CENTER_ARCHIVED = 'fa000000-0000-4000-8000-000000000004';
  const UNKNOWN_CENTER = 'fa000000-0000-4000-8000-000000000099';

  const SEAT = 'fb000000-0000-4000-8000-000000000001';
  const OWNER_1 = 'fb000000-0000-4000-8000-000000000011';
  const OWNER_2 = 'fb000000-0000-4000-8000-000000000012';
  const STAFF_1 = 'fb000000-0000-4000-8000-000000000013';

  const METHOD_1 = 'fc000000-0000-4000-8000-000000000001';
  const RATE_1 = 'fc000000-0000-4000-8000-000000000002';
  const FEE_HEAD_1 = 'fc000000-0000-4000-8000-000000000003';
  const STUDENT_1 = 'fc000000-0000-4000-8000-000000000004';
  const ENTRY_1 = 'fc000000-0000-4000-8000-000000000005';

  let FRANCHISOR_1 = '';
  let FRANCHISOR_2 = '';

  function claims(actorId: string, role: string, centerId: string | null): string {
    return JSON.stringify({
      sub: actorId,
      role: 'authenticated',
      app_metadata: {
        role,
        ...(centerId ? { center_id: centerId } : {}),
      },
    });
  }

  async function setActor(actorId: string, role: string, centerId: string | null = null) {
    await db.query("select set_config('request.jwt.claims', $1, false)", [
      claims(actorId, role, centerId),
    ]);
  }

  async function rpcAs(
    actorId: string,
    role: string,
    centerId: string | null,
    sql: string,
    params: unknown[] = [],
  ) {
    await setActor(actorId, role, centerId);
    return db.query(sql, params);
  }

  async function auditCount(action: string, targetId?: string): Promise<number> {
    const res = targetId
      ? await db.query(
          'select count(*)::int as n from audit_log where action = $1 and target_id = $2',
          [action, targetId],
        )
      : await db.query('select count(*)::int as n from audit_log where action = $1', [action]);
    return res.rows[0].n as number;
  }

  async function accessLogCount(
    profileId: string,
    report: string,
    centerId?: string,
  ): Promise<number> {
    const res = centerId
      ? await db.query(
          'select count(*)::int as n from franchisor_access_log where franchisor_profile_id = $1 and report = $2 and center_id = $3',
          [profileId, report, centerId],
        )
      : await db.query(
          'select count(*)::int as n from franchisor_access_log where franchisor_profile_id = $1 and report = $2',
          [profileId, report],
        );
    return res.rows[0].n as number;
  }

  beforeAll(async () => {
    await ensureTestDatabase();
    db = new Client({ connectionString: testDatabaseUrl() });
    await db.connect();

    await db.query(`
      create or replace function auth.jwt() returns jsonb language sql stable as $$
        select nullif(current_setting('request.jwt.claims', true), '')::jsonb
      $$;
      create or replace function auth.uid() returns uuid language sql stable as $$
        select (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid
      $$;
    `);

    // All centers start active so the center-write guard permits seeding; the
    // suspended/archived pair is withheld at the end of setup.
    await db.query(
      `insert into centers (id, code, name, legal_entity_name, address, phone, status) values
        ($1, 'ZFR1', 'Franchise Center One', 'Franchise One Ltd', 'Dhaka', '01700000101', 'active'),
        ($2, 'ZFR2', 'Franchise Center Two', 'Franchise Two Ltd', 'Dhaka', '01700000102', 'active'),
        ($3, 'ZFR3', 'Franchise Suspended', 'Franchise Three Ltd', 'Dhaka', '01700000103', 'active'),
        ($4, 'ZFR4', 'Franchise Archived', 'Franchise Four Ltd', 'Dhaka', '01700000104', 'active')
      on conflict (id) do update set status = 'active'`,
      [CENTER_1, CENTER_2, CENTER_SUSPENDED, CENTER_ARCHIVED],
    );

    await db.query(
      `insert into auth.users (id, email, raw_app_meta_data, raw_user_meta_data) values
        ($1, 'franchise.seat@cosmo.local', '{"role":"super_admin","full_name":"Franchise Seat"}'::jsonb, '{}'::jsonb),
        ($2, 'franchise.owner1@cosmo.local', $5::jsonb, '{}'::jsonb),
        ($3, 'franchise.owner2@cosmo.local', $6::jsonb, '{}'::jsonb),
        ($4, 'franchise.staff1@cosmo.local', $7::jsonb, '{}'::jsonb)
      on conflict (id) do nothing`,
      [
        SEAT,
        OWNER_1,
        OWNER_2,
        STAFF_1,
        JSON.stringify({ role: 'owner', center_id: CENTER_1, full_name: 'Owner One' }),
        JSON.stringify({ role: 'owner', center_id: CENTER_2, full_name: 'Owner Two' }),
        JSON.stringify({ role: 'staff', center_id: CENTER_1, full_name: 'Staff One' }),
      ],
    );

    await db.query(
      `insert into profiles (id, center_id, full_name, role, active) values
        ($1, null, 'Franchise Seat', 'super_admin', true),
        ($2, $5, 'Owner One', 'owner', true),
        ($3, $6, 'Owner Two', 'owner', true),
        ($4, $5, 'Staff One', 'staff', true)
      on conflict (id) do update
      set center_id = excluded.center_id, full_name = excluded.full_name,
          role = excluded.role, active = excluded.active`,
      [SEAT, OWNER_1, OWNER_2, STAFF_1, CENTER_1, CENTER_2],
    );

    await db.query(
      `insert into payment_methods (id, center_id, code, name, requires_txn_ref, active, sort_order)
       values ($1, $2, 'cash', 'Cash', false, false, 10)
       on conflict (id) do nothing`,
      [METHOD_1, CENTER_1],
    );
    await db.query(
      `insert into rate_profiles (
         id, center_id, version, status, effective_from, vat_mode, vat_bp,
         commission_base, commission_bp, charges_borne_by, created_by
       ) values ($1, $2, 1, 'draft', '2026-01-01', 'manual', 0, 'gross', 4200, 'business', $3)
       on conflict (id) do nothing`,
      [RATE_1, CENTER_1, OWNER_1],
    );
    await db.query(
      `insert into method_rates (center_id, rate_profile_id, method_id, charge_bp)
       values ($1, $2, $3, 0)
       on conflict (rate_profile_id, method_id) do nothing`,
      [CENTER_1, RATE_1, METHOD_1],
    );
    await db.query(
      "update rate_profiles set status = 'published' where id = $1 and status <> 'published'",
      [RATE_1],
    );
    await db.query('update payment_methods set active = true where id = $1', [METHOD_1]);
    await db.query(
      `insert into fee_heads (id, center_id, code, name, kind, subjects, sort_order)
       values ($1, $2, 'TUITION_ZFR', 'Monthly Tuition Fee ZFR', 'tuition', 1, 10)
       on conflict (id) do nothing`,
      [FEE_HEAD_1, CENTER_1],
    );
    await db.query(
      `insert into students (
         id, center_id, roll_no, name, guardian_name, guardian_phone_1,
         enrolled_on, status, created_by
       ) values ($1, $2, 'ZFR-ROLL-0001', 'Student One', 'Guardian One', '01700000199',
         '2026-01-05', 'active', $3)
       on conflict (id) do nothing`,
      [STUDENT_1, CENTER_1, OWNER_1],
    );

    await db.query(
      `
      insert into entries (
        id, center_id, entry_date, customer_name, method_id, gross_poisha, rate_profile_id,
        snapshot, vat_input_poisha, vat_poisha, commission_poisha, charge_poisha,
        business_charge_poisha, customer_charge_poisha, net_poisha,
        student_id, fee_head_id, period_month, created_by
      ) values (
        $1, $2, '2026-10-15', 'Student One', $3, 100000, $4,
        '{"vatMode":"manual","engineVersion":1}'::jsonb, 10000, 10000, 42000, 0,
        0, 0, 48000,
        $5, $6, '2026-10-01', $7
      )
      on conflict (id) do nothing;
    `,
      [ENTRY_1, CENTER_1, METHOD_1, RATE_1, STUDENT_1, FEE_HEAD_1, OWNER_1],
    );

    // The entry trigger generates the monthly commission settlement (due = 42000).
    await db.query(
      `
      update settlements s
      set paid_poisha = 10000
      from payables p
      where p.id = s.payable_id
        and s.center_id = $1
        and p.kind = 'commission'
        and s.month = '2026-10-01'::date;
    `,
      [CENTER_1],
    );

    await db.query("update centers set status = 'suspended' where id = $1", [CENTER_SUSPENDED]);
    await db.query("update centers set status = 'archived' where id = $1", [CENTER_ARCHIVED]);
  }, 180_000);

  afterAll(async () => {
    await db?.end();
  });

  it('seat-only account management: creates, refuses non-seat, audits, deactivates', async () => {
    // Non-seat caller refused.
    await expect(
      rpcAs(
        OWNER_1,
        'owner',
        CENTER_1,
        "select admin_manage_franchisor($1::uuid, 'create', 'x@y.test', 'X')",
        [OWNER_1],
      ),
    ).rejects.toThrow(/403 unauthorized/);

    // Super-admin creates the first franchisor account.
    const created = await rpcAs(
      SEAT,
      'super_admin',
      null,
      "select admin_manage_franchisor($1::uuid, 'create', 'franchise.one@cosmo.local', 'Franchisor One') as out",
      [SEAT],
    );
    FRANCHISOR_1 = created.rows[0].out.profile_id as string;
    expect(FRANCHISOR_1).toMatch(/^[0-9a-f-]{36}$/);

    const profile = await db.query(
      'select role, center_id, active, full_name from profiles where id = $1',
      [FRANCHISOR_1],
    );
    expect(profile.rows[0]).toMatchObject({
      role: 'franchisor',
      center_id: null,
      active: true,
      full_name: 'Franchisor One',
    });
    expect(await auditCount('franchisor.account.create', FRANCHISOR_1)).toBe(1);

    // Duplicate active email refused.
    await expect(
      rpcAs(
        SEAT,
        'super_admin',
        null,
        "select admin_manage_franchisor($1::uuid, 'create', 'franchise.one@cosmo.local', 'Franchisor One')",
        [SEAT],
      ),
    ).rejects.toThrow(/409 franchisor_account_exists/);

    // A second franchisor account for RLS own-row checks.
    const created2 = await rpcAs(
      SEAT,
      'super_admin',
      null,
      "select admin_manage_franchisor($1::uuid, 'create', 'franchise.two@cosmo.local', 'Franchisor Two') as out",
      [SEAT],
    );
    FRANCHISOR_2 = created2.rows[0].out.profile_id as string;
    expect(FRANCHISOR_2).not.toBe(FRANCHISOR_1);

    // Seat self-targeting refused.
    await expect(
      rpcAs(
        SEAT,
        'super_admin',
        null,
        "select admin_manage_franchisor($1::uuid, 'deactivate', null, null, $2::uuid)",
        [SEAT, SEAT],
      ),
    ).rejects.toThrow(/403 cannot_target_self/);

    // Deactivate the second account; the state change is audited.
    const deactivated = await rpcAs(
      SEAT,
      'super_admin',
      null,
      "select admin_manage_franchisor($1::uuid, 'deactivate', null, null, $2::uuid) as out",
      [SEAT, FRANCHISOR_2],
    );
    expect(deactivated.rows[0].out.active).toBe(false);
    const after = await db.query('select active from profiles where id = $1', [FRANCHISOR_2]);
    expect(after.rows[0].active).toBe(false);
    expect(await auditCount('franchisor.account.deactivate', FRANCHISOR_2)).toBe(1);

    // Reactivate it through create for the remaining tests.
    const reactivated = await rpcAs(
      SEAT,
      'super_admin',
      null,
      "select admin_manage_franchisor($1::uuid, 'create', 'franchise.two@cosmo.local', 'Franchisor Two') as out",
      [SEAT],
    );
    expect(reactivated.rows[0].out.profile_id).toBe(FRANCHISOR_2);
    const activeAgain = await db.query('select active from profiles where id = $1', [FRANCHISOR_2]);
    expect(activeAgain.rows[0].active).toBe(true);
  });

  it('grant lifecycle: idempotent re-grant, revoke, re-grant, audit rows, suspended/archived checks', async () => {
    // Non-seat refused.
    await expect(
      rpcAs(
        OWNER_1,
        'owner',
        CENTER_1,
        "select admin_manage_franchisor_grant($1::uuid, $2::uuid, $3::uuid, 'grant')",
        [OWNER_1, FRANCHISOR_1, CENTER_1],
      ),
    ).rejects.toThrow(/403 unauthorized/);

    // Unknown account / center refused.
    await expect(
      rpcAs(
        SEAT,
        'super_admin',
        null,
        "select admin_manage_franchisor_grant($1::uuid, $2::uuid, $3::uuid, 'grant')",
        [SEAT, OWNER_1, CENTER_1],
      ),
    ).rejects.toThrow(/404 franchisor_not_found/);
    await expect(
      rpcAs(
        SEAT,
        'super_admin',
        null,
        "select admin_manage_franchisor_grant($1::uuid, $2::uuid, $3::uuid, 'grant')",
        [SEAT, FRANCHISOR_1, UNKNOWN_CENTER],
      ),
    ).rejects.toThrow(/404 center_not_found/);

    // Grant c1.
    const first = await rpcAs(
      SEAT,
      'super_admin',
      null,
      "select admin_manage_franchisor_grant($1::uuid, $2::uuid, $3::uuid, 'grant') as out",
      [SEAT, FRANCHISOR_1, CENTER_1],
    );
    const firstGrantId = first.rows[0].out.id as string;
    expect(firstGrantId).toMatch(/^[0-9a-f-]{36}$/);
    expect(await auditCount('franchisor.grant.grant', firstGrantId)).toBe(1);

    // Idempotent re-grant returns the existing active row and writes no new audit row.
    const repeat = await rpcAs(
      SEAT,
      'super_admin',
      null,
      "select admin_manage_franchisor_grant($1::uuid, $2::uuid, $3::uuid, 'grant') as out",
      [SEAT, FRANCHISOR_1, CENTER_1],
    );
    expect(repeat.rows[0].out.id).toBe(firstGrantId);
    expect(await auditCount('franchisor.grant.grant', firstGrantId)).toBe(1);

    // Grant c2, then revoke it.
    await rpcAs(
      SEAT,
      'super_admin',
      null,
      "select admin_manage_franchisor_grant($1::uuid, $2::uuid, $3::uuid, 'grant')",
      [SEAT, FRANCHISOR_1, CENTER_2],
    );
    expect(
      (
        await db.query('select fn_franchisor_grant_check($1::uuid, $2::uuid) as ok', [
          FRANCHISOR_1,
          CENTER_2,
        ])
      ).rows[0].ok,
    ).toBe(true);

    const revoked = await rpcAs(
      SEAT,
      'super_admin',
      null,
      "select admin_manage_franchisor_grant($1::uuid, $2::uuid, $3::uuid, 'revoke') as out",
      [SEAT, FRANCHISOR_1, CENTER_2],
    );
    expect(revoked.rows[0].out.revoked_at).not.toBeNull();
    expect(await auditCount('franchisor.grant.revoke', revoked.rows[0].out.id as string)).toBe(1);
    expect(
      (
        await db.query('select fn_franchisor_grant_check($1::uuid, $2::uuid) as ok', [
          FRANCHISOR_1,
          CENTER_2,
        ])
      ).rows[0].ok,
    ).toBe(false);

    // Revoke when no active row exists is refused.
    await expect(
      rpcAs(
        SEAT,
        'super_admin',
        null,
        "select admin_manage_franchisor_grant($1::uuid, $2::uuid, $3::uuid, 'revoke')",
        [SEAT, FRANCHISOR_1, CENTER_2],
      ),
    ).rejects.toThrow(/404 franchisor_grant_not_found/);

    // Re-grant creates a new active row.
    const regrant = await rpcAs(
      SEAT,
      'super_admin',
      null,
      "select admin_manage_franchisor_grant($1::uuid, $2::uuid, $3::uuid, 'grant') as out",
      [SEAT, FRANCHISOR_1, CENTER_2],
    );
    expect(regrant.rows[0].out.id).not.toBe(revoked.rows[0].out.id);

    // Grants on suspended and archived centers exist but the check is false.
    for (const center of [CENTER_SUSPENDED, CENTER_ARCHIVED]) {
      await rpcAs(
        SEAT,
        'super_admin',
        null,
        "select admin_manage_franchisor_grant($1::uuid, $2::uuid, $3::uuid, 'grant')",
        [SEAT, FRANCHISOR_1, center],
      );
      const check = await db.query('select fn_franchisor_grant_check($1::uuid, $2::uuid) as ok', [
        FRANCHISOR_1,
        center,
      ]);
      expect(check.rows[0].ok, `${center} must not be readable`).toBe(false);
    }

    // Active centers remain readable.
    for (const center of [CENTER_1, CENTER_2]) {
      const check = await db.query('select fn_franchisor_grant_check($1::uuid, $2::uuid) as ok', [
        FRANCHISOR_1,
        center,
      ]);
      expect(check.rows[0].ok).toBe(true);
    }
  });

  it('read RPCs return masked payloads with decimal-string poisha and write access-log rows', async () => {
    // Wrong-role actor (owner profile id) refused even when passed explicitly.
    await expect(
      rpcAs(
        OWNER_1,
        'owner',
        CENTER_1,
        "select franchisor_revenue_by_center($1::uuid, '2026-10', '2026-10')",
        [OWNER_1],
      ),
    ).rejects.toThrow(/403 unauthorized/);

    // Seat actor refused on the franchisor read RPCs.
    await expect(
      rpcAs(
        SEAT,
        'super_admin',
        null,
        "select franchisor_revenue_by_center($1::uuid, '2026-10', '2026-10')",
        [SEAT],
      ),
    ).rejects.toThrow(/403 unauthorized/);

    // Deactivated franchisor actor refused.
    await db.query('update profiles set active = false where id = $1', [FRANCHISOR_2]);
    await expect(
      rpcAs(
        FRANCHISOR_2,
        'franchisor',
        null,
        "select franchisor_revenue_by_center($1::uuid, '2026-10', '2026-10')",
        [FRANCHISOR_2],
      ),
    ).rejects.toThrow(/403 unauthorized/);
    await db.query('update profiles set active = true where id = $1', [FRANCHISOR_2]);

    // Invalid month range refused.
    await expect(
      rpcAs(
        FRANCHISOR_1,
        'franchisor',
        null,
        "select franchisor_revenue_by_center($1::uuid, '2026-11', '2026-10')",
        [FRANCHISOR_1],
      ),
    ).rejects.toThrow(/422 invalid_month_range/);

    // Revenue by center: only active granted centers (c1 and c2), ranked.
    const beforeRevenue = await accessLogCount(FRANCHISOR_1, 'revenue_by_center');
    const revenue = await rpcAs(
      FRANCHISOR_1,
      'franchisor',
      null,
      "select franchisor_revenue_by_center($1::uuid, '2026-10', '2026-10') as out",
      [FRANCHISOR_1],
    );
    const revenueRows = revenue.rows[0].out as Array<Record<string, unknown>>;
    expect(revenueRows.map((row) => row.center_id)).toEqual([CENTER_1, CENTER_2]);
    expect(Object.keys(revenueRows[0]).sort()).toEqual([
      'center_code',
      'center_id',
      'center_name',
      'commission_poisha',
      'entry_count',
      'gross_poisha',
      'net_poisha',
      'rank',
      'vat_poisha',
    ]);
    expect(revenueRows[0]).toMatchObject({
      center_id: CENTER_1,
      gross_poisha: '100000',
      vat_poisha: '10000',
      commission_poisha: '42000',
      net_poisha: '48000',
      entry_count: 1,
      rank: 1,
    });
    expect(revenueRows[1]).toMatchObject({
      center_id: CENTER_2,
      gross_poisha: '0',
      vat_poisha: '0',
      commission_poisha: '0',
      net_poisha: '0',
      entry_count: 0,
      rank: 2,
    });
    for (const row of revenueRows) {
      for (const key of ['gross_poisha', 'vat_poisha', 'commission_poisha', 'net_poisha']) {
        expect(typeof row[key]).toBe('string');
      }
    }
    // One access-log row per center touched per call.
    expect(await accessLogCount(FRANCHISOR_1, 'revenue_by_center')).toBe(beforeRevenue + 2);

    // Center detail: aggregates by fee head and month.
    const beforeDetail = await accessLogCount(FRANCHISOR_1, 'center_detail', CENTER_1);
    const detail = await rpcAs(
      FRANCHISOR_1,
      'franchisor',
      null,
      "select franchisor_center_detail($1::uuid, $2::uuid, '2026-10', '2026-10') as out",
      [FRANCHISOR_1, CENTER_1],
    );
    const detailOut = detail.rows[0].out as {
      center_id: string;
      by_fee_head: Array<Record<string, unknown>>;
      by_month: Array<Record<string, unknown>>;
    };
    expect(Object.keys(detailOut).sort()).toEqual(['by_fee_head', 'by_month', 'center_id']);
    expect(detailOut.center_id).toBe(CENTER_1);
    expect(Object.keys(detailOut.by_fee_head[0]).sort()).toEqual([
      'commission_poisha',
      'entry_count',
      'fee_head_id',
      'fee_head_name',
      'gross_poisha',
      'net_poisha',
      'vat_poisha',
    ]);
    expect(detailOut.by_fee_head[0]).toMatchObject({
      fee_head_id: FEE_HEAD_1,
      fee_head_name: 'Monthly Tuition Fee ZFR',
      gross_poisha: '100000',
      vat_poisha: '10000',
      commission_poisha: '42000',
      net_poisha: '48000',
      entry_count: 1,
    });
    expect(Object.keys(detailOut.by_month[0]).sort()).toEqual([
      'commission_poisha',
      'entry_count',
      'gross_poisha',
      'month',
      'net_poisha',
      'vat_poisha',
    ]);
    expect(detailOut.by_month[0]).toMatchObject({
      month: '2026-10',
      gross_poisha: '100000',
      vat_poisha: '10000',
      commission_poisha: '42000',
      net_poisha: '48000',
      entry_count: 1,
    });
    expect(await accessLogCount(FRANCHISOR_1, 'center_detail', CENTER_1)).toBe(beforeDetail + 1);

    // Student history: exact key set, no guardian/photo/whatsapp keys anywhere.
    const beforeStudents = await accessLogCount(FRANCHISOR_1, 'student_history', CENTER_1);
    const history = await rpcAs(
      FRANCHISOR_1,
      'franchisor',
      null,
      "select franchisor_student_history($1::uuid, $2::uuid, '2026-10', '2026-10') as out",
      [FRANCHISOR_1, CENTER_1],
    );
    const historyRows = history.rows[0].out as Array<Record<string, unknown>>;
    expect(historyRows).toHaveLength(1);
    expect(Object.keys(historyRows[0]).sort()).toEqual([
      'amount_poisha',
      'entry_date',
      'entry_number',
      'fee_head_name',
      'period_month',
      'roll_no',
      'student_name',
    ]);
    expect(historyRows[0]).toMatchObject({
      roll_no: 'ZFR-ROLL-0001',
      student_name: 'Student One',
      fee_head_name: 'Monthly Tuition Fee ZFR',
      period_month: '2026-10',
      amount_poisha: '100000',
      entry_date: '2026-10-15',
    });
    expect(typeof historyRows[0].amount_poisha).toBe('string');
    expect(typeof historyRows[0].entry_number).toBe('string');
    for (const row of historyRows) {
      for (const key of Object.keys(row)) {
        expect(key).not.toMatch(/guardian|photo|whatsapp/i);
      }
    }
    expect(await accessLogCount(FRANCHISOR_1, 'student_history', CENTER_1)).toBe(
      beforeStudents + 1,
    );

    // Commission: due vs paid per center and month.
    const beforeCommission = await accessLogCount(FRANCHISOR_1, 'commission');
    const commission = await rpcAs(
      FRANCHISOR_1,
      'franchisor',
      null,
      "select franchisor_commission($1::uuid, '2026-10', '2026-10') as out",
      [FRANCHISOR_1],
    );
    const commissionRows = commission.rows[0].out as Array<Record<string, unknown>>;
    expect(commissionRows).toHaveLength(1);
    expect(Object.keys(commissionRows[0]).sort()).toEqual([
      'center_id',
      'center_name',
      'commission_due_poisha',
      'commission_paid_poisha',
      'month',
    ]);
    expect(commissionRows[0]).toMatchObject({
      center_id: CENTER_1,
      center_name: 'Franchise Center One',
      month: '2026-10',
      commission_due_poisha: '42000',
      commission_paid_poisha: '10000',
    });
    expect(await accessLogCount(FRANCHISOR_1, 'commission')).toBe(beforeCommission + 2);

    // Withheld and ungranted centers are refused with 422 and log nothing.
    const beforeSuspended = await accessLogCount(FRANCHISOR_1, 'center_detail', CENTER_SUSPENDED);
    for (const [sql, params] of [
      [
        "select franchisor_center_detail($1::uuid, $2::uuid, '2026-10', '2026-10')",
        [FRANCHISOR_1, CENTER_SUSPENDED],
      ],
      [
        "select franchisor_center_detail($1::uuid, $2::uuid, '2026-10', '2026-10')",
        [FRANCHISOR_1, CENTER_ARCHIVED],
      ],
      [
        "select franchisor_center_detail($1::uuid, $2::uuid, '2026-10', '2026-10')",
        [FRANCHISOR_1, UNKNOWN_CENTER],
      ],
      [
        "select franchisor_student_history($1::uuid, $2::uuid, '2026-10', '2026-10')",
        [FRANCHISOR_1, CENTER_SUSPENDED],
      ],
      [
        "select franchisor_student_history($1::uuid, $2::uuid, '2026-10', '2026-10')",
        [FRANCHISOR_1, UNKNOWN_CENTER],
      ],
    ] as Array<[string, unknown[]]>) {
      await expect(rpcAs(FRANCHISOR_1, 'franchisor', null, sql, params)).rejects.toThrow(
        /422 franchisor_center_not_granted/,
      );
    }
    expect(await accessLogCount(FRANCHISOR_1, 'center_detail', CENTER_SUSPENDED)).toBe(
      beforeSuspended,
    );
  });

  it('refuses the franchisor role on existing seat-only RPCs and anonymous writes', async () => {
    // Existing seat-only and center RPCs refuse a franchisor actor.
    await expect(
      rpcAs(
        FRANCHISOR_1,
        'franchisor',
        null,
        "select rpc_create_center($1::uuid, 'ZZ9', 'Nope', 'Nope Ltd', null, null, 'Dhaka', '017', 'n@n.test', 'Nope')",
        [FRANCHISOR_1],
      ),
    ).rejects.toThrow(/403 unauthorized/);
    await expect(
      rpcAs(
        FRANCHISOR_1,
        'franchisor',
        null,
        "select admin_manage_user($1::uuid, 'deactivate', $2::uuid, null, false, $3::uuid)",
        [CENTER_1, STAFF_1, FRANCHISOR_1],
      ),
    ).rejects.toThrow(/403 unauthorized/);
    await expect(
      rpcAs(
        FRANCHISOR_1,
        'franchisor',
        null,
        "select admin_manage_expense_head($1::uuid, $2::uuid, 'create', null, 'probe', 'Probe', 10, true)",
        [FRANCHISOR_1, CENTER_1],
      ),
    ).rejects.toThrow(/403 unauthorized/);

    // Anonymous and authenticated direct writes to the two new tables are refused.
    const w = new Client({ connectionString: testDatabaseUrl() });
    await w.connect();
    try {
      for (const probe of [
        `insert into franchisor_grants (franchisor_profile_id, center_id, granted_by) values ('${FRANCHISOR_1}', '${CENTER_1}', '${SEAT}')`,
        `insert into franchisor_access_log (franchisor_profile_id, center_id, report) values ('${FRANCHISOR_1}', '${CENTER_1}', 'probe')`,
      ]) {
        await w.query('begin');
        await w.query('set local role anon');
        await expect(w.query(probe)).rejects.toThrow(/permission denied|row-level security/i);
        await w.query('rollback');
      }

      for (const probe of [
        `insert into franchisor_grants (franchisor_profile_id, center_id, granted_by) values ('${FRANCHISOR_1}', '${CENTER_1}', '${SEAT}')`,
        `update franchisor_grants set revoked_at = now()`,
        `delete from franchisor_grants`,
        `insert into franchisor_access_log (franchisor_profile_id, center_id, report) values ('${FRANCHISOR_1}', '${CENTER_1}', 'probe')`,
        `update franchisor_access_log set report = 'x'`,
        `delete from franchisor_access_log`,
      ]) {
        await w.query('begin');
        await w.query('set local role authenticated');
        await w.query("select set_config('request.jwt.claims', $1, true)", [
          claims(OWNER_1, 'owner', CENTER_1),
        ]);
        await expect(w.query(probe)).rejects.toThrow(/permission denied|row-level security/i);
        await w.query('rollback');
      }
    } finally {
      await w.end();
    }

    // Append-only trigger refuses UPDATE and DELETE even for the table owner.
    const logRow = await db.query(
      'select id from franchisor_access_log where franchisor_profile_id = $1 limit 1',
      [FRANCHISOR_1],
    );
    const logId = logRow.rows[0].id as string;
    await expect(
      db.query("update franchisor_access_log set report = 'tampered' where id = $1", [logId]),
    ).rejects.toThrow(/403 franchisor_access_log_is_append_only/);
    await expect(
      db.query('delete from franchisor_access_log where id = $1', [logId]),
    ).rejects.toThrow(/403 franchisor_access_log_is_append_only/);
  });

  it('RLS visibility matrix on grants and access log', async () => {
    // A row owned by the second franchisor must stay invisible to the first.
    await db.query(
      `insert into franchisor_access_log (franchisor_profile_id, center_id, report, filters)
       values ($1, $2, 'probe_fr2', '{}'::jsonb)`,
      [FRANCHISOR_2, CENTER_1],
    );

    const totals = await db.query(
      `select
         count(*)::int as all_rows,
         count(*) filter (where center_id = $1)::int as c1_rows,
         count(*) filter (where center_id = $2)::int as c2_rows,
         count(*) filter (where franchisor_profile_id = $3)::int as fr1_rows
       from franchisor_access_log`,
      [CENTER_1, CENTER_2, FRANCHISOR_1],
    );
    const grantTotals = await db.query(
      `select
         count(*)::int as all_rows,
         count(*) filter (where center_id = $1)::int as c1_rows,
         count(*) filter (where center_id = $2)::int as c2_rows,
         count(*) filter (where franchisor_profile_id = $3)::int as fr1_rows
       from franchisor_grants`,
      [CENTER_1, CENTER_2, FRANCHISOR_1],
    );
    expect(totals.rows[0].c1_rows).toBeGreaterThan(0);
    expect(totals.rows[0].c2_rows).toBeGreaterThan(0);

    async function selectRowsAs(
      actorId: string,
      role: string,
      centerId: string | null,
      sql: string,
      params: unknown[] = [],
    ): Promise<pg.QueryResult> {
      const c = new Client({ connectionString: testDatabaseUrl() });
      await c.connect();
      try {
        await c.query('begin');
        await c.query('set local role authenticated');
        await c.query("select set_config('request.jwt.claims', $1, true)", [
          claims(actorId, role, centerId),
        ]);
        const res = await c.query(sql, params);
        await c.query('rollback');
        return res;
      } finally {
        await c.end();
      }
    }

    // Owner of center 1 sees only center 1 access rows.
    const owner1Logs = await selectRowsAs(
      OWNER_1,
      'owner',
      CENTER_1,
      'select center_id, franchisor_profile_id from franchisor_access_log',
    );
    expect(owner1Logs.rows.length).toBe(totals.rows[0].c1_rows);
    for (const row of owner1Logs.rows) expect(row.center_id).toBe(CENTER_1);

    // Owner of center 2 sees only center 2 rows, and none from center 1.
    const owner2Logs = await selectRowsAs(
      OWNER_2,
      'owner',
      CENTER_2,
      'select center_id from franchisor_access_log',
    );
    expect(owner2Logs.rows.length).toBe(totals.rows[0].c2_rows);
    for (const row of owner2Logs.rows) expect(row.center_id).toBe(CENTER_2);

    const owner1SeesC2 = await selectRowsAs(
      OWNER_1,
      'owner',
      CENTER_1,
      'select 1 from franchisor_access_log where center_id = $1',
      [CENTER_2],
    );
    expect(owner1SeesC2.rows.length).toBe(0);

    const owner2SeesC1 = await selectRowsAs(
      OWNER_2,
      'owner',
      CENTER_2,
      'select 1 from franchisor_access_log where center_id = $1',
      [CENTER_1],
    );
    expect(owner2SeesC1.rows.length).toBe(0);

    // Staff sees no rows from either table.
    const staffLogs = await selectRowsAs(
      STAFF_1,
      'staff',
      CENTER_1,
      'select 1 from franchisor_access_log',
    );
    expect(staffLogs.rows.length).toBe(0);

    // Super-admin sees all rows.
    const seatLogs = await selectRowsAs(
      SEAT,
      'super_admin',
      null,
      'select 1 from franchisor_access_log',
    );
    expect(seatLogs.rows.length).toBe(totals.rows[0].all_rows);

    // Franchisor sees its own history only.
    const fr1Logs = await selectRowsAs(
      FRANCHISOR_1,
      'franchisor',
      null,
      'select franchisor_profile_id from franchisor_access_log',
    );
    expect(fr1Logs.rows.length).toBe(totals.rows[0].fr1_rows);
    for (const row of fr1Logs.rows) expect(row.franchisor_profile_id).toBe(FRANCHISOR_1);

    // Grants table: owner scoped to own center, super-admin sees all, franchisor own rows.
    const owner1Grants = await selectRowsAs(
      OWNER_1,
      'owner',
      CENTER_1,
      'select center_id from franchisor_grants',
    );
    expect(owner1Grants.rows.length).toBe(grantTotals.rows[0].c1_rows);
    for (const row of owner1Grants.rows) expect(row.center_id).toBe(CENTER_1);

    const owner2Grants = await selectRowsAs(
      OWNER_2,
      'owner',
      CENTER_2,
      'select center_id from franchisor_grants',
    );
    expect(owner2Grants.rows.length).toBe(grantTotals.rows[0].c2_rows);
    for (const row of owner2Grants.rows) expect(row.center_id).toBe(CENTER_2);

    const seatGrants = await selectRowsAs(
      SEAT,
      'super_admin',
      null,
      'select 1 from franchisor_grants',
    );
    expect(seatGrants.rows.length).toBe(grantTotals.rows[0].all_rows);

    const fr1Grants = await selectRowsAs(
      FRANCHISOR_1,
      'franchisor',
      null,
      'select franchisor_profile_id from franchisor_grants',
    );
    expect(fr1Grants.rows.length).toBe(grantTotals.rows[0].fr1_rows);
    for (const row of fr1Grants.rows) expect(row.franchisor_profile_id).toBe(FRANCHISOR_1);
  });
});
