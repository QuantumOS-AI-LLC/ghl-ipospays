import { NextResponse } from 'next/server';
import prisma from '@/lib/db';
import ipospays from '@/lib/ipospays';
import { findTransactionByIposRef } from '@/lib/transactions';
import ghlService, { isTrustedProviderKey, PROVIDER_KEY_IS_PRIVATE } from '@/lib/ghl';
import { logEvent } from '@/lib/events';
import {
  activateSubscriptionFromPayment,
  saveCardFromSetup,
  chargeSavedCard,
  createSubscriptionFromGhl,
  subscriptionSnapshot,
} from '@/lib/subscriptions';

// Request types that read saved cards, move money or refund must carry our private apiKey.
const PROTECTED_TYPES = new Set(['list_payment_methods', 'charge_payment', 'create_subscription', 'cancel_subscription', 'refund']);

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const { type, transactionId } = body;

    if (PROTECTED_TYPES.has(type) && !isTrustedProviderKey(body.apiKey)) {
      const why = PROVIDER_KEY_IS_PRIVATE ? 'wrong or missing apiKey' : 'GHL_PROVIDER_API_KEY is not set, so this request type is disabled';
      console.warn(`Rejected queryUrl ${type}: ${why}`);
      await logEvent({ type: 'query.rejected', ok: false, message: `${type}: ${why}`, locationId: body.locationId });
      return NextResponse.json({ failed: true, message: 'Unauthorized' }, { status: 401 });
    }

    if (type !== 'verify') {
      await logEvent({
        type: `query.${type}`,
        message: `GHL sent ${type}`,
        locationId: body.locationId, ghlTransactionId: transactionId, ghlSubscriptionId: body.subscriptionId,
        data: { amount: body.amount, recurringAmount: body.recurringAmount, startDate: body.startDate, contactId: body.contactId, paymentMethodId: body.paymentMethodId, productDetails: body.productDetails },
      });
    }

    switch (type) {
      case 'verify': {
        const res = await handleVerify(transactionId, body.chargeId);
        const out = await res.clone().json().catch(() => ({}));
        await logEvent({
          type: 'verify',
          ok: !out.failed,
          message: out.success ? `success${out.subscriptionStatus ? `, subscription ${out.subscriptionStatus}` : ''}${out.message ? ` (${out.message})` : ''}` : out.failed ? 'failed' : `pending${out.message ? ` (${out.message})` : ''}`,
          ghlTransactionId: transactionId,
          ghlSubscriptionId: body.subscriptionId,
          data: { chargeId: body.chargeId, response: out },
        });
        return res;
      }
      case 'refund':
        return await handleRefund(transactionId, body.amount, body.chargeId);
      case 'list_payment_methods':
        return await handleListPaymentMethods(body);
      case 'charge_payment':
        return await handleChargePayment(body);
      case 'create_subscription':
        return await handleCreateSubscription(body);
      case 'cancel_subscription':
        return await handleCancelSubscription(body);
    }

    return NextResponse.json({ error: 'Unsupported query type' }, { status: 400 });

  } catch (error) {
    console.error('Query API Error:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}

async function merchantFor(locationId?: string) {
  if (!locationId) return null;
  return prisma.merchantIntegration.findUnique({ where: { ghlLocationId: locationId } });
}

// Success response for verify; subscriptions also need their status, or GHL leaves them "Incomplete".
async function verifySuccess(tx: { id: string; amount: number; ghlTransactionId: string | null; mode: string | null }) {
  const base: Record<string, unknown> = {
    success: true,
    chargeSnapshot: {
      transactionId: tx.ghlTransactionId,
      amount: tx.amount, // dollars, as in GHL's examples (was amount/100)
      status: 'succeeded',
    },
  };
  if (tx.mode !== 'subscription') return base;

  const sub = await activateSubscriptionFromPayment(tx.id);
  if (!sub) {
    // Paid, but no saved card: the payment stands, the subscription can't renew automatically.
    return { ...base, message: 'Payment succeeded but the card could not be saved for renewals' };
  }
  const snapshot = subscriptionSnapshot(sub);
  return { ...base, subscriptionStatus: snapshot.status, subscriptionSnapshot: snapshot };
}

async function handleListPaymentMethods(body: any) {
  const merchant = await merchantFor(body.locationId);
  if (!merchant || !body.contactId) return NextResponse.json([]);
  const methods = await prisma.paymentMethod.findMany({
    // Cards iPOSpays no longer accepts aren't offered (they'd only fail)
    where: { merchantId: merchant.id, ghlContactId: body.contactId, disabledAt: null },
    orderBy: { updatedAt: 'desc' },
  });
  const appUrl = process.env.NEXT_PUBLIC_APP_URL || '';
  const reply = methods.map((m) => ({
    id: m.id,
    type: 'card',
    title: m.cardType || 'Card',
    subTitle: `**** **** **** ${m.last4 || '????'}`,
    expiry: m.expiry || '',
    customerId: m.ghlContactId,
    imageUrl: appUrl ? `${appUrl}/logo.png` : '',
  }));
  // What GHL was told (no tokens): shows whether a card GHL doesn't list was ever offered to it.
  await logEvent({
    type: 'query.list_payment_methods.result',
    message: `${reply.length} card(s) for contact ${body.contactId}`,
    locationId: body.locationId,
    data: { contactId: body.contactId, cards: reply.map((c) => ({ id: c.id, title: c.title, subTitle: c.subTitle, expiry: c.expiry || null })) },
  });
  return NextResponse.json(reply);
}

async function handleChargePayment(body: any) {
  const pm = await prisma.paymentMethod.findUnique({ where: { id: String(body.paymentMethodId || '') }, include: { merchant: true } });
  if (!pm || (body.contactId && pm.ghlContactId !== body.contactId)) {
    return NextResponse.json({ failed: true, message: 'Payment method not found' });
  }
  const amount = Number(body.amount);
  if (!(amount > 0)) return NextResponse.json({ failed: true, message: 'Invalid amount' });

  const result = await chargeSavedCard({
    merchant: pm.merchant,
    paymentMethod: pm,
    amount,
    currency: body.currency,
    mode: 'payment',
    ghlTransactionId: body.transactionId,
  });
  const snapshot = {
    id: result.chargeId,
    status: result.approved ? 'succeeded' : 'failed',
    amount: result.amountCents / 100, // dollars
    chargeId: result.chargeId,
    chargedAt: result.chargedAt,
  };
  return NextResponse.json(
    result.approved
      ? { success: true, chargeId: result.chargeId, message: result.message, chargeSnapshot: snapshot }
      : { failed: true, chargeId: result.chargeId, message: result.message, chargeSnapshot: snapshot },
  );
}

async function handleCreateSubscription(body: any) {
  const merchant = await merchantFor(body.locationId);
  if (!merchant) return NextResponse.json({ failed: true, message: 'Location not connected' });
  if (!body.subscriptionId || !body.paymentMethodId) {
    return NextResponse.json({ failed: true, message: 'subscriptionId and paymentMethodId are required' });
  }
  return NextResponse.json(await createSubscriptionFromGhl(merchant, body));
}

async function handleCancelSubscription(body: any) {
  const id = String(body.subscriptionId || '');
  const sub = await prisma.subscription.findFirst({
    where: { OR: [{ id }, { ghlSubscriptionId: id }] },
    include: { merchant: true },
  });
  if (!sub) return NextResponse.json({ status: 'canceled', message: 'Subscription not found' });
  if (sub.status !== 'canceled') {
    const updated = await prisma.subscription.update({ where: { id: sub.id }, data: { status: 'canceled' } });
    console.log(`Subscription ${sub.ghlSubscriptionId} canceled`);
    await ghlService.sendWebhook({
      event: 'subscription.updated',
      locationId: sub.merchant.ghlLocationId,
      ghlSubscriptionId: sub.ghlSubscriptionId,
      subscriptionSnapshot: subscriptionSnapshot(updated),
    });
  }
  return NextResponse.json({ status: 'canceled' });
}

async function handleVerify(ghlTransactionId: string, chargeId?: string) {
  let tx = ghlTransactionId
    ? await prisma.transaction.findFirst({
        where: { ghlTransactionId },
        include: { merchant: true }
      })
    : null;

  // Transactions started without a GHL transaction ID are found via the chargeId our
  // iframe reported (our iPOSpays reference); link them to GHL's ID now.
  if (!tx && chargeId) {
    tx = await findTransactionByIposRef(chargeId);
    if (tx && !tx.ghlTransactionId && ghlTransactionId) {
      tx = await prisma.transaction.update({
        where: { id: tx.id },
        data: { ghlTransactionId },
        include: { merchant: true }
      });
    }
  }

  if (!tx) {
    return NextResponse.json({ success: false, message: 'Transaction not found' });
  }

  if (tx.status === 'FAILED') {
    return NextResponse.json({ failed: true });
  }

  // If already marked success in our DB, return success immediately
  if (tx.status === 'SUCCESS') {
    return NextResponse.json(await verifySuccess(tx));
  }

  // Otherwise, poll iPOSpays for the latest status
  try {
    const statusData = await ipospays.queryPaymentStatus(tx.merchant.iposTpn || '', tx.id, tx.merchant.iposAuthToken);
    const hppResp = statusData.iposHPResponse;

    if (hppResp && (hppResp.responseCode === '200' || hppResp.responseCode === 200)) {
      await prisma.transaction.update({
        where: { id: tx.id },
        data: { 
          status: 'SUCCESS',
          iposRrn: hppResp.rrn || 'N/A'
        }
      });

      // Keep the card for later auto-pay (recurring invoices)
      if (tx.mode === 'payment') {
        await saveCardFromSetup(tx.id).catch((err) => console.error('Saving card failed:', err));
      }

      // Notify GHL via Webhook as well (one-time payments; subscriptions get their status in the reply)
      if (tx.mode !== 'subscription') {
        await ghlService.sendWebhook({
          event: 'payment.captured',
          chargeId: hppResp.transactionId || hppResp.rrn || tx.id,
          ghlTransactionId: ghlTransactionId,
          locationId: tx.merchant.ghlLocationId,
          chargeSnapshot: {
            status: 'succeeded',
            amount: tx.amount, // dollars, as in GHL's examples
            chargeId: hppResp.transactionId || hppResp.rrn || tx.id,
            chargedAt: Math.floor(Date.now() / 1000)
          }
        });
      }

      return NextResponse.json(await verifySuccess(tx));
    } else {
      return NextResponse.json({ success: false, status: 'pending' });
    }
  } catch (err) {
    console.error('Status Check Error:', err);
    return NextResponse.json({ success: false, status: 'pending' });
  }
}

async function handleRefund(ghlTransactionId: string, amount: number, chargeId: string) {
  const tx = await prisma.transaction.findFirst({
    where: { ghlTransactionId },
    include: { merchant: true }
  });

  if (!tx || !tx.merchant) {
    return NextResponse.json({ success: false, message: 'Transaction or merchant not found' });
  }

  try {
    // iPOSpays expects amount in cents
    const refundAmount = Math.round(amount * 100);
    
    // We use the stored IPOSPAYS_MERCHANT_ID or the TPN from the merchant record
    const response = await ipospays.processRefund({
      merchantId: process.env.IPOSPAYS_MERCHANT_ID || '',
      amount: refundAmount,
      txRefId: `REF-${Date.now()}`,
      rrn: tx.iposRrn || chargeId || '',
    });

    if (response.status === 'OK' || response.status === 'success') {
      return NextResponse.json({
        success: true,
        message: 'Refund successful',
        id: response.rrn || `REF-${Date.now()}`,
        amount: amount,
        currency: tx.currency
      });
    } else {
      return NextResponse.json({ 
        success: false, 
        message: response.errorMsg || 'Refund failed at gateway' 
      });
    }
  } catch (err) {
    console.error('Refund Error:', err);
    return NextResponse.json({ success: false, message: 'Internal Server Error during refund' });
  }
}
