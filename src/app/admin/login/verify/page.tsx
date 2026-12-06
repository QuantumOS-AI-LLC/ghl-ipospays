import { verifyAction } from '../actions';

export const metadata = { title: 'Sign in · iPOSpays admin', robots: { index: false, follow: false } };

// The link only opens this page; signing in needs the button. Email security scanners that open
// links automatically therefore can't use up the link.
export default async function VerifyPage({ searchParams }: { searchParams: Promise<{ token?: string; next?: string }> }) {
  const { token, next } = await searchParams;
  return (
    <main className="min-h-screen flex items-center justify-center bg-slate-50 px-4">
      <form action={verifyAction} className="w-full max-w-sm bg-white border border-slate-200 rounded-2xl p-8 shadow-sm text-center">
        <h1 className="text-xl font-semibold text-slate-900">Sign in to iPOSpays admin</h1>
        <input type="hidden" name="token" value={token || ''} />
        <input type="hidden" name="next" value={next || ''} />
        <button type="submit" className="mt-6 w-full bg-indigo-600 text-white font-medium py-2 rounded-lg hover:bg-indigo-700">
          Sign in
        </button>
      </form>
    </main>
  );
}
