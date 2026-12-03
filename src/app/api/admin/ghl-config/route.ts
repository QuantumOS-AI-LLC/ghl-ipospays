import { NextResponse } from 'next/server';
import prisma from '@/lib/db';
import ghlService from '@/lib/ghl';

// Read-only: what GHL has registered for this app in a location (the payment-provider config:
// its id, live/test settings, created date, whether it is deleted). Protected by CRON_SECRET.
// Keys GHL returns are masked.  ?locationId=<GHL location>
export async function GET(request: Request) {
  const url = new URL(request.url);
  const secret = process.env.CRON_SECRET;
  const given = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') || url.searchParams.get('key');
  if (!secret || given !== secret) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const locationId = url.searchParams.get('locationId') || '';
  const merchant = await prisma.merchantIntegration.findUnique({ where: { ghlLocationId: locationId } });
  if (!merchant) return NextResponse.json({ error: 'Unknown location' }, { status: 404 });

  const res = await ghlService.apiRaw(merchant.id, `/payments/custom-provider/connect?locationId=${encodeURIComponent(locationId)}`);
  const mask = (v: any): any => {
    if (Array.isArray(v)) return v.map(mask);
    if (v && typeof v === 'object') {
      return Object.fromEntries(Object.entries(v).map(([k, val]) =>
        /key|secret|token/i.test(k) && typeof val === 'string' ? [k, `${val.slice(0, 3)}…(${val.length})`] : [k, mask(val)]));
    }
    return v;
  };
  return NextResponse.json({ status: res.status, config: mask(res.body) });
}
