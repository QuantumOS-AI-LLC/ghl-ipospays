import prisma from '@/lib/db';

// Keys whose values must never be written to the event log.
const SECRET_KEYS = /token|secret|apikey|api_key|password|authorization|card(number|token)|ccnumber|cvv/i;

function scrub(value: unknown, depth = 0): unknown {
  if (depth > 5 || value == null) return value;
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => scrub(v, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SECRET_KEYS.test(k) ? '[redacted]' : scrub(v, depth + 1);
    }
    return out;
  }
  if (typeof value === 'string' && value.length > 2000) return value.slice(0, 2000) + '…';
  return value;
}

export interface PaymentEventInput {
  type: string;
  ok?: boolean;
  message?: string | null;
  locationId?: string | null;
  transactionId?: string | null;
  subscriptionId?: string | null;
  ghlTransactionId?: string | null;
  ghlSubscriptionId?: string | null;
  data?: unknown;
}

/** Records one payment event. Never throws: logging must not break a payment. */
export async function logEvent(e: PaymentEventInput) {
  try {
    await prisma.paymentEvent.create({
      data: {
        type: e.type,
        ok: e.ok ?? true,
        message: e.message ? String(e.message).slice(0, 1000) : null,
        locationId: e.locationId ?? null,
        transactionId: e.transactionId ?? null,
        subscriptionId: e.subscriptionId ?? null,
        ghlTransactionId: e.ghlTransactionId ?? null,
        ghlSubscriptionId: e.ghlSubscriptionId ?? null,
        data: e.data === undefined ? undefined : (scrub(e.data) as object),
      },
    });
  } catch (err) {
    console.error('logEvent failed:', err);
  }
}
