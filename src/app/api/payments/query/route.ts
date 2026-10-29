import { NextResponse } from 'next/server';
import prisma from '@/lib/db';
import ipospays from '@/lib/ipospays';
import { findTransactionByIposRef } from '@/lib/transactions';

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const { type, transactionId } = body;

    if (type === 'verify') {
      return await handleVerify(transactionId, body.chargeId);
    }

    if (type === 'refund') {
      const { amount, chargeId } = body;
      return await handleRefund(transactionId, amount, chargeId);
    }

    // Future: Handle other types like 'refund', 'charge_payment', etc.
    return NextResponse.json({ error: 'Unsupported query type' }, { status: 400 });

  } catch (error) {
    console.error('Query API Error:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}

async function handleVerify(ghlTransactionId: string, chargeId?: string) {
  let tx = ghlTransactionId
    ? await prisma.transaction.findFirst({
        where: { ghlTransactionId },
        include: { merchant: true }
      })
    : null;

  // Transactions started without a GHL transaction ID are found via the chargeId our
  // iframe reported (our iPOSpays reference); link them to GHL's ID now.
  if (!tx && chargeId) {
    tx = await findTransactionByIposRef(chargeId);
    if (tx && !tx.ghlTransactionId && ghlTransactionId) {
      tx = await prisma.transaction.update({
        where: { id: tx.id },
        data: { ghlTransactionId },
        include: { merchant: true }
      });
    }
  }

  if (!tx) {
    return NextResponse.json({ success: false, message: 'Transaction not found' });
  }

  if (tx.status === 'FAILED') {
    return NextResponse.json({ failed: true });
  }

  // If already marked success in our DB, return success immediately
  if (tx.status === 'SUCCESS') {
    return NextResponse.json({
      success: true,
      chargeSnapshot: {
        transactionId: tx.ghlTransactionId,
        amount: tx.amount / 100,
        status: 'succeeded'
      }
    });
  }

  // Otherwise, poll iPOSpays for the latest status
  try {
    const statusData = await ipospays.queryPaymentStatus(tx.merchant.iposTpn || '', tx.id);
    const hppResp = statusData.iposHPResponse;

    if (hppResp && (hppResp.responseCode === '200' || hppResp.responseCode === 200)) {
      await prisma.transaction.update({
        where: { id: tx.id },
        data: { 
          status: 'SUCCESS',
          iposRrn: hppResp.rrn || 'N/A'
        }
      });

      // Notify GHL via Webhook as well (Best Practice per Step 11)
      const ghlService = (await import('@/lib/ghl')).default;
      await ghlService.sendWebhook({
        event: 'payment.captured',
        chargeId: hppResp.transactionId || hppResp.rrn || tx.id,
        ghlTransactionId: ghlTransactionId,
        locationId: tx.merchant.ghlLocationId,
        apiKey: "internal-secret-key", // Should match what was sent in connect-config
        chargeSnapshot: {
          status: 'succeeded',
          amount: tx.amount,
          chargeId: hppResp.transactionId || hppResp.rrn || tx.id,
          chargedAt: Math.floor(Date.now() / 1000)
        }
      });

      return NextResponse.json({
        success: true,
        chargeSnapshot: {
          transactionId: tx.ghlTransactionId,
          amount: tx.amount / 100,
          status: 'succeeded'
        }
      });
    } else {
      return NextResponse.json({ success: false, status: 'pending' });
    }
  } catch (err) {
    console.error('Status Check Error:', err);
    return NextResponse.json({ success: false, status: 'pending' });
  }
}

async function handleRefund(ghlTransactionId: string, amount: number, chargeId: string) {
  const tx = await prisma.transaction.findFirst({
    where: { ghlTransactionId },
    include: { merchant: true }
  });

  if (!tx || !tx.merchant) {
    return NextResponse.json({ success: false, message: 'Transaction or merchant not found' });
  }

  try {
    // iPOSpays expects amount in cents
    const refundAmount = Math.round(amount * 100);
    
    // We use the stored IPOSPAYS_MERCHANT_ID or the TPN from the merchant record
    const response = await ipospays.processRefund({
      merchantId: process.env.IPOSPAYS_MERCHANT_ID || '',
      amount: refundAmount,
      txRefId: `REF-${Date.now()}`,
      rrn: tx.iposRrn || chargeId || '',
    });

    if (response.status === 'OK' || response.status === 'success') {
      return NextResponse.json({
        success: true,
        message: 'Refund successful',
        id: response.rrn || `REF-${Date.now()}`,
        amount: amount,
        currency: tx.currency
      });
    } else {
      return NextResponse.json({ 
        success: false, 
        message: response.errorMsg || 'Refund failed at gateway' 
      });
    }
  } catch (err) {
    console.error('Refund Error:', err);
    return NextResponse.json({ success: false, message: 'Internal Server Error during refund' });
  }
}
