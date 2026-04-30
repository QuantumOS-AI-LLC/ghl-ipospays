import { NextResponse } from 'next/server';
import prisma from '@/lib/db';

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const { originalTransactionId, amount } = body;

    const tx = await prisma.transaction.findFirst({
      where: { ghlTransactionId: originalTransactionId },
      include: { merchant: true }
    });

    if (!tx) {
      return NextResponse.json({ error: 'Original transaction not found' }, { status: 404 });
    }

    // Call iPOSpays refund API
    // POST https://payment.ipospays.tech/api/v3/iposTransact
    // with type: "3" (Refund) and original RRN (tx.iposRrn)
    
    // Simulating successful refund
    const isSuccess = true;

    if (isSuccess) {
      await prisma.transaction.update({
        where: { id: tx.id },
        data: { status: 'REFUNDED' }
      });
      return NextResponse.json({ success: true, status: 'succeeded' });
    } else {
      return NextResponse.json({ error: 'Refund failed at gateway' }, { status: 400 });
    }
  } catch (error) {
    console.error('Refund Error:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
