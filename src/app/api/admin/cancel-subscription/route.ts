import { NextResponse } from 'next/server';
import prisma from '@/lib/db';
import { logEvent } from '@/lib/events';

// Stops this app from renewing a subscription, for when GHL can't send cancel_subscription
// (e.g. "Config for custom provider not found"). Only changes our record: status -> canceled.
// It does not change GHL. Protected by CRON_SECRET.
//   ?sub=<subscription id (ours or GHL's)>   preview
//   &confirm=1                               cancel
export async function GET(request: Request) {
  const url = new URL(request.url);
  const secret = process.env.CRON_SECRET;
  const given = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') || url.searchParams.get('key');
  if (!secret || given !== secret) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const id = url.searchParams.get('sub') || '';
  const sub = await prisma.subscription.findFirst({
    where: { OR: [{ id }, { ghlSubscriptionId: id }] },
    include: { merchant: { select: { ghlLocationId: true } }, paymentMethod: { select: { cardType: true, last4: true } } },
  });
  if (!sub) return NextResponse.json({ error: 'Subscription not found' }, { status: 404 });
  const view = {
    id: sub.id, ghlSubscriptionId: sub.ghlSubscriptionId, ghlContactId: sub.ghlContactId, status: sub.status,
    amount: sub.amount, interval: `${sub.intervalCount} ${sub.interval}`, nextChargeAt: sub.nextChargeAt,
    card: `${sub.paymentMethod.cardType ?? 'card'} ****${sub.paymentMethod.last4 ?? '????'}`,
  };
  if (url.searchParams.get('confirm') !== '1' || sub.status === 'canceled') {
    return NextResponse.json({ confirmed: false, note: sub.status === 'canceled' ? 'Already canceled.' : 'Nothing changed. Add &confirm=1 to stop renewals.', subscription: view });
  }
  await prisma.subscription.update({ where: { id: sub.id }, data: { status: 'canceled' } });
  await logEvent({
    type: 'admin.cancel_subscription', ok: true, message: 'Renewals stopped by admin (GHL not notified)',
    locationId: sub.merchant.ghlLocationId, subscriptionId: sub.id, ghlSubscriptionId: sub.ghlSubscriptionId,
    data: { previousStatus: sub.status },
  });
  return NextResponse.json({ confirmed: true, subscription: { ...view, status: 'canceled' } });
}
