import Link from 'next/link';
import prisma from '@/lib/db';
import { requireAdmin } from '@/lib/admin/auth';
import LocalTime from '../../_components/LocalTime';
import { Badge, Card, PageTitle, Pager, Table, Td, money, short } from '../../_components/ui';

const PAGE = 50;

export default async function Subscriptions({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireAdmin();
  const sp = await searchParams;
  const page = Math.max(1, Number(sp.page) || 1);
  const q = (sp.q || '').trim();
  const rows = await prisma.subscription.findMany({
    where: {
      ...(sp.status ? { status: sp.status } : {}),
      ...(q ? { OR: [{ id: q }, { ghlSubscriptionId: q }, { ghlContactId: q }] } : {}),
    },
    orderBy: [{ status: 'asc' }, { nextChargeAt: 'asc' }],
    skip: (page - 1) * PAGE, take: PAGE + 1,
    include: { paymentMethod: { select: { cardType: true, last4: true } } },
  });
  const select = 'border border-slate-300 rounded-lg px-2 py-1.5 text-sm bg-white';
  return (
    <>
      <PageTitle title="Subscriptions" subtitle="Subscriptions this app bills. GHL doesn't charge them itself." />
      <form className="flex flex-wrap gap-2 mb-4">
        <input name="q" defaultValue={q} placeholder="Subscription or contact ID" className={`${select} w-72`} />
        <select name="status" defaultValue={sp.status || ''} className={select}>
          <option value="">Any status</option>
          <option>active</option><option>trialing</option><option>unpaid</option><option>canceled</option><option>expired</option>
        </select>
        <button className="bg-slate-900 text-white rounded-lg px-3 py-1.5 text-sm">Filter</button>
      </form>
      <Card>
        <Table head={['Status', 'Amount', 'Every', 'Next charge', 'Charged', 'Card', 'Contact', 'GHL subscription']} empty={!rows.length}>
          {rows.slice(0, PAGE).map((s) => (
            <tr key={s.id}>
              <Td><Badge value={s.status} />{s.failedAttempts > 0 && <span className="ml-1 text-xs text-red-600">{s.failedAttempts} failed</span>}</Td>
              <Td>{money(s.amount, s.currency)}</Td>
              <Td>{s.intervalCount} {s.interval}</Td>
              <Td>{['active', 'trialing', 'unpaid'].includes(s.status) ? <LocalTime value={s.nextChargeAt} /> : '—'}</Td>
              <Td>{s.cyclesCharged}{s.totalCycles ? ` / ${s.totalCycles}` : ''}</Td>
              <Td>{s.paymentMethod.cardType ?? 'Card'} ****{s.paymentMethod.last4 ?? '????'}</Td>
              <Td mono>{short(s.ghlContactId)}</Td>
              <Td mono><Link className="text-indigo-600" href={`/admin/subscriptions/${s.id}`}>{s.ghlSubscriptionId}</Link></Td>
            </tr>
          ))}
        </Table>
        <Pager page={page} hasMore={rows.length > PAGE} base="/admin/subscriptions" params={{ q: q || undefined, status: sp.status }} />
      </Card>
    </>
  );
}
