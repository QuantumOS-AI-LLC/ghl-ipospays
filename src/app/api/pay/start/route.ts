import { NextResponse } from 'next/server';
import prisma from '@/lib/db';
import ipospays from '@/lib/ipospays';
import { toIposRef } from '@/lib/transactions';
import { getInvoice, invoiceLocationId, isInvoiceId, isPayable } from '@/lib/ghl-invoices';
import { PAYLINK_PREFIX } from '@/lib/paylink';

// Starts an iPOSpays checkout for a GHL invoice opened from a direct pay link.
// The amount always comes from GHL (amount due right now), never from the browser.
export async function POST(request: Request) {
  try {
    const { invoiceId } = await request.json().catch(() => ({}));
    if (typeof invoiceId !== 'string' || !isInvoiceId(invoiceId)) {
      return NextResponse.json({ error: 'Invalid payment link.' }, { status: 400 });
    }

    const invoice = await getInvoice(invoiceId);
    if (!invoice) {
      return NextResponse.json({ error: 'This invoice could not be found.' }, { status: 404 });
    }
    if (!isPayable(invoice)) {
      return NextResponse.json({ error: 'This invoice has already been paid or is not open for payment.' }, { status: 409 });
    }

    const locationId = invoiceLocationId();
    const merchant = await prisma.merchantIntegration.findUnique({ where: { ghlLocationId: locationId } });
    const tpn = merchant?.iposTpn || process.env.TPN;
    if (!merchant || !tpn) {
      console.error(`Pay link: no iPOSpays merchant configured for location ${locationId}`);
      return NextResponse.json({ error: 'Online payments are not set up yet. Please contact us.' }, { status: 500 });
    }

    const tx = await prisma.transaction.create({
      data: {
        merchantId: merchant.id,
        ghlInvoiceId: `${PAYLINK_PREFIX}${invoice.id}`,
        amount: invoice.amountDue,
        currency: invoice.currency,
        status: 'PENDING',
      },
    });
    const ref = toIposRef(tx.id);

    const hpp = await ipospays.getHostedPaymentPage({
      tpn,
      amount: invoice.amountDue,
      txRefId: tx.id,
      authToken: merchant.iposAuthToken || process.env.IPOSPAYS_AUTH_TOKEN,
      // Ref goes in the path: iPOSpays may append its own "?..." to the return URL
      returnUrl: `${process.env.NEXT_PUBLIC_APP_URL}/pay/return/${ref}`,
      customerName: invoice.customerName,
      customerEmail: invoice.customerEmail,
      description: `Invoice ${invoice.number}`,
      merchantName: invoice.businessName || 'Online Payment',
    });

    if (!hpp?.information) {
      console.error('Pay link HPP error:', hpp);
      await prisma.transaction.update({ where: { id: tx.id }, data: { status: 'FAILED' } });
      return NextResponse.json({ error: hpp?.message || 'Could not open the secure checkout. Please try again.' }, { status: 502 });
    }

    return NextResponse.json({ url: hpp.information, ref });
  } catch (error) {
    console.error('Pay link start error:', error);
    return NextResponse.json({ error: 'Something went wrong. Please try again.' }, { status: 500 });
  }
}
