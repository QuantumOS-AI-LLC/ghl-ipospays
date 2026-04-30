'use client';

import { useEffect, useState, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';

function SettingsContent() {
  const searchParams = useSearchParams();
  const locationId = searchParams.get('locationId');

  const [tpn, setTpn] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [secretKey, setSecretKey] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');

  useEffect(() => {
    if (locationId) {
      fetch(`/api/settings?locationId=${locationId}`)
        .then(res => res.json())
        .then(data => {
          if (data.merchant) {
            setTpn(data.merchant.iposTpn || '');
            setApiKey(data.merchant.iposApiKey || '');
            setSecretKey(data.merchant.iposSecretKey || '');
          }
          setLoading(false);
        })
        .catch(() => setLoading(false));
    } else {
      setLoading(false);
    }
  }, [locationId]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setMessage('');

    try {
      const res = await fetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ locationId, tpn, apiKey, secretKey }),
      });

      if (res.ok) {
        setMessage('Settings saved successfully!');
      } else {
        setMessage('Failed to save settings.');
      }
    } catch (error) {
      setMessage('An error occurred.');
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return <div className="flex h-screen items-center justify-center bg-gray-50"><div className="animate-spin rounded-full h-12 w-12 border-b-2 border-indigo-600"></div></div>;
  }

  if (!locationId) {
    return (
      <div className="flex h-screen items-center justify-center bg-gray-50">
        <div className="bg-white p-8 rounded-3xl shadow-xl max-w-md text-center border border-slate-100">
          <h1 className="text-2xl font-bold text-gray-800 mb-4">Missing Location ID</h1>
          <p className="text-gray-600">Please launch this application from within the GoHighLevel dashboard.</p>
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

        <form onSubmit={handleSave} className="space-y-6">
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
            <label className="text-sm font-semibold text-slate-700 block ml-1">API Key</label>
            <input
              type="text"
              required
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              className="w-full px-5 py-4 rounded-xl border border-slate-200 focus:border-indigo-500 focus:ring-4 focus:ring-indigo-500/20 transition-all outline-none text-slate-700 bg-slate-50 focus:bg-white"
              placeholder="Enter your API Key"
            />
          </div>

          <div className="space-y-2 text-left">
            <label className="text-sm font-semibold text-slate-700 block ml-1">Secret Key</label>
            <input
              type="password"
              required
              value={secretKey}
              onChange={(e) => setSecretKey(e.target.value)}
              className="w-full px-5 py-4 rounded-xl border border-slate-200 focus:border-indigo-500 focus:ring-4 focus:ring-indigo-500/20 transition-all outline-none text-slate-700 bg-slate-50 focus:bg-white"
              placeholder="Enter your Secret Key"
            />
          </div>

          <button
            type="submit"
            disabled={saving}
            className="w-full bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-700 hover:to-purple-700 text-white font-bold py-4 px-8 rounded-xl shadow-[0_4px_14px_0_rgba(79,70,229,0.39)] hover:shadow-[0_6px_20px_rgba(79,70,229,0.23)] hover:-translate-y-0.5 transition-all flex items-center justify-center duration-200 mt-8"
          >
            {saving ? (
              <span className="animate-pulse">Saving Config...</span>
            ) : (
              'Save Credentials'
            )}
          </button>
        </form>

        {message && (
          <div className={`mt-6 p-4 rounded-xl text-center font-medium shadow-sm ${message.includes('success') ? 'bg-green-50 text-green-700 border border-green-200' : 'bg-red-50 text-red-700 border border-red-200'}`}>
            {message}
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
