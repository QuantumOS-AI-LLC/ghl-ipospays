import { NextResponse } from 'next/server';
import { resourceMetadata } from '@/lib/mcp/oauth';

// OAuth protected-resource metadata for the admin MCP connector (/api/mcp)
export function GET() {
  return NextResponse.json(resourceMetadata(), { headers: { 'Access-Control-Allow-Origin': '*' } });
}
