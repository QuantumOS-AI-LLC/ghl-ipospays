import { NextResponse } from 'next/server';
import prisma from '@/lib/db';

export async function POST(request: Request) {
  try {
    const { locationId, tpn, apiKey, secretKey } = await request.json();

    if (!locationId || !tpn || !apiKey || !secretKey) {
      return NextResponse.json({ error: 'Missing required fields' }, { status: 400 });
    }

    const updated = await prisma.merchantIntegration.update({
      where: { ghlLocationId: locationId },
      data: {
        iposTpn: tpn,
        iposApiKey: apiKey,
        iposSecretKey: secretKey,
      },
    });

    return NextResponse.json({ success: true, merchant: updated });
  } catch (error) {
    console.error('Save Settings Error:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const locationId = searchParams.get('locationId');

  if (!locationId) {
    return NextResponse.json({ error: 'Missing locationId' }, { status: 400 });
  }

  try {
    const merchant = await prisma.merchantIntegration.findUnique({
      where: { ghlLocationId: locationId },
      select: { iposTpn: true, iposApiKey: true, iposSecretKey: true },
    });

    return NextResponse.json({ merchant });
  } catch (error) {
    console.error('Get Settings Error:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
