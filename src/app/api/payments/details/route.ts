import { NextResponse } from 'next/server';
import prisma from '@/lib/db';

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const txId = searchParams.get('txId');

  if (!txId) {
    return NextResponse.json({ error: 'Missing transaction ID' }, { status: 400 });
  }

  try {
    const tx = await prisma.transaction.findUnique({
      where: { id: txId },
      include: { merchant: true }
    });

    if (!tx) {
      return NextResponse.json({ error: 'Transaction not found' }, { status: 404 });
    }

    return NextResponse.json({
      id: tx.id,
      amount: tx.amount / 100, // Return as decimal for UI
      currency: tx.currency,
      merchantName: 'Simply Reflections', // Could be dynamic if stored
    });
  } catch (error) {
    console.error('Fetch Details Error:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
