import prisma from '@/lib/db';
import ipospays from '@/lib/ipospays';
import { recordInvoicePayment } from '@/lib/ghl-invoices';
import { toIposRef } from '@/lib/transactions';

// Transactions started from a direct pay link store the GHL invoice as "paylink:<invoiceId>"
// so the GHL-checkout code paths (verify, webhook to GHL) leave them alone.
export const PAYLINK_PREFIX = 'paylink:';

// ghlTransactionId is unused for pay-link transactions, so it doubles as the
// "recorded on the GHL invoice" marker and a lock against recording twice.
const RECORDING = 'paylink:recording';
const RECORDED = 'paylink:recorded';

type Tx = NonNullable<Awaited<ReturnType<typeof prisma.transaction.findUnique>>> & {
  merchant: { iposTpn: string | null };
};

export function isPayLinkTx(tx: { ghlInvoiceId: string | null }): boolean {
  return !!tx.ghlInvoiceId?.startsWith(PAYLINK_PREFIX);
}

export function payLinkInvoiceId(tx: { ghlInvoiceId: string | null }): string {
  return (tx.ghlInvoiceId || '').slice(PAYLINK_PREFIX.length);
}

export type PayLinkStatus = 'pending' | 'succeeded' | 'failed';

/**
 * Asks iPOSpays for the real result (webhooks are unauthenticated, so they are never trusted
 * on their own here), updates our record, and once paid records the payment on the GHL invoice.
 * Safe to call repeatedly from the return page poll and the webhook.
 */
export async function confirmPayLink(tx: Tx): Promise<{ status: PayLinkStatus; recorded: boolean }> {
  let status: PayLinkStatus = tx.status === 'SUCCESS' ? 'succeeded' : tx.status === 'FAILED' ? 'failed' : 'pending';
  let last4: string | undefined;
  let rrn = tx.iposRrn || undefined;

  // Keep asking until it's a success, even after a failure: a "failed" read can be followed by
  // a successful retry on the same iPOSpays page, and that payment must still be recorded.
  if (tx.status !== 'SUCCESS') {
    try {
      const data = await ipospays.queryPaymentStatus(tx.merchant.iposTpn || '', tx.id);
      const r = data?.iposHPResponse;
      if (r) {
        const code = String(r.responseCode ?? '');
        if (code === '200') {
          status = 'succeeded';
          rrn = r.rrn || rrn;
          const masked = String(r.cardLast4Digit ?? r.cardLastFourDigits ?? r.maskedCardNumber ?? r.cardNumber ?? '');
          const digits = masked.replace(/\D/g, '');
          if (digits.length >= 4) last4 = digits.slice(-4);
        } else if (code === '400') {
          // iPOSpays reports declines as 400 (same code the webhook uses)
          status = 'failed';
        }
      }
    } catch (err) {
      console.error('Pay link status query failed:', err);
    }
  }

  if (status === 'succeeded' && tx.status !== 'SUCCESS') {
    await prisma.transaction.update({ where: { id: tx.id }, data: { status: 'SUCCESS', iposRrn: rrn || 'N/A' } });
  } else if (status === 'failed' && tx.status === 'PENDING') {
    await prisma.transaction.update({ where: { id: tx.id }, data: { status: 'FAILED' } });
  }

  if (status !== 'succeeded') return { status, recorded: false };
  if (tx.ghlTransactionId === RECORDED) return { status, recorded: true };

  // Take the lock; anyone else already recording (or done) skips.
  const lock = await prisma.transaction.updateMany({
    where: { id: tx.id, OR: [{ ghlTransactionId: null }, { ghlTransactionId: '' }] },
    data: { ghlTransactionId: RECORDING },
  });
  if (lock.count === 0) {
    const fresh = await prisma.transaction.findUnique({ where: { id: tx.id } });
    return { status, recorded: fresh?.ghlTransactionId === RECORDED };
  }

  const result = await recordInvoicePayment({
    invoiceId: payLinkInvoiceId(tx),
    amount: tx.amount,
    last4,
    notes: `Paid online by pay link through iPOSpays. Ref ${toIposRef(tx.id)}${rrn ? `, RRN ${rrn}` : ''}.`,
  });

  await prisma.transaction.update({
    where: { id: tx.id },
    // On failure, release the lock so the next poll or webhook retries
    data: { ghlTransactionId: result.ok ? RECORDED : null },
  });
  if (!result.ok) {
    console.error(`⚠️ Paid but not recorded on GHL invoice ${payLinkInvoiceId(tx)} (tx ${tx.id}): ${result.error}`);
  }
  return { status, recorded: result.ok };
}
