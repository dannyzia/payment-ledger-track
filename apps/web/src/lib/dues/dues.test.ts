import { describe, expect, it } from 'vitest';
import {
  computeDueDisplayState,
  isUpcomingMonthVisible,
  nextMonthOf,
  prevMonthOf,
  summarizeDues,
  todayDhakaDate,
  type DueSummaryRow,
} from './state';
import {
  buildCommunicationUri,
  MESSAGE_TOKENS,
  normalizeBangladeshWhatsapp,
  renderMessageTemplate,
} from './templates';

describe('todayDhakaDate', () => {
  it('formats the Asia/Dhaka calendar date as YYYY-MM-DD', () => {
    expect(todayDhakaDate(new Date('2026-12-16T12:00:00.000Z'))).toBe('2026-12-16');
  });

  it('rolls to the next day after 18:00 UTC (midnight in Dhaka)', () => {
    expect(todayDhakaDate(new Date('2026-12-31T18:30:00.000Z'))).toBe('2027-01-01');
    expect(todayDhakaDate(new Date('2026-12-31T17:59:59.000Z'))).toBe('2026-12-31');
  });
});

describe('month helpers', () => {
  it('moves forward and back across year boundaries', () => {
    expect(nextMonthOf('2026-12')).toBe('2027-01');
    expect(nextMonthOf('2026-01')).toBe('2026-02');
    expect(prevMonthOf('2026-01')).toBe('2025-12');
    expect(prevMonthOf('2026-03')).toBe('2026-02');
    expect(prevMonthOf(nextMonthOf('2026-07'))).toBe('2026-07');
  });
});

describe('isUpcomingMonthVisible', () => {
  it('is true from the notice day onward', () => {
    expect(isUpcomingMonthVisible('2026-12-19', 20)).toBe(false);
    expect(isUpcomingMonthVisible('2026-12-20', 20)).toBe(true);
    expect(isUpcomingMonthVisible('2026-12-21', 20)).toBe(true);
    expect(isUpcomingMonthVisible('2026-12-01', 1)).toBe(true);
  });
});

describe('computeDueDisplayState', () => {
  const base = {
    status: 'pending' as const,
    upcoming_from: '2026-12-20',
    due_date: '2027-01-01',
    last_payment_date: '2027-01-10',
  };

  it('maps paid to done and waived to waived regardless of dates', () => {
    expect(computeDueDisplayState({ ...base, status: 'paid' }, '2026-12-01')).toBe('done');
    expect(computeDueDisplayState({ ...base, status: 'waived' }, '2027-02-01')).toBe('waived');
  });

  it('follows the scheduled -> upcoming -> pending -> overdue timeline for pending dues', () => {
    expect(computeDueDisplayState(base, '2026-12-19')).toBe('scheduled');
    expect(computeDueDisplayState(base, '2026-12-20')).toBe('upcoming');
    expect(computeDueDisplayState(base, '2026-12-31')).toBe('upcoming');
    expect(computeDueDisplayState(base, '2027-01-01')).toBe('pending');
    expect(computeDueDisplayState(base, '2027-01-10')).toBe('pending');
    expect(computeDueDisplayState(base, '2027-01-11')).toBe('overdue');
  });
});

describe('summarizeDues', () => {
  const today = '2026-12-16';

  it('counts each display state and sums poisha with BigInt strings', () => {
    const rows: DueSummaryRow[] = [
      {
        status: 'paid',
        upcoming_from: '2026-11-20',
        due_date: '2026-12-01',
        last_payment_date: '2026-12-10',
        amount_poisha: '1000',
      },
      {
        status: 'waived',
        upcoming_from: '2026-11-20',
        due_date: '2026-12-01',
        last_payment_date: '2026-12-10',
        amount_poisha: '200',
      },
      {
        status: 'pending',
        upcoming_from: '2027-01-20',
        due_date: '2027-02-01',
        last_payment_date: '2027-02-10',
        amount_poisha: '300',
      },
      {
        status: 'pending',
        upcoming_from: '2026-12-01',
        due_date: '2026-12-20',
        last_payment_date: '2026-12-28',
        amount_poisha: '400',
      },
      {
        status: 'pending',
        upcoming_from: '2026-11-20',
        due_date: '2026-12-15',
        last_payment_date: '2026-12-20',
        amount_poisha: '500',
      },
      {
        status: 'pending',
        upcoming_from: '2026-11-20',
        due_date: '2026-11-01',
        last_payment_date: '2026-11-10',
        amount_poisha: '600',
      },
    ];

    expect(summarizeDues(rows, today)).toEqual({
      total: 6,
      done: 1,
      waived: 1,
      scheduled: 1,
      upcoming: 1,
      pending: 1,
      overdue: 1,
      totalPoisha: '3000',
      collectedPoisha: '1000',
      pendingPoisha: '1800',
    });
  });

  it('keeps exact totals above Number.MAX_SAFE_INTEGER', () => {
    const rows: DueSummaryRow[] = [
      {
        status: 'paid',
        upcoming_from: '2026-11-20',
        due_date: '2026-12-01',
        last_payment_date: '2026-12-10',
        amount_poisha: '9007199254740993',
      },
      {
        status: 'pending',
        upcoming_from: '2026-11-20',
        due_date: '2026-12-01',
        last_payment_date: '2026-12-10',
        amount_poisha: '9007199254740995',
      },
    ];

    const summary = summarizeDues(rows, today);
    expect(summary.totalPoisha).toBe('18014398509481988');
    expect(summary.collectedPoisha).toBe('9007199254740993');
    expect(summary.pendingPoisha).toBe('9007199254740995');
  });

  it('returns zero totals for an empty list', () => {
    expect(summarizeDues([], today)).toEqual({
      total: 0,
      done: 0,
      waived: 0,
      scheduled: 0,
      upcoming: 0,
      pending: 0,
      overdue: 0,
      totalPoisha: '0',
      collectedPoisha: '0',
      pendingPoisha: '0',
    });
  });
});

