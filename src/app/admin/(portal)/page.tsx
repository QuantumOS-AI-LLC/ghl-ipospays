import Link from 'next/link';
import prisma from '@/lib/db';
import { requireAdmin } from '@/lib/admin/auth';
import LocalTime from '../_components/LocalTime';
import { Badge, Card, PageTitle, Table, Td, money, short } from '../_components/ui';

async function totals(since: Date) {
  const [paid, failed] = await Promise.all([
    prisma.transaction.aggregate({ where: { status: 'SUCCESS', createdAt: { gte: since } }, _count: true, _sum: { amount: true } }),
    prisma.transaction.count({ where: { status: 'FAILED', createdAt: { gte: since } } }),
  ]);
  return { count: paid._count, sum: paid._sum.amount ?? 0, failed };
}

function currentTime() {
  return Date.now();
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm">
      <p className="text-xs uppercase tracking-wide text-slate-500">{label}</p>
      <p className="text-2xl font-semibold mt-1 tabular-nums">{value}</p>
      {sub && <p className="text-xs text-slate-500 mt-1">{sub}</p>}
    </div>
  );
}

// Data loading lives outside the component, so the render itself stays pure
async function loadOverview(now: number) {
  return Promise.all([
    totals(new Date(now - 86400_000)),
    totals(new Date(now - 7 * 86400_000)),
    prisma.subscription.count({ where: { status: { in: ['active', 'trialing'] } } }),
    prisma.subscription.findMany({
      where: { status: { in: ['active', 'trialing'] }, nextChargeAt: { lte: new Date(now + 2 * 86400_000) } },
      orderBy: { nextChargeAt: 'asc' }, take: 10,
    }),
    prisma.subscription.findMany({
      where: { OR: [{ status: 'unpaid' }, { status: { in: ['active', 'trialing'] }, failedAttempts: { gt: 0 } }] },
      orderBy: { updatedAt: 'desc' }, take: 10,
    }),
    prisma.transaction.findMany({
      where: { status: 'PENDING', createdAt: { lte: new Date(now - 3600_000), gte: new Date(now - 7 * 86400_000) } },
      orderBy: { createdAt: 'desc' }, take: 10,
    }),
    prisma.paymentEvent.findMany({
      where: { ok: false, createdAt: { gte: new Date(now - 86400_000) } },
      orderBy: { createdAt: 'desc' }, take: 8,
    }),
    prisma.subscription.findMany({
      where: { status: { in: ['active', 'trialing', 'unpaid'] }, paymentMethod: { disabledAt: { not: null } } },
      include: { paymentMethod: { select: { cardType: true, last4: true, disabledAt: true } } },
      orderBy: { nextChargeAt: 'asc' }, take: 20,
    }),
    // Recurring-invoice charges that need a look: declined, given up, charged but not marked
    // paid in GHL, or stuck mid-charge for over 15 minutes
    prisma.invoiceCharge.findMany({
      where: {
        OR: [
          { status: { in: ['failed', 'gave_up', 'charged'] } },
          { status: 'charging', updatedAt: { lte: new Date(now - 15 * 60_000) } },
        ],
      },
      orderBy: { updatedAt: 'desc' }, take: 10,
    }),
  ]);
}

