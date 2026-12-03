'use client';

// Shows a time in the viewer's own time zone (the server can't know it).
export default function LocalTime({ value, withTime = true }: { value: string | Date | null | undefined; withTime?: boolean }) {
  if (!value) return <span className="text-slate-400">—</span>;
  const d = new Date(value);
  const text = d.toLocaleString(undefined, withTime
    ? { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }
    : { year: 'numeric', month: 'short', day: 'numeric' });
  return <time dateTime={d.toISOString()} title={d.toISOString()} suppressHydrationWarning>{text}</time>;
}
