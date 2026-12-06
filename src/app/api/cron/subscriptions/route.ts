import { NextResponse } from 'next/server';
import { chargeDueSubscriptions } from '@/lib/subscriptions';
import { logEvent } from '@/lib/events';
import { reconcilePending } from '@/lib/reconcile';
import { chargeDueInvoices, type InvoiceChargeResult } from '@/lib/invoiceAutoCharge';
import prisma from '@/lib/db';

// Runs daily (vercel.json) and charges every subscription that is due. Vercel sends
// "Authorization: Bearer <CRON_SECRET>" (?key=<CRON_SECRET> also works, for a manual run);
// without CRON_SECRET set, the job refuses to run.
export const maxDuration = 300;

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  const url = new URL(request.url);
  const given = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') || url.searchParams.get('key');
  if (!secret || given !== secret) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  // Testing: ?renewNow=<subscription id (ours or GHL's)> makes that active subscription due now,
  // so this run charges its next renewal straight away instead of waiting for its date.
  const renewNow = url.searchParams.get('renewNow');
  if (renewNow) {
    const made = await prisma.subscription.updateMany({
      where: { status: 'active', OR: [{ id: renewNow }, { ghlSubscriptionId: renewNow }] },
      data: { nextChargeAt: new Date() },
    });
    await logEvent({
      type: 'cron.renew_now', ok: made.count > 0,
      message: made.count ? `Subscription ${renewNow} made due now (manual test)` : `No active subscription ${renewNow}`,
      ghlSubscriptionId: renewNow,
    });
    if (!made.count) return NextResponse.json({ error: `No active subscription ${renewNow}` }, { status: 404 });
  }
  // First finish any payments that were paid but never confirmed, then charge renewals
  const reconciled = await reconcilePending(72).catch((err) => { console.error('Reconcile failed:', err); return []; });
  const results = await chargeDueSubscriptions();
  const charged = results.filter((r: any) => r?.approved).length;
  console.log(`Subscription renewals: ${results.length} due, ${charged} charged`);
  // Recurring invoices with Customer Card auto-pay (GHL doesn't charge custom providers for them)
  const invoices = await chargeDueInvoices().catch((err) => {
    console.error('Invoice auto-charge failed:', err);
    return [{ invoiceId: '-', outcome: 'error', detail: String(err?.message || err) }] as InvoiceChargeResult[];
  });
  const invoiceNote = invoices.length ? `; invoices: ${invoices.map((i) => `${i.invoiceNumber ?? i.invoiceId} ${i.outcome}`).join(', ')}` : '';
  await logEvent({ type: 'cron.run', ok: charged === results.length, message: `${results.length} due, ${charged} charged${invoiceNote}`, data: { renewals: results, invoices } });
  return NextResponse.json({ due: results.length, charged, results, invoices, reconciled });
}
