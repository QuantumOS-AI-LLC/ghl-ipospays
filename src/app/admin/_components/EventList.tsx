import LocalTime from './LocalTime';
import { Badge } from './ui';

type Ev = { id: string; createdAt: Date; type: string; ok: boolean; message: string | null; data: unknown };

// A timeline of payment events, newest first, with each event's details expandable.
export default function EventList({ events }: { events: Ev[] }) {
  if (!events.length) return <p className="text-sm text-slate-400">No events.</p>;
  return (
    <ol className="space-y-2">
      {events.map((e) => (
        <li key={e.id} className="border border-slate-100 rounded-lg p-3">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Badge value={e.ok ? 'ok' : 'error'} />
            <span className="font-mono text-xs text-slate-600">{e.type}</span>
            <span className="text-slate-400 text-xs ml-auto"><LocalTime value={e.createdAt} /></span>
          </div>
          {e.message && <p className="text-sm text-slate-700 mt-1 break-words">{e.message}</p>}
          {e.data != null && (
            <details className="mt-1">
              <summary className="text-xs text-slate-500 cursor-pointer">Details</summary>
              <pre className="text-xs bg-slate-50 rounded p-2 mt-1 overflow-x-auto">{JSON.stringify(e.data, null, 2)}</pre>
            </details>
          )}
        </li>
      ))}
    </ol>
  );
}
