'use client';

import { useEffect, useState, Suspense, useCallback } from 'react';

function CheckoutContent() {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [amount, setAmount] = useState<number | null>(null);
  const [merchantName, setMerchantName] = useState('iPOSpays');

  const initiateHpp = useCallback(async (props: any) => {
    try {
      setLoading(true);
      const res = await fetch('/api/payments/initiate-hpp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(props),
      });
      const data = await res.json();
      
      if (res.ok && data.url) {
        // Remembered for the success page, which reports it to GHL as the chargeId
        try {
          sessionStorage.setItem('iposRef', data.ref);
        } catch {}
        window.location.href = data.url;
      } else {
        setError(data.error || 'Failed to initiate payment.');
        setLoading(false);
      }
    } catch (err) {
      setError('Network error. Please try again.');
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // Notify GHL that we are ready (with a slight delay to ensure they are listening)
    const timeout = setTimeout(() => {
      const msg = JSON.stringify({ type: 'custom_provider_ready', loaded: true });
      window.parent.postMessage(msg, '*');
    }, 1000);

    const handleMessage = (event: MessageEvent) => {
      let data = event.data;
      if (!data) return;

      // Handle stringified data from HighLevel
      if (typeof data === 'string') {
        try {
          data = JSON.parse(data);
        } catch (e) {
          return;
        }
      }

      if (data.type === 'payment_initiate_props') {
        setAmount(data.amount);
        initiateHpp(data);
      }
    };

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [initiateHpp]);

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4 font-sans">
      <div className="bg-white rounded-3xl shadow-[0_8px_30px_rgb(0,0,0,0.04)] p-10 max-w-md w-full border border-slate-100 text-center">
        {error ? (
          <div className="space-y-4">
            <div className="inline-flex items-center justify-center w-16 h-16 bg-red-50 rounded-full text-red-500 mb-2">
              <svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"></path>
              </svg>
            </div>
            <h2 className="text-xl font-bold text-slate-800">Payment Error</h2>
            <p className="text-slate-500">{error}</p>
            <button 
              onClick={() => window.location.reload()}
              className="w-full bg-slate-800 text-white font-bold py-3 rounded-xl hover:bg-slate-900 transition-all"
            >
              Retry
            </button>
          </div>
        ) : (
          <div className="space-y-6">
            <div className="flex justify-center">
              <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-indigo-600"></div>
            </div>
            <div className="space-y-2">
              <h2 className="text-2xl font-bold text-slate-800">
                {amount ? `Preparing $${amount.toFixed(2)} Payment` : 'Connecting to Secure Gateway...'}
              </h2>
              <p className="text-slate-500">
                Please wait while we redirect you to the secure iPOSpays checkout.
              </p>
            </div>
            <div className="bg-slate-50 rounded-2xl p-4 border border-slate-100 flex items-center justify-center gap-3">
              <svg className="w-5 h-5 text-slate-400" fill="currentColor" viewBox="0 0 20 20">
                <path fillRule="evenodd" d="M5 9V7a5 5 0 0110 0v2a2 2 0 012 2v5a2 2 0 01-2 2H5a2 2 0 01-2-2v-5a2 2 0 012-2zm8-2v2H7V7a3 3 0 016 0z" clipRule="evenodd"></path>
              </svg>
              <span className="text-sm font-medium text-slate-400 uppercase tracking-wider">Secured by iPOSpays</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default function CheckoutPage() {
  return (
    <Suspense fallback={<div className="flex h-screen items-center justify-center bg-slate-50"><div className="animate-spin rounded-full h-8 w-8 border-b-2 border-indigo-600"></div></div>}>
       <CheckoutContent />
    </Suspense>
  )
}
