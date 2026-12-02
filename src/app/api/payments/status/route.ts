import { NextResponse } from 'next/server';
import prisma from '@/lib/db';
import ipospays from '@/lib/ipospays';
import { findTransactionByIposRef } from '@/lib/transactions';
import { activateSubscriptionFromPayment, saveCardFromSetup } from '@/lib/subscriptions';

// Polled by the checkout iframe while the customer pays on the iPOSpays page in a separate
// tab (Apple Pay / Google Pay only work there, not inside GHL's iframe). Returns
// 'pending' | 'succeeded' | 'failed' for one of our iPOSpays references.
export async function GET(request: Request) {
  const ref = new URL(request.url).searchParams.get('ref') || '';
  const tx = await findTransactionByIposRef(ref);

  if (!tx) {
    return NextResponse.json({ status: 'not_found' }, { status: 404 });
  }

  if (tx.status === 'SUCCESS') return NextResponse.json({ status: 'succeeded' });
  if (tx.status === 'FAILED') return NextResponse.json({ status: 'failed' });

  // The iPOSpays webhook normally updates the record; ask iPOSpays directly in case it
  // hasn't arrived yet. Only a 200 is trusted as a success.
  try {
    const statusData = await ipospays.queryPaymentStatus(tx.merchant.iposTpn || '', tx.id, tx.merchant.iposAuthToken);
    const hppResp = statusData?.iposHPResponse;

    if (hppResp && (hppResp.responseCode === '200' || hppResp.responseCode === 200)) {
      await prisma.transaction.update({
        where: { id: tx.id },
        data: { status: 'SUCCESS', iposRrn: hppResp.rrn || 'N/A' },
      });
      if (tx.mode === 'subscription') {
        await activateSubscriptionFromPayment(tx.id).catch((err) => console.error('Subscription activation failed:', err));
      }
      if (tx.mode === 'setup') {
        const pm = await saveCardFromSetup(tx.id).catch((err) => { console.error('Saving card failed:', err); return null; });
        if (!pm) return NextResponse.json({ status: 'failed', message: 'The card could not be saved' });
      }
      if (tx.mode === 'payment') {
        await saveCardFromSetup(tx.id).catch((err) => console.error('Saving card failed:', err));
      }
      return NextResponse.json({ status: 'succeeded' });
    }
  } catch (err) {
    console.error('Status poll error:', err);
  }

  return NextResponse.json({ status: 'pending' });
}
