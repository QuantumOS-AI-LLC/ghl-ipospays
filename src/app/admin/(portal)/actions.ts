'use server';

import { revalidatePath } from 'next/cache';
import prisma from '@/lib/db';
import ghlService from '@/lib/ghl';
import { logEvent } from '@/lib/events';
import { chargeRenewal, subscriptionSnapshot } from '@/lib/subscriptions';
import { requireAdmin } from '@/lib/admin/auth';
import { retryInvoiceChargeNow } from '@/lib/invoiceAutoCharge';

// Admin actions. Each one checks the session itself (a server action is a public endpoint),
// only calls existing payment functions, and is written to the event log with the admin's email.

/** Charges a subscription's next renewal now (same code path as the daily job). */
export async function renewNowAction(formData: FormData) {
  const admin = await requireAdmin();
  const id = String(formData.get('subscriptionId') || '');
  const sub = await prisma.subscription.findUnique({ where: { id }, include: { merchant: true } });
  if (!sub || (sub.status !== 'active' && sub.status !== 'trialing')) return;

  await prisma.subscription.update({ where: { id: sub.id }, data: { nextChargeAt: new Date() } });
  const result = await chargeRenewal(sub.id, { force: true });
  await logEvent({
    type: 'admin.renew_now', ok: !!result?.approved,
    message: `Renewal charged now by ${admin.email}: ${result?.approved ? 'approved' : `not approved (${result && 'message' in result ? result.message : 'not charged'})`}`,
    locationId: sub.merchant.ghlLocationId, subscriptionId: sub.id, ghlSubscriptionId: sub.ghlSubscriptionId,
    data: { admin: admin.email },
  });
  revalidatePath('/admin', 'layout');
}

/**
 * Stops renewals and tells GHL the subscription is canceled. For when cancelling in GHL isn't
 * possible (e.g. subscriptions created before an app reinstall).
 */
export async function cancelSubscriptionAction(formData: FormData) {
  const admin = await requireAdmin();
  const id = String(formData.get('subscriptionId') || '');
  const sub = await prisma.subscription.findUnique({ where: { id }, include: { merchant: true } });
  if (!sub || sub.status === 'canceled') return;

  const updated = await prisma.subscription.update({ where: { id: sub.id }, data: { status: 'canceled' } });
  await logEvent({
    type: 'admin.cancel_subscription', ok: true,
    message: `Renewals stopped by ${admin.email}`,
    locationId: sub.merchant.ghlLocationId, subscriptionId: sub.id, ghlSubscriptionId: sub.ghlSubscriptionId,
    data: { admin: admin.email, previousStatus: sub.status },
  });
  // Best effort: GHL may refuse for subscriptions it can no longer match to the app
  await ghlService.sendWebhook({
    event: 'subscription.updated',
    locationId: sub.merchant.ghlLocationId,
    ghlSubscriptionId: sub.ghlSubscriptionId,
    subscriptionSnapshot: subscriptionSnapshot(updated),
  }).catch(() => null);
  revalidatePath('/admin', 'layout');
}

/** Marks a stuck PENDING payment FAILED so the cleanup stops re-checking it. Nothing is deleted. */
export async function closePendingAction(formData: FormData) {
  const admin = await requireAdmin();
  const id = String(formData.get('transactionId') || '');
  const tx = await prisma.transaction.findUnique({ where: { id }, include: { merchant: true } });
  if (!tx) return;
  const closed = await prisma.transaction.updateMany({ where: { id, status: 'PENDING' }, data: { status: 'FAILED' } });
  if (!closed.count) return;
  await logEvent({
    type: 'admin.close_pending', ok: true,
    message: `Stuck PENDING payment (${tx.amount}) closed as FAILED by ${admin.email}`,
    locationId: tx.merchant.ghlLocationId, transactionId: tx.id, ghlTransactionId: tx.ghlTransactionId,
    data: { admin: admin.email, mode: tx.mode, createdAt: tx.createdAt.toISOString() },
  });
  revalidatePath('/admin', 'layout');
}

/**
 * Moves a subscription to another saved card of the same contact, e.g. after the old card stopped
 * working at iPOSpays and the customer saved it again. Clears failed tries, reactivates an unpaid
 * subscription (and tells GHL), and the next renewal run charges anything still due.
 */
