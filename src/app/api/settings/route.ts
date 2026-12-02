import { NextResponse } from 'next/server';
import prisma from '@/lib/db';
import ghlService, { PROVIDER_API_KEY } from '@/lib/ghl';
import { logEvent } from '@/lib/events';

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const { locationId, tpn, authToken } = body;

    if (!locationId) {
      return NextResponse.json({ error: 'Location ID is required' }, { status: 400 });
    }

    // 1. Update DB
    const merchant = await prisma.merchantIntegration.upsert({
      where: { ghlLocationId: locationId },
      update: {
        iposTpn: tpn,
        iposAuthToken: authToken,
      },
      create: {
        ghlLocationId: locationId,
        iposTpn: tpn,
        iposAuthToken: authToken,
      },
    });

    // 2. FINAL STEP: Tell GHL that the provider is now CONNECTED and configured
    // We use the iPOSpays TPN as the publishableKey for simplicity in this test
    console.log(`Connecting config for location: ${locationId}...`);
    // GHL access tokens expire after about a day: use the stored one, and refresh it once if
    // GHL rejects it ("Invalid JWT").
    const connect = (token: string) =>
      fetch(`https://services.leadconnectorhq.com/payments/custom-provider/connect?locationId=${locationId}`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Version': '2021-07-28',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          live: { apiKey: PROVIDER_API_KEY, publishableKey: tpn },
          test: { apiKey: PROVIDER_API_KEY, publishableKey: tpn },
        }),
      });

    let connectResponse = await connect((await ghlService.accessToken(merchant.id)) || '');
    if (connectResponse.status === 401) {
      const fresh = await ghlService.accessToken(merchant.id, true);
      if (fresh) connectResponse = await connect(fresh);
    }

    const connectData = await connectResponse.json();
    if (!connectResponse.ok) {
      console.error('Failed to connect config in GHL:', connectData);
      return NextResponse.json({ 
        error: connectResponse.status === 401
          ? 'Saved, but HighLevel rejected the app login. Reconnect the app to this location, then save again.'
          : 'Saved in DB, but failed to notify HighLevel. Check permissions.',
        details: connectData 
      }, { status: 500 });
    }

    console.log('✅ GHL Connect Config successful!');

    // 3. Tell GHL the app supports subscription schedules. Without this GHL refuses manual
    // subscriptions from a contact ("Marketplace payment does not support subscription
    // schedules"). Docs: PUT /payments/custom-provider/capabilities.
    const capabilities = await enableSubscriptionSchedules(merchant.id, locationId);
    return NextResponse.json({ success: true, merchant, subscriptionSchedules: capabilities });
  } catch (error) {
    console.error('Save Settings Error:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}

async function enableSubscriptionSchedules(merchantId: string, locationId: string) {
  const put = (token: string, version: string) =>
    fetch('https://services.leadconnectorhq.com/payments/custom-provider/capabilities', {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, Version: version, 'Content-Type': 'application/json' },
      body: JSON.stringify({ supportsSubscriptionSchedules: true, locationId }),
    });
  let result: { ok: boolean; status: number; body: any } = { ok: false, status: 0, body: null };
  try {
    let token = (await ghlService.accessToken(merchantId)) || '';
    for (const version of ['2021-07-28', 'v3']) {
      let res = await put(token, version);
      if (res.status === 401) {
        token = (await ghlService.accessToken(merchantId, true)) || token;
        res = await put(token, version);
      }
      const body = await res.json().catch(() => null);
      result = { ok: res.ok, status: res.status, body };
      if (res.ok) break;
    }
  } catch (e: any) {
    result = { ok: false, status: 0, body: String(e?.message || e) };
  }
  await logEvent({
    type: 'ghl.capabilities',
    ok: result.ok,
    message: result.ok ? 'subscription schedules enabled' : `GHL refused (HTTP ${result.status})`,
    locationId,
    data: { status: result.status, body: result.body },
  });
  return { ok: result.ok, status: result.status, details: result.ok ? undefined : result.body };
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const locationId = searchParams.get('locationId');

  if (!locationId) {
    return NextResponse.json({ error: 'Location ID is required' }, { status: 400 });
  }

  try {
    const merchant = await prisma.merchantIntegration.findUnique({
      where: { ghlLocationId: locationId },
      select: { iposTpn: true, iposAuthToken: true },
    });

    return NextResponse.json({ merchant });
  } catch (error) {
    return NextResponse.json({ error: 'Failed to fetch settings' }, { status: 500 });
  }
}
