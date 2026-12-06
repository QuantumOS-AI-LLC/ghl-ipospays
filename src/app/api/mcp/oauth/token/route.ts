import { NextResponse } from 'next/server';
import { exchangeToken } from '@/lib/mcp/oauth';

// OAuth token endpoint (authorization_code with PKCE, refresh_token). Accepts form or JSON bodies.
export async function POST(request: Request) {
  const type = request.headers.get('content-type') || '';
  let params: URLSearchParams;
  if (type.includes('application/json')) {
    const body = await request.json().catch(() => ({}));
    params = new URLSearchParams(Object.entries(body ?? {}).map(([k, v]) => [k, String(v)]));
  } else {
    params = new URLSearchParams(await request.text());
  }
  const result = await exchangeToken(params);
  return NextResponse.json(result, {
    status: 'error' in result ? 400 : 200,
    headers: { 'Cache-Control': 'no-store' },
  });
}