export default async function Overview() {
  await requireAdmin();
  const [day, week, activeSubs, dueSoon, troubled, stuck, recentFailures, deadCards, invoiceTrouble] = await loadOverview(currentTime());

  return (
    <>
      <PageTitle title="Overview" subtitle="All locations. Amounts are what was charged." />

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-8">
        <Stat label="Paid, last 24 h" value={money(day.sum)} sub={`${day.count} payments · ${day.failed} failed`} />
        <Stat label="Paid, last 7 days" value={money(week.sum)} sub={`${week.count} payments · ${week.failed} failed`} />
        <Stat label="Active subscriptions" value={String(activeSubs)} />
        <Stat label="Needs attention" value={String(troubled.length + stuck.length + deadCards.length + invoiceTrouble.length)} sub="failed renewals or invoice charges, stuck payments, dead cards" />
      </div>

      {deadCards.length > 0 && (
        <div className="mb-6">
          <Card title="Subscriptions paused: saved card must be saved again">
            <Table head={['Card', 'Stopped working', 'Contact', 'Amount', 'Subscription']}>
              {deadCards.map((s) => (
                <tr key={s.id}>
                  <Td>{s.paymentMethod.cardType ?? 'Card'} ****{s.paymentMethod.last4 ?? '????'}</Td>
                  <Td><LocalTime value={s.paymentMethod.disabledAt} /></Td>
                  <Td mono>{s.ghlContactId || '—'}</Td>
                  <Td>{money(s.amount, s.currency)}</Td>
                  <Td mono><Link className="text-indigo-600" href={`/admin/subscriptions/${s.id}`}>{s.ghlSubscriptionId}</Link></Td>
                </tr>
              ))}
            </Table>
          </Card>
        </div>
      )}

      {invoiceTrouble.length > 0 && (
        <div className="mb-6">
          <Card title="Recurring invoice charges needing attention" right={<Link className="text-xs text-indigo-600" href="/admin/invoices">Recurring invoices</Link>}>
            <Table head={['When', 'Invoice', 'Amount', 'Status', 'Last error']}>
              {invoiceTrouble.map((c) => (
                <tr key={c.id}>
                  <Td><LocalTime value={c.lastTriedAt ?? c.createdAt} /></Td>
                  <Td>{c.invoiceNumber ? `#${c.invoiceNumber}` : short(c.ghlInvoiceId)}</Td>
                  <Td>{money(c.amount, c.currency)}</Td>
                  <Td><Badge value={c.status} /></Td>
                  <td className="py-2 pr-4 text-xs text-slate-600">{c.status === 'charging' ? 'Stopped mid-charge: check iPOSpays' : c.lastError?.slice(0, 90) || '—'}</td>
                </tr>
              ))}
            </Table>
          </Card>
        </div>
      )}

      <div className="grid lg:grid-cols-2 gap-6">
        <Card title="Renewals due in the next 48 h" right={<Link className="text-xs text-indigo-600" href="/admin/subscriptions">All subscriptions</Link>}>
          <Table head={['Due', 'Amount', 'Every', 'Subscription']} empty={!dueSoon.length}>
            {dueSoon.map((s) => (
              <tr key={s.id}>
                <Td><LocalTime value={s.nextChargeAt} /></Td>
                <Td>{money(s.amount, s.currency)}</Td>
                <Td>{s.intervalCount} {s.interval}</Td>
                <Td mono><Link className="text-indigo-600" href={`/admin/subscriptions/${s.id}`}>{short(s.ghlSubscriptionId)}</Link></Td>
              </tr>
            ))}
          </Table>
        </Card>

        <Card title="Failed renewals">
          <Table head={['Status', 'Tries', 'Last error', 'Subscription']} empty={!troubled.length}>
            {troubled.map((s) => (
              <tr key={s.id}>
                <Td><Badge value={s.status} /></Td>
                <Td>{s.failedAttempts}</Td>
                <Td>{s.lastError?.slice(0, 40) || '—'}</Td>
                <Td mono><Link className="text-indigo-600" href={`/admin/subscriptions/${s.id}`}>{short(s.ghlSubscriptionId)}</Link></Td>
              </tr>
            ))}
          </Table>
        </Card>

        <Card title="Payments stuck pending (over 1 h)">
          <Table head={['Started', 'Amount', 'Type', 'Payment']} empty={!stuck.length}>
            {stuck.map((t) => (
              <tr key={t.id}>
                <Td><LocalTime value={t.createdAt} /></Td>
                <Td>{money(t.amount, t.currency)}</Td>
                <Td>{t.mode || 'payment'}</Td>
                <Td mono><Link className="text-indigo-600" href={`/admin/transactions/${t.id}`}>{short(t.id)}</Link></Td>
              </tr>
            ))}
          </Table>
        </Card>

        <Card title="Problems in the last 24 h" right={<Link className="text-xs text-indigo-600" href="/admin/events?ok=0">All problems</Link>}>
          <Table head={['When', 'Type', 'Message']} empty={!recentFailures.length}>
            {recentFailures.map((e) => (
              <tr key={e.id}>
                <Td><LocalTime value={e.createdAt} /></Td>
                <Td mono>{e.type}</Td>
                <td className="py-2 pr-4 text-slate-700">{e.message?.slice(0, 90)}</td>
              </tr>
            ))}
          </Table>
        </Card>
      </div>
    </>
  );
}
