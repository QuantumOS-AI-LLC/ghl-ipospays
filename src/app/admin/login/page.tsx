import { redirect } from 'next/navigation';
import { getAdmin, loginReady, safeNext } from '@/lib/admin/auth';
import { sendLinkAction } from './actions';

export const metadata = { title: 'Sign in · iPOSpays admin', robots: { index: false, follow: false } };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ sent?: string; invalid?: string; next?: string }> }) {
  const { sent, invalid, next } = await searchParams;
  const back = safeNext(next);
  if (await getAdmin()) redirect(back || '/admin');
  const ready = loginReady();

  return (
    <main className="min-h-screen flex items-center justify-center bg-slate-50 px-4">
      <div className="w-full max-w-sm bg-white border border-slate-200 rounded-2xl p-8 shadow-sm">
        <h1 className="text-xl font-semibold text-slate-900">iPOSpays admin</h1>
        <p className="text-sm text-slate-500 mt-1">Sign in with a link sent to your email.</p>

        {sent && (
          <p className="mt-6 text-sm bg-emerald-50 text-emerald-800 border border-emerald-200 rounded-lg p-3">
            If that address is allowed, a sign-in link is on its way. It expires in 15 minutes.
          </p>
        )}
        {invalid && (
          <p className="mt-6 text-sm bg-amber-50 text-amber-800 border border-amber-200 rounded-lg p-3">
            That link has expired or was already used. Ask for a new one.
          </p>
        )}
        {!ready && (
          <p className="mt-6 text-sm bg-slate-100 text-slate-700 rounded-lg p-3">
            Sign-in isn&apos;t set up yet: ADMIN_EMAILS and the SMTP settings must be added in Vercel.
          </p>
        )}

        <form action={sendLinkAction} className="mt-6 space-y-3">
          {back && <input type="hidden" name="next" value={back} />}
          <label className="block text-sm font-medium text-slate-700" htmlFor="email">Email</label>
          <input
            id="email" name="email" type="email" required autoComplete="email"
            className="w-full border border-slate-300 rounded-lg px-3 py-2 text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
          />
          <button
            type="submit" disabled={!ready}
            className="w-full bg-indigo-600 text-white font-medium py-2 rounded-lg hover:bg-indigo-700 disabled:opacity-50"
          >
            Email me a sign-in link
          </button>
        </form>
      </div>
    </main>
  );
}
