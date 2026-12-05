import { NextResponse } from 'next/server';
import prisma from '@/lib/db';
import { logEvent } from '@/lib/events';

// Closes payments that are stuck PENDING (abandoned or test checkouts) by marking them FAILED,
// so the cleanup run stops re-checking them. Nothing is deleted. Protected by CRON_SECRET.
//   ?ids=<id>,<id>      transaction ids (from the reconcile output or /api/admin/events)
//   without &confirm=1  only shows what would be closed
//   with &confirm=1     closes them (only rows that are still PENDING)
export async function GET(request: Request) {
  const url = new URL(request.url);
  const secret = process.env.CRON_SECRET;
  const given = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') || url.searchParams.get('key');
  if (!secret || given !== secret) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const ids = (url.searchParams.get('ids') || '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 100);
  if (!ids.length) return NextResponse.json({ error: 'Pass ?ids=<id>,<id>' }, { status: 400 });

  const rows = await prisma.transaction.findMany({
    where: { id: { in: ids } },
    select: { id: true, status: true, mode: true, amount: true, createdAt: true, ghlTransactionId: true, merchant: { select: { ghlLocationId: true } } },
  });
  const closable = rows.filter((r) => r.status === 'PENDING');
  const preview = {
    willClose: closable.map(({ merchant: _m, ...r }) => r),
    notPending: rows.filter((r) => r.status !== 'PENDING').map((r) => ({ id: r.id, status: r.status })),
    notFound: ids.filter((id) => !rows.some((r) => r.id === id)),
  };
  if (url.searchParams.get('confirm') !== '1') {
    return NextResponse.json({ confirmed: false, note: 'Nothing changed. Add &confirm=1 to close these.', ...preview });
  }

  const closed = await prisma.transaction.updateMany({
    where: { id: { in: closable.map((r) => r.id) }, status: 'PENDING' },
    data: { status: 'FAILED' },
  });
  for (const r of closable) {
    await logEvent({
      type: 'admin.close_pending', ok: true, message: `Closed stuck PENDING payment ($${r.amount}) as FAILED`,
      locationId: r.merchant.ghlLocationId, transactionId: r.id, ghlTransactionId: r.ghlTransactionId,
      data: { mode: r.mode, createdAt: r.createdAt.toISOString() },
    });
  }
  return NextResponse.json({ confirmed: true, closed: closed.count, ...preview });
}
