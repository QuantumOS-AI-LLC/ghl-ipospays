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
