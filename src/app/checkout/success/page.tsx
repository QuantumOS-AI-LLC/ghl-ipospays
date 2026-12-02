'use client';

import { useEffect, useState, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';

function SuccessContent() {
  const searchParams = useSearchParams();
  const [status, setStatus] = useState<'loading' | 'success' | 'error'>('loading');
  const [message, setMessage] = useState('Verifying your payment...');
  // True when iPOSpays sent the customer here in the separate checkout tab rather than
  // inside GHL's iframe. The iframe learns the result by polling, so nothing is posted.
  const [inOwnTab, setInOwnTab] = useState(false);

  useEffect(() => {
    // iPOSpays HPP redirect usually includes parameters in the URL
    const responseCode = searchParams.get('responseCode');
    const responseMessage = searchParams.get('responseMessage');
    const transactionId = searchParams.get('transactionId'); // iPOSpays ID
    let storedRef: string | null = null;
    try {
      storedRef = sessionStorage.getItem('iposRef');
    } catch {}
    const txRefId = searchParams.get('txId') || searchParams.get('transactionReferenceId') || storedRef;

    console.log('HPP Callback Params:', Object.fromEntries(searchParams.entries()));
    const topLevel = window.parent === window;
    setInOwnTab(topLevel);
    // In the separate checkout tab, try to close it so the customer is back on the invoice
    // (browsers only allow this for tabs opened by script, which ours is).
    if (topLevel && window.opener) {
      setTimeout(() => { try { window.close(); } catch {} }, 2500);
    }

    if (responseCode === '200' || responseMessage?.toLowerCase() === 'successful') {
      setStatus('success');
      setMessage('Payment successful!');
      
      // Notify GHL parent window
      if (!topLevel) {
        // chargeId must be our iPOSpays reference so the verify call can find the transaction
        const msg = JSON.stringify({
          type: 'custom_element_success_response',
          chargeId: txRefId || transactionId || 'unknown'
        });
        window.parent.postMessage(msg, '*');
      }
    } else {
      setStatus('error');
      setMessage(responseMessage || 'Payment was not successful.');
      
      // Optionally notify GHL of error
      if (!topLevel) {
        const msg = JSON.stringify({
          type: 'custom_element_error_response',
          error: {
            description: responseMessage || 'Payment failed'
          }
        });
        window.parent.postMessage(msg, '*');
      }
    }
  }, [searchParams]);

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4 font-sans">
      <div className="bg-white rounded-3xl shadow-[0_8px_30px_rgb(0,0,0,0.04)] p-10 max-w-md w-full border border-slate-100 text-center">
        {status === 'loading' && (
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-indigo-600 mx-auto"></div>
        )}
        
        {status === 'success' && (
          <div className="space-y-4">
            <div className="inline-flex items-center justify-center w-16 h-16 bg-green-50 rounded-full text-green-500 mb-2">
              <svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M5 13l4 4L19 7"></path>
              </svg>
            </div>
            <h2 className="text-2xl font-bold text-slate-800">Payment Confirmed</h2>
            <p className="text-slate-500">{message}</p>
            <p className="text-sm text-slate-400">
              {inOwnTab
                ? 'You can close this tab and return to your invoice.'
                : "You can now close this window if it doesn't close automatically."}
            </p>
          </div>
        )}

        {status === 'error' && (
          <div className="space-y-4">
            <div className="inline-flex items-center justify-center w-16 h-16 bg-red-50 rounded-full text-red-500 mb-2">
              <svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12"></path>
              </svg>
            </div>
            <h2 className="text-2xl font-bold text-slate-800">Payment Failed</h2>
            <p className="text-slate-500">{message}</p>
            {inOwnTab ? (
              <p className="text-sm text-slate-400">Close this tab and return to your invoice to try again.</p>
            ) : (
            <button 
              onClick={() => window.history.back()}
              className="w-full bg-slate-800 text-white font-bold py-3 rounded-xl hover:bg-slate-900 transition-all"
            >
              Go Back
            </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export default function SuccessPage() {
  return (
    <Suspense fallback={<div className="flex h-screen items-center justify-center bg-slate-50"><div className="animate-spin rounded-full h-8 w-8 border-b-2 border-indigo-600"></div></div>}>
       <SuccessContent />
    </Suspense>
  )
}
