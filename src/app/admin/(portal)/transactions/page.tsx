import Link from 'next/link';
import type { Prisma } from '@prisma/client';
import prisma from '@/lib/db';
import { requireAdmin } from '@/lib/admin/auth';
import LocalTime from '../../_components/LocalTime';
import { Badge, Card, PageTitle, Pager, Table, Td, money, short } from '../../_components/ui';

const PAGE = 50;

export default async function Transactions({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireAdmin();
  const sp = await searchParams;
  const page = Math.max(1, Number(sp.page) || 1);
  const q = (sp.q || '').trim();

  const where: Prisma.TransactionWhereInput = {};
  if (sp.status) where.status = sp.status;
  // Older one-time payments were recorded without a type
  if (sp.mode) where.AND = sp.mode === 'payment' ? [{ OR: [{ mode: 'payment' }, { mode: null }] }] : [{ mode: sp.mode }];
  if (q) {
    where.OR = [
      { id: q }, { ghlTransactionId: q }, { ghlInvoiceId: q }, { ghlContactId: q },
      { ghlSubscriptionId: q }, { iposRrn: q },
    ];
  }
  const rows = await prisma.transaction.findMany({
    where, orderBy: { createdAt: 'desc' }, skip: (page - 1) * PAGE, take: PAGE + 1,
    include: { merchant: { select: { ghlLocationId: true } } },
  });
  const hasMore = rows.length > PAGE;

  const select = 'border border-slate-300 rounded-lg px-2 py-1.5 text-sm bg-white';
  return (
    <>
      <PageTitle title="Transactions" subtitle="Every payment attempt: checkouts, saved-card charges and renewals." />
      <form className="flex flex-wrap gap-2 mb-4">
        <input name="q" defaultValue={q} placeholder="Search an ID, contact ID or RRN" className={`${select} w-72`} />
        <select name="status" defaultValue={sp.status || ''} className={select}>
          <option value="">Any status</option>
          <option>SUCCESS</option><option>PENDING</option><option>FAILED</option>
        </select>
        <select name="mode" defaultValue={sp.mode || ''} className={select}>
          <option value="">Any type</option>
          <option value="payment">One-time payment</option>
          <option value="subscription">Subscription start</option>
          <option value="renewal">Renewal</option>
          <option value="setup">Card save</option>
        </select>
        <button className="bg-slate-900 text-white rounded-lg px-3 py-1.5 text-sm">Filter</button>
      </form>
      <Card>
        <Table head={['When', 'Status', 'Amount', 'Type', 'Contact', 'Location', 'RRN', '']} empty={!rows.length}>
          {rows.slice(0, PAGE).map((t) => (
            <tr key={t.id}>
              <Td><LocalTime value={t.createdAt} /></Td>
              <Td><Badge value={t.status} /></Td>
              <Td>{money(t.amount, t.currency)}</Td>
              <Td>{t.mode || 'payment'}</Td>
              <Td mono>{short(t.ghlContactId)}</Td>
              <Td mono>{short(t.merchant.ghlLocationId)}</Td>
              <Td mono>{t.iposRrn || '—'}</Td>
              <Td><Link className="text-indigo-600 text-xs" href={`/admin/transactions/${t.id}`}>Open</Link></Td>
            </tr>
          ))}
        </Table>
        <Pager page={page} hasMore={hasMore} base="/admin/transactions" params={{ q: q || undefined, status: sp.status, mode: sp.mode }} />
      </Card>
    </>
  );
}
