import prisma from '@/lib/db';
import ipospays, { cardFieldNames, savedCardFrom } from '@/lib/ipospays';
import ghlService, { GhlSubscriptionSnapshot, parseRecurring, Recurring } from '@/lib/ghl';
import { logEvent } from '@/lib/events';
import { linkInvoiceSchedule } from '@/lib/invoiceAutoCharge';
import { billingTimeOn, todayInBillingZone } from '@/lib/billingTime';
import type { Subscription, PaymentMethod, MerchantIntegration } from '@prisma/client';

// GHL does not run billing for custom payment providers, so this module keeps the schedule:
// it saves the card on the first payment, charges each renewal and reports results to GHL.

const MAX_FAILED_ATTEMPTS = 3; // daily retries before the subscription is marked unpaid
// The renewal job runs hourly (n8n), so a failed renewal waits this long before the next try.
// 23 h rather than 24 so the next day's run at about the same hour still picks it up.
const RETRY_GAP_MS = 23 * 3600_000;

const unix = (d: Date) => Math.floor(d.getTime() / 1000);
const cents = (dollars: number) => Math.round(dollars * 100);

export function addInterval(from: Date, interval: string, count: number): Date {
  const d = new Date(from);
  const n = Math.max(1, count || 1);
  switch (interval) {
    case 'day':
      d.setUTCDate(d.getUTCDate() + n);
      break;
    case 'week':
      d.setUTCDate(d.getUTCDate() + 7 * n);
      break;
    default: {
      // month / year: keep the day of month, clamped to the last day (Jan 31 -> Feb 28)
      const months = interval === 'year' ? 12 * n : n;
      const day = d.getUTCDate();
      d.setUTCDate(1);
      d.setUTCMonth(d.getUTCMonth() + months);
      const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
      d.setUTCDate(Math.min(day, last));
    }
  }
  return d;
}

export function subscriptionSnapshot(sub: Subscription): GhlSubscriptionSnapshot {
  const status = (['trialing', 'active', 'expired', 'canceled', 'unpaid', 'pending'].includes(sub.status)
    ? sub.status
    : 'active') as GhlSubscriptionSnapshot['status'];
  return {
    id: sub.id,
    status,
    createdAt: unix(sub.createdAt),
    ...(status === 'active' || status === 'trialing' ? { nextCharge: unix(sub.nextChargeAt) } : {}),
  };
}

// First recurring price found in GHL's productDetails (shape varies between GHL surfaces).
function recurringFromProductDetails(productDetails: any): { recurring: Recurring | null; productId?: string; priceId?: string; priceAmount?: number } {
  const items: any[] = Array.isArray(productDetails) ? productDetails : productDetails ? [productDetails] : [];
  for (const item of items) {
    const prices: any[] = Array.isArray(item?.prices) ? item.prices : item?.price ? [item.price] : [];
    for (const price of prices) {
      const r = parseRecurring(price);
      if (r) return { recurring: r, productId: item.productId ?? item._id, priceId: price._id ?? item.priceId, priceAmount: Number(price.amount) || undefined };
    }
    if (item?.productId && item?.priceId) return { recurring: null, productId: item.productId, priceId: item.priceId };
  }
  return { recurring: null };
}

async function savePaymentMethod(merchantId: string, ghlContactId: string, card: NonNullable<ReturnType<typeof savedCardFrom>>) {
  const existing = await prisma.paymentMethod.findFirst({
    where: { merchantId, ghlContactId, cardToken: card.cardToken },
  });
  if (existing) {
    // iPOSpays can hand back the same token when a card is saved again (seen 2026-12-05). A fresh
    // save means the card just worked, so a card marked as no longer working is usable again.
    const updated = await prisma.paymentMethod.update({
      where: { id: existing.id },
      data: {
        cardType: card.cardType ?? existing.cardType, last4: card.last4 ?? existing.last4,
        expiry: card.expiry ?? existing.expiry, disabledAt: null, disabledReason: null,
      },
    });
    if (existing.disabledAt) {
      await logEvent({
        type: 'card.reenabled', ok: true,
        message: `${updated.cardType ?? 'Card'} ****${updated.last4 ?? '????'} saved again; usable again`,
        data: { paymentMethodId: updated.id, contactId: updated.ghlContactId, disabledSince: existing.disabledAt.toISOString() },
      });
    }
    return updated;
  }
  return prisma.paymentMethod.create({ data: { merchantId, ghlContactId, ...card } });
}

