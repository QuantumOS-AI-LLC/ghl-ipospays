import prisma from '@/lib/db';
import ghlService from '@/lib/ghl';
import { logEvent } from '@/lib/events';
import { chargeSavedCard } from '@/lib/subscriptions';
import type { MerchantIntegration, InvoiceCharge, InvoiceSchedule } from '@prisma/client';

/**
 * Automatic charging of GHL recurring invoices.
 *
 * GHL never charges a custom provider for recurring invoices (GHL support, 2026-12-06: only Stripe
 * Connect is charged automatically; other providers must record payments). So when a customer pays
 * the first invoice of a schedule with "Customer Card" auto-pay, the checkout saves the card and
 * links the schedule to it (linkInvoiceSchedule). Each hourly run then:
 *   1. lists the location's schedules and, for linked ones that still have Customer Card auto-pay,
 *      finds invoices created after the link that are sent and unpaid;
 *   2. re-reads each invoice from GHL, charges the amount due on the linked card (iPOS Transact);
 *   3. records the payment on the invoice (POST /invoices/{id}/record-payment, needs invoices.write).
 *
 * Safety: one InvoiceCharge row per invoice (unique), created as "charging" before any money moves,
 * so an invoice is never charged twice, even by two overlapping runs. A charged invoice that could
 * not be recorded stays "charged" and later runs only retry the recording. Declines retry once a
 * day, three tries in all, like subscription renewals. Set INVOICE_AUTOCHARGE=off to stop it.
 */

const RETRY_GAP_MS = 23 * 60 * 60 * 1000; // same as subscription renewals
const MAX_ATTEMPTS = 3;
const UNPAID = ['sent', 'partially_paid', 'overdue'];

export type InvoiceChargeResult = { invoiceId: string; invoiceNumber?: string; outcome: string; amount?: number; detail?: string };

export async function linkInvoiceSchedule(opts: {
  merchantId: string; ghlScheduleId: string; ghlContactId: string; paymentMethodId: string;
  invoiceId: string; locationId: string;
}) {
  const existing = await prisma.invoiceSchedule.findUnique({ where: { ghlScheduleId: opts.ghlScheduleId } });
  if (existing) {
    // A later invoice of the schedule paid by hand with another card: charge that card from now on
    if (existing.paymentMethodId === opts.paymentMethodId) return existing;
    const updated = await prisma.invoiceSchedule.update({
      where: { id: existing.id },
      data: { paymentMethodId: opts.paymentMethodId, ghlContactId: opts.ghlContactId },
    });
    await logEvent({
      type: 'invoice.link', message: `Schedule ${opts.ghlScheduleId} now charges card ${opts.paymentMethodId}`,
      locationId: opts.locationId, data: { ...opts, previousPaymentMethodId: existing.paymentMethodId },
    });
    return updated;
  }
  const created = await prisma.invoiceSchedule.create({
    data: {
      merchantId: opts.merchantId, ghlScheduleId: opts.ghlScheduleId, ghlContactId: opts.ghlContactId,
      paymentMethodId: opts.paymentMethodId, firstInvoiceId: opts.invoiceId,
    },
  });
  await logEvent({
    type: 'invoice.link',
    message: `Recurring schedule ${opts.ghlScheduleId} linked to the saved card; its next invoices are charged automatically`,
    locationId: opts.locationId, data: opts,
  });
  return created;
}

/** Runs from the hourly cron. Never throws; returns one line per invoice it looked at. */
export async function chargeDueInvoices(): Promise<InvoiceChargeResult[]> {
  if ((process.env.INVOICE_AUTOCHARGE || '').toLowerCase() === 'off') return [];
  const links = await prisma.invoiceSchedule.findMany({ where: { stoppedAt: null, endedAt: null } });
  if (!links.length) return [];

  const results: InvoiceChargeResult[] = [];
  const merchantIds = [...new Set(links.map((l) => l.merchantId))];
  for (const merchantId of merchantIds) {
    const merchant = await prisma.merchantIntegration.findUnique({ where: { id: merchantId } });
    if (!merchant) continue;
    try {
      const { schedules, complete } = await listSchedules(merchant);
      for (const link of links.filter((l) => l.merchantId === merchantId)) {
        const sched = schedules.get(link.ghlScheduleId);
        if (!sched) {
          // Only a full listing proves it's gone (deleted in GHL); otherwise check again next run
          if (complete) await endLink(merchant, link, 'deleted in GHL');
          continue;
        }
        const ap = sched.autoPayment;
        const autoPay = ap?.enable === true && ap?.type === 'customer_card';
        if (autoPay) {
          for (const inv of Array.isArray(sched.invoices) ? sched.invoices : []) {
            if (!isCandidate(inv, link)) continue;
            results.push(await processInvoice(merchant, link, inv).catch((err) => ({
              invoiceId: String(inv._id), outcome: 'error', detail: String(err?.message || err),
            })));
          }
        }
        // GHL creates no more invoices for a cancelled or completed schedule. End the link once no
        // invoice of it is still waiting (a completed schedule's last invoice may still be unpaid,
        // or a declined charge may still be retrying).
        if (['cancelled', 'completed'].includes(String(sched.status)) && !(await stillWaiting(link, sched))) {
          await endLink(merchant, link, `${sched.status} in GHL`);
        }
      }
      // Paid but not yet recorded in GHL (e.g. GHL was down): retry the recording only
      const unrecorded = await prisma.invoiceCharge.findMany({ where: { merchantId, status: 'charged' } });
      for (const row of unrecorded) {
        if (results.some((r) => r.invoiceId === row.ghlInvoiceId)) continue;
        results.push(await recordInGhl(merchant, row));
      }
    } catch (err: any) {
      console.error('Invoice auto-charge failed for merchant', merchantId, err);
      await logEvent({ type: 'invoice.autocharge', ok: false, message: `run failed: ${err?.message || err}`, locationId: merchant.ghlLocationId });
    }
  }
  return results;
}

