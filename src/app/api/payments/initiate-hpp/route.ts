import { NextResponse } from 'next/server';
import prisma from '@/lib/db';
import ipospays from '@/lib/ipospays';
import { toIposRef } from '@/lib/transactions';
import { logEvent } from '@/lib/events';
import ghlService from '@/lib/ghl';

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
    // An invoice payment GHL opened without a transaction id can't be recorded by GHL: on
    // 2026-12-05 the card was charged, GHL answered 422 and the invoice stayed unpaid, so the
    // customer paid twice. Don't take the card; a reload gets a fresh request from GHL.
    // Invoices our hourly run is charging (or has charged) with the saved card: don't take a second payment
    if (body.invoiceId && body.mode !== 'setup') {
      const auto = await prisma.invoiceCharge.findUnique({ where: { ghlInvoiceId: String(body.invoiceId) } });
      if (auto && ['charging', 'charged', 'recorded'].includes(auto.status)) {
        await logEvent({
          type: 'checkout.refused', ok: false,
          message: `invoice ${body.invoiceId}: already ${auto.status} automatically with the saved card`,
          locationId, data: { invoiceId: body.invoiceId, invoiceChargeId: auto.id },
        });
        return NextResponse.json(
          { error: 'This invoice has already been paid automatically with your saved card. You have not been charged again.' },
          { status: 409 },
        );
      }
    }
    if (!transactionId && body.invoiceId && body.mode !== 'setup') {
      await logEvent({
        type: 'checkout.refused', ok: false,
        message: `invoice ${body.invoiceId}: GHL sent no transactionId; customer asked to reload`,
        locationId,
        data: { invoiceId: body.invoiceId, amount, contactId: body.contact?.id ?? null },
      });
      return NextResponse.json(
        { error: 'This payment could not be started. Please reload the page and try again. You have not been charged.' },
        { status: 409 },
      );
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

    // GHL "add card on file" (setup_initiate_props): save the card with a $0 validation, no charge
    if (body.mode === 'setup') {
      return await startCardSetup(body, tpn);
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

    // Invoices from a recurring schedule with auto-pay on "Customer Card" always save the card
    // (like subscriptions; the checkout tells the customer and there is no opt-out). Other
    // one-time payments save it only if the customer ticks the box (saveCard true).
    let autoPay: { autoPay: boolean; reason: string; scheduleId?: string } = { autoPay: false, reason: 'not checked' };
    if (!isSubscription && body.contact?.id && body.invoiceId && merchant) {
      autoPay = await ghlService.invoiceAutoPay(merchant.id, locationId, body.invoiceId);
    }
    const saveCard = !!body.contact?.id && (autoPay.autoPay || body.saveCard === true);
    // Remember the schedule: once the card is saved, later invoices of it are charged automatically
    if (autoPay.autoPay && autoPay.scheduleId) {
      await prisma.transaction.update({ where: { id: tx.id }, data: { ghlScheduleId: autoPay.scheduleId } });
    }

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
      // Subscriptions need the card for renewals (the checkout tells the customer). One-time
      // payments save it only if the customer ticked "save this card" and we know the contact.
      requestCardToken: isSubscription || saveCard,
    });

    await logEvent({
      type: 'checkout.started',
      ok: !!hppResponse.information,
      message: hppResponse.information
        ? `${isSubscription ? 'subscription' : 'payment'} $${amount}${isSubscription || saveCard ? ' (card will be saved)' : ''}${autoPay.autoPay ? ' [auto-pay invoice]' : ''}`
        : `iPOSpays did not create the payment page: ${hppResponse.message || JSON.stringify(hppResponse).slice(0, 300)}`,
      locationId: locationId,
      transactionId: tx.id,
      ghlTransactionId: transactionId,
      ghlSubscriptionId: isSubscription ? String(body.subscriptionId) : null,
      data: {
        mode: body.mode, saveCard, autoPay, amount, currency: body.currency,
        orderId: body.orderId, invoiceId: body.invoiceId, contactId: body.contact?.id,
        productDetails: body.productDetails,
        // Everything else GHL sent (e.g. a recurring / auto-pay flag), contact reduced to its keys
        ghlPayload: { ...body, contact: body.contact ? Object.keys(body.contact) : undefined, productDetails: undefined },
      },
    });

    if (hppResponse.information) {
      return NextResponse.json({
        url: hppResponse.information,
        ref: toIposRef(tx.id),
        saveCard,
        autoPay: autoPay.autoPay,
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

async function startCardSetup(body: any, tpn: string) {
  const locationId = body.locationId || 'default-test';
  if (!tpn) return NextResponse.json({ error: 'Merchant not configured or TPN missing' }, { status: 400 });
  if (!body.contact?.id) return NextResponse.json({ error: 'Missing contact for saving a card' }, { status: 400 });

  const merchant = await prisma.merchantIntegration.upsert({
    where: { ghlLocationId: locationId },
    update: {},
    create: { ghlLocationId: locationId, iposTpn: tpn },
  });
  const tx = await prisma.transaction.create({
    data: {
      merchantId: merchant.id,
      ghlInvoiceId: 'N/A',
      ghlContactId: body.contact.id,
      mode: 'setup',
      amount: 0,
      currency: body.currency || 'USD',
      status: 'PENDING',
    },
  });

  const res = await ipospays.getCardValidationPage({
    tpn,
    txRefId: tx.id,
    returnUrl: `${process.env.NEXT_PUBLIC_APP_URL}/checkout/success`,
    customerName: body.contact?.name,
    customerEmail: body.contact?.email,
    authToken: merchant.iposAuthToken || process.env.IPOSPAYS_AUTH_TOKEN,
  });
  const url: string | undefined = res?.information ?? res?.data?.information;

  await logEvent({
    type: 'checkout.started',
    ok: !!url,
    message: url ? 'save card (no charge)' : `iPOSpays did not create the save-card page (HTTP ${res?.httpStatus}): ${res?.message || JSON.stringify(res).slice(0, 300)}`,
    locationId,
    transactionId: tx.id,
    data: { mode: 'setup', contactId: body.contact.id, response: url ? undefined : res },
  });

  if (!url) {
    await prisma.transaction.update({ where: { id: tx.id }, data: { status: 'FAILED' } });
    return NextResponse.json({ error: res?.message || 'Failed to start card setup' }, { status: 500 });
  }
  return NextResponse.json({ url, ref: toIposRef(tx.id), mode: 'setup' });
}
