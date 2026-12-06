import { NextResponse } from 'next/server';

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const locationId = searchParams.get('locationId');
  
  if (!locationId) {
    return NextResponse.json({ error: 'Missing locationId' }, { status: 400 });
  }

  const clientId = process.env.GHL_CLIENT_ID;
  const redirectUri = process.env.GHL_REDIRECT_URI;
  
  // Scopes required for custom payment provider
  // products/prices.readonly lets us read a subscription's billing interval;
  // invoices.write records automatic recurring-invoice charges as paid (invoiceAutoCharge)
  const scopes = 'payments/custom-provider.write payments/custom-provider.readonly products/prices.readonly invoices.readonly invoices.write invoices/schedule.readonly';
  
  const authUrl = `https://marketplace.gohighlevel.com/oauth/chooselocation?response_type=code&redirect_uri=${encodeURIComponent(redirectUri || '')}&client_id=${clientId}&scope=${encodeURIComponent(scopes)}`;

  return NextResponse.redirect(authUrl);
}
