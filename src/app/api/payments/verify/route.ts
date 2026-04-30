import { NextResponse } from 'next/server';
import prisma from '@/lib/db';

export async function POST(request: Request) {
  try {
    const { transactionId } = await request.json();

    const tx = await prisma.transaction.findFirst({
      where: { ghlTransactionId: transactionId }
    });

    if (!tx) {
      return NextResponse.json({ status: 'not_found' });
    }

    let ghlStatus = 'pending';
    if (tx.status === 'SUCCESS') ghlStatus = 'succeeded';
    if (tx.status === 'FAILED') ghlStatus = 'failed';
    if (tx.status === 'REFUNDED') ghlStatus = 'refunded';

    return NextResponse.json({ status: ghlStatus });
  } catch (error) {
    console.error('Verify Error:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
