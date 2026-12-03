import { NextResponse, after } from 'next/server';
import prisma from '@/lib/db';
import ghlService from '@/lib/ghl';
import { findTransactionByIposRef } from '@/lib/transactions';
import ipospays, { unwrapHp, safeShape } from '@/lib/ipospays';
import { activateSubscriptionFromPayment, saveCardFromSetup } from '@/lib/subscriptions';
import { logEvent } from '@/lib/events';

// Room for the background confirmation (a few checks, a few seconds apart)
export const maxDuration = 30;

const DELAYS_MS = [1000, 2000, 3000, 5000, 8000];

async function confirmAndApply(txId: string, claim: { responseCode: unknown; rrn?: string; iposTxId?: string }) {
  let isSuccess = false;
  let check: any = null;
  for (let attempt = 1; attempt <= DELAYS_MS.length && !isSuccess; attempt++) {
    await new Promise((r) => setTimeout(r, DELAYS_MS[attempt - 1]));
    const current = await prisma.transaction.findUnique({ where: { id: txId }, include: { merchant: true } });
    if (!current || current.status !== 'PENDING') {
      // The checkout's status check (or verify/reconcile) already handled it
      await logEvent({
        type: 'ipos.webhook', ok: true, message: `iPOSpays reported paid; already ${current?.status ?? 'gone'}`,
        locationId: current?.merchant.ghlLocationId, transactionId: txId,
        ghlTransactionId: current?.ghlTransactionId, ghlSubscriptionId: current?.ghlSubscriptionId,
        data: { responseCode: claim.responseCode, rrn: claim.rrn, attempt },
      });
      return;
    }
    try {
      const status = await ipospays.queryPaymentStatus(current.merchant.iposTpn || '', current.id, current.merchant.iposAuthToken);
      const confirmed = unwrapHp(status);
      const code = Number(confirmed?.responseCode);
      check = {
        attempt, httpStatus: status?.httpStatus, responseCode: confirmed?.responseCode,
        message: confirmed?.responseMessage || confirmed?.errResponseMessage || status?.message,
        reply: Number.isFinite(code) ? undefined : safeShape(status),
      };
      isSuccess = code === 200;
      if ([400, 401, 402].includes(code)) break; // a definite failure, not a delay
    } catch (err: any) {
      console.error('Could not confirm webhook with iPOSpays:', err);
      check = { attempt, error: err?.message };
    }
  }

  const tx = await prisma.transaction.findUnique({ where: { id: txId }, include: { merchant: true } });
  if (!tx) return;
  if (!isSuccess) {
    await logEvent({
      type: 'ipos.webhook', ok: false,
      message: 'iPOSpays webhook claimed paid but the status check did not confirm it (left for the checkout check / reconcile)',
      locationId: tx.merchant.ghlLocationId, transactionId: tx.id, ghlTransactionId: tx.ghlTransactionId, ghlSubscriptionId: tx.ghlSubscriptionId,
      data: { responseCode: claim.responseCode, rrn: claim.rrn, statusCheck: check },
    });
    return;
  }

  // Only the first path to mark it paid carries on (the checkout check may be racing us)
  const claimed = await prisma.transaction.updateMany({
    where: { id: tx.id, status: 'PENDING' },
    data: { status: 'SUCCESS', iposRrn: claim.rrn || 'N/A' },
  });
  await logEvent({
    type: 'ipos.webhook', ok: true,
    message: claimed.count ? 'iPOSpays reported paid; confirmed' : `iPOSpays reported paid; confirmed (already handled)`,
    locationId: tx.merchant.ghlLocationId, transactionId: tx.id, ghlTransactionId: tx.ghlTransactionId, ghlSubscriptionId: tx.ghlSubscriptionId,
    data: { responseCode: claim.responseCode, rrn: claim.rrn, statusCheck: check },
  });
  if (!claimed.count) return;

  // Subscriptions: save the card and start the schedule now (verify will report it to GHL).
  if (tx.mode === 'subscription') {
    await activateSubscriptionFromPayment(tx.id).catch((err) => console.error('Subscription activation failed:', err));
  }
  if (tx.mode === 'setup' || tx.mode === 'payment') {
    await saveCardFromSetup(tx.id).catch((err) => console.error('Saving card failed:', err));
  }

  // GHL needs its own transaction ID for webhooks. If we don't have it yet, GHL picks up
  // the result through the iframe response + verify call, which backfills the ID.
  if (tx.ghlTransactionId && tx.mode !== 'subscription' && tx.mode !== 'setup') {
    const chargeId = claim.iposTxId || claim.rrn || tx.id;
    await ghlService.sendWebhook({
      event: 'payment.captured',
      chargeId,
      ghlTransactionId: tx.ghlTransactionId,
      locationId: tx.merchant.ghlLocationId,
      chargeSnapshot: {
        status: 'succeeded',
        amount: tx.amount, // dollars, as in GHL's examples
        chargeId,
        chargedAt: Math.floor(Date.now() / 1000),
      },
    });
  }
}

export async function POST(request: Request) {
  try {
    const data = await request.json();
    console.log('Received iPOSpays Webhook:', JSON.stringify(data, null, 2));

    // iPOSpays HPP Webhook structure can be nested or flat
    const responseCode = data.transactionResponse?.responseCode ?? data.responseCode;
    const rawTxId = data.merchantAuthentication?.transactionReferenceId ?? data.transactionReferenceId;
    const rrn = data.transactionResponse?.rrn ?? data.rrn;
    const iposTxId = data.transactionResponse?.transactionId ?? data.transactionId;

    if (!rawTxId) {
      return NextResponse.json({ error: 'Missing transactionReferenceId' }, { status: 400 });
    }

    const claimedSuccess = responseCode === 200 || responseCode === '200';

    const tx = await findTransactionByIposRef(rawTxId);

    if (!tx || tx.status !== 'PENDING') {
      console.log(`Ignoring webhook for ${rawTxId}: ${tx ? `already ${tx.status}` : 'transaction not found'}`);
      return NextResponse.json({ success: true });
    }

    // This endpoint is public, so never trust a "paid" claim on its own: confirm with iPOSpays.
    // iPOSpays' status API doesn't show the payment while this call is still open (2026-12-02/03:
    // three checks 2 s apart all came back empty, while the checkout's own check a second later
    // confirmed it). So answer iPOSpays first and confirm in the background with after().
    if (claimedSuccess) {
      after(() => confirmAndApply(tx.id, { responseCode, rrn, iposTxId }));
      return NextResponse.json({ success: true });
    }

    {
      // GHL has no webhook event for failed one-time payments; it learns about the
      // failure when the verify call returns { failed: true }.
      await prisma.transaction.update({
        where: { id: tx.id },
        data: { status: 'FAILED' }
      });
      await logEvent({
        type: 'ipos.webhook', ok: false, message: `iPOSpays reported the payment failed (code ${responseCode})`,
        locationId: tx.merchant.ghlLocationId, transactionId: tx.id, ghlTransactionId: tx.ghlTransactionId, ghlSubscriptionId: tx.ghlSubscriptionId,
        data: { responseCode, message: data.transactionResponse?.responseMessage ?? data.responseMessage },
      });
      console.log(`❌ Webhook reported failure for tx: ${tx.id}`);
    }

    return NextResponse.json({ success: true });

  } catch (error) {
    console.error('Webhook Error:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
