// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

/**
 * CLT-T-183: the platform-seat commission screen threw `value.trim is not a
 * function` on both render and save. The cause was a `type="number"` binding:
 * Svelte hands the bound state a number, while `parseBp` called `value.trim()`.
 *
 * This test mounts the real route component with a mocked `authFetch`, types
 * whole basis points into the commission and one fee-head input, and clicks
 * `Save draft`. It asserts the POST carries parsed integers. Invalid input
 * (`abc`, 10001) must not send a request at all.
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
  {
    fee_head_id: 'head-tuition-2',
    code: 'TUITION_2',
    name: 'Tuition 2',
    has_rate: true,
    amount_poisha: '300000',
    vat_poisha: '0',
    commission_bp: 4200,
  },
  {
    fee_head_id: 'head-half-1',
    code: 'HALF_1',
    name: 'Half 1',
    has_rate: true,
    amount_poisha: '150000',
    vat_poisha: '0',
    commission_bp: 4200,
  },
  {
    fee_head_id: 'head-half-2',
    code: 'HALF_2',
    name: 'Half 2',
    has_rate: true,
    amount_poisha: '150000',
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
  // The center list arrives after the first render; the select needs its option
  // before a value can be set on it.
  await vi.waitFor(() => {
    expect(
      document.querySelector(`#seat-rates-center option[value="${CENTER_ID}"]`),
    ).not.toBeNull();
  });

  const select = document.querySelector<HTMLSelectElement>('#seat-rates-center')!;
  select.value = CENTER_ID;
  select.dispatchEvent(new Event('change', { bubbles: true }));

  await vi.waitFor(() => {
    expect(document.querySelector('[data-testid="commission-bp-input"]')).not.toBeNull();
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

describe('seat commission screen saves a draft (CLT-T-183)', () => {
  it('renders the published baseline without a page error', async () => {
    const errors = pageErrors();
    component = await openScreen();

    const commission = document.querySelector<HTMLInputElement>(
      '[data-testid="commission-bp-input"]',
    )!;
    expect(commission.value).toBe('4200');
    expect(document.body.textContent).toContain('42.00%');
    expect(document.body.textContent).toMatch(/Version\s+1/);
    expect(errors).toEqual([]);
  });

  it('POSTs parsed integers from typed commission and per-head override', async () => {
    const errors = pageErrors();
    component = await openScreen();

    const commission = document.querySelector<HTMLInputElement>(
      '[data-testid="commission-bp-input"]',
    )!;
    type(commission, '4300');

    const headInputs = [...document.querySelectorAll<HTMLInputElement>('tbody input')];
    expect(headInputs).toHaveLength(HEADS.length);
    type(headInputs[0]!, '4450');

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
    expect(post[0]).toBe('/api/v1/admin/super/rates');
    const body = JSON.parse((post[1] as RequestInit).body as string) as {
      centerId: string;
      commissionBp: number;
      headCommissions: Array<{ feeHeadId: string; commissionBp: number }>;
    };
    expect(body.centerId).toBe(CENTER_ID);
    expect(body.commissionBp).toBe(4300);
    expect(body.headCommissions).toHaveLength(HEADS.length);
    expect(body.headCommissions[0]).toEqual({ feeHeadId: 'head-admission', commissionBp: 4450 });
    expect(body.headCommissions[1]).toEqual({ feeHeadId: 'head-tuition-1', commissionBp: 4200 });
    expect(errors).toEqual([]);
  });

  it('does not POST an invalid commission (abc, 10001) and shows the error', async () => {
    component = await openScreen();

    const commission = document.querySelector<HTMLInputElement>(
      '[data-testid="commission-bp-input"]',
    )!;

    type(commission, 'abc');
    clickSave();
    expect(
      mockAuthFetch.mock.calls.filter(([, init]) => (init as RequestInit)?.method === 'POST'),
    ).toHaveLength(0);
    expect(document.body.textContent).toContain('Enter whole basis points between 0 and 10000.');

    type(commission, '10001');
    clickSave();
    expect(
      mockAuthFetch.mock.calls.filter(([, init]) => (init as RequestInit)?.method === 'POST'),
    ).toHaveLength(0);
  });
});
