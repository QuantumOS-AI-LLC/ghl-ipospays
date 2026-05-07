'use client';

import { useEffect, useState, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';

function SettingsContent() {
  const searchParams = useSearchParams();
  
  // GHL sometimes uses different param names
  const locationId = searchParams.get('locationId') || 
                     searchParams.get('location_id') || 
                     searchParams.get('cid');

  useEffect(() => {
    console.log('Current URL Params:', Object.fromEntries(searchParams.entries()));
    if (!locationId) {
      console.warn('❌ Missing locationId in settings page');
    }
  }, [locationId, searchParams]);

  const [tpn, setTpn] = useState('');
  const [authToken, setAuthToken] = useState('');
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<{type: 'success' | 'error', text: string} | null>(null);

  useEffect(() => {
    async function loadSettings() {
      if (!locationId) return;
      try {
        const res = await fetch(`/api/settings?locationId=${locationId}`);
        const data = await res.json();
        if (data && data.merchant) {
          setTpn(data.merchant.iposTpn || '');
          setAuthToken(data.merchant.iposAuthToken || '');
        }
      } catch (err) {
        console.error('Failed to load settings', err);
      }
    }
    loadSettings();
  }, [locationId]);

  const handleSave = async () => {
    setLoading(true);
    setMessage(null);
    try {
      const res = await fetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ 
          locationId, 
          tpn, 
          authToken
        }),
      });
      
      if (res.ok) {
        setMessage({ type: 'success', text: 'Settings saved successfully!' });
      } else {
        setMessage({ type: 'error', text: 'Failed to save settings.' });
      }
    } catch (err) {
      setMessage({ type: 'error', text: 'An error occurred.' });
    } finally {
      setLoading(false);
    }
  };

  if (!locationId) {
    return (
      <div className="flex h-screen items-center justify-center bg-gray-50">
        <div className="flex flex-col items-center justify-center p-12 bg-white rounded-3xl shadow-sm border border-slate-100">
          <h2 className="text-xl font-bold text-slate-800">Missing Location ID</h2>
          <p className="text-slate-500 mt-2">Please launch this application from within the GoHighLevel dashboard.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 to-slate-100 flex items-center justify-center p-4">
      <div className="bg-white rounded-3xl shadow-2xl p-8 md:p-12 w-full max-w-xl transform transition-all border border-slate-100">
        <div className="text-center mb-10">
          <h1 className="text-4xl font-extrabold text-transparent bg-clip-text bg-gradient-to-r from-indigo-600 to-purple-600 mb-2">
            iPOSpays Integration
          </h1>
          <p className="text-slate-500 font-medium">Configure your payment gateway credentials</p>
        </div>

        <form 
          onSubmit={(e) => {
            e.preventDefault();
            handleSave();
          }} 
          className="space-y-6"
        >
          <div className="space-y-2 text-left">
            <label className="text-sm font-semibold text-slate-700 block ml-1">TPN (Terminal POS Number)</label>
            <input
              type="text"
              required
              value={tpn}
              onChange={(e) => setTpn(e.target.value)}
              className="w-full px-5 py-4 rounded-xl border border-slate-200 focus:border-indigo-500 focus:ring-4 focus:ring-indigo-500/20 transition-all outline-none text-slate-700 bg-slate-50 focus:bg-white"
              placeholder="Enter your TPN"
            />
          </div>

          <div className="space-y-2 text-left">
            <label className="text-sm font-semibold text-slate-700 block ml-1">Auth Token</label>
            <textarea
              required
              value={authToken}
              onChange={(e) => setAuthToken(e.target.value)}
              rows={4}
              className="w-full px-5 py-4 rounded-xl border border-slate-200 focus:border-indigo-500 focus:ring-4 focus:ring-indigo-500/20 transition-all outline-none text-slate-700 bg-slate-50 focus:bg-white font-mono text-xs"
              placeholder="Paste your iPOSpays Auth Token here"
            />
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-700 hover:to-purple-700 text-white font-bold py-4 px-8 rounded-xl shadow-[0_4px_14px_0_rgba(79,70,229,0.39)] hover:shadow-[0_6px_20px_rgba(79,70,229,0.23)] hover:-translate-y-0.5 transition-all flex items-center justify-center duration-200 mt-8"
          >
            {loading ? (
              <span className="animate-pulse">Saving Config...</span>
            ) : (
              'Save Integration Settings'
            )}
          </button>
        </form>

        {message && (
          <div className={`mt-6 p-4 rounded-xl text-center font-medium shadow-sm ${message.type === 'success' ? 'bg-green-50 text-green-700 border border-green-200' : 'bg-red-50 text-red-700 border border-red-200'}`}>
            {message.text}
          </div>
        )}
      </div>
    </div>
  );
}

export default function SettingsPage() {
  return (
    <Suspense fallback={<div className="flex h-screen items-center justify-center bg-gray-50"><div className="animate-spin rounded-full h-12 w-12 border-b-2 border-indigo-600"></div></div>}>
      <SettingsContent />
    </Suspense>
  )
}
