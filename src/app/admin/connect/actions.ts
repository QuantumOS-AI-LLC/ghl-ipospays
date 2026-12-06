'use server';

import { redirect } from 'next/navigation';
import { requireAdmin } from '@/lib/admin/auth';
import { checkAuthorize, createCode } from '@/lib/mcp/oauth';
import { logEvent } from '@/lib/events';

// Approve or deny an MCP connector. Re-checks everything: a server action is a public endpoint.
export async function decideConnectAction(formData: FormData) {
  const admin = await requireAdmin();
  const p = Object.fromEntries(['client_id', 'redirect_uri', 'state', 'code_challenge', 'code_challenge_method', 'response_type']
    .map((k) => [k, String(formData.get(k) || '')]));
  const req = await checkAuthorize(p);
  if ('error' in req) redirect('/admin');
  const back = new URL(req.redirectUri);
  if (req.state) back.searchParams.set('state', req.state);
  if (formData.get('decision') !== 'allow') {
    back.searchParams.set('error', 'access_denied');
    redirect(back.toString());
  }
  const code = await createCode(req, admin.email);
  await logEvent({ type: 'admin.mcp_approve', message: `${admin.email} approved MCP connector "${req.clientName ?? req.clientId}"`, data: { clientId: req.clientId, redirectHost: back.host } });
  back.searchParams.set('code', code);
  redirect(back.toString());
}
