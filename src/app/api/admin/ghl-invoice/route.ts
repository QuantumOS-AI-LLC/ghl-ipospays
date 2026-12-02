import { NextResponse } from 'next/server';
import prisma from '@/lib/db';
import ghlService from '@/lib/ghl';

// Read-only troubleshooting view: what GHL itself returns for an invoice and for the recurring
// schedule that created it (to find an auto-pay signal). Protected by CRON_SECRET like
// /api/admin/events. Needs the invoices.readonly and invoices/schedule.readonly scopes.
//   ?locationId=<GHL location>&invoiceId=<GHL invoice id>
export async function GET(request: Request) {
  const url = new URL(request.url);
  const secret = process.env.CRON_SECRET;
  const given = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') || url.searchParams.get('key');
  if (!secret || given !== secret) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const locationId = url.searchParams.get('locationId') || '';
  const invoiceId = url.searchParams.get('invoiceId') || '';
  if (!locationId || !invoiceId) {
    return NextResponse.json({ error: 'locationId and invoiceId are required' }, { status: 400 });
  }
  const merchant = await prisma.merchantIntegration.findUnique({ where: { ghlLocationId: locationId } });
  if (!merchant) return NextResponse.json({ error: 'Unknown location' }, { status: 404 });

  const alt = `altId=${encodeURIComponent(locationId)}&altType=location`;
  // GHL's docs list "v3" for these endpoints; the rest of the app uses 2021-07-28. Try both.
  const get = async (path: string) => {
    const first = await ghlService.apiRaw(merchant.id, path, '2021-07-28');
    if (first.status >= 200 && first.status < 300) return { version: '2021-07-28', ...first };
    const second = await ghlService.apiRaw(merchant.id, path, 'v3');
    return second.status >= 200 && second.status < 300
      ? { version: 'v3', ...second }
      : { version: 'both failed', first, second };
  };

  const invoice = await get(`/invoices/${encodeURIComponent(invoiceId)}?${alt}`);

  // Find the schedule whose generated invoices include this one
  const schedules: any = await get(`/invoices/schedule?${alt}&limit=100&offset=0`);
  const list: any[] = (schedules as any)?.body?.schedules ?? [];
  const idOf = (inv: any) => (typeof inv === 'string' ? inv : inv?._id || inv?.id);
  const matching = list.filter((s) => Array.isArray(s?.invoices) && s.invoices.some((inv: any) => idOf(inv) === invoiceId));

  return NextResponse.json({
    invoice,
    matchingSchedules: matching,
    schedulesSummary: {
      status: (schedules as any)?.status ?? (schedules as any)?.first?.status,
      version: (schedules as any)?.version,
      total: (schedules as any)?.body?.total,
      error: list.length ? undefined : (schedules as any)?.body ?? schedules,
      items: list.map((s) => ({ _id: s?._id, name: s?.name, status: s?.status, keys: Object.keys(s || {}) })),
    },
  });
}