describe('message templates', () => {
  it('declares the Plan 025 token set in order', () => {
    expect([...MESSAGE_TOKENS]).toEqual([
      '{student}',
      '{roll_no}',
      '{guardian}',
      '{amount}',
      '{month}',
      '{due_date}',
      '{last_date}',
      '{center}',
    ]);
  });

  it('replaces every known token literally, repeated or not, and leaves unknown tokens', () => {
    const template =
      'Dear {guardian}, {student} ({roll_no}) fee for {month} is {amount} BDT. Due {due_date}, last {last_date}. {student} - {center}. {unknown} {student}';
    const rendered = renderMessageTemplate(template, {
      student: 'Rahim',
      roll_no: 'R-001',
      guardian: 'Karim',
      amount: '1500',
      month: 'January 2027',
      due_date: '2027-01-01',
      last_date: '2027-01-10',
      center: 'Dhaka Center',
    });

    expect(rendered).toBe(
      'Dear Karim, Rahim (R-001) fee for January 2027 is 1500 BDT. Due 2027-01-01, last 2027-01-10. Rahim - Dhaka Center. {unknown} Rahim',
    );
  });

  it('turns missing or null values into empty text without evaluating the template', () => {
    expect(renderMessageTemplate('{student}:{amount}:{missing}', { student: null })).toBe(
      '::{missing}',
    );
    expect(renderMessageTemplate('{amount}$1', { amount: '100' })).toBe('100$1');
  });
});

describe('normalizeBangladeshWhatsapp', () => {
  it('converts local 01 numbers to 8801 form and strips formatting', () => {
    expect(normalizeBangladeshWhatsapp('01712345678')).toBe('8801712345678');
    expect(normalizeBangladeshWhatsapp('(01712) 345-678')).toBe('8801712345678');
  });

  it('keeps +880 and 880 numbers in 880 form', () => {
    expect(normalizeBangladeshWhatsapp('+8801712345678')).toBe('8801712345678');
    expect(normalizeBangladeshWhatsapp('+880 1712-345678')).toBe('8801712345678');
    expect(normalizeBangladeshWhatsapp('8801712345678')).toBe('8801712345678');
  });

  it('returns null for missing, malformed, too short or too long numbers', () => {
    expect(normalizeBangladeshWhatsapp(null)).toBeNull();
    expect(normalizeBangladeshWhatsapp(undefined)).toBeNull();
    expect(normalizeBangladeshWhatsapp('')).toBeNull();
    expect(normalizeBangladeshWhatsapp('   ')).toBeNull();
    expect(normalizeBangladeshWhatsapp('01712abc678')).toBeNull();
    expect(normalizeBangladeshWhatsapp('017123')).toBeNull();
    expect(normalizeBangladeshWhatsapp('1234567890123456')).toBeNull();
  });

  it('accepts a 10–15 digit international number as digits', () => {
    expect(normalizeBangladeshWhatsapp('1234567890')).toBe('1234567890');
  });
});

describe('buildCommunicationUri', () => {
  it('builds tel: from a valid phone and refuses missing or invalid phones', () => {
    expect(buildCommunicationUri('call', { phone: '017 1234-5678' })).toBe('tel:01712345678');
    expect(buildCommunicationUri('call', { phone: null })).toBeNull();
    expect(buildCommunicationUri('call', { phone: 'abc' })).toBeNull();
  });

  it('builds sms: with an encoded body', () => {
    expect(buildCommunicationUri('sms', { phone: '01712345678', body: 'Fee & due!' })).toBe(
      'sms:01712345678?body=Fee%20%26%20due!',
    );
    expect(buildCommunicationUri('sms', { phone: '01712345678' })).toBe('sms:01712345678?body=');
    expect(buildCommunicationUri('sms', { phone: null, body: 'x' })).toBeNull();
  });

  it('builds mailto: with encoded subject and body', () => {
    expect(
      buildCommunicationUri('email', {
        email: 'guardian@example.com',
        subject: 'Fee Notice',
        body: 'Dear guardian, fee due.',
      }),
    ).toBe('mailto:guardian@example.com?subject=Fee%20Notice&body=Dear%20guardian%2C%20fee%20due.');
    expect(buildCommunicationUri('email', { email: 'not-an-email', body: 'x' })).toBeNull();
    expect(buildCommunicationUri('email', { email: null, body: 'x' })).toBeNull();
  });

  it('builds wa.me from a normalized whatsapp number with an encoded text', () => {
    expect(
      buildCommunicationUri('whatsapp', {
        whatsapp: '01712345678',
        body: 'ফি বাকি আছে',
      }),
    ).toBe(`https://wa.me/8801712345678?text=${encodeURIComponent('ফি বাকি আছে')}`);
    expect(buildCommunicationUri('whatsapp', { whatsapp: '+8801712345678', body: 'Hi' })).toBe(
      'https://wa.me/8801712345678?text=Hi',
    );
    expect(buildCommunicationUri('whatsapp', { whatsapp: null, body: 'Hi' })).toBeNull();
    expect(buildCommunicationUri('whatsapp', { whatsapp: 'abc', body: 'Hi' })).toBeNull();
  });
});