/** True while an invoice of the schedule may still be charged (unpaid and not finished with). */
async function stillWaiting(link: InvoiceSchedule, sched: any) {
  const unpaid = (Array.isArray(sched.invoices) ? sched.invoices : []).filter((inv: any) => isCandidate(inv, link));
  if (!unpaid.length) return false;
  const finished = await prisma.invoiceCharge.count({
    where: { ghlInvoiceId: { in: unpaid.map((inv: any) => String(inv._id)) }, status: { in: ['recorded', 'skipped', 'gave_up'] } },
  });
  return finished < unpaid.length;
}

async function endLink(merchant: MerchantIntegration, link: InvoiceSchedule, reason: string) {
  const done = await prisma.invoiceSchedule.updateMany({
    where: { id: link.id, endedAt: null },
    data: { endedAt: new Date(), endedReason: reason },
  });
  if (!done.count) return;
  await logEvent({
    type: 'invoice.link_ended',
    message: `Recurring schedule ${link.ghlScheduleId} ${reason}; no more automatic charges for it`,
    locationId: merchant.ghlLocationId,
    data: { scheduleId: link.ghlScheduleId, contactId: link.ghlContactId, reason },
  });
}

async function listSchedules(merchant: MerchantIntegration) {
  const alt = `altId=${encodeURIComponent(merchant.ghlLocationId)}&altType=location`;
  const out = new Map<string, any>();
  for (let page = 0; page < 20; page++) {
    const res = await ghlService.apiRaw(merchant.id, `/invoices/schedule?${alt}&limit=100&offset=${page * 100}`);
    if (res.status !== 200) throw new Error(`GHL schedules HTTP ${res.status}`);
    const body: any = res.body;
    const list: any[] = body?.schedules ?? [];
    for (const s of list) if (s?._id) out.set(String(s._id), s);
    if (list.length < 100 || out.size >= Number(body?.total ?? 0)) {
      return { schedules: out, complete: true };
    }
  }
  return { schedules: out, complete: false };
}

function isCandidate(inv: any, link: InvoiceSchedule) {
  if (!inv?._id || String(inv._id) === link.firstInvoiceId) return false;
  if (inv.liveMode === false) return false;
  if (!UNPAID.includes(String(inv.status))) return false;
  if (!(Number(inv.amountDue) > 0)) return false;
  // Only invoices GHL created after the card was linked (never older unpaid ones)
  const created = new Date(inv.createdAt).getTime();
  return Number.isFinite(created) && created > link.createdAt.getTime();
}

