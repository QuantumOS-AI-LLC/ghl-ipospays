import { NextResponse } from 'next/server';
import prisma from '@/lib/db';
import ipospays from '@/lib/ipospays';

export async function POST(request: Request) {
  try {
    const { txId, cardData } = await request.json();

    const tx = await prisma.transaction.findUnique({
      where: { id: txId },
      include: { merchant: true }
    });

    if (!tx || !tx.merchant) {
      return NextResponse.json({ error: 'Transaction or merchant configuration not found' }, { status: 404 });
    }

    if (!tx.merchant.iposTpn) {
      return NextResponse.json({ error: 'Merchant TPN not configured' }, { status: 400 });
    }

    // 2. Process Sale via iPOSpays
    const response = await ipospays.processSale({
      merchantId: tx.merchant.iposApiKey || '', // The GUID
      tpn: tx.merchant.iposTpn || '', // The TPN
      amount: tx.amount,
      txRefId: tx.id,
      cardData: {
        number: cardData.number,
        expiry: cardData.expiry,
        cvv: cardData.cvv,
      }
    });

    console.log('iPOSpays API Response:', JSON.stringify(response, null, 2));

    if (response.status === 'OK' || response.status === '0' || response.status === 'SUCCESS') {
      await prisma.transaction.update({
        where: { id: txId },
        data: {
          status: 'SUCCESS',
          iposRrn: response.rrn || 'N/A',
        }
      });

      // TODO: GHL Server-side Callbacks if needed

      return NextResponse.json({ success: true, redirectUrl: '/success' });
    } else {
      await prisma.transaction.update({
         where: { id: txId },
         data: { status: 'FAILED' }
      });
      return NextResponse.json({ 
        error: response.errorMsg || 'Payment declined by gateway',
        status: response.status 
      }, { status: 400 });
    }

  } catch (error) {
    console.error('Process Payment Error:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
