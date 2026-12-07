import Link from 'next/link';
import prisma from '@/lib/db';
import { requireAdmin } from '@/lib/admin/auth';
import LocalTime from '../../_components/LocalTime';
import ConfirmButton from '../../_components/ConfirmButton';
import { Badge, Card, PageTitle, Pager, Table, Td, money, short } from '../../_components/ui';
import { retryInvoiceAction, toggleInvoiceScheduleAction } from '../actions';

const PAGE = 50;

export default async function RecurringInvoices({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireAdmin();
  const sp = await searchParams;
  const page = Math.max(1, Number(sp.page) || 1);
  const q = (sp.q || '').trim();

  const [charges, links] = await Promise.all([
    prisma.invoiceCharge.findMany({
      where: {
        ...(sp.status ? { status: sp.status } : {}),
        ...(q ? { OR: [{ ghlInvoiceId: q }, { invoiceNumber: q }, { ghlContactId: q }, { ghlScheduleId: q }, { iposRrn: q }] } : {}),
      },
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * PAGE, take: PAGE + 1,
    }),
    prisma.invoiceSchedule.findMany({ orderBy: { createdAt: 'desc' }, take: 200 }),
  ]);

  const cardIds = [...new Set([...charges.map((c) => c.paymentMethodId), ...links.map((l) => l.paymentMethodId)])];
  const cards = new Map(
    (await prisma.paymentMethod.findMany({ where: { id: { in: cardIds } }, select: { id: true, cardType: true, last4: true, disabledAt: true } }))
      .map((c) => [c.id, c]),
  );
  const cardLabel = (id: string) => {
    const c = cards.get(id);
    return c ? `${c.cardType ?? 'Card'} ****${c.last4 ?? '????'}${c.disabledAt ? ' (rejected)' : ''}` : '—';
  };
  // The first invoice of each schedule, paid by hand on the checkout (its payment linked the card)
  const firstPayments = new Map(
    (await prisma.transaction.findMany({
      where: { ghlInvoiceId: { in: links.map((l) => l.firstInvoiceId) }, status: 'SUCCESS' },
      select: { id: true, ghlInvoiceId: true, amount: true, currency: true, createdAt: true, iposRrn: true },
      orderBy: { createdAt: 'asc' },
    })).map((t) => [t.ghlInvoiceId, t]),
  );
  const chargedCounts = new Map(
    (await prisma.invoiceCharge.groupBy({ by: ['ghlScheduleId'], where: { status: { in: ['recorded', 'charged'] } }, _count: true }))
      .map((g) => [g.ghlScheduleId, g._count]),
  );

  const select = 'border border-slate-300 rounded-lg px-2 py-1.5 text-sm bg-white';
  return (
    <>
      <PageTitle
        title="Recurring invoices"
        subtitle="GHL doesn't charge custom providers for recurring invoices, so this app charges each new invoice of a Customer Card auto-pay schedule with the card saved on its first payment, then marks it paid in GHL."
      />

      <div className="mb-6">
        <Card title="Automatic charges">
          <form className="flex flex-wrap gap-2 mb-4">
            <input name="q" defaultValue={q} placeholder="Invoice #, invoice / contact / schedule ID or RRN" className={`${select} w-80`} />
            <select name="status" defaultValue={sp.status || ''} className={select}>
              <option value="">Any status</option>
              <option>recorded</option><option>charged</option><option>charging</option>
              <option>failed</option><option>gave_up</option><option>skipped</option>
            </select>
            <button className="bg-slate-900 text-white rounded-lg px-3 py-1.5 text-sm">Filter</button>
          </form>
          <Table head={['When', 'Invoice', 'Amount', 'Status', 'Card', 'RRN', 'Last error', 'Contact', '']} empty={!charges.length}>
            {charges.slice(0, PAGE).map((c) => (
              <tr key={c.id}>
                <Td><LocalTime value={c.lastTriedAt ?? c.createdAt} /></Td>
                <Td>{c.invoiceNumber ? `#${c.invoiceNumber}` : <span className="font-mono text-xs">{short(c.ghlInvoiceId)}</span>}</Td>
                <Td>{money(c.amount, c.currency)}</Td>
                <Td>
                  <Badge value={c.status} />
                  {c.attempts > 1 && <span className="ml-1 text-xs text-slate-500">{c.attempts} tries</span>}
                </Td>
                <Td>{cardLabel(c.paymentMethodId)}</Td>
                <Td mono>
                  {c.transactionId
                    ? <Link className="text-indigo-600" href={`/admin/transactions/${c.transactionId}`}>{c.iposRrn || short(c.transactionId)}</Link>
                    : '—'}
                </Td>
                <td className="py-2 pr-4 text-xs text-slate-600 max-w-xs">
                  {c.status === 'charging'
                    ? 'A run stopped mid-charge: check iPOSpays before doing anything'
                    : c.lastError?.slice(0, 120) || '—'}
                </td>
                <Td mono>{short(c.ghlContactId)}</Td>
                <Td>
                  {(c.status === 'failed' || c.status === 'gave_up') && (
                    <form action={retryInvoiceAction}>
                      <input type="hidden" name="invoiceChargeId" value={c.id} />
                      <ConfirmButton message={`Charge ${money(c.amount, c.currency)} for invoice ${c.invoiceNumber ? `#${c.invoiceNumber}` : c.ghlInvoiceId} on ${cardLabel(c.paymentMethodId)} now?`}>
                        Retry now
                      </ConfirmButton>
                    </form>
                  )}
                  {c.status === 'charged' && (
                    <form action={retryInvoiceAction}>
                      <input type="hidden" name="invoiceChargeId" value={c.id} />
                      <ConfirmButton message="The card was already charged. Mark this invoice paid in GHL now? (No new charge.)">
                        Mark paid in GHL now
                      </ConfirmButton>
                    </form>
                  )}
                </Td>
              </tr>
            ))}
          </Table>
          <Pager page={page} hasMore={charges.length > PAGE} base="/admin/invoices" params={{ q: q || undefined, status: sp.status }} />
        </Card>
      </div>

      <Card title="Linked recurring invoices">
        <p className="text-xs text-slate-500 mb-3">
          Schedules whose first invoice was paid here with Customer Card auto-pay. Only invoices GHL creates after the link are charged.
        </p>
        <Table head={['Linked', 'Status', 'First invoice (paid by hand)', 'Card', 'Auto-charged', 'Contact', 'GHL schedule', '']} empty={!links.length}>
          {links.map((l) => (
            <tr key={l.id}>
              <Td><LocalTime value={l.createdAt} /></Td>
              <Td>
                <Badge value={l.endedAt ? 'ended' : l.stoppedAt ? 'stopped' : 'active'} />
                {l.endedAt && <div className="text-xs text-slate-500 mt-1">{l.endedReason}, <LocalTime value={l.endedAt} /></div>}
              </Td>
              <Td>
                {(() => {
                  const first = firstPayments.get(l.firstInvoiceId);
                  return first ? (
                    <Link className="text-indigo-600" href={`/admin/transactions/${first.id}`}>
                      {money(first.amount, first.currency)} · <LocalTime value={first.createdAt} />{first.iposRrn ? ` · RRN ${first.iposRrn}` : ''}
                    </Link>
                  ) : <span className="font-mono text-xs">{short(l.firstInvoiceId)}</span>;
                })()}
              </Td>
              <Td>{cardLabel(l.paymentMethodId)}</Td>
              <Td>{chargedCounts.get(l.ghlScheduleId) ?? 0}</Td>
              <Td mono>{l.ghlContactId}</Td>
              <Td mono><Link className="text-indigo-600" href={`/admin/invoices?q=${encodeURIComponent(l.ghlScheduleId)}`}>{l.ghlScheduleId}</Link></Td>
              <Td>
                {!l.endedAt && <form action={toggleInvoiceScheduleAction}>
                  <input type="hidden" name="invoiceScheduleId" value={l.id} />
                  {l.stoppedAt ? (
                    <ConfirmButton message="Resume automatic charging for this recurring invoice? Unpaid invoices created after the link will be charged on the next run.">
                      Resume
                    </ConfirmButton>
                  ) : (
                    <ConfirmButton tone="danger" message="Stop automatic charging for this recurring invoice? GHL keeps sending the invoices; the customer would have to pay them by hand.">
                      Stop auto-charge
                    </ConfirmButton>
                  )}
                </form>}
              </Td>
            </tr>
          ))}
        </Table>
      </Card>
    </>
  );
}
