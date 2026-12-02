'use client';

import { useEffect, useState, Suspense, useCallback, useRef } from 'react';

function CheckoutContent() {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [amount, setAmount] = useState<number | null>(null);
  // The iPOSpays page is opened in its own tab: Apple Pay and Google Pay are blocked inside
  // GHL's iframe (the iframe's payment permission doesn't follow it to payment.ipospays.com,
  // and Apple validates the merchant against the top-level site).
  const [hpp, setHpp] = useState<{ url: string; ref: string } | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [done, setDone] = useState(false);
  // GHL "add card on file": save the card without charging it
  const [setupMode, setSetupMode] = useState(false);
  // Card storage needs the customer's consent: subscriptions say so up front, one-time payments
  // (invoices) offer an unticked "save my card" box. Ticking it re-creates the iPOSpays page with
  // a card-token request.
  const [subscriptionMode, setSubscriptionMode] = useState(false);
  const [canSaveCard, setCanSaveCard] = useState(false);
  const [saveCard, setSaveCard] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [autoPayInvoice, setAutoPayInvoice] = useState(false);
  const lastProps = useRef<unknown>(null);
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const initiateHpp = useCallback(async (props: any, quiet = false) => {
    lastProps.current = props;
    try {
      if (quiet) setPreparing(true);
      else {
        setLoading(true);
        setHpp(null);
      }
      setError(null);
      setWaiting(false);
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
        setHpp({ url: data.url, ref: data.ref });
        // Auto-pay invoices always save the card: show a notice instead of the box
        if (data.autoPay) {
          setAutoPayInvoice(true);
          setCanSaveCard(false);
        }
        setLoading(false);
      } else {
        setError(data.error || 'Failed to initiate payment.');
        setLoading(false);
      }
    } catch (err) {
      setError('Network error. Please try again.');
      setLoading(false);
    } finally {
      setPreparing(false);
    }
  }, []);

  const toggleSaveCard = (checked: boolean) => {
    setSaveCard(checked);
    if (lastProps.current) initiateHpp({ ...(lastProps.current as object), saveCard: checked }, true);
  };

  const pollStatus = useCallback((ref: string, startedAt: number) => {
    const check = () => {
      pollTimer.current = setTimeout(tick, 3000);
    };
    const tick = async () => {
      try {
        const res = await fetch(`/api/payments/status?ref=${encodeURIComponent(ref)}`, { cache: 'no-store' });
        const data = await res.json();
        if (data.status === 'succeeded') {
          setWaiting(false);
          setDone(true);
          // Same message the success page sends; GHL then calls verify with this chargeId
          window.parent.postMessage(
            JSON.stringify({ type: 'custom_element_success_response', chargeId: ref }),
            '*'
          );
          return;
        }
        if (data.status === 'failed') {
          setWaiting(false);
          setHpp(null);
          setError(data.message || 'The payment did not go through. You can try again.');
          return;
        }
      } catch {}
      // Keep checking for up to 30 minutes
      if (Date.now() - startedAt < 30 * 60 * 1000) check();
      else setWaiting(false);
    };
    check();
  }, []);

  useEffect(() => () => {
    if (pollTimer.current) clearTimeout(pollTimer.current);
  }, []);

  const openCheckout = () => {
    if (!hpp || preparing) return;
    // Must run directly from the tap so the browser allows the new tab
    const win = window.open(hpp.url, '_blank');
    if (!win) {
      // Popup blocked: fall back to paying inside the iframe (card only)
      window.location.href = hpp.url;
      return;
    }
    setWaiting(true);
    if (pollTimer.current) clearTimeout(pollTimer.current);
    pollStatus(hpp.ref, Date.now());
  };

  useEffect(() => {
    // Notify GHL that we are ready (with a slight delay to ensure they are listening)
    const timeout = setTimeout(() => {
      const msg = JSON.stringify({ type: 'custom_provider_ready', loaded: true, addCardOnFileSupported: true });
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
        const isSub = data.mode === 'subscription';
        setSetupMode(false);
        setSubscriptionMode(isSub);
        setCanSaveCard(!isSub && !!data.contact?.id);
        setSaveCard(false);
        setAutoPayInvoice(false);
        setAmount(data.amount);
        // No saveCard yet: the server checks whether this invoice has auto-pay
        initiateHpp(data);
      }

      if (data.type === 'setup_initiate_props') {
        setSetupMode(true);
        setAmount(null);
        initiateHpp({ ...data, mode: 'setup' });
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
              onClick={() => (lastProps.current ? initiateHpp(lastProps.current) : window.location.reload())}
              className="w-full bg-slate-800 text-white font-bold py-3 rounded-xl hover:bg-slate-900 transition-all"
            >
              Retry
            </button>
          </div>
        ) : done ? (
          <div className="space-y-4">
            <div className="inline-flex items-center justify-center w-16 h-16 bg-green-50 rounded-full text-green-500 mb-2">
              <svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M5 13l4 4L19 7"></path>
              </svg>
            </div>
            <h2 className="text-2xl font-bold text-slate-800">{setupMode ? 'Card Saved' : 'Payment Confirmed'}</h2>
            <p className="text-slate-500">{setupMode ? 'Your card was saved for future payments.' : 'Thank you! Your payment was received.'}</p>
          </div>
        ) : hpp && !loading ? (
          <div className="space-y-6">
            <div className="space-y-2">
              <h2 className="text-2xl font-bold text-slate-800">
                {setupMode ? 'Save your card' : amount ? `Pay $${Number(amount).toFixed(2)}` : 'Complete your payment'}
              </h2>
              <p className="text-slate-500">
                {waiting
                  ? setupMode
                    ? 'Finish entering your card in the new tab. This page will update automatically when it is saved.'
                    : 'Finish paying in the new tab. This page will update automatically when your payment goes through.'
                  : setupMode
                    ? 'Your card is verified and saved securely for future payments. You will not be charged now.'
                    : subscriptionMode
                      ? 'This is a recurring payment: your card will be saved securely and charged automatically each billing period until the subscription is cancelled. The secure checkout opens in a new tab.'
                      : autoPayInvoice
                        ? 'This invoice is set up for automatic payment: your card will be saved securely and future invoices in this series will be charged to it automatically. The secure checkout opens in a new tab.'
                      : 'Pay securely with Apple Pay, Google Pay or card. The secure checkout opens in a new tab.'}
              </p>
            </div>
            {canSaveCard && !waiting && (
              <label className="flex items-start gap-3 text-left text-sm text-slate-600 bg-slate-50 rounded-xl p-3 border border-slate-100 cursor-pointer">
                <input
                  type="checkbox"
                  className="mt-0.5 h-4 w-4"
                  checked={saveCard}
                  disabled={preparing}
                  onChange={(e) => toggleSaveCard(e.target.checked)}
                />
                <span>
                  Save this card securely for future payments, including automatic payment of future
                  invoices from this business. You can ask the business to remove it at any time.
                </span>
              </label>
            )}
            {waiting && (
              <div className="flex justify-center">
                <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-indigo-600"></div>
              </div>
            )}
            <button
              onClick={openCheckout}
              disabled={preparing}
              className="w-full bg-indigo-600 text-white font-bold py-3 rounded-xl hover:bg-indigo-700 transition-all disabled:opacity-60"
            >
              {preparing ? 'Updating…' : waiting ? 'Reopen secure checkout' : 'Continue to secure checkout'}
            </button>
            <div className="bg-slate-50 rounded-2xl p-4 border border-slate-100 flex items-center justify-center gap-3">
              <svg className="w-5 h-5 text-slate-400" fill="currentColor" viewBox="0 0 20 20">
                <path fillRule="evenodd" d="M5 9V7a5 5 0 0110 0v2a2 2 0 012 2v5a2 2 0 01-2 2H5a2 2 0 01-2-2v-5a2 2 0 012-2zm8-2v2H7V7a3 3 0 016 0z" clipRule="evenodd"></path>
              </svg>
              <span className="text-sm font-medium text-slate-400 uppercase tracking-wider">Secured by iPOSpays</span>
            </div>
          </div>
        ) : (
          <div className="space-y-6">
            <div className="flex justify-center">
              <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-indigo-600"></div>
            </div>
            <div className="space-y-2">
              <h2 className="text-2xl font-bold text-slate-800">
                {amount ? `Preparing $${Number(amount).toFixed(2)} Payment` : 'Connecting to Secure Gateway...'}
              </h2>
              <p className="text-slate-500">
                Please wait while we connect to the secure iPOSpays checkout.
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
