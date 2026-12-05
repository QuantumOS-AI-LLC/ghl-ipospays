import prisma from '@/lib/db';

// iPOSpays only accepts alphanumeric reference IDs, so our UUIDs are sent without dashes.
export function toIposRef(txId: string): string {
  return txId.replace(/-/g, '');
}

// Restores the UUID from a dash-less iPOSpays reference so we can look it up by primary key.
export function fromIposRef(ref: string): string | null {
  const hex = ref.replace(/-/g, '').toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(hex)) return null;
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export async function findTransactionByIposRef(ref: string) {
  const id = fromIposRef(ref);
  if (!id) return null;
  return prisma.transaction.findUnique({
    where: { id },
    include: { merchant: true },
  });
}

const STATUS_RANK: Record<string, number> = { SUCCESS: 0, REFUNDED: 1, PENDING: 2, FAILED: 3 };

/**
 * The record for one GHL transaction. One GHL transaction can have several of our records: ticking
 * "Save this card" (or retrying) re-creates the iPOSpays page, leaving the earlier attempt PENDING.
 * Prefer the attempt the checkout reported (chargeId = our iPOSpays reference), then a paid one,
 * then the newest.
 */
export async function findTransactionForGhl(ghlTransactionId?: string | null, chargeId?: string | null) {
  if (chargeId) {
    const byRef = await findTransactionByIposRef(chargeId);
    if (byRef && (!ghlTransactionId || !byRef.ghlTransactionId || byRef.ghlTransactionId === ghlTransactionId)) {
      return byRef;
    }
  }
  if (!ghlTransactionId) return null;
  const all = await prisma.transaction.findMany({
    where: { ghlTransactionId },
    include: { merchant: true },
    orderBy: { createdAt: 'desc' },
  });
  all.sort((a, b) => (STATUS_RANK[a.status] ?? 9) - (STATUS_RANK[b.status] ?? 9));
  return all[0] ?? null;
}
