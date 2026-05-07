import { NextResponse } from 'next/server';
import prisma from '@/lib/db';
import ghlService from '@/lib/ghl';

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

    // Find the transaction by matching the sanitized ID
    const transactions = await prisma.transaction.findMany({
      where: { status: 'PENDING' },
      include: { merchant: true }
    });

    const tx = transactions.find(t => t.id.replace(/-/g, '') === rawTxId);

    if (tx && isSuccess) {
      await prisma.transaction.update({
        where: { id: tx.id },
        data: { 
          status: 'SUCCESS',
          iposRrn: rrn || 'N/A'
        }
      });

      // Notify GHL via Webhook only if transactionId was provided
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
        console.log(`⚠️ Skipped GHL Webhook: No ghlTransactionId for tx ${tx.id} (handled via iframe)`);
      }

      console.log(`✅ Webhook processed successfully for tx: ${tx.id}`);
    } else if (tx) {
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
