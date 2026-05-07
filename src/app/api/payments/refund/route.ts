import { NextResponse } from 'next/server';
import prisma from '@/lib/db';
import ipospays from '@/lib/ipospays';

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const { originalTransactionId, amount } = body;

    const tx = await prisma.transaction.findFirst({
      where: { ghlTransactionId: originalTransactionId },
      include: { merchant: true }
    });

    if (!tx || !tx.merchant) {
      return NextResponse.json({ error: 'Original transaction or merchant not found' }, { status: 404 });
    }

    if (!tx.iposRrn) {
      return NextResponse.json({ error: 'Original transaction has no RRN, cannot refund' }, { status: 400 });
    }

    if (!tx.merchant.iposTpn) {
      return NextResponse.json({ error: 'Merchant TPN not configured' }, { status: 400 });
    }

    // Process Refund via iPOSpays
    const response = await ipospays.processRefund({
      merchantId: tx.merchant.iposTpn,
      amount: Math.round(amount * 100), // convert to cents
      txRefId: `REF-${tx.id}`,
      rrn: tx.iposRrn,
    });

    if (response.status === 'OK' || response.status === '0' || response.status === 'SUCCESS') {
      await prisma.transaction.update({
        where: { id: tx.id },
        data: { status: 'REFUNDED' }
      });
      return NextResponse.json({ success: true, status: 'succeeded' });
    } else {
      return NextResponse.json({ 
        error: response.errorMsg || 'Refund failed at gateway',
        status: response.status 
      }, { status: 400 });
    }
  } catch (error) {
    console.error('Refund Error:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
