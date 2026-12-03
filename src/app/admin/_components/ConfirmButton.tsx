'use client';

import { useFormStatus } from 'react-dom';

// Submit button that asks before an action that charges, cancels or closes something.
export default function ConfirmButton({ message, children, tone = 'default' }: {
  message: string;
  children: React.ReactNode;
  tone?: 'default' | 'danger';
}) {
  const { pending } = useFormStatus();
  const color = tone === 'danger'
    ? 'border-red-300 text-red-700 hover:bg-red-50'
    : 'border-indigo-300 text-indigo-700 hover:bg-indigo-50';
  return (
    <button
      type="submit"
      disabled={pending}
      onClick={(e) => { if (!window.confirm(message)) e.preventDefault(); }}
      className={`text-xs font-medium border rounded-md px-2.5 py-1 disabled:opacity-50 ${color}`}
    >
      {pending ? 'Working…' : children}
    </button>
  );
}