/**
 * Called once the first payment of a GHL subscription succeeded. Saves the card and creates the
 * schedule. Safe to call more than once (verify, status poll and webhook can all reach it).
 */
export async function activateSubscriptionFromPayment(txId: string): Promise<Subscription | null> {
  const tx = await prisma.transaction.findUnique({ where: { id: txId }, include: { merchant: true } });
  if (!tx || tx.status !== 'SUCCESS' || tx.mode !== 'subscription' || !tx.ghlSubscriptionId) return null;

  const existing = await prisma.subscription.findUnique({ where: { ghlSubscriptionId: tx.ghlSubscriptionId } });
  if (existing) {
    if (!tx.subscriptionId) await prisma.transaction.update({ where: { id: tx.id }, data: { subscriptionId: existing.id } });
    return existing;
  }

  const status = await ipospays.queryPaymentStatus(tx.merchant.iposTpn || '', tx.id, tx.merchant.iposAuthToken);
  const card = savedCardFrom(status?.iposHPResponse ?? status);
  if (!card) {
    console.error(`Subscription ${tx.ghlSubscriptionId}: iPOSpays returned no card token, renewals cannot be charged. Is tokenization enabled for this TPN?`);
    await logEvent({
      type: 'card.missing', ok: false,
      message: 'iPOSpays returned no card token after the first payment; renewals cannot be charged (is tokenization enabled on the TPN?)',
      locationId: tx.merchant.ghlLocationId, transactionId: tx.id, ghlTransactionId: tx.ghlTransactionId, ghlSubscriptionId: tx.ghlSubscriptionId,
      data: { hasStatus: !!status, statusKeys: Object.keys((status?.iposHPResponse ?? status) || {}) },
    });
    return null;
  }
  const pm = await savePaymentMethod(tx.merchantId, tx.ghlContactId || 'unknown', card);

  const found = recurringFromProductDetails(tx.productDetails);
  const { productId, priceId, priceAmount } = found;
  let recurring = found.recurring;
  if (!recurring && productId && priceId) {
    recurring = await ghlService.priceRecurring(tx.merchantId, tx.merchant.ghlLocationId, productId, priceId);
  }
  if (!recurring) {
    console.error(`Subscription ${tx.ghlSubscriptionId}: could not read the billing interval, defaulting to monthly. Check the products/prices.readonly scope.`);
    await logEvent({
      type: 'subscription.interval_default', ok: false,
      message: 'Could not read the billing interval; defaulted to monthly',
      locationId: tx.merchant.ghlLocationId, transactionId: tx.id, ghlSubscriptionId: tx.ghlSubscriptionId,
      data: { productDetails: tx.productDetails },
    });
    recurring = { interval: 'month', intervalCount: 1, totalCycles: null, trialDays: 0 };
  }

  // GHL price amounts are dollars; the first payment can include a setup fee, so prefer the price.
  const amount = priceAmount && priceAmount > 0 && priceAmount <= tx.amount ? priceAmount : tx.amount;
  const now = new Date();
  const sub = await prisma.subscription.create({
    data: {
      merchantId: tx.merchantId,
      ghlSubscriptionId: tx.ghlSubscriptionId,
      ghlContactId: tx.ghlContactId,
      paymentMethodId: pm.id,
      amount,
      currency: tx.currency,
      interval: recurring.interval,
      intervalCount: recurring.intervalCount,
      totalCycles: recurring.totalCycles,
      cyclesCharged: 1,
      status: recurring.totalCycles === 1 ? 'expired' : 'active',
      nextChargeAt: addInterval(now, recurring.interval, recurring.intervalCount),
    },
  });
  await prisma.transaction.update({ where: { id: tx.id }, data: { subscriptionId: sub.id } });
  await logEvent({
    type: 'subscription.created',
    message: `$${amount} every ${recurring.intervalCount} ${recurring.interval}(s); card ${card.cardType ?? ''} ****${card.last4 ?? '????'} saved; next charge ${sub.nextChargeAt.toISOString()}`,
    locationId: tx.merchant.ghlLocationId, transactionId: tx.id, subscriptionId: sub.id,
    ghlTransactionId: tx.ghlTransactionId, ghlSubscriptionId: sub.ghlSubscriptionId,
    data: { recurring, totalCycles: sub.totalCycles },
  });
  console.log(`✅ Subscription ${sub.ghlSubscriptionId} active: $${amount} every ${recurring.intervalCount} ${recurring.interval}(s), next ${sub.nextChargeAt.toISOString()}`);
  return sub;
}