async function processInvoice(merchant: MerchantIntegration, link: InvoiceSchedule, inv: any): Promise<InvoiceChargeResult> {
  const invoiceId = String(inv._id);
  const invoiceNumber = inv.invoiceNumber ? String(inv.invoiceNumber) : undefined;

  // Claim the invoice before any money moves: a new row, or a failed one whose retry is due
  let row = await prisma.invoiceCharge.findUnique({ where: { ghlInvoiceId: invoiceId } });
  if (row?.status === 'charged') return recordInGhl(merchant, row);
  if (!row) {
    try {
      row = await prisma.invoiceCharge.create({
        data: {
          merchantId: merchant.id, ghlInvoiceId: invoiceId, ghlScheduleId: link.ghlScheduleId,
          ghlContactId: link.ghlContactId, invoiceNumber, paymentMethodId: link.paymentMethodId,
          amount: Number(inv.amountDue), currency: String(inv.currency || 'USD'), status: 'charging',
          lastTriedAt: new Date(),
        },
      });
    } catch {
      return { invoiceId, invoiceNumber, outcome: 'skipped', detail: 'claimed by another run' };
    }
  } else if (row.status === 'failed') {
    const claimed = await prisma.invoiceCharge.updateMany({
      where: { id: row.id, status: 'failed', lastTriedAt: { lt: new Date(Date.now() - RETRY_GAP_MS) } },
      data: { status: 'charging', lastTriedAt: new Date(), paymentMethodId: link.paymentMethodId },
    });
    if (!claimed.count) return { invoiceId, invoiceNumber, outcome: 'waiting', detail: 'retry not due yet' };
    row = { ...row, status: 'charging', paymentMethodId: link.paymentMethodId };
  } else {
    // charging (a run stopped mid-charge: check iPOSpays by hand), recorded, gave_up, skipped
    return { invoiceId, invoiceNumber, outcome: row.status };
  }

  const finish = async (status: string, outcome: string, detail: string, extra: Partial<InvoiceCharge> = {}, countAttempt = true) => {
    const attempts = row!.attempts + (countAttempt ? 1 : 0);
    const final = status === 'failed' && attempts >= MAX_ATTEMPTS ? 'gave_up' : status;
    // A failure that wasn't a real try (GHL unreadable) is retried next hour, not in 23 h
    const triedAt = status === 'failed' && !countAttempt ? new Date(Date.now() - RETRY_GAP_MS + 55 * 60 * 1000) : new Date();
    await prisma.invoiceCharge.update({
      where: { id: row!.id },
      data: { status: final, attempts, lastError: detail || null, lastTriedAt: triedAt, ...extra },
    });
    await logEvent({
      type: 'invoice.autocharge', ok: status === 'charged' || status === 'skipped',
      message: `Invoice ${invoiceNumber ?? invoiceId}: ${outcome}${final === 'gave_up' ? ' (gave up after 3 tries)' : ''}${detail ? ` - ${detail}` : ''}`,
      locationId: merchant.ghlLocationId, transactionId: extra.transactionId ?? row!.transactionId ?? null,
      data: { invoiceId, scheduleId: link.ghlScheduleId, contactId: link.ghlContactId, amount: row!.amount, status: final, attempts },
    });
    return { invoiceId, invoiceNumber, outcome: final, amount: row!.amount, detail };
  };

  // Re-read the invoice right before charging: it may have been paid or voided meanwhile
  const alt = `altId=${encodeURIComponent(merchant.ghlLocationId)}&altType=location`;
  const fresh = await ghlService.apiRaw(merchant.id, `/invoices/${encodeURIComponent(invoiceId)}?${alt}`);
  const cur: any = fresh.body;
  if (fresh.status !== 200 || !cur?._id) {
    // Couldn't check: release the claim without counting a try
    return finish('failed', 'not charged', `could not read the invoice from GHL (HTTP ${fresh.status})`, {}, false);
  }
  const due = Math.round(Number(cur.amountDue) * 100) / 100;
  if (!UNPAID.includes(String(cur.status)) || !(due > 0)) {
    return finish('skipped', 'not charged', `invoice is ${cur.status}, $${cur.amountDue ?? 0} due`, {}, false);
  }
  if (cur.contactDetails?.id && cur.contactDetails.id !== link.ghlContactId) {
    return finish('skipped', 'not charged', 'invoice contact differs from the card owner', {}, false);
  }
  if (String(cur.currency || 'USD').toUpperCase() !== 'USD') {
    return finish('skipped', 'not charged', `currency ${cur.currency} not supported`, {}, false);
  }

  const pm = await prisma.paymentMethod.findUnique({ where: { id: link.paymentMethodId } });
  if (!pm) return finish('failed', 'not charged', 'the saved card no longer exists');
  if (pm.disabledAt) return finish('failed', 'not charged', `the saved card ****${pm.last4 ?? '????'} was rejected by iPOSpays and must be saved again`);

  await prisma.invoiceCharge.update({ where: { id: row.id }, data: { amount: due } });
  row = { ...row, amount: due };
  const charge = await chargeSavedCard({
    merchant, paymentMethod: pm, amount: due, currency: 'USD', mode: 'invoice',
    ghlContactId: link.ghlContactId, ghlInvoiceId: invoiceId,
  });
  if (!charge.approved) {
    return finish('failed', 'declined', charge.message, { transactionId: charge.tx.id });
  }
  const rrn = (await prisma.transaction.findUnique({ where: { id: charge.tx.id } }))?.iposRrn ?? null;
  await finish('charged', `charged $${due} on ****${pm.last4 ?? '????'}`, '', { transactionId: charge.tx.id, iposRrn: rrn, lastError: null });
  const charged = await prisma.invoiceCharge.findUnique({ where: { id: row.id } });
  return recordInGhl(merchant, charged!);
}

