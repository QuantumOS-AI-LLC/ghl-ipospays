import { NextResponse } from 'next/server';
import { findTransactionByIposRef } from '@/lib/transactions';
import { confirmPayLink, isPayLinkTx } from '@/lib/paylink';

// Polled by /pay/return after iPOSpays sends the customer back.
export async function GET(request: Request) {
  const ref = new URL(request.url).searchParams.get('ref') || '';
  const tx = await findTransactionByIposRef(ref);
  if (!tx || !isPayLinkTx(tx)) {
    return NextResponse.json({ status: 'not_found' }, { status: 404 });
  }
  const result = await confirmPayLink(tx);
  return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } });
}
