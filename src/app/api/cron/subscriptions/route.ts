import { NextResponse } from 'next/server';
import { chargeDueSubscriptions } from '@/lib/subscriptions';
import { logEvent } from '@/lib/events';
import { reconcilePending } from '@/lib/reconcile';

// Runs daily (vercel.json) and charges every subscription that is due. Vercel sends
// "Authorization: Bearer <CRON_SECRET>"; without CRON_SECRET set, the job refuses to run.
export const maxDuration = 300;

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  // First finish any payments that were paid but never confirmed, then charge renewals
  const reconciled = await reconcilePending(72).catch((err) => { console.error('Reconcile failed:', err); return []; });
  const results = await chargeDueSubscriptions();
  const charged = results.filter((r: any) => r?.approved).length;
  console.log(`Subscription renewals: ${results.length} due, ${charged} charged`);
  await logEvent({ type: 'cron.run', ok: charged === results.length, message: `${results.length} due, ${charged} charged`, data: results });
  return NextResponse.json({ due: results.length, charged, results, reconciled });
}
