'use client';

import { use, useEffect, useState } from 'react';

type Status = 'checking' | 'succeeded' | 'failed' | 'pending' | 'not_found';

// iPOSpays sends the customer here after paying from a direct pay link. We don't trust the
// query string iPOSpays appends; the server asks iPOSpays for the real result.
export default function PayReturnPage({ params }: { params: Promise<{ ref: string }> }) {
  const { ref } = use(params);
  const [status, setStatus] = useState<Status>('checking');

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const startedAt = Date.now();

    const check = async () => {
      try {
        const res = await fetch(`/api/pay/status?ref=${encodeURIComponent(ref)}`, { cache: 'no-store' });
        const data = await res.json();
        if (stopped) return;
        if (res.status === 404) return setStatus('not_found');
        if (data.status === 'succeeded') return setStatus('succeeded');
        if (data.status === 'failed') return setStatus('failed');
      } catch {}
      if (stopped) return;
      // Give the payment up to 5 minutes to settle before saying it's still processing
      if (Date.now() - startedAt < 5 * 60 * 1000) {
        timer = setTimeout(check, 3000);
      } else {
        setStatus('pending');
      }
    };
    check();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [ref]);

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4 font-sans">
      <div className="bg-white rounded-3xl shadow-[0_8px_30px_rgb(0,0,0,0.04)] p-8 sm:p-10 max-w-md w-full border border-slate-100 text-center space-y-4">
        {status === 'checking' && (
          <>
            <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-indigo-600 mx-auto"></div>
            <h1 className="text-xl font-bold text-slate-800">Confirming your payment…</h1>
            <p className="text-slate-500">This takes a few seconds. Please don&apos;t pay again.</p>
          </>
        )}
        {status === 'succeeded' && (
          <>
            <div className="inline-flex items-center justify-center w-16 h-16 bg-green-50 rounded-full text-green-500">
              <svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M5 13l4 4L19 7" /></svg>
            </div>
            <h1 className="text-2xl font-bold text-slate-800">Payment received</h1>
            <p className="text-slate-500">Thank you! Your invoice is now marked paid. You can close this page.</p>
          </>
        )}
        {status === 'failed' && (
          <>
            <div className="inline-flex items-center justify-center w-16 h-16 bg-red-50 rounded-full text-red-500">
              <svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12" /></svg>
            </div>
            <h1 className="text-2xl font-bold text-slate-800">Payment didn&apos;t go through</h1>
            <p className="text-slate-500">You were not charged. Go back to the payment link you were sent and try again, or use a different card.</p>
          </>
        )}
        {status === 'pending' && (
          <>
            <h1 className="text-xl font-bold text-slate-800">Your payment is still processing</h1>
            <p className="text-slate-500">Please don&apos;t pay again. We&apos;ll update your invoice as soon as it clears, usually within a few minutes.</p>
          </>
        )}
        {status === 'not_found' && (
          <>
            <h1 className="text-xl font-bold text-slate-800">We couldn&apos;t find this payment</h1>
            <p className="text-slate-500">If you were charged, please contact us and we&apos;ll sort it out.</p>
          </>
        )}
      </div>
    </div>
  );
}