/** After a "save card" (card validation) checkout succeeds: store the card for the GHL contact. */
/**
 * Saves the card used for a successful "add card" ($0) or one-time payment to the contact, so
 * GHL can charge it later (recurring invoices with auto-pay use the card from the first paid
 * invoice). Safe to call more than once.
 */
export async function saveCardFromSetup(txId: string): Promise<PaymentMethod | null> {
  const tx = await prisma.transaction.findUnique({ where: { id: txId }, include: { merchant: true } });
  if (!tx || (tx.mode !== 'setup' && tx.mode !== 'payment') || tx.status !== 'SUCCESS') return null;
  if (tx.mode === 'payment' && !tx.ghlContactId) return null;
  const status = await ipospays.queryPaymentStatus(tx.merchant.iposTpn || '', tx.id, tx.merchant.iposAuthToken);
  const card = savedCardFrom(status?.iposHPResponse ?? status);
  // One-time payments only carry a card token when the customer chose to save the card
  if (!card && tx.mode === 'payment') return null;
  if (!card || !tx.ghlContactId) {
    await logEvent({
      type: 'card.missing', ok: false,
      message: !card
        ? `${tx.mode === 'setup' ? 'Card validation' : 'Payment'} succeeded but iPOSpays returned no card token`
        : 'No GHL contact on the save-card request',
      locationId: tx.merchant.ghlLocationId, transactionId: tx.id,
      data: { statusKeys: Object.keys((status?.iposHPResponse ?? status) || {}) },
    });
    return null;
  }
  const pm = await savePaymentMethod(tx.merchantId, tx.ghlContactId, card);
  // Invoice from a recurring schedule with Customer Card auto-pay: later invoices of that
  // schedule are charged with this card by the hourly run (GHL never charges custom providers).
  if (tx.mode === 'payment' && tx.ghlScheduleId) {
    await linkInvoiceSchedule({
      merchantId: tx.merchantId, ghlScheduleId: tx.ghlScheduleId, ghlContactId: tx.ghlContactId,
      paymentMethodId: pm.id, invoiceId: tx.ghlInvoiceId || '', locationId: tx.merchant.ghlLocationId,
    }).catch((err) => console.error('Linking the invoice schedule failed:', err));
  }
  await logEvent({
    type: 'card.saved',
    message: `${card.cardType ?? 'Card'} ****${card.last4 ?? '????'} saved for contact ${tx.ghlContactId}${tx.mode === 'payment' ? ' (from a payment)' : ''}`,
    locationId: tx.merchant.ghlLocationId, transactionId: tx.id,
    data: {
      hasExpiry: !!card.expiry,
      cardFields: cardFieldNames(status?.iposHPResponse ?? status),
      paymentMethodId: pm.id, contactId: tx.ghlContactId,
    },
  });
  return pm;
}

type ChargeResult = { approved: boolean; message: string; tx: { id: string }; chargeId: string; amountCents: number; chargedAt: number };

