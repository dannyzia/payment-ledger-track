/**
 * Pure parent-message template helpers (Plan 025 §4.9): literal placeholder
 * substitution and hand-off URIs for Call, SMS, Mail and WhatsApp. No regex
 * replacement or eval on template text.
 */

export const MESSAGE_TOKENS = [
  '{student}',
  '{roll_no}',
  '{guardian}',
  '{amount}',
  '{month}',
  '{due_date}',
  '{last_date}',
  '{center}',
] as const;

export type MessageToken = (typeof MESSAGE_TOKENS)[number];

export type MessageTemplateKey =
  'student' | 'roll_no' | 'guardian' | 'amount' | 'month' | 'due_date' | 'last_date' | 'center';

export type MessageTemplateValues = Partial<Record<MessageTemplateKey, string | null | undefined>>;

/** Replace known tokens literally; unknown `{...}` text stays as written. */
export function renderMessageTemplate(template: string, values: MessageTemplateValues): string {
  let rendered = template;
  for (const token of MESSAGE_TOKENS) {
    const key = token.slice(1, -1) as MessageTemplateKey;
    rendered = rendered.replaceAll(token, values[key] ?? '');
  }
  return rendered;
}

/**
 * Normalise a Bangladesh phone number for `wa.me`: strip spaces, dashes and
 * parentheses; `01XXXXXXXXX` becomes `8801XXXXXXXXX`; `+8801...` and `8801...`
 * stay in `8801...` form. Returns `null` when the result is not a 10–15 digit
 * number.
 */
export function normalizeBangladeshWhatsapp(phone: string | null | undefined): string | null {
  if (!phone) return null;
  let cleaned = phone.trim().replace(/[\s\-()]/g, '');
  if (!cleaned) return null;
  if (cleaned.startsWith('+')) cleaned = cleaned.slice(1);
  if (!/^\d+$/.test(cleaned)) return null;
  if (/^01\d{9}$/.test(cleaned)) return `88${cleaned}`;
  if (cleaned.length < 10 || cleaned.length > 15) return null;
  return cleaned;
}

function normalizeDialPhone(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const cleaned = phone.trim().replace(/[\s\-()]/g, '');
  if (!/^\+?\d{10,15}$/.test(cleaned)) return null;
  return cleaned;
}

export type CommunicationChannel = 'call' | 'sms' | 'email' | 'whatsapp';

export interface CommunicationUriParams {
  phone?: string | null;
  whatsapp?: string | null;
  email?: string | null;
  subject?: string | null;
  body?: string | null;
}

/** Build the native-app hand-off URI for a channel, or `null` if contact data is unusable. */
export function buildCommunicationUri(
  channel: CommunicationChannel,
  params: CommunicationUriParams,
): string | null {
  const body = params.body ?? '';
  if (channel === 'call') {
    const phone = normalizeDialPhone(params.phone);
    return phone ? `tel:${phone}` : null;
  }
  if (channel === 'sms') {
    const phone = normalizeDialPhone(params.phone);
    return phone ? `sms:${phone}?body=${encodeURIComponent(body)}` : null;
  }
  if (channel === 'email') {
    const email = (params.email ?? '').trim();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
    const subject = encodeURIComponent(params.subject ?? '');
    return `mailto:${email}?subject=${subject}&body=${encodeURIComponent(body)}`;
  }
  const whatsapp = normalizeBangladeshWhatsapp(params.whatsapp);
  return whatsapp ? `https://wa.me/${whatsapp}?text=${encodeURIComponent(body)}` : null;
}
