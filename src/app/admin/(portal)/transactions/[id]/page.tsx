import Link from 'next/link';
import { notFound } from 'next/navigation';
import prisma from '@/lib/db';
import { requireAdmin } from '@/lib/admin/auth';
import LocalTime from '../../../_components/LocalTime';
import EventList from '../../../_components/EventList';
import ConfirmButton from '../../../_components/ConfirmButton';
import { Badge, Card, PageTitle, money } from '../../../_components/ui';
import { closePendingAction } from '../../actions';

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-4 py-1.5 text-sm border-b border-slate-50 last:border-0">
      <span className="text-slate-500">{label}</span>
      <span className="text-right font-mono text-xs break-all">{children}</span>
    </div>
  );
}

export default async function TransactionPage({ params }: { params: Promise<{ id: string }> }) {
  await requireAdmin();
  const { id } = await params;
  const tx = await prisma.transaction.findUnique({ where: { id }, include: { merchant: { select: { ghlLocationId: true } } } });
  if (!tx) notFound();

  const or: { transactionId?: string; ghlTransactionId?: string }[] = [{ transactionId: tx.id }];
  if (tx.ghlTransactionId) or.push({ ghlTransactionId: tx.ghlTransactionId });
  const events = await prisma.paymentEvent.findMany({ where: { OR: or }, orderBy: { createdAt: 'desc' }, take: 100 });

  return (
    <>
      <PageTitle title={`${money(tx.amount, tx.currency)} · ${tx.mode || 'payment'}`} subtitle={`Transaction ${tx.id}`} />
      <div className="grid lg:grid-cols-3 gap-6">
        <Card title="Details">
          <Row label="Status"><Badge value={tx.status} /></Row>
          <Row label="Created"><LocalTime value={tx.createdAt} /></Row>
          <Row label="Updated"><LocalTime value={tx.updatedAt} /></Row>
          <Row label="Location">{tx.merchant.ghlLocationId}</Row>
          <Row label="GHL contact">{tx.ghlContactId || '—'}</Row>
          <Row label="GHL transaction">{tx.ghlTransactionId || '—'}</Row>
          <Row label="GHL invoice">{tx.ghlInvoiceId || '—'}</Row>
          <Row label="iPOSpays RRN">{tx.iposRrn || '—'}</Row>
          <Row label="Subscription">
            {tx.subscriptionId ? <Link className="text-indigo-600" href={`/admin/subscriptions/${tx.subscriptionId}`}>{tx.ghlSubscriptionId}</Link> : (tx.ghlSubscriptionId || '—')}
          </Row>
          {tx.status === 'PENDING' && (
            <form action={closePendingAction} className="mt-4">
              <input type="hidden" name="transactionId" value={tx.id} />
              <ConfirmButton tone="danger" message="Close this pending payment as FAILED? Only do this if the customer did not pay (check iPOSpays). Nothing is deleted.">
                Close as failed
              </ConfirmButton>
            </form>
          )}
        </Card>
        <div className="lg:col-span-2">
          <Card title="Timeline"><EventList events={events} /></Card>
        </div>
      </div>
    </>
  );
}
