import { NextResponse } from 'next/server';
import prisma from '@/lib/db';

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const { locationId, contactId, amount, currency, transactionId } = body;

    // Verify merchant integration exists
    const merchant = await prisma.merchantIntegration.findUnique({
      where: { ghlLocationId: locationId },
    });

    if (!merchant) {
      return NextResponse.json({ error: 'Merchant not configured' }, { status: 400 });
    }

    // Create a transaction record in our DB
    const tx = await prisma.transaction.create({
      data: {
        merchantId: merchant.id,
        ghlTransactionId: transactionId,
        amount: Math.round(amount * 100), // Assuming amount comes in as decimal, store as cents
        currency: currency || 'USD',
        status: 'PENDING',
      },
    });

    // Respond to GHL with a URL to redirect the user to our checkout page
    const checkoutUrl = `${process.env.NEXT_PUBLIC_APP_URL}/checkout?txId=${tx.id}`;

    return NextResponse.json({ 
       url: checkoutUrl 
    });

  } catch (error) {
    console.error('Initiate Error:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
