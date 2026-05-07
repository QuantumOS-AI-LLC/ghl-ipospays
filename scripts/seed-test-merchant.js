const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function main() {
  const locationId = 'MOCK-LOCATION-ID';
  const tpn = process.env.IPOSPAYS_TEST_TPN || '115526567841'; // Falls back to your env TPN

  console.log(`Setting up test merchant for location: ${locationId}...`);

  const merchant = await prisma.merchantIntegration.upsert({
    where: { ghlLocationId: locationId },
    update: {
      iposTpn: tpn,
      iposApiKey: 'Test Merchant',
    },
    create: {
      ghlLocationId: locationId,
      iposTpn: tpn,
      iposApiKey: 'Test Merchant',
    },
  });

  console.log('✅ Test merchant created/updated:', merchant);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
