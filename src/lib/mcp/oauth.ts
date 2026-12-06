import { createHash } from 'crypto';
import prisma from '@/lib/db';
import { hash, isAllowed, newToken } from '@/lib/admin/auth';
import { logEvent } from '@/lib/events';

// OAuth 2.1 for the admin MCP connector (authorization code + PKCE S256, public clients,
// dynamic client registration), the flow Claude uses for custom connectors. The admin approves a
// client at /admin/connect after the normal email sign-in; tokens stop working as soon as the
// admin's address is removed from ADMIN_EMAILS. Codes and tokens are stored as SHA-256 hashes.

export const SCOPE = 'admin:read';
const CODE_MINUTES = 5;
const ACCESS_SECONDS = 3600;
const REFRESH_DAYS = 30;

export function appUrl() {
  return (process.env.NEXT_PUBLIC_APP_URL || '').replace(/\/$/, '');
}

export function resourceMetadata() {
  const app = appUrl();
  return {
    resource: `${app}/api/mcp`,
    authorization_servers: [app],
    bearer_methods_supported: ['header'],
    scopes_supported: [SCOPE],
    resource_name: 'iPOSpays admin (read-only)',
  };
}

export function authServerMetadata() {
  const app = appUrl();
  return {
    issuer: app,
    authorization_endpoint: `${app}/admin/connect`,
    token_endpoint: `${app}/api/mcp/oauth/token`,
    registration_endpoint: `${app}/api/mcp/oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: [SCOPE],
  };
}

/** Where a client may send the admin back to: Claude's callback, or a local one (Claude Code). */
export function allowedRedirect(uri: string) {
  try {
    const u = new URL(uri);
    if (u.protocol === 'https:' && ['claude.ai', 'claude.com'].includes(u.hostname)) return true;
    if (u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname)) return true;
    return false;
  } catch {
    return false;
  }
}

export async function registerClient(body: any) {
  const uris: string[] = Array.isArray(body?.redirect_uris) ? body.redirect_uris.map(String) : [];
  if (!uris.length || !uris.every(allowedRedirect)) {
    return { error: 'invalid_redirect_uri', error_description: 'Only Claude (claude.ai / claude.com) and localhost callbacks are allowed' };
  }
  const recent = await prisma.mcpClient.count({ where: { createdAt: { gte: new Date(Date.now() - 3600_000) } } });
  if (recent >= 30) return { error: 'temporarily_unavailable', error_description: 'Too many registrations, try later' };
  const clientId = `mcp_${newToken()}`;
  const name = body?.client_name ? String(body.client_name).slice(0, 100) : null;
  await prisma.mcpClient.create({ data: { clientId, name, redirectUris: uris } });
  return {
    client_id: clientId,
    client_id_issued_at: Math.floor(Date.now() / 1000),
    client_name: name ?? undefined,
    redirect_uris: uris,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  };
}

export type AuthorizeRequest = {
  clientId: string; redirectUri: string; state: string; codeChallenge: string; clientName: string | null;
};

/** Checks an authorize request. Returns the request, or an error to show (never redirects to an unchecked URI). */
export async function checkAuthorize(p: Record<string, string | undefined>): Promise<AuthorizeRequest | { error: string }> {
  const client = p.client_id ? await prisma.mcpClient.findUnique({ where: { clientId: p.client_id } }) : null;
  if (!client) return { error: 'Unknown client. Remove the connector in Claude and add it again.' };
  const uris = Array.isArray(client.redirectUris) ? (client.redirectUris as string[]) : [];
  if (!p.redirect_uri || !uris.includes(p.redirect_uri)) return { error: 'The return address does not match this client.' };
  if (p.response_type !== 'code') return { error: 'Unsupported response_type.' };
  if (!p.code_challenge || (p.code_challenge_method || 'plain') !== 'S256') return { error: 'PKCE (S256) is required.' };
  return { clientId: client.clientId, redirectUri: p.redirect_uri, state: p.state || '', codeChallenge: p.code_challenge, clientName: client.name };
}

export async function createCode(req: AuthorizeRequest, email: string) {
  const code = newToken();
  await prisma.mcpAuthCode.create({
    data: {
      codeHash: hash(code), clientId: req.clientId, redirectUri: req.redirectUri, codeChallenge: req.codeChallenge,
      email, expiresAt: new Date(Date.now() + CODE_MINUTES * 60_000),
    },
  });
  return code;
}

async function issueTokens(clientId: string, email: string) {
  const access = newToken();
  const refresh = newToken();
  await prisma.mcpToken.createMany({
    data: [
      { tokenHash: hash(access), kind: 'access', clientId, email, expiresAt: new Date(Date.now() + ACCESS_SECONDS * 1000) },
      { tokenHash: hash(refresh), kind: 'refresh', clientId, email, expiresAt: new Date(Date.now() + REFRESH_DAYS * 86400_000) },
    ],
  });
  return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_SECONDS, refresh_token: refresh, scope: SCOPE };
}

const s256 = (verifier: string) => createHash('sha256').update(verifier).digest('base64url');

export async function exchangeToken(params: URLSearchParams) {
  const grant = params.get('grant_type');
  const clientId = params.get('client_id') || '';

  if (grant === 'authorization_code') {
    const row = await prisma.mcpAuthCode.findUnique({ where: { codeHash: hash(params.get('code') || '') } });
    if (!row || row.usedAt || row.expiresAt < new Date()) return { error: 'invalid_grant' };
    if ((clientId && row.clientId !== clientId) || row.redirectUri !== (params.get('redirect_uri') || row.redirectUri)) {
      return { error: 'invalid_grant' };
    }
    if (s256(params.get('code_verifier') || '') !== row.codeChallenge) return { error: 'invalid_grant', error_description: 'PKCE check failed' };
    const used = await prisma.mcpAuthCode.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } });
    if (!used.count || !isAllowed(row.email)) return { error: 'invalid_grant' };
    await logEvent({ type: 'mcp.connect', message: `MCP connector approved by ${row.email}`, data: { clientId: row.clientId } });
    return issueTokens(row.clientId, row.email);
  }

  if (grant === 'refresh_token') {
    const row = await prisma.mcpToken.findUnique({ where: { tokenHash: hash(params.get('refresh_token') || '') } });
    if (!row || row.kind !== 'refresh' || row.revokedAt || row.expiresAt < new Date()) return { error: 'invalid_grant' };
    if ((clientId && row.clientId !== clientId) || !isAllowed(row.email)) return { error: 'invalid_grant' };
    // Rotate: the old refresh token works once
    const used = await prisma.mcpToken.updateMany({ where: { id: row.id, revokedAt: null }, data: { revokedAt: new Date() } });
    if (!used.count) return { error: 'invalid_grant' };
    return issueTokens(row.clientId, row.email);
  }

  return { error: 'unsupported_grant_type' };
}

/** The admin behind a Bearer access token, or null. */
export async function adminForToken(authHeader: string | null) {
  const token = authHeader?.replace(/^Bearer\s+/i, '').trim();
  if (!token) return null;
  const row = await prisma.mcpToken.findUnique({ where: { tokenHash: hash(token) } });
  if (!row || row.kind !== 'access' || row.revokedAt || row.expiresAt < new Date() || !isAllowed(row.email)) return null;
  if (!row.lastUsedAt || Date.now() - row.lastUsedAt.getTime() > 600_000) {
    await prisma.mcpToken.update({ where: { id: row.id }, data: { lastUsedAt: new Date() } }).catch(() => null);
  }
  return { email: row.email, clientId: row.clientId };
}
