import { NextResponse } from 'next/server';
import { authServerMetadata } from '@/lib/mcp/oauth';

// OAuth authorization-server metadata (the app is its own authorization server)
export function GET() {
  return NextResponse.json(authServerMetadata(), { headers: { 'Access-Control-Allow-Origin': '*' } });
}
