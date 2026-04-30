import { NextResponse } from 'next/server';
import prisma from '@/lib/db';

export async function POST(request: Request) {
  try {
    const { txId } = await request.json();

    const tx = await prisma.transaction.findUnique({
      where: { id: txId },
      include: { merchant: true }
    });

    if (!tx) {
      return NextResponse.json({ error: 'Transaction not found' }, { status: 404 });
    }

    // --- iPOSpays API Integration Simulation ---
    // Here we would call the iPOSpays API using tx.merchant.iposApiKey, etc.
    // POST https://payment.ipospays.tech/api/v3/iposTransact
    // with { tpn: tx.merchant.iposTpn, amount: tx.amount, ... }
    
    // For demonstration, we simulate a successful call to iPOSpays:
    const isSuccess = true;

    if (isSuccess) {
      await prisma.transaction.update({
        where: { id: txId },
        data: {
          status: 'SUCCESS',
          iposRrn: 'MOCK_RRN_12345',
        }
      });

      // --- GoHighLevel API Callback Simulation ---
      // We should notify GHL that payment succeeded via their API
      // POST https://services.leadconnectorhq.com/payments/custom-provider/transactions/...

      return NextResponse.json({ success: true, redirectUrl: '/success' });
    } else {
      await prisma.transaction.update({
         where: { id: txId },
         data: { status: 'FAILED' }
      });
      return NextResponse.json({ error: 'Payment declined by gateway' }, { status: 400 });
    }

  } catch (error) {
    console.error('Process Payment Error:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
