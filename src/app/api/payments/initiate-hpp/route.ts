import { NextResponse } from 'next/server';
import prisma from '@/lib/db';
import ipospays from '@/lib/ipospays';
import { toIposRef } from '@/lib/transactions';
import { logEvent } from '@/lib/events';

export async function POST(request: Request) {
  try {
    const body = await request.json();
    console.log('Incoming GHL Payment Initiation Request:', JSON.stringify(body, null, 2));
    const { locationId, amount, transactionId } = body;
    // GHL sends mode "subscription" (with its subscriptionId) for recurring products
    const isSubscription = body.mode === 'subscription' && !!body.subscriptionId;

    if (!transactionId) {
      console.warn('Payment initiated without a GHL transactionId; it will be linked on verify.');
    }

    // 1. Fetch real credentials from DB
    let merchant = await prisma.merchantIntegration.findUnique({
      where: { ghlLocationId: locationId || 'default-test' },
    });

    // Fallback to .env for quick testing if DB record is missing
    const tpn = merchant?.iposTpn || process.env.TPN || process.env.IPOSPAYS_TEST_TPN;
    const merchantName = 'Merchant';

    if (!tpn) {
      return NextResponse.json({ error: 'Merchant not configured or TPN missing' }, { status: 400 });
    }

    // 2. Create/Update transaction record
    const tx = await prisma.transaction.create({
      data: {
        merchant: {
          connectOrCreate: {
            where: { ghlLocationId: locationId || 'default-test' },
            create: {
              ghlLocationId: locationId || 'default-test',
              iposTpn: tpn || '',
              iposApiKey: merchantName
            }
          }
        },
        ghlTransactionId: transactionId,
        ghlInvoiceId: body.invoiceId || body.orderId || 'N/A',
        amount: amount,
        currency: body.currency || 'USD',
        status: 'PENDING',
        mode: isSubscription ? 'subscription' : 'payment',
        ghlSubscriptionId: isSubscription ? String(body.subscriptionId) : null,
        ghlContactId: body.contact?.id || null,
        productDetails: body.productDetails ?? undefined,
      },
    });

    const ghlInvoiceId = body.invoiceId || body.orderId || 'N/A';

    // 3. Initiate HPP
    const hppResponse = await ipospays.getHostedPaymentPage({
      tpn: tpn,
      amount: amount, // Pass decimal amount (e.g. 0.01)
      txRefId: tx.id,
      authToken: merchant?.iposAuthToken || process.env.IPOSPAYS_AUTH_TOKEN,
      returnUrl: `${process.env.NEXT_PUBLIC_APP_URL}/checkout/success`,
      customerName: body.contact?.name,
      customerEmail: body.contact?.email,
      description: isSubscription ? `Subscription: ${ghlInvoiceId}` : `Invoice: ${ghlInvoiceId}`,
      merchantName: 'iPOSpays Payment',
      // Save the card so renewals can be charged without the customer
      requestCardToken: isSubscription,
    });

    await logEvent({
      type: 'checkout.started',
      ok: !!hppResponse.information,
      message: hppResponse.information
        ? `${isSubscription ? 'subscription' : 'payment'} $${amount}${isSubscription ? ' (card will be saved)' : ''}`
        : `iPOSpays did not create the payment page: ${hppResponse.message || JSON.stringify(hppResponse).slice(0, 300)}`,
      locationId: locationId,
      transactionId: tx.id,
      ghlTransactionId: transactionId,
      ghlSubscriptionId: isSubscription ? String(body.subscriptionId) : null,
      data: { mode: body.mode, amount, currency: body.currency, orderId: body.orderId, invoiceId: body.invoiceId, contactId: body.contact?.id, productDetails: body.productDetails },
    });

    if (hppResponse.information) {
      return NextResponse.json({
        url: hppResponse.information,
        ref: toIposRef(tx.id)
      });
    } else {
      console.error('iPOSpays HPP Error:', hppResponse);
      return NextResponse.json({ 
        error: hppResponse.message || 'Failed to generate payment link' 
      }, { status: 500 });
    }

  } catch (error) {
    console.error('Initiate HPP Error:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
