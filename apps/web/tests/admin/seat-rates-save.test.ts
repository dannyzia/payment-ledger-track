// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

/**
 * CLT-T-193 (CLT-D-062 Option A): the Super Admin support override at
 * `/admin/super/rates` uses the same dual-mode rules as the center panel —
 * commission is entered as Amount (BDT) OR Rate (%), never raw basis points.
 * Entering one clears the other. The POST carries `commission: { mode, ... }`
 * and per-head dual-mode entries.
 */

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));

vi.mock('$lib/auth/session.svelte', () => ({
  session: { user: { id: 'seat-user', email: 'seat@test', role: 'super_admin', active: true } },
}));

const mockAuthFetch = vi.fn();
vi.mock('$lib/api/client', () => ({
  authFetch: (...args: unknown[]) => mockAuthFetch(...args),
}));

const { default: Page } = await import('../../src/routes/(app)/admin/super/rates/+page.svelte');

const CENTER_ID = '6d4212ec-37d9-4e71-b767-6f0b418a90e7';

const HEADS = [
  {
    fee_head_id: 'head-admission',
    code: 'ADMISSION',
    name: 'Admission',
    has_rate: true,
    amount_poisha: '500000',
    vat_poisha: '0',
    commission_bp: 4200,
  },
  {
    fee_head_id: 'head-tuition-1',
    code: 'TUITION_1',
    name: 'Tuition 1',
    has_rate: true,
    amount_poisha: '300000',
    vat_poisha: '0',
    commission_bp: 4200,
  },
];

const PUBLISHED = {
  id: 'profile-v1',
  version: 1,
  status: 'published',
  effective_from: '2026-01-01',
  vat_mode: 'manual',
  vat_bp: 0,
  commission_base: 'gross',
  commission_bp: 4200,
  commission_mode: 'percent',
  commission_poisha: '0',
};

function json(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as unknown as Response;
}

function pageErrors(): Error[] {
  const errors: Error[] = [];
  window.addEventListener('error', (event) => {
    errors.push(event.error instanceof Error ? event.error : new Error(String(event.message)));
  });
  return errors;
}

function byText(selector: string, text: string): HTMLElement | null {
  return (
    [...document.querySelectorAll<HTMLElement>(selector)].find((el) =>
      (el.textContent ?? '').includes(text),
    ) ?? null
  );
}

async function openScreen() {
  const component = mount(Page, { target: document.body });
  await vi.waitFor(() => {
    expect(
      document.querySelector(`#seat-rates-center option[value="${CENTER_ID}"]`),
    ).not.toBeNull();
  });

  const select = document.querySelector<HTMLSelectElement>('#seat-rates-center')!;
  select.value = CENTER_ID;
  select.dispatchEvent(new Event('change', { bubbles: true }));

  await vi.waitFor(() => {
    expect(document.querySelector('[data-testid="commission-rate-input"]')).not.toBeNull();
  });

  return component;
}

function type(input: HTMLInputElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  flushSync();
}

function clickSave(): void {
  const save = byText('button', 'Save draft');
  expect(save, 'Save draft button is on screen').not.toBeNull();
  save!.click();
  flushSync();
}

let component: ReturnType<typeof mount> | null = null;

beforeEach(() => {
  mockAuthFetch.mockReset();
  mockAuthFetch.mockImplementation((input: string, init?: RequestInit) => {
    if (input === '/api/v1/admin/super/centers') {
      return Promise.resolve(
        json({ centers: [{ id: CENTER_ID, code: 'MHK', name: 'Mohakhali' }] }),
      );
    }
    if (input.startsWith('/api/v1/admin/super/rates?centerId=')) {
      return Promise.resolve(json({ published: PUBLISHED, draft: null, feeHeads: HEADS }));
    }
    if (input === '/api/v1/admin/super/rates' && init?.method === 'POST') {
      return Promise.resolve(json({ profileId: 'profile-draft', version: 2 }));
    }
    return Promise.reject(new Error(`unexpected request: ${input}`));
  });
});

afterEach(() => {
  if (component) {
    unmount(component);
    component = null;
  }
  document.body.innerHTML = '';
});

