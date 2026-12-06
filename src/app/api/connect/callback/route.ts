import { NextResponse } from 'next/server';
import prisma from '@/lib/db';
import { logEvent } from '@/lib/events';

export async function GET(request: Request) {
  const url = new URL(request.url);
  const { code, locationId } = Object.fromEntries(url.searchParams.entries());
  console.log('Incoming GHL OAuth Callback:', { code: code?.substring(0, 5) + '...', locationId });
  
  if (!code) {
    return NextResponse.json({ error: 'Missing authorization code' }, { status: 400 });
  }

  try {
    const response = await fetch('https://services.leadconnectorhq.com/oauth/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        client_id: process.env.GHL_CLIENT_ID || '',
        client_secret: process.env.GHL_CLIENT_SECRET || '',
        grant_type: 'authorization_code',
        code: code,
        redirect_uri: process.env.GHL_REDIRECT_URI || '',
      }),
    });

    const data = await response.json();

    if (!response.ok) {
      console.error('Failed to exchange code:', data);
      return NextResponse.json({ error: 'Failed to exchange token' }, { status: 500 });
    }

    const { access_token, refresh_token, locationId: ghlLocationId } = data;

    if (!ghlLocationId) {
      console.error('No locationId returned in token exchange:', data);
      return NextResponse.json({ error: 'Failed to retrieve location from token' }, { status: 500 });
    }

    // 1. Save or update in DB
    await prisma.merchantIntegration.upsert({
      where: { ghlLocationId: ghlLocationId },
      update: {
        ghlAccessToken: access_token,
        ghlRefreshToken: refresh_token,
      },
      create: {
        ghlLocationId: ghlLocationId,
        ghlAccessToken: access_token,
        ghlRefreshToken: refresh_token,
      },
    });

    // 2. CREATE PUBLIC PROVIDER CONFIG (first connect only)
    // This registers your provider and makes it appear in Payments > Integrations. Posting it again
    // on a reconnect (e.g. to grant a new scope) replaced GHL's config on 2026-12-02 and stranded the
    // existing subscriptions ("Config for custom provider not found"), so skip it when one exists.
    const existing = await fetch(`https://services.leadconnectorhq.com/payments/custom-provider/connect?locationId=${ghlLocationId}`, {
      headers: { Authorization: `Bearer ${access_token}`, Version: '2021-07-28', Accept: 'application/json' },
    }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) })).catch(() => ({ status: 0, body: null }));
    const cfg = existing.body as Record<string, unknown> | null;
    const hasConfig = existing.status === 200 && !!cfg && typeof cfg === 'object' && !!(cfg._id || cfg.createdAt || cfg.live || cfg.test);
    await logEvent({
      type: 'ghl.connect', message: hasConfig ? 'Reconnected; existing provider config kept' : `Connected; registering provider config (check: HTTP ${existing.status})`,
      locationId: ghlLocationId,
    });
    if (hasConfig) {
      return NextResponse.redirect(`${process.env.NEXT_PUBLIC_APP_URL}/settings?locationId=${ghlLocationId}`);
    }
    console.log(`Registering public provider config for location: ${ghlLocationId}...`);

    const appUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://your-domain.com';

    const configResponse = await fetch(`https://services.leadconnectorhq.com/payments/custom-provider/provider?locationId=${ghlLocationId}`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${access_token}`,
        'Version': '2023-02-21',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: "iPOSpays",
        description: "Secure one-time and recurring payments via iPOSpays",
        paymentsUrl: `${appUrl}/checkout`,
        queryUrl: `${appUrl}/api/payments/query`,
        imageUrl: `${appUrl}/logo.png`,
        supportsSubscriptionSchedule: true
      }),
    });

    const configData = await configResponse.json();
    if (!configResponse.ok) {
      console.error('Failed to create public provider config:', configData);
    } else {
      console.log('✅ Public provider config registered successfully!');
    }

    // Redirect to the settings page
    return NextResponse.redirect(`${process.env.NEXT_PUBLIC_APP_URL}/settings?locationId=${ghlLocationId}`);

  } catch (error) {
    console.error('OAuth Callback Error:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