// Charges a saved card once and records the transaction.
export async function chargeSavedCard(opts: {
  merchant: MerchantIntegration;
  paymentMethod: PaymentMethod;
  amount: number; // dollars
  currency?: string;
  mode: 'renewal' | 'payment' | 'subscription' | 'invoice';
  ghlTransactionId?: string | null;
  ghlInvoiceId?: string | null; // invoice auto-charges
  ghlSubscriptionId?: string | null;
  subscriptionId?: string | null;
  ghlContactId?: string | null; // the payer; defaults to the card's contact
}): Promise<ChargeResult> {
  if (opts.paymentMethod.disabledAt) {
    const message = 'This saved card no longer works at iPOSpays and has to be saved again';
    const tx = await prisma.transaction.create({
      data: {
        merchantId: opts.merchant.id, ghlTransactionId: opts.ghlTransactionId || null, ghlInvoiceId: opts.ghlInvoiceId || 'N/A',
        ghlContactId: opts.ghlContactId || opts.paymentMethod.ghlContactId, ghlSubscriptionId: opts.ghlSubscriptionId || null,
        subscriptionId: opts.subscriptionId || null, mode: opts.mode, amount: opts.amount, currency: opts.currency || 'USD',
        status: 'FAILED',
      },
    });
    await logEvent({
      type: 'charge', ok: false, message: `${opts.mode} $${opts.amount} on ****${opts.paymentMethod.last4 ?? '????'}: not sent (${message})`,
      locationId: opts.merchant.ghlLocationId, transactionId: tx.id, subscriptionId: opts.subscriptionId,
      ghlTransactionId: opts.ghlTransactionId, ghlSubscriptionId: opts.ghlSubscriptionId,
    });
    return { approved: false, message, tx, chargeId: tx.id.replace(/-/g, ''), amountCents: cents(opts.amount), chargedAt: unix(new Date()) };
  }

  const tx = await prisma.transaction.create({
    data: {
      merchantId: opts.merchant.id,
      ghlTransactionId: opts.ghlTransactionId || null,
      ghlInvoiceId: opts.ghlInvoiceId || 'N/A',
      ghlContactId: opts.ghlContactId || opts.paymentMethod.ghlContactId,
      ghlSubscriptionId: opts.ghlSubscriptionId || null,
      subscriptionId: opts.subscriptionId || null,
      mode: opts.mode,
      amount: opts.amount,
      currency: opts.currency || 'USD',
      status: 'PENDING',
    },
  });
  try {
    const res = await ipospays.chargeCardToken({
      tpn: opts.merchant.iposTpn || process.env.TPN || '',
      amountCents: cents(opts.amount),
      txRefId: tx.id,
      cardToken: opts.paymentMethod.cardToken,
      authToken: opts.merchant.iposAuthToken,
    });
    await prisma.transaction.update({
      where: { id: tx.id },
      data: { status: res.approved ? 'SUCCESS' : 'FAILED', iposRrn: res.rrn || null },
    });
    await logEvent({
      type: 'charge', ok: res.approved,
      message: `${opts.mode} $${opts.amount} on ****${opts.paymentMethod.last4 ?? '????'}: ${res.approved ? 'approved' : 'declined'} (${res.responseCode ?? res.httpStatus}) ${res.message}`,
      locationId: opts.merchant.ghlLocationId, transactionId: tx.id, subscriptionId: opts.subscriptionId,
      ghlTransactionId: opts.ghlTransactionId, ghlSubscriptionId: opts.ghlSubscriptionId,
      data: { rrn: res.rrn, iposTransactionId: res.transactionId, responseCode: res.responseCode, httpStatus: res.httpStatus },
    });
    if (!res.approved && isDeadCardReply(res.message)) {
      await prisma.paymentMethod.update({
        where: { id: opts.paymentMethod.id },
        data: { disabledAt: new Date(), disabledReason: String(res.message).slice(0, 300) },
      });
      await logEvent({
        type: 'card.disabled', ok: false,
        message: `${opts.paymentMethod.cardType ?? 'Card'} ****${opts.paymentMethod.last4 ?? '????'} rejected by iPOSpays (${res.message}); it must be saved again`,
        locationId: opts.merchant.ghlLocationId, transactionId: tx.id, subscriptionId: opts.subscriptionId,
        ghlSubscriptionId: opts.ghlSubscriptionId,
        data: { paymentMethodId: opts.paymentMethod.id, contactId: opts.paymentMethod.ghlContactId },
      });
    }
    return {
      approved: res.approved,
      message: res.message,
      tx,
      chargeId: res.transactionId || res.rrn || tx.id.replace(/-/g, ''),
      amountCents: res.approved ? res.amountCents : cents(opts.amount),
      chargedAt: unix(new Date()),
    };
  } catch (err: any) {
    await prisma.transaction.update({ where: { id: tx.id }, data: { status: 'FAILED' } });
    await logEvent({
      type: 'charge', ok: false,
      message: `${opts.mode} $${opts.amount}: error ${err?.message || err}`,
      locationId: opts.merchant.ghlLocationId, transactionId: tx.id, subscriptionId: opts.subscriptionId,
      ghlTransactionId: opts.ghlTransactionId, ghlSubscriptionId: opts.ghlSubscriptionId,
    });
    return { approved: false, message: err?.message || 'Charge failed', tx, chargeId: tx.id.replace(/-/g, ''), amountCents: cents(opts.amount), chargedAt: unix(new Date()) };
  }
}

