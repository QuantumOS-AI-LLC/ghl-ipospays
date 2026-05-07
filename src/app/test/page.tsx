import prisma from '@/lib/db';
import { redirect } from 'next/navigation';

export default async function TestPage() {
  // 1. Ensure a mock merchant exists
  const merchant = await prisma.merchantIntegration.upsert({
    where: { ghlLocationId: 'test-location-123' },
    update: {
      iposTpn: process.env.IPOSPAYS_TEST_TPN || '115526567841',
      iposApiKey: process.env.IPOSPAYS_MERCHANT_ID || '', // Store the GUID here
    },
    create: {
      ghlLocationId: 'test-location-123',
      iposTpn: process.env.IPOSPAYS_TEST_TPN || '115526567841',
      iposApiKey: process.env.IPOSPAYS_MERCHANT_ID || '',
    }
  });

  // 2. Create a pending transaction
  const tx = await prisma.transaction.create({
    data: {
      merchantId: merchant.id,
      amount: 1, // $0.01 for live test
      currency: 'USD',
      status: 'PENDING',
      ghlInvoiceId: 'inv-live-test-003'
    }
  });

  // 3. Redirect to checkout
  redirect(`/checkout?txId=${tx.id}`);
}
