import { NextResponse } from 'next/server';
import { registerClient } from '@/lib/mcp/oauth';

// Dynamic client registration (RFC 7591) for the admin MCP connector. Registering grants nothing:
// an admin still has to sign in and approve the client at /admin/connect.
export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  const result = await registerClient(body);
  return NextResponse.json(result, { status: 'error' in result ? 400 : 201 });
}
