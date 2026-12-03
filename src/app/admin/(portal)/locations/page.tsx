import Link from 'next/link';
import prisma from '@/lib/db';
import { requireAdmin } from '@/lib/admin/auth';
import LocalTime from '../../_components/LocalTime';
import { Card, PageTitle, Table, Td } from '../../_components/ui';

export default async function Locations() {
  await requireAdmin();
  const rows = await prisma.merchantIntegration.findMany({
    orderBy: { createdAt: 'asc' },
    select: {
      id: true, ghlLocationId: true, iposTpn: true, createdAt: true, updatedAt: true,
      ghlRefreshToken: true, iposAuthToken: true,
      _count: { select: { transactions: true, subscriptions: true, paymentMethods: true } },
    },
  });
  return (
    <>
      <PageTitle title="Locations" subtitle="GHL locations with this app installed." />
      <Card>
        <Table head={['GHL location', 'Terminal (TPN)', 'GHL login', 'iPOSpays token', 'Payments', 'Subscriptions', 'Cards', 'Settings saved', '']} empty={!rows.length}>
          {rows.map((m) => (
            <tr key={m.id}>
              <Td mono>{m.ghlLocationId}</Td>
              <Td mono>{m.iposTpn ? `…${m.iposTpn.slice(-4)}` : <span className="text-red-600">missing</span>}</Td>
              <Td>{m.ghlRefreshToken ? 'connected' : <span className="text-red-600">missing</span>}</Td>
              <Td>{m.iposAuthToken ? 'set' : <span className="text-slate-400">not set</span>}</Td>
              <Td>{m._count.transactions}</Td>
              <Td>{m._count.subscriptions}</Td>
              <Td>{m._count.paymentMethods}</Td>
              <Td><LocalTime value={m.updatedAt} /></Td>
              <Td><Link className="text-indigo-600 text-xs" href={`/admin/locations/${m.id}`}>Check GHL</Link></Td>
            </tr>
          ))}
        </Table>
      </Card>
    </>
  );
}
