import prisma from '@/lib/db';
import { requireAdmin } from '@/lib/admin/auth';
import LocalTime from '../../_components/LocalTime';
import { Card, PageTitle, Pager, Table, Td } from '../../_components/ui';

const PAGE = 50;

// Only brand, last 4 and expiry are shown. Card tokens are never read into this page.
export default async function Cards({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireAdmin();
  const sp = await searchParams;
  const page = Math.max(1, Number(sp.page) || 1);
  const q = (sp.q || '').trim();
  const rows = await prisma.paymentMethod.findMany({
    where: q ? { OR: [{ ghlContactId: q }, { last4: q }] } : {},
    orderBy: { createdAt: 'desc' }, skip: (page - 1) * PAGE, take: PAGE + 1,
    select: {
      id: true, ghlContactId: true, cardType: true, last4: true, expiry: true, createdAt: true, disabledAt: true,
      merchant: { select: { ghlLocationId: true } },
      _count: { select: { subscriptions: true } },
    },
  });
  return (
    <>
      <PageTitle title="Saved cards" subtitle="Cards saved at iPOSpays for GHL contacts. Card numbers are never stored by this app." />
      <form className="flex gap-2 mb-4">
        <input name="q" defaultValue={q} placeholder="Contact ID or last 4" className="border border-slate-300 rounded-lg px-2 py-1.5 text-sm bg-white w-72" />
        <button className="bg-slate-900 text-white rounded-lg px-3 py-1.5 text-sm">Search</button>
      </form>
      <Card>
        <Table head={['Card', 'Status', 'Expires', 'Contact', 'Location', 'Subscriptions', 'Saved']} empty={!rows.length}>
          {rows.slice(0, PAGE).map((c) => (
            <tr key={c.id}>
              <Td>{c.cardType ?? 'Card'} ****{c.last4 ?? '????'}</Td>
              <Td>{c.disabledAt ? <span className="text-red-600 text-xs">no longer works</span> : <span className="text-emerald-700 text-xs">ok</span>}</Td>
              <Td>{c.expiry || '—'}</Td>
              <Td mono>{c.ghlContactId}</Td>
              <Td mono>{c.merchant.ghlLocationId}</Td>
              <Td>{c._count.subscriptions}</Td>
              <Td><LocalTime value={c.createdAt} /></Td>
            </tr>
          ))}
        </Table>
        <Pager page={page} hasMore={rows.length > PAGE} base="/admin/cards" params={{ q: q || undefined }} />
      </Card>
    </>
  );
}
