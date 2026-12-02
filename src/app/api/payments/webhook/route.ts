import { NextResponse } from 'next/server';
import prisma from '@/lib/db';
import ghlService from '@/lib/ghl';
import { findTransactionByIposRef } from '@/lib/transactions';
import ipospays, { unwrapHp, safeShape } from '@/lib/ipospays';
import { activateSubscriptionFromPayment, saveCardFromSetup } from '@/lib/subscriptions';
import { logEvent } from '@/lib/events';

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
    let isSuccess = false;
    let check: any = null;
    if (claimedSuccess) {
      // iPOSpays can send this before its status API shows the payment (seen 2026-12-02: the
      // check came back empty, then confirmed seconds later), so ask up to 3 times.
      for (let attempt = 1; attempt <= 3 && !isSuccess; attempt++) {
        if (attempt > 1) await new Promise((r) => setTimeout(r, 2000));
        try {
          const status = await ipospays.queryPaymentStatus(tx.merchant.iposTpn || '', tx.id, tx.merchant.iposAuthToken);
          const confirmed = unwrapHp(status);
          const code = Number(confirmed?.responseCode);
          check = {
            attempt, httpStatus: status?.httpStatus, responseCode: confirmed?.responseCode,
            message: confirmed?.responseMessage || confirmed?.errResponseMessage || status?.message,
            reply: confirmed ? undefined : safeShape(status),
          };
          isSuccess = code === 200;
          if ([400, 401, 402].includes(code)) break; // a definite failure, not a delay
        } catch (err: any) {
          console.error('Could not confirm webhook with iPOSpays:', err);
          check = { attempt, error: err?.message };
        }
      }
      await logEvent({
        type: 'ipos.webhook', ok: isSuccess,
        message: isSuccess ? 'iPOSpays reported paid; confirmed' : 'iPOSpays webhook claimed paid but the status check did not confirm it',
        locationId: tx.merchant.ghlLocationId, transactionId: tx.id, ghlTransactionId: tx.ghlTransactionId, ghlSubscriptionId: tx.ghlSubscriptionId,
        data: { responseCode, rrn, statusCheck: check },
      });
      if (!isSuccess) {
        console.warn(`Webhook for ${rawTxId} claimed success but iPOSpays does not confirm it; leaving it pending`);
        return NextResponse.json({ success: true });
      }
    }

    if (isSuccess) {
      await prisma.transaction.update({
        where: { id: tx.id },
        data: {
          status: 'SUCCESS',
          iposRrn: rrn || 'N/A'
        }
      });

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
        await ghlService.sendWebhook({
          event: 'payment.captured',
          chargeId: iposTxId || rrn || tx.id,
          ghlTransactionId: tx.ghlTransactionId,
          locationId: tx.merchant.ghlLocationId,
          chargeSnapshot: {
            status: 'succeeded',
            amount: tx.amount, // dollars, as in GHL's examples
            chargeId: iposTxId || rrn || tx.id,
            chargedAt: Math.floor(Date.now() / 1000)
          }
        });
      } else {
        console.log(`⚠️ No ghlTransactionId for tx ${tx.id} yet; GHL will be updated on verify`);
      }

      console.log(`✅ Webhook processed successfully for tx: ${tx.id}`);
    } else {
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
