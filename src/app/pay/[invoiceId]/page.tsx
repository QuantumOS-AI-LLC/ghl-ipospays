import type { Metadata } from 'next';
import { getInvoice, isPayable } from '@/lib/ghl-invoices';
import PayButton from './PayButton';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Pay your invoice',
  robots: { index: false, follow: false },
};

function money(n: number, currency: string) {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(n);
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4 font-sans">
      <div className="bg-white rounded-3xl shadow-[0_8px_30px_rgb(0,0,0,0.04)] p-8 sm:p-10 max-w-md w-full border border-slate-100 text-center space-y-6">
        {children}
      </div>
    </div>
  );
}

// Direct pay link, e.g. https://payment.quantumos.ai/pay/<GHL invoice id>.
// Opened as a normal page (not inside GHL's iframe), so the iPOSpays checkout it sends the
// customer to is top-level and Apple Pay / Google Pay work.
export default async function PayPage({ params }: { params: Promise<{ invoiceId: string }> }) {
  const { invoiceId } = await params;

  let invoice = null;
  let lookupFailed = false;
  try {
    invoice = await getInvoice(invoiceId);
  } catch (err) {
    console.error('Pay page invoice lookup failed:', err);
    lookupFailed = true;
  }

  if (lookupFailed) {
    return (
      <Shell>
        <h1 className="text-xl font-bold text-slate-800">We couldn&apos;t load this invoice</h1>
        <p className="text-slate-500">Please try again in a few minutes, or contact us.</p>
      </Shell>
    );
  }

  if (!invoice) {
    return (
      <Shell>
        <h1 className="text-xl font-bold text-slate-800">Payment link not found</h1>
        <p className="text-slate-500">This link isn&apos;t valid. Please check the link you were sent or contact us.</p>
      </Shell>
    );
  }

  const firstName = invoice.customerName.split(/\s+/)[0];

  if (!isPayable(invoice)) {
    const paid = invoice.status === 'paid';
    return (
      <Shell>
        {invoice.businessName && <p className="text-sm font-semibold uppercase tracking-wider text-slate-400">{invoice.businessName}</p>}
        <h1 className="text-2xl font-bold text-slate-800">{paid ? 'This invoice is paid' : 'This invoice is not open for payment'}</h1>
        <p className="text-slate-500">
          {paid ? `Invoice ${invoice.number} has already been paid. Thank you!` : `Invoice ${invoice.number} can't be paid online right now. Please contact us.`}
        </p>
      </Shell>
    );
  }

  return (
    <Shell>
      <div className="space-y-2">
        {invoice.businessName && <p className="text-sm font-semibold uppercase tracking-wider text-slate-400">{invoice.businessName}</p>}
        <h1 className="text-3xl font-bold text-slate-800">{money(invoice.amountDue, invoice.currency)}</h1>
        <p className="text-slate-500">
          {firstName ? `${firstName}, this` : 'This'} is the amount due on invoice {invoice.number}.
        </p>
      </div>
      <PayButton invoiceId={invoice.id} />
      <p className="text-xs text-slate-400">Pay with Apple Pay, Google Pay or card on the secure iPOSpays checkout.</p>
    </Shell>
  );
}