/**
 * True when iPOSpays says the saved card token itself is no longer valid. Seen 2026-12-05: after a
 * decline caused by a blocked card, every later charge got "MTERR_008: Invalid Token" even once the
 * card worked again; saving the card again (new token) fixed it. Retrying such a card is pointless.
 */
export function isDeadCardReply(message: string | null | undefined) {
  return /MTERR_008|invalid token/i.test(String(message || ''));
}

// Charges one due renewal and reports the result to GHL.
export async function chargeRenewal(subId: string, opts: { force?: boolean } = {}) {
  const sub = await prisma.subscription.findUnique({
    where: { id: subId },
    include: { merchant: true, paymentMethod: true },
  });
  if (!sub || (sub.status !== 'active' && sub.status !== 'trialing') || sub.nextChargeAt > new Date()) return null;

  // A card iPOSpays no longer accepts is skipped until the subscription is switched to a newly
  // saved card (admin portal). The admin overview lists these.
  if (sub.paymentMethod.disabledAt) return null;

  // After a failed try, wait about a day before the next one (unless an admin forces it)
  if (!opts.force && sub.failedAttempts > 0) {
    const lastFail = await prisma.transaction.findFirst({
      where: { subscriptionId: sub.id, mode: 'renewal', status: 'FAILED' },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });
    if (lastFail && Date.now() - lastFail.createdAt.getTime() < RETRY_GAP_MS) return null;
  }

  const result = await chargeSavedCard({
    merchant: sub.merchant,
    paymentMethod: sub.paymentMethod,
    amount: sub.amount,
    currency: sub.currency,
    mode: 'renewal',
    ghlSubscriptionId: sub.ghlSubscriptionId,
    subscriptionId: sub.id,
    ghlContactId: sub.ghlContactId,
  });

  if (result.approved) {
    const cycles = sub.cyclesCharged + 1;
    const done = sub.totalCycles != null && cycles >= sub.totalCycles;
    const updated = await prisma.subscription.update({
      where: { id: sub.id },
      data: {
        cyclesCharged: cycles,
        failedAttempts: 0,
        lastError: null,
        status: done ? 'expired' : 'active',
        nextChargeAt: addInterval(sub.nextChargeAt, sub.interval, sub.intervalCount),
      },
    });
    await ghlService.sendWebhook({
      event: 'subscription.charged',
      locationId: sub.merchant.ghlLocationId,
      chargeId: result.chargeId,
      ghlSubscriptionId: sub.ghlSubscriptionId,
      subscriptionSnapshot: subscriptionSnapshot(updated),
      chargeSnapshot: { status: 'succeeded', amount: result.amountCents / 100, chargeId: result.chargeId, chargedAt: result.chargedAt },
    });
    if (done) {
      await ghlService.sendWebhook({
        event: 'subscription.updated',
        locationId: sub.merchant.ghlLocationId,
        ghlSubscriptionId: sub.ghlSubscriptionId,
        subscriptionSnapshot: subscriptionSnapshot(updated),
      });
    }
    return { subscriptionId: sub.id, approved: true };
  }

  const attempts = sub.failedAttempts + 1;
  const unpaid = attempts >= MAX_FAILED_ATTEMPTS;
  const updated = await prisma.subscription.update({
    where: { id: sub.id },
    data: { failedAttempts: attempts, lastError: result.message.slice(0, 500), status: unpaid ? 'unpaid' : sub.status },
  });
  if (unpaid) {
    await logEvent({
      type: 'subscription.unpaid', ok: false,
      message: `Marked unpaid after ${attempts} failed attempts: ${result.message}`,
      locationId: sub.merchant.ghlLocationId, subscriptionId: sub.id, ghlSubscriptionId: sub.ghlSubscriptionId,
    });
    await ghlService.sendWebhook({
      event: 'subscription.updated',
      locationId: sub.merchant.ghlLocationId,
      ghlSubscriptionId: sub.ghlSubscriptionId,
      subscriptionSnapshot: subscriptionSnapshot(updated),
    });
  }
  return { subscriptionId: sub.id, approved: false, attempts, message: result.message };
}

