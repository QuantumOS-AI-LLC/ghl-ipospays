import { NextResponse } from 'next/server';
import prisma from '@/lib/db';

// Read-only view of recent payment activity for troubleshooting (Vercel's free plan keeps logs
// for about an hour). Protected by CRON_SECRET: send "Authorization: Bearer <CRON_SECRET>" (a key in the URL is refused,
// so it never lands in browser history or request logs). Never returns card tokens.
//   ?limit=100        number of events (max 500)
//   ?type=charge      only one event type
//   ?sub=<id>         one subscription (GHL or our id)
//   ?hours=48         only events from the last N hours
export async function GET(request: Request) {
  const url = new URL(request.url);
  const secret = process.env.CRON_SECRET;
  const given = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '');
  if (!secret || given !== secret) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit')) || 100));
  const type = url.searchParams.get('type');
  const sub = url.searchParams.get('sub');
  const hours = Number(url.searchParams.get('hours')) || 0;

  const where: Record<string, unknown> = {};
  if (type) where.type = type;
  if (sub) where.OR = [{ ghlSubscriptionId: sub }, { subscriptionId: sub }];
  if (hours > 0) where.createdAt = { gte: new Date(Date.now() - hours * 3600_000) };

  const [events, subscriptions, transactions] = await Promise.all([
    prisma.paymentEvent.findMany({ where, orderBy: { createdAt: 'desc' }, take: limit }),
    prisma.subscription.findMany({
      where: sub ? { OR: [{ ghlSubscriptionId: sub }, { id: sub }] } : undefined,
      orderBy: { updatedAt: 'desc' },
      take: 50,
      select: {
        id: true, ghlSubscriptionId: true, ghlContactId: true, status: true, amount: true, currency: true,
        interval: true, intervalCount: true, totalCycles: true, cyclesCharged: true, nextChargeAt: true,
        failedAttempts: true, lastError: true, createdAt: true, updatedAt: true,
        merchant: { select: { ghlLocationId: true } },
        paymentMethod: { select: { cardType: true, last4: true, expiry: true } },
      },
    }),
    prisma.transaction.findMany({
      where: sub ? { OR: [{ ghlSubscriptionId: sub }, { subscriptionId: sub }] } : undefined,
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: {
        id: true, createdAt: true, status: true, mode: true, amount: true, currency: true,
        ghlTransactionId: true, ghlSubscriptionId: true, ghlContactId: true, iposRrn: true, subscriptionId: true,
      },
    }),
  ]);

  return NextResponse.json({ now: new Date().toISOString(), events, subscriptions, transactions });
}