/** Marks a charged invoice paid in GHL ("record payment", mode card). Only ever records, never charges. */
async function recordInGhl(merchant: MerchantIntegration, row: InvoiceCharge): Promise<InvoiceChargeResult> {
  const base = { invoiceId: row.ghlInvoiceId, invoiceNumber: row.invoiceNumber ?? undefined, amount: row.amount };
  const alt = `altId=${encodeURIComponent(merchant.ghlLocationId)}&altType=location`;

  // Someone may have recorded it already: don't record twice
  const fresh = await ghlService.apiRaw(merchant.id, `/invoices/${encodeURIComponent(row.ghlInvoiceId)}?${alt}`);
  const cur: any = fresh.body;
  if (fresh.status === 200 && cur?.status === 'paid') {
    await prisma.invoiceCharge.update({ where: { id: row.id }, data: { status: 'recorded', recordedAt: new Date() } });
    return { ...base, outcome: 'recorded', detail: 'already paid in GHL' };
  }

  const pm = await prisma.paymentMethod.findUnique({ where: { id: row.paymentMethodId } });
  const payload: Record<string, unknown> = {
    altId: merchant.ghlLocationId,
    altType: 'location',
    mode: 'card',
    card: { brand: pm?.cardType || 'Card', last4: pm?.last4 || '' },
    amount: row.amount,
    notes: `Charged automatically through iPOSpays with the saved card ****${pm?.last4 ?? '????'}${row.iposRrn ? ` (RRN ${row.iposRrn})` : ''}`,
    fulfilledAt: new Date().toISOString(),
  };
  const path = `/invoices/${encodeURIComponent(row.ghlInvoiceId)}/record-payment`;
  let res = await ghlService.apiPost(merchant.id, path, payload);
  // GHL's docs list "cheque" as required too; if it insists, send an empty one and try again
  if (res.status === 422 && /cheque/i.test(JSON.stringify(res.body))) {
    res = await ghlService.apiPost(merchant.id, path, { ...payload, cheque: { number: 'N/A' } });
  }
  const ok = res.status >= 200 && res.status < 300;
  await prisma.invoiceCharge.update({
    where: { id: row.id },
    data: ok
      ? { status: 'recorded', recordedAt: new Date(), lastError: null }
      : { lastError: `record in GHL: HTTP ${res.status} ${JSON.stringify(res.body).slice(0, 300)}` },
  });
  await logEvent({
    type: 'invoice.recorded', ok,
    message: ok
      ? `Invoice ${row.invoiceNumber ?? row.ghlInvoiceId}: marked paid in GHL ($${row.amount})`
      : `Invoice ${row.invoiceNumber ?? row.ghlInvoiceId}: CHARGED but not yet marked paid in GHL (HTTP ${res.status}); retrying next run`,
    locationId: merchant.ghlLocationId, transactionId: row.transactionId,
    data: { invoiceId: row.ghlInvoiceId, httpStatus: res.status, response: ok ? undefined : res.body },
  });
  return { ...base, outcome: ok ? 'recorded' : 'charged', detail: ok ? undefined : `GHL HTTP ${res.status}` };
}

/**
 * Admin "Retry now": charges a failed (or given-up) invoice straight away instead of waiting for
 * the next daily try, through the same checks as the hourly run. A charged-but-unrecorded invoice is
 * only recorded. Never charges a recorded, skipped or in-progress one.
 */
export async function retryInvoiceChargeNow(id: string): Promise<InvoiceChargeResult> {
  const row = await prisma.invoiceCharge.findUnique({ where: { id } });
  if (!row) return { invoiceId: id, outcome: 'not found' };
  const base = { invoiceId: row.ghlInvoiceId, invoiceNumber: row.invoiceNumber ?? undefined };
  const merchant = await prisma.merchantIntegration.findUnique({ where: { id: row.merchantId } });
  if (!merchant) return { ...base, outcome: 'error', detail: 'location not found' };
  if (row.status === 'charged') return recordInGhl(merchant, row);
  if (row.status !== 'failed' && row.status !== 'gave_up') return { ...base, outcome: row.status, detail: 'nothing to retry' };
  const link = await prisma.invoiceSchedule.findUnique({ where: { ghlScheduleId: row.ghlScheduleId } });
  if (!link) return { ...base, outcome: 'error', detail: 'schedule link not found' };
  if (link.stoppedAt) return { ...base, outcome: 'stopped', detail: 'auto-charge is stopped for this schedule' };
  // Make the retry due now; a given-up invoice gets one more try
  await prisma.invoiceCharge.update({
    where: { id },
    data: { status: 'failed', attempts: Math.min(row.attempts, MAX_ATTEMPTS - 1), lastTriedAt: new Date(0) },
  });
  return processInvoice(merchant, link, { _id: row.ghlInvoiceId, invoiceNumber: row.invoiceNumber, amountDue: row.amount, currency: row.currency });
}
