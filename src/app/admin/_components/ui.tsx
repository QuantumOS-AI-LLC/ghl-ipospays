import Link from 'next/link';

export function money(amount: number | null | undefined, currency = 'USD') {
  if (amount == null) return '—';
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: (currency || 'USD').toUpperCase() }).format(amount);
}

const TONES: Record<string, string> = {
  SUCCESS: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  active: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  ok: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  PENDING: 'bg-amber-50 text-amber-700 ring-amber-200',
  trialing: 'bg-sky-50 text-sky-700 ring-sky-200',
  FAILED: 'bg-red-50 text-red-700 ring-red-200',
  unpaid: 'bg-red-50 text-red-700 ring-red-200',
  error: 'bg-red-50 text-red-700 ring-red-200',
  canceled: 'bg-slate-100 text-slate-600 ring-slate-200',
  expired: 'bg-slate-100 text-slate-600 ring-slate-200',
  // recurring-invoice charges
  recorded: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  charged: 'bg-amber-50 text-amber-700 ring-amber-200',
  charging: 'bg-amber-50 text-amber-700 ring-amber-200',
  failed: 'bg-red-50 text-red-700 ring-red-200',
  gave_up: 'bg-red-50 text-red-700 ring-red-200',
  skipped: 'bg-slate-100 text-slate-600 ring-slate-200',
  stopped: 'bg-slate-100 text-slate-600 ring-slate-200',
  ended: 'bg-slate-100 text-slate-600 ring-slate-200',
};

export function Badge({ value }: { value: string | null | undefined }) {
  const v = value || '—';
  return (
    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${TONES[v] || 'bg-slate-100 text-slate-700 ring-slate-200'}`}>
      {v}
    </span>
  );
}

export function PageTitle({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <div className="mb-6">
      <h1 className="text-2xl font-semibold text-slate-900">{title}</h1>
      {subtitle && <p className="text-sm text-slate-500 mt-1">{subtitle}</p>}
    </div>
  );
}

export function Card({ title, children, right }: { title?: string; children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <section className="bg-white border border-slate-200 rounded-xl shadow-sm">
      {title && (
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-100">
          <h2 className="text-sm font-semibold text-slate-800">{title}</h2>
          {right}
        </div>
      )}
      <div className="p-4">{children}</div>
    </section>
  );
}

export function Table({ head, children, empty }: { head: string[]; children: React.ReactNode; empty?: boolean }) {
  return (
    <div className="overflow-x-auto">
      <table className="min-w-full text-sm">
        <thead>
          <tr className="text-left text-xs uppercase tracking-wide text-slate-500 border-b border-slate-200">
            {head.map((h) => <th key={h} className="py-2 pr-4 font-medium whitespace-nowrap">{h}</th>)}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 text-slate-700">{children}</tbody>
      </table>
      {empty && <p className="text-sm text-slate-400 py-6 text-center">Nothing here.</p>}
    </div>
  );
}

export function Td({ children, mono = false }: { children: React.ReactNode; mono?: boolean }) {
  return <td className={`py-2 pr-4 align-top whitespace-nowrap ${mono ? 'font-mono text-xs' : ''}`}>{children}</td>;
}

export function short(id: string | null | undefined) {
  return id ? `${id.slice(0, 8)}…` : '—';
}

export function Pager({ page, hasMore, base, params }: { page: number; hasMore: boolean; base: string; params: Record<string, string | undefined> }) {
  const qs = (p: number) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v) q.set(k, v);
    if (p > 1) q.set('page', String(p));
    const s = q.toString();
    return s ? `${base}?${s}` : base;
  };
  return (
    <div className="flex justify-between items-center mt-4 text-sm">
      {page > 1 ? <Link className="text-indigo-600 hover:underline" href={qs(page - 1)}>← Newer</Link> : <span />}
      <span className="text-slate-400">Page {page}</span>
      {hasMore ? <Link className="text-indigo-600 hover:underline" href={qs(page + 1)}>Older →</Link> : <span />}
    </div>
  );
}
