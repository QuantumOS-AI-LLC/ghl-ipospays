import { NextResponse } from 'next/server';
import prisma from '@/lib/db';

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const code = searchParams.get('code');
  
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

    const { access_token, refresh_token, locationId } = data;

    // Save or update in DB
    await prisma.merchantIntegration.upsert({
      where: { ghlLocationId: locationId },
      update: {
        ghlAccessToken: access_token,
        ghlRefreshToken: refresh_token,
      },
      create: {
        ghlLocationId: locationId,
        ghlAccessToken: access_token,
        ghlRefreshToken: refresh_token,
      },
    });

    // Redirect to the settings page
    return NextResponse.redirect(`${process.env.NEXT_PUBLIC_APP_URL}/settings?locationId=${locationId}`);

  } catch (error) {
    console.error('OAuth Callback Error:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
