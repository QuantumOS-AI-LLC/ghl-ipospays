import { NextResponse } from 'next/server';
import prisma from '@/lib/db';
import ghlService from '@/lib/ghl';
import { findTransactionByIposRef } from '@/lib/transactions';
import { confirmPayLink, isPayLinkTx } from '@/lib/paylink';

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

    const isSuccess = responseCode === 200 || responseCode === '200';

    const tx = await findTransactionByIposRef(rawTxId);

    // Direct pay link: this webhook is unauthenticated, so don't act on its responseCode.
    // confirmPayLink asks iPOSpays for the real result and records it on the GHL invoice.
    if (tx && isPayLinkTx(tx)) {
      const result = await confirmPayLink(tx);
      console.log(`Pay link webhook for ${tx.id}: ${result.status}, recorded on invoice: ${result.recorded}`);
      return NextResponse.json({ success: true });
    }

    if (!tx || tx.status !== 'PENDING') {
      console.log(`Ignoring webhook for ${rawTxId}: ${tx ? `already ${tx.status}` : 'transaction not found'}`);
      return NextResponse.json({ success: true });
    }

    if (isSuccess) {
      await prisma.transaction.update({
        where: { id: tx.id },
        data: {
          status: 'SUCCESS',
          iposRrn: rrn || 'N/A'
        }
      });

      // GHL needs its own transaction ID for webhooks. If we don't have it yet, GHL picks up
      // the result through the iframe response + verify call, which backfills the ID.
      if (tx.ghlTransactionId) {
        await ghlService.sendWebhook({
          event: 'payment.captured',
          chargeId: iposTxId || rrn || tx.id,
          ghlTransactionId: tx.ghlTransactionId,
          locationId: tx.merchant.ghlLocationId,
          apiKey: "internal-secret-key",
          chargeSnapshot: {
            status: 'succeeded',
            amount: tx.amount,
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
      console.log(`❌ Webhook reported failure for tx: ${tx.id}`);
    }

    return NextResponse.json({ success: true });

  } catch (error) {
    console.error('Webhook Error:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
