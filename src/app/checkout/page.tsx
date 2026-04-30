'use client';

import { useEffect, useState, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';

function CheckoutContent() {
  const searchParams = useSearchParams();
  const txId = searchParams.get('txId');
  
  const [loading, setLoading] = useState(false);
  const [amount, setAmount] = useState<number | null>(null);
  const [message, setMessage] = useState('');

  // Mock fetching tx details
  useEffect(() => {
    if (txId) {
       // In a real app, fetch tx info from DB via an API endpoint like /api/payments/details?txId=...
       setAmount(149.99); // hardcode for now
    }
  }, [txId]);

  const handlePay = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setMessage('');
    let isSuccess = false;
    try {
      const res = await fetch('/api/payments/process', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ txId, mockCard: '1234' }),
      });
      const data = await res.json();
      
      if (res.ok && data.success) {
        isSuccess = true;
        setMessage('Payment successful! Redirecting...');
        setTimeout(() => {
          window.location.href = data.redirectUrl || '/success';
        }, 1500);
      } else {
        setMessage('Payment failed: ' + (data.error || 'Unknown error'));
      }
    } catch (err) {
      setMessage('Network error. Please try again.');
    } finally {
      if (!isSuccess) setLoading(false);
    }
  };

  if (!txId) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <div className="bg-white p-8 rounded-2xl shadow-md text-center max-w-sm">
          <p className="text-slate-600 font-medium">Invalid checkout link.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4 font-sans">
      <div className="bg-white rounded-3xl shadow-[0_8px_30px_rgb(0,0,0,0.04)] p-8 max-w-md w-full border border-slate-100">
        <div className="mb-8 text-center">
          <div className="inline-flex items-center justify-center w-12 h-12 bg-indigo-50 rounded-full mb-4">
            <svg className="w-6 h-6 text-indigo-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M3 10h18M7 15h1m4 0h1m-7 4h12a3 3 0 003-3V8a3 3 0 00-3-3H6a3 3 0 00-3 3v8a3 3 0 003 3z"></path>
            </svg>
          </div>
          <h1 className="text-2xl font-bold text-slate-800 mb-1">Simply Reflections</h1>
          <p className="text-sm text-slate-500 mb-6">Complete your invoice payment</p>
          
          <div className="bg-slate-50 rounded-2xl p-6 border border-slate-100">
            <p className="text-sm text-slate-500 mb-1 font-medium">Total Amount Due</p>
            <p className="text-5xl font-black text-slate-800 tracking-tight">${amount?.toFixed(2)}</p>
          </div>
        </div>

        <form onSubmit={handlePay} className="space-y-5">
          <div>
            <label className="block text-sm font-semibold text-slate-700 mb-2">Card Number</label>
            <input 
              type="text" 
              placeholder="0000 0000 0000 0000" 
              className="w-full bg-slate-50 border border-slate-200 rounded-xl p-4 outline-none focus:border-indigo-500 focus:bg-white focus:ring-4 focus:ring-indigo-500/10 transition-all font-mono text-slate-700" 
            />
          </div>
          <div className="flex gap-4">
            <div className="w-1/2">
              <label className="block text-sm font-semibold text-slate-700 mb-2">Expiry</label>
              <input 
                type="text" 
                placeholder="MM/YY" 
                className="w-full bg-slate-50 border border-slate-200 rounded-xl p-4 outline-none focus:border-indigo-500 focus:bg-white focus:ring-4 focus:ring-indigo-500/10 transition-all font-mono text-slate-700" 
              />
            </div>
            <div className="w-1/2">
              <label className="block text-sm font-semibold text-slate-700 mb-2">CVC</label>
              <input 
                type="text" 
                placeholder="123" 
                className="w-full bg-slate-50 border border-slate-200 rounded-xl p-4 outline-none focus:border-indigo-500 focus:bg-white focus:ring-4 focus:ring-indigo-500/10 transition-all font-mono text-slate-700" 
              />
            </div>
          </div>

          <button 
            disabled={loading} 
            className="w-full bg-indigo-600 hover:bg-indigo-700 text-white font-bold py-4 rounded-xl mt-4 shadow-[0_4px_14px_0_rgba(79,70,229,0.39)] hover:shadow-[0_6px_20px_rgba(79,70,229,0.23)] hover:-translate-y-0.5 transition-all duration-200 disabled:opacity-70 disabled:hover:translate-y-0 flex items-center justify-center gap-2"
          >
            {loading ? (
               <>
                 <svg className="animate-spin -ml-1 mr-2 h-5 w-5 text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                   <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                   <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                 </svg>
                 Processing...
               </>
            ) : (
               `Pay $${amount?.toFixed(2)}`
            )}
          </button>
        </form>

        {message && (
          <div className={`mt-6 text-center text-sm font-medium p-3 rounded-lg ${message.includes('success') ? 'bg-green-50 text-green-700' : 'bg-red-50 text-red-700'}`}>
            {message}
          </div>
        )}
      </div>
      
      <div className="absolute bottom-8 text-center w-full flex justify-center items-center gap-2 text-slate-400 text-sm font-medium">
        <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 20 20"><path fillRule="evenodd" d="M5 9V7a5 5 0 0110 0v2a2 2 0 012 2v5a2 2 0 01-2 2H5a2 2 0 01-2-2v-5a2 2 0 012-2zm8-2v2H7V7a3 3 0 016 0z" clipRule="evenodd"></path></svg>
        Secured by iPOSpays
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
