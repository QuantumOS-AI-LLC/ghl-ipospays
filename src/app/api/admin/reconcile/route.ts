import { NextResponse } from 'next/server';
import { reconcilePending } from '@/lib/reconcile';

// Re-checks recent PENDING payments with iPOSpays and completes the paid ones.
// Protected by CRON_SECRET (Bearer header only). Optional ?hours=72.
export const maxDuration = 300;

export async function GET(request: Request) {
  const url = new URL(request.url);
  const secret = process.env.CRON_SECRET;
  const given = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '');
  if (!secret || given !== secret) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const hours = Math.min(24 * 14, Math.max(1, Number(url.searchParams.get('hours')) || 72));
  const results = await reconcilePending(hours);
  return NextResponse.json({ checked: results.length, paid: results.filter((r) => r.outcome === 'paid').length, results });
}
