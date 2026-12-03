import type { Prisma } from '@prisma/client';
import prisma from '@/lib/db';
import { requireAdmin } from '@/lib/admin/auth';
import EventList from '../../_components/EventList';
import { Card, PageTitle, Pager } from '../../_components/ui';

const PAGE = 50;

export default async function Events({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireAdmin();
  const sp = await searchParams;
  const page = Math.max(1, Number(sp.page) || 1);
  const q = (sp.q || '').trim();
  const where: Prisma.PaymentEventWhereInput = {};
  if (sp.type) where.type = { startsWith: sp.type };
  if (sp.ok === '0') where.ok = false;
  if (q) {
    where.OR = [
      { transactionId: q }, { subscriptionId: q }, { ghlTransactionId: q }, { ghlSubscriptionId: q }, { locationId: q },
    ];
  }
  const [rows, types] = await Promise.all([
    prisma.paymentEvent.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (page - 1) * PAGE, take: PAGE + 1 }),
    prisma.paymentEvent.findMany({ distinct: ['type'], select: { type: true }, orderBy: { type: 'asc' } }),
  ]);
  const select = 'border border-slate-300 rounded-lg px-2 py-1.5 text-sm bg-white';
  return (
    <>
      <PageTitle title="Event log" subtitle="Everything the app did with payments, newest first. Never holds card numbers or tokens." />
      <form className="flex flex-wrap gap-2 mb-4">
        <input name="q" defaultValue={q} placeholder="Transaction, subscription or location ID" className={`${select} w-80`} />
        <select name="type" defaultValue={sp.type || ''} className={select}>
          <option value="">Any type</option>
          {types.map((t) => <option key={t.type}>{t.type}</option>)}
        </select>
        <select name="ok" defaultValue={sp.ok || ''} className={select}>
          <option value="">All</option>
          <option value="0">Problems only</option>
        </select>
        <button className="bg-slate-900 text-white rounded-lg px-3 py-1.5 text-sm">Filter</button>
      </form>
      <Card>
        <EventList events={rows.slice(0, PAGE)} />
        <Pager page={page} hasMore={rows.length > PAGE} base="/admin/events" params={{ q: q || undefined, type: sp.type, ok: sp.ok }} />
      </Card>
    </>
  );
}