/** Charges every subscription whose next charge date has passed. Run daily by the cron route. */
export async function chargeDueSubscriptions(limit = 50) {
  const due = await prisma.subscription.findMany({
    where: { status: { in: ['active', 'trialing'] }, nextChargeAt: { lte: new Date() } },
    orderBy: { nextChargeAt: 'asc' },
    take: limit,
    select: { id: true },
  });
  const results = [];
  for (const { id } of due) {
    try {
      results.push(await chargeRenewal(id));
    } catch (err: any) {
      console.error(`Renewal failed for subscription ${id}:`, err);
      results.push({ subscriptionId: id, approved: false, message: err?.message });
    }
  }
  return results.filter(Boolean);
}

// For GHL's create_subscription request (manual subscriptions on a saved card).
export async function createSubscriptionFromGhl(merchant: MerchantIntegration, body: any) {
  const pm = await prisma.paymentMethod.findFirst({ where: { id: body.paymentMethodId, merchantId: merchant.id } });
  if (!pm) return { failed: true, message: 'Payment method not found' };
  if (pm.disabledAt) return { failed: true, message: 'This saved card no longer works; save the card again and use the new one' };

  const found = recurringFromProductDetails(body.productDetails);
  const { productId, priceId } = found;
  let recurring = found.recurring;
  if (!recurring && productId && priceId) {
    recurring = await ghlService.priceRecurring(merchant.id, merchant.ghlLocationId, productId, priceId);
  }
  if (!recurring) return { failed: true, message: 'Could not determine the billing interval for this subscription' };

  const recurringAmount = Number(body.recurringAmount ?? body.amount);
  const initialAmount = Number(body.amount ?? 0);
  // A start date after today (billing time zone) is charged at BILLING_HOUR on that day;
  // today or no date means the first payment is charged now, as before.
  const startDay = /^\d{4}-\d{2}-\d{2}$/.test(String(body.startDate || '')) ? String(body.startDate) : '';
  const futureStart = startDay !== '' && startDay > todayInBillingZone();
  const start = futureStart ? billingTimeOn(startDay) : new Date();
  const chargeNow = !futureStart && initialAmount > 0;

  let sub = await prisma.subscription.upsert({
    where: { ghlSubscriptionId: body.subscriptionId },
    update: {},
    create: {
      merchantId: merchant.id,
      ghlSubscriptionId: body.subscriptionId,
      ghlContactId: body.contactId || pm.ghlContactId,
      paymentMethodId: pm.id,
      amount: recurringAmount,
      currency: body.currency || 'USD',
      interval: recurring.interval,
      intervalCount: recurring.intervalCount,
      totalCycles: recurring.totalCycles,
      status: chargeNow ? 'pending' : recurring.trialDays > 0 ? 'trialing' : 'active',
      nextChargeAt: chargeNow ? new Date() : start,
    },
  });

  let transaction: any;
  if (chargeNow) {
    const result = await chargeSavedCard({
      merchant,
      paymentMethod: pm,
      amount: initialAmount,
      currency: body.currency,
      mode: 'subscription',
      ghlTransactionId: body.transactionId,
      ghlSubscriptionId: body.subscriptionId,
      subscriptionId: sub.id,
    });
    if (!result.approved) {
      sub = await prisma.subscription.update({ where: { id: sub.id }, data: { status: 'unpaid', lastError: result.message.slice(0, 500) } });
      return { failed: true, message: result.message, subscription: { subscriptionId: sub.id, subscriptionSnapshot: subscriptionSnapshot(sub) } };
    }
    sub = await prisma.subscription.update({
      where: { id: sub.id },
      data: { status: 'active', cyclesCharged: 1, nextChargeAt: addInterval(new Date(), recurring.interval, recurring.intervalCount) },
    });
    transaction = {
      chargeId: result.chargeId,
      chargeSnapshot: { id: result.chargeId, status: 'succeeded', amount: result.amountCents / 100, chargeId: result.chargeId, currency: body.currency || 'USD', createdAt: result.chargedAt, chargedAt: result.chargedAt },
    };
  }

  return {
    success: true,
    ...(transaction ? { transaction } : {}),
    subscription: { subscriptionId: sub.id, subscriptionSnapshot: subscriptionSnapshot(sub) },
  };
}