describe('seat commission screen dual-mode (CLT-T-193)', () => {
  it('renders the published baseline with a percentage rate and no raw basis points', async () => {
    const errors = pageErrors();
    component = await openScreen();

    const rate = document.querySelector<HTMLInputElement>('[data-testid="commission-rate-input"]')!;
    expect(rate.value).toBe('42');
    expect(document.body.textContent).toContain('42%');
    expect(document.body.textContent).toMatch(/Version\s+1/);
    expect(errors).toEqual([]);
  });

  it('cross-clears: entering Amount (BDT) clears Rate (%) and POSTs fixed mode', async () => {
    const errors = pageErrors();
    component = await openScreen();

    const amount = document.querySelector<HTMLInputElement>(
      '[data-testid="commission-amount-input"]',
    )!;
    const rate = document.querySelector<HTMLInputElement>('[data-testid="commission-rate-input"]')!;
    type(amount, '1500');
    expect(rate.value).toBe('');
    expect(amount.value).toBe('1500');

    clickSave();

    await vi.waitFor(() => {
      const posts = mockAuthFetch.mock.calls.filter(
        ([, init]) => (init as RequestInit | undefined)?.method === 'POST',
      );
      expect(posts).toHaveLength(1);
    });

    const post = mockAuthFetch.mock.calls.find(
      ([, init]) => (init as RequestInit | undefined)?.method === 'POST',
    )!;
    const body = JSON.parse((post[1] as RequestInit).body as string) as {
      centerId: string;
      commission: { mode: string; amountPoisha?: string; rateBp?: number };
      headCommissions: Array<{ feeHeadId: string; mode: string; rateBp?: number }>;
    };
    expect(body.centerId).toBe(CENTER_ID);
    expect(body.commission).toEqual({
      mode: 'fixed',
      amountPoisha: '150000',
      base: 'gross',
    });
    expect(body.headCommissions).toHaveLength(HEADS.length);
    expect(body.headCommissions[0]).toEqual({
      feeHeadId: 'head-admission',
      mode: 'percent',
      rateBp: 4200,
    });
    expect(errors).toEqual([]);
  });

  it('entering Rate (%) clears Amount (BDT) and POSTs percent mode', async () => {
    component = await openScreen();

    const amount = document.querySelector<HTMLInputElement>(
      '[data-testid="commission-amount-input"]',
    )!;
    const rate = document.querySelector<HTMLInputElement>('[data-testid="commission-rate-input"]')!;
    type(amount, '1500');
    type(rate, '12.5');
    expect(amount.value).toBe('');

    clickSave();

    await vi.waitFor(() => {
      const posts = mockAuthFetch.mock.calls.filter(
        ([, init]) => (init as RequestInit | undefined)?.method === 'POST',
      );
      expect(posts).toHaveLength(1);
    });
    const post = mockAuthFetch.mock.calls.find(
      ([, init]) => (init as RequestInit | undefined)?.method === 'POST',
    )!;
    const body = JSON.parse((post[1] as RequestInit).body as string) as {
      commission: { mode: string; rateBp?: number };
    };
    expect(body.commission.mode).toBe('percent');
    expect(body.commission.rateBp).toBe(1250);
  });

  it('supports fixed per-head commission and cross-clears its rate input', async () => {
    component = await openScreen();

    const headAmount = document.querySelector<HTMLInputElement>(
      '[data-testid="head-commission-amount-ADMISSION"]',
    )!;
    const headRate = document.querySelector<HTMLInputElement>(
      '[data-testid="head-commission-rate-ADMISSION"]',
    )!;
    type(headAmount, '250');
    expect(headRate.value).toBe('');

    clickSave();

    await vi.waitFor(() => {
      const posts = mockAuthFetch.mock.calls.filter(
        ([, init]) => (init as RequestInit | undefined)?.method === 'POST',
      );
      expect(posts).toHaveLength(1);
    });
    const post = mockAuthFetch.mock.calls.find(
      ([, init]) => (init as RequestInit | undefined)?.method === 'POST',
    )!;
    const body = JSON.parse((post[1] as RequestInit).body as string) as {
      headCommissions: Array<{ feeHeadId: string; mode: string; amountPoisha?: string }>;
    };
    expect(body.headCommissions[0]).toEqual({
      feeHeadId: 'head-admission',
      mode: 'fixed',
      amountPoisha: '25000',
    });
  });

  it('does not POST an invalid rate (abc, 10001) and shows the error', async () => {
    component = await openScreen();

    const rate = document.querySelector<HTMLInputElement>('[data-testid="commission-rate-input"]')!;

    type(rate, 'abc');
    clickSave();
    expect(
      mockAuthFetch.mock.calls.filter(([, init]) => (init as RequestInit)?.method === 'POST'),
    ).toHaveLength(0);
    expect(document.body.textContent).toContain(
      'Enter a valid commission: an amount in BDT or a percentage from 0 to 100.',
    );

    type(rate, '10001');
    clickSave();
    expect(
      mockAuthFetch.mock.calls.filter(([, init]) => (init as RequestInit)?.method === 'POST'),
    ).toHaveLength(0);
  });
});
