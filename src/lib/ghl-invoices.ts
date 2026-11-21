// Reads and pays GHL invoices for the direct pay link (/pay/[invoiceId]).
//
// The marketplace app's OAuth token only has payments/custom-provider scopes, so invoice calls
// use a Private Integration token for the location instead:
//   GHL_INVOICE_TOKEN        Private Integration token with invoices.readonly + invoices.write
//   GHL_INVOICE_LOCATION_ID  the sub-account (location) that token belongs to

const API = 'https://services.leadconnectorhq.com';
const VERSION = '2021-07-28';

export interface PayableInvoice {
  id: string;
  number: string;
  status: string;
  amountDue: number; // dollars
  currency: string;
  businessName: string;
  customerName: string;
  customerEmail: string;
}

export function invoiceLocationId(): string {
  return process.env.GHL_INVOICE_LOCATION_ID || '';
}

function token(): string {
  const t = process.env.GHL_INVOICE_TOKEN;
  if (!t || !invoiceLocationId()) {
    throw new Error('GHL_INVOICE_TOKEN and GHL_INVOICE_LOCATION_ID must be set for pay links');
  }
  return t;
}

// GHL invoice IDs are 24-character hex IDs. Invoice numbers are not accepted: they are
// sequential, so anyone could walk through them and see other customers' invoices.
export function isInvoiceId(id: string): boolean {
  return /^[0-9a-f]{24}$/i.test(id);
}

export async function getInvoice(invoiceId: string): Promise<PayableInvoice | null> {
  if (!isInvoiceId(invoiceId)) return null;
  const qs = new URLSearchParams({ altId: invoiceLocationId(), altType: 'location' });
  const res = await fetch(`${API}/invoices/${invoiceId}?${qs}`, {
    headers: { Authorization: `Bearer ${token()}`, Version: VERSION, Accept: 'application/json' },
    cache: 'no-store',
  });
  if (res.status === 404 || res.status === 400) return null;
  if (!res.ok) {
    console.error('GHL getInvoice failed:', res.status, await res.text());
    throw new Error(`GHL invoice lookup failed (${res.status})`);
  }
  const body = await res.json();
  const inv = body.invoice ?? body;
  // Never expose an invoice from another location even if the token could read it
  if (inv.altId && inv.altId !== invoiceLocationId()) return null;

  return {
    id: inv._id || invoiceId,
    number: `${inv.invoiceNumberPrefix || 'INV-'}${inv.invoiceNumber ?? ''}`,
    status: inv.status,
    amountDue: Number(inv.amountDue ?? 0),
    currency: inv.currency || 'USD',
    businessName: (inv.businessDetails?.name || '').trim(),
    customerName: (inv.contactDetails?.name || '').trim(),
    customerEmail: inv.contactDetails?.email || '',
  };
}

export function isPayable(inv: PayableInvoice): boolean {
  return ['sent', 'partially_paid'].includes(inv.status) && inv.amountDue > 0;
}

export async function recordInvoicePayment(params: {
  invoiceId: string;
  amount: number; // dollars
  last4?: string;
  notes: string;
}): Promise<{ ok: boolean; error?: string }> {
  const body: Record<string, unknown> = {
    altId: invoiceLocationId(),
    altType: 'location',
    amount: params.amount,
    notes: params.notes,
    fulfilledAt: new Date().toISOString(),
  };
  if (params.last4 && /^\d{4}$/.test(params.last4)) {
    body.mode = 'card';
    body.card = { last4: params.last4 };
  } else {
    body.mode = 'other';
  }

  const res = await fetch(`${API}/invoices/${params.invoiceId}/record-payment`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token()}`,
      Version: VERSION,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const text = await res.text();
    console.error('GHL record-payment failed:', res.status, text);
    return { ok: false, error: `${res.status} ${text.slice(0, 300)}` };
  }
  return { ok: true };
}
