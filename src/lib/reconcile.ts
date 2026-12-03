import prisma from '@/lib/db';
import ipospays, { unwrapHp, safeShape } from '@/lib/ipospays';
import ghlService from '@/lib/ghl';
import { logEvent } from '@/lib/events';
import { activateSubscriptionFromPayment, saveCardFromSetup } from '@/lib/subscriptions';

/**
 * Re-checks recent PENDING hosted-page payments with iPOSpays and finishes the ones that were
 * actually paid: marks them SUCCESS, tells GHL (payment.captured), and starts subscriptions or
 * saves cards. Catches payments whose webhook or status check was missed.
 */
export async function reconcilePending(hours = 72, limit = 100) {
  const since = new Date(Date.now() - hours * 3600_000);
  const before = new Date(Date.now() - 2 * 60_000); // leave checkouts still in progress alone
  const pending = await prisma.transaction.findMany({
    where: {
      status: 'PENDING',
      createdAt: { gte: since, lte: before },
      OR: [{ mode: null }, { mode: { in: ['payment', 'subscription', 'setup'] } }],
    },
    include: { merchant: true },
    orderBy: { createdAt: 'desc' },
    take: limit,
  });

  const results: { id: string; outcome: string; reply?: unknown }[] = [];
  for (const tx of pending) {
    try {
      const status = await ipospays.queryPaymentStatus(tx.merchant.iposTpn || '', tx.id, tx.merchant.iposAuthToken);
      const hp = unwrapHp(status);
      const code = Number(hp?.responseCode);
      if (code === 200) {
        await prisma.transaction.update({ where: { id: tx.id }, data: { status: 'SUCCESS', iposRrn: hp?.rrn || null } });
        if (tx.mode === 'subscription') await activateSubscriptionFromPayment(tx.id);
        else if (tx.mode === 'setup') await saveCardFromSetup(tx.id);
        else {
          await saveCardFromSetup(tx.id).catch(() => null);
        }
        if (tx.mode !== 'subscription' && tx.mode !== 'setup' && tx.ghlTransactionId) {
          await ghlService.sendWebhook({
            event: 'payment.captured',
            locationId: tx.merchant.ghlLocationId,
            chargeId: hp?.transactionId || hp?.rrn || tx.id,
            ghlTransactionId: tx.ghlTransactionId,
            chargeSnapshot: {
              status: 'succeeded',
              amount: tx.amount, // dollars, as in GHL's examples
              chargeId: hp?.transactionId || hp?.rrn || tx.id,
              chargedAt: Math.floor(Date.now() / 1000),
            },
          });
        }
        await logEvent({
          type: 'reconcile', message: `Found paid in iPOSpays; marked SUCCESS${tx.ghlTransactionId ? ' and told GHL' : ''}`,
          locationId: tx.merchant.ghlLocationId, transactionId: tx.id, ghlTransactionId: tx.ghlTransactionId,
          ghlSubscriptionId: tx.ghlSubscriptionId, data: { rrn: hp?.rrn, amount: tx.amount, mode: tx.mode },
        });
        results.push({ id: tx.id, outcome: 'paid' });
      } else if ([400, 401, 402].includes(code)) {
        await prisma.transaction.update({ where: { id: tx.id }, data: { status: 'FAILED' } });
        results.push({ id: tx.id, outcome: `failed (${code})` });
      } else if (String((status as any)?.status || '').toLowerCase() === 'expired') {
        // iPOSpays' payment link expired unpaid: it can never be paid, so stop checking it
        await prisma.transaction.update({ where: { id: tx.id }, data: { status: 'FAILED' } });
        await logEvent({
          type: 'reconcile', ok: false, message: 'iPOSpays link expired unpaid; marked FAILED',
          locationId: tx.merchant.ghlLocationId, transactionId: tx.id, ghlTransactionId: tx.ghlTransactionId,
          ghlSubscriptionId: tx.ghlSubscriptionId, data: { amount: tx.amount, mode: tx.mode },
        });
        results.push({ id: tx.id, outcome: 'expired (marked FAILED)' });
      } else {
        const { iposHPResponse: _hp, httpStatus: _s, ...rest } = status || ({} as any);
        results.push({
          id: tx.id,
          outcome: `not paid yet (HTTP ${status?.httpStatus}${hp?.responseCode ? `, code ${hp.responseCode}` : ', no responseCode in reply'})`,
          // iPOSpays' reply without secrets, so the format can be checked
          reply: status?.httpStatus === 200 ? safeShape(rest) : undefined,
        });
      }
    } catch (err: any) {
      results.push({ id: tx.id, outcome: `error: ${err?.message}` });
    }
  }
  return results;
}
