import Link from 'next/link';
import { notFound } from 'next/navigation';
import prisma from '@/lib/db';
import { requireAdmin } from '@/lib/admin/auth';
import LocalTime from '../../../_components/LocalTime';
import EventList from '../../../_components/EventList';
import ConfirmButton from '../../../_components/ConfirmButton';
import { Badge, Card, PageTitle, Table, Td, money } from '../../../_components/ui';
import { cancelSubscriptionAction, renewNowAction, switchCardAction } from '../../actions';

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-4 py-1.5 text-sm border-b border-slate-50 last:border-0">
      <span className="text-slate-500">{label}</span>
      <span className="text-right">{children}</span>
    </div>
  );
}

export default async function SubscriptionPage({ params }: { params: Promise<{ id: string }> }) {
  await requireAdmin();
  const { id } = await params;
  const sub = await prisma.subscription.findUnique({
    where: { id },
    include: {
      merchant: { select: { ghlLocationId: true } },
      paymentMethod: { select: { cardType: true, last4: true, expiry: true, ghlContactId: true, disabledAt: true, disabledReason: true } },
      transactions: { orderBy: { createdAt: 'desc' }, take: 50 },
    },
  });
  if (!sub) notFound();
  const events = await prisma.paymentEvent.findMany({
    where: { OR: [{ subscriptionId: sub.id }, { ghlSubscriptionId: sub.ghlSubscriptionId }] },
    orderBy: { createdAt: 'desc' }, take: 100,
  });
  const live = sub.status === 'active' || sub.status === 'trialing';
  const switchable = live || sub.status === 'unpaid';
  // Other working cards saved for the same contact
  const otherCards = switchable
    ? await prisma.paymentMethod.findMany({
        where: {
          merchantId: sub.merchantId, ghlContactId: sub.ghlContactId ?? sub.paymentMethod.ghlContactId,
          disabledAt: null, id: { not: sub.paymentMethodId },
        },
        orderBy: { createdAt: 'desc' },
        select: { id: true, cardType: true, last4: true, expiry: true, createdAt: true },
      })
    : [];

  return (
    <>
      <PageTitle title={`${money(sub.amount, sub.currency)} every ${sub.intervalCount} ${sub.interval}`} subtitle={`GHL subscription ${sub.ghlSubscriptionId}`} />
      <div className="grid lg:grid-cols-3 gap-6">
        <div className="space-y-6">
          <Card title="Details">
            <Row label="Status"><Badge value={sub.status} /></Row>
            <Row label="Next charge">{live ? <LocalTime value={sub.nextChargeAt} /> : '—'}</Row>
            <Row label="Charged">{sub.cyclesCharged}{sub.totalCycles ? ` of ${sub.totalCycles}` : ' (until canceled)'}</Row>
            <Row label="Failed tries">{sub.failedAttempts}</Row>
            {sub.lastError && <Row label="Last error">{sub.lastError}</Row>}
            <Row label="Card">
              {sub.paymentMethod.cardType ?? 'Card'} ****{sub.paymentMethod.last4 ?? '????'}{sub.paymentMethod.expiry ? ` · ${sub.paymentMethod.expiry}` : ''}
              {sub.paymentMethod.disabledAt && <span className="block text-xs text-red-600">No longer works — save the card again, then switch</span>}
            </Row>
            <Row label="Contact"><span className="font-mono text-xs">{sub.ghlContactId || '—'}</span></Row>
            <Row label="Location"><span className="font-mono text-xs">{sub.merchant.ghlLocationId}</span></Row>
            <Row label="Started"><LocalTime value={sub.createdAt} /></Row>
          </Card>
          {sub.paymentMethod.disabledAt && switchable && (
            <Card title="Card needs to be saved again">
              <p className="text-sm text-slate-700">
                iPOSpays stopped accepting this saved card ({sub.paymentMethod.disabledReason || 'invalid token'}), so renewals are paused.
                Ask the customer to save the card again (GHL contact → Add New card, or pay with “Save this card” ticked), then switch below.
                Anything already due is charged on the next hourly run.
              </p>
            </Card>
          )}
          {switchable && (
            <Card title="Switch card">
              {otherCards.length ? (
                <form action={switchCardAction} className="space-y-2">
                  <input type="hidden" name="subscriptionId" value={sub.id} />
                  <select name="paymentMethodId" required className="w-full border border-slate-300 rounded-lg px-2 py-1.5 text-sm bg-white">
                    {otherCards.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.cardType ?? 'Card'} ****{c.last4 ?? '????'}{c.expiry ? ` · ${c.expiry}` : ''} · saved {c.createdAt.toISOString().slice(0, 10)}
                      </option>
                    ))}
                  </select>
                  <ConfirmButton message="Charge this subscription to the selected card from now on? Failed tries are reset; anything already due is charged on the next run.">
                    Use this card
                  </ConfirmButton>
                </form>
              ) : (
                <p className="text-sm text-slate-500">No other working card is saved for this contact yet.</p>
              )}
            </Card>
          )}
          {live && (
            <Card title="Actions">
              <div className="flex flex-wrap gap-2">
                <form action={renewNowAction}>
                  <input type="hidden" name="subscriptionId" value={sub.id} />
                  <ConfirmButton message={`Charge the next renewal now? ${money(sub.amount, sub.currency)} will be charged to the saved card, and the following charge moves one period later.`}>
                    Charge renewal now
                  </ConfirmButton>
                </form>
                <form action={cancelSubscriptionAction}>
                  <input type="hidden" name="subscriptionId" value={sub.id} />
                  <ConfirmButton tone="danger" message="Stop this subscription? No more renewals will be charged, and GHL is told it's canceled. Prefer canceling in GHL when it allows it.">
                    Stop renewals
                  </ConfirmButton>
                </form>
              </div>
              <p className="text-xs text-slate-500 mt-3">Cancel in GHL when possible. Use “Stop renewals” for subscriptions GHL can&apos;t cancel.</p>
            </Card>
          )}
        </div>
        <div className="lg:col-span-2 space-y-6">
          <Card title="Charges">
            <Table head={['When', 'Status', 'Amount', 'Type', 'RRN', '']} empty={!sub.transactions.length}>
              {sub.transactions.map((t) => (
                <tr key={t.id}>
                  <Td><LocalTime value={t.createdAt} /></Td>
                  <Td><Badge value={t.status} /></Td>
                  <Td>{money(t.amount, t.currency)}</Td>
                  <Td>{t.mode}</Td>
                  <Td mono>{t.iposRrn || '—'}</Td>
                  <Td><Link className="text-indigo-600 text-xs" href={`/admin/transactions/${t.id}`}>Open</Link></Td>
                </tr>
              ))}
            </Table>
          </Card>
          <Card title="Timeline"><EventList events={events} /></Card>
        </div>
      </div>
    </>
  );
}
