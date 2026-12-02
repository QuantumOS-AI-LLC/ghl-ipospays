import { NextResponse } from 'next/server';
import prisma from '@/lib/db';
import ghlService, { PROVIDER_API_KEY } from '@/lib/ghl';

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
    return NextResponse.json({ success: true, merchant });
  } catch (error) {
    console.error('Save Settings Error:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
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