export async function switchCardAction(formData: FormData) {
  const admin = await requireAdmin();
  const id = String(formData.get('subscriptionId') || '');
  const newId = String(formData.get('paymentMethodId') || '');
  const sub = await prisma.subscription.findUnique({ where: { id }, include: { merchant: true, paymentMethod: true } });
  if (!sub || sub.status === 'canceled' || sub.status === 'expired') return;
  const card = await prisma.paymentMethod.findFirst({
    where: { id: newId, merchantId: sub.merchantId, ghlContactId: sub.ghlContactId ?? sub.paymentMethod.ghlContactId, disabledAt: null },
  });
  if (!card || card.id === sub.paymentMethodId) return;

  const reactivate = sub.status === 'unpaid';
  const updated = await prisma.subscription.update({
    where: { id: sub.id },
    data: { paymentMethodId: card.id, failedAttempts: 0, lastError: null, ...(reactivate ? { status: 'active' } : {}) },
  });
  await logEvent({
    type: 'admin.switch_card', ok: true,
    message: `Card switched by ${admin.email}: ****${sub.paymentMethod.last4 ?? '????'} → ${card.cardType ?? 'card'} ****${card.last4 ?? '????'}${reactivate ? ' (reactivated)' : ''}`,
    locationId: sub.merchant.ghlLocationId, subscriptionId: sub.id, ghlSubscriptionId: sub.ghlSubscriptionId,
    data: { admin: admin.email, from: sub.paymentMethodId, to: card.id, previousStatus: sub.status },
  });
  if (reactivate) {
    await ghlService.sendWebhook({
      event: 'subscription.updated',
      locationId: sub.merchant.ghlLocationId,
      ghlSubscriptionId: sub.ghlSubscriptionId,
      subscriptionSnapshot: subscriptionSnapshot(updated),
    }).catch(() => null);
  }
  revalidatePath('/admin', 'layout');
}

/** Recurring invoices: charge a failed one now, or mark a charged one paid in GHL now. */
export async function retryInvoiceAction(formData: FormData) {
  const admin = await requireAdmin();
  const id = String(formData.get('invoiceChargeId') || '');
  const row = await prisma.invoiceCharge.findUnique({ where: { id } });
  if (!row) return;
  const merchant = await prisma.merchantIntegration.findUnique({ where: { id: row.merchantId } });
  const result = await retryInvoiceChargeNow(id);
  await logEvent({
    type: 'admin.invoice_retry', ok: ['recorded', 'charged'].includes(result.outcome),
    message: `Invoice ${row.invoiceNumber ?? row.ghlInvoiceId} retried by ${admin.email}: ${result.outcome}${result.detail ? ` (${result.detail})` : ''}`,
    locationId: merchant?.ghlLocationId, transactionId: row.transactionId,
    data: { admin: admin.email, invoiceId: row.ghlInvoiceId, previousStatus: row.status },
  });
  revalidatePath('/admin', 'layout');
}

/** Recurring invoices: stop or resume automatic charging for one schedule. Nothing is deleted. */
export async function toggleInvoiceScheduleAction(formData: FormData) {
  const admin = await requireAdmin();
  const id = String(formData.get('invoiceScheduleId') || '');
  const link = await prisma.invoiceSchedule.findUnique({ where: { id } });
  if (!link) return;
  const stop = !link.stoppedAt;
  await prisma.invoiceSchedule.update({ where: { id }, data: { stoppedAt: stop ? new Date() : null } });
  const merchant = await prisma.merchantIntegration.findUnique({ where: { id: link.merchantId } });
  await logEvent({
    type: stop ? 'admin.invoice_autocharge_stop' : 'admin.invoice_autocharge_resume', ok: true,
    message: `Automatic charging ${stop ? 'stopped' : 'resumed'} for recurring schedule ${link.ghlScheduleId} by ${admin.email}`,
    locationId: merchant?.ghlLocationId,
    data: { admin: admin.email, scheduleId: link.ghlScheduleId, contactId: link.ghlContactId },
  });
  revalidatePath('/admin', 'layout');
}
