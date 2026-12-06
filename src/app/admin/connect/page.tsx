import { requireAdmin } from '@/lib/admin/auth';
import { checkAuthorize } from '@/lib/mcp/oauth';
import { decideConnectAction } from './actions';

export const metadata = { title: 'Connect · iPOSpays admin', robots: { index: false, follow: false } };

const FIELDS = ['client_id', 'redirect_uri', 'state', 'code_challenge', 'code_challenge_method', 'response_type'] as const;

// OAuth authorize + consent screen for the admin MCP connector. Needs the normal admin sign-in.
export default async function ConnectPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const qs = new URLSearchParams(Object.entries(sp).filter(([, v]) => typeof v === 'string') as [string, string][]);
  const admin = await requireAdmin(`/admin/connect?${qs.toString()}`);
  const req = await checkAuthorize(sp);

  return (
    <main className="min-h-screen flex items-center justify-center bg-slate-50 px-4">
      <div className="w-full max-w-md bg-white border border-slate-200 rounded-2xl p-8 shadow-sm">
        <h1 className="text-xl font-semibold text-slate-900">Connect to iPOSpays admin</h1>
        {'error' in req ? (
          <p className="mt-4 text-sm bg-amber-50 text-amber-800 border border-amber-200 rounded-lg p-3">{req.error}</p>
        ) : (
          <>
            <p className="text-sm text-slate-600 mt-3">
              <strong>{req.clientName || 'An MCP client'}</strong> ({new URL(req.redirectUri).host}) wants <strong>read-only</strong> access
              as <strong>{admin.email}</strong>: the payment event log, transactions, subscriptions, recurring-invoice charges,
              saved cards (brand and last 4 only) and GHL invoice / provider settings. It cannot charge, refund or change anything.
            </p>
            <p className="text-xs text-slate-500 mt-3">
              Access ends when your address is removed from ADMIN_EMAILS, or when you remove the connector in Claude.
            </p>
            <form action={decideConnectAction} className="mt-6 flex gap-3">
              {FIELDS.map((k) => <input key={k} type="hidden" name={k} value={sp[k] || ''} />)}
              <button name="decision" value="allow" className="flex-1 bg-indigo-600 text-white font-medium py-2 rounded-lg hover:bg-indigo-700">Allow</button>
              <button name="decision" value="deny" className="flex-1 border border-slate-300 text-slate-700 font-medium py-2 rounded-lg hover:bg-slate-50">Deny</button>
            </form>
          </>
        )}
      </div>
    </main>
  );
}
