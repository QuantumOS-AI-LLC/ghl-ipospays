'use client';

import { useState } from 'react';

export default function PayButton({ invoiceId }: { invoiceId: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pay = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/pay/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ invoiceId }),
      });
      const data = await res.json();
      if (res.ok && data.url) {
        // Full-page navigation keeps the iPOSpays checkout top-level, which Apple Pay requires
        window.location.assign(data.url);
        return;
      }
      setError(data.error || 'Could not open the secure checkout. Please try again.');
    } catch {
      setError('Network error. Please try again.');
    }
    setBusy(false);
  };

  return (
    <div className="space-y-3">
      <button
        onClick={pay}
        disabled={busy}
        className="w-full bg-indigo-600 text-white font-bold py-4 rounded-xl hover:bg-indigo-700 disabled:opacity-60 transition-all"
      >
        {busy ? 'Opening secure checkout…' : 'Pay now'}
      </button>
      {error && <p className="text-sm text-red-600">{error}</p>}
    </div>
  );
}
