import { notFound } from 'next/navigation';
import prisma from '@/lib/db';
import ghlService from '@/lib/ghl';
import { requireAdmin } from '@/lib/admin/auth';
import LocalTime from '../../../_components/LocalTime';
import { Card, PageTitle } from '../../../_components/ui';

// Masks anything that looks like a key or token in GHL's reply.
function mask(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(mask);
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, val]) =>
      /key|secret|token/i.test(k) && typeof val === 'string' ? [k, `${val.slice(0, 3)}…(${val.length})`] : [k, mask(val)]));
  }
  return v;
}

export default async function LocationPage({ params }: { params: Promise<{ id: string }> }) {
  await requireAdmin();
  const { id } = await params;
  const m = await prisma.merchantIntegration.findUnique({ where: { id }, select: { id: true, ghlLocationId: true, createdAt: true } });
  if (!m) notFound();

  // Live check with GHL: the payment-app config GHL holds for this location
  const res = await ghlService.apiRaw(m.id, `/payments/custom-provider/connect?locationId=${encodeURIComponent(m.ghlLocationId)}`);
  const cfg = (res.body && typeof res.body === 'object' ? res.body : {}) as { deleted?: boolean; createdAt?: string };
  const installedAt = new Date(m.createdAt);

  return (
    <>
      <PageTitle title={`Location ${m.ghlLocationId}`} subtitle="What GHL has on file for this app, checked live." />
      <div className="grid lg:grid-cols-3 gap-6">
        <Card title="Summary">
          <ul className="text-sm space-y-2">
            <li>GHL answered: <b>HTTP {res.status}</b></li>
            <li>Config deleted: <b>{cfg.deleted ? 'yes' : 'no'}</b></li>
            <li>Config created: <b>{cfg.createdAt ? <LocalTime value={cfg.createdAt} /> : '—'}</b></li>
            <li>First connected here: <b><LocalTime value={installedAt} /></b></li>
          </ul>
          <p className="text-xs text-slate-500 mt-4">
            Subscriptions created before the config&apos;s creation date belong to an older install. GHL can&apos;t cancel those;
            use “Stop renewals” on the subscription instead.
          </p>
        </Card>
        <div className="lg:col-span-2">
          <Card title="GHL reply (keys masked)">
            <pre className="text-xs bg-slate-50 rounded p-3 overflow-x-auto">{JSON.stringify(mask(res.body), null, 2)}</pre>
          </Card>
        </div>
      </div>
    </>
  );
}
