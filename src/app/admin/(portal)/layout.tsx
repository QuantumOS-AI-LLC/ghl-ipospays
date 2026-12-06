import Link from 'next/link';
import { requireAdmin } from '@/lib/admin/auth';
import { signOutAction } from '../login/actions';

export const metadata = { title: 'iPOSpays admin', robots: { index: false, follow: false } };

const NAV = [
  { href: '/admin', label: 'Overview' },
  { href: '/admin/transactions', label: 'Transactions' },
  { href: '/admin/subscriptions', label: 'Subscriptions' },
  { href: '/admin/invoices', label: 'Recurring invoices' },
  { href: '/admin/cards', label: 'Saved cards' },
  { href: '/admin/events', label: 'Event log' },
  { href: '/admin/locations', label: 'Locations' },
];

export default async function PortalLayout({ children }: { children: React.ReactNode }) {
  const admin = await requireAdmin();
  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="bg-white border-b border-slate-200">
        <div className="max-w-6xl mx-auto px-4 h-14 flex items-center gap-6">
          <Link href="/admin" className="font-semibold">iPOSpays admin</Link>
          <nav className="flex gap-4 text-sm overflow-x-auto">
            {NAV.map((n) => (
              <Link key={n.href} href={n.href} className="text-slate-600 hover:text-slate-900 whitespace-nowrap">{n.label}</Link>
            ))}
          </nav>
          <form action={signOutAction} className="ml-auto flex items-center gap-3 text-sm">
            <span className="text-slate-500 hidden sm:inline">{admin.email}</span>
            <button type="submit" className="text-slate-600 hover:text-slate-900">Sign out</button>
          </form>
        </div>
      </header>
      <main className="max-w-6xl mx-auto px-4 py-8">{children}</main>
    </div>
  );
}
