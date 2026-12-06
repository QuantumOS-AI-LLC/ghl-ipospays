import { NextResponse } from 'next/server';
import { adminForToken, appUrl } from '@/lib/mcp/oauth';
import { TOOLS } from '@/lib/mcp/tools';

// Read-only MCP server for the admin (Streamable HTTP, JSON responses, stateless). Sign-in is OAuth
// (see src/lib/mcp/oauth.ts): add https://<app>/api/mcp as a custom connector in Claude, then approve
// it in the admin portal. Tools are in src/lib/mcp/tools.ts.

export const maxDuration = 60;

const VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

type Rpc = { jsonrpc?: string; id?: string | number | null; method?: string; params?: any };

function unauthorized() {
  return new NextResponse(JSON.stringify({ error: 'unauthorized' }), {
    status: 401,
    headers: {
      'Content-Type': 'application/json',
      'WWW-Authenticate': `Bearer resource_metadata="${appUrl()}/.well-known/oauth-protected-resource"`,
    },
  });
}

async function handle(msg: Rpc) {
  const reply = (result: unknown) => ({ jsonrpc: '2.0', id: msg.id ?? null, result });
  const fail = (code: number, message: string) => ({ jsonrpc: '2.0', id: msg.id ?? null, error: { code, message } });

  switch (msg.method) {
    case 'initialize': {
      const asked = msg.params?.protocolVersion;
      return reply({
        protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'ipospays-admin', version: '1.0.0' },
        instructions:
          'Read-only view of the GHL ↔ iPOSpays payment app: event log, payments, subscriptions, recurring-invoice auto-charges, saved cards (brand/last 4) and GHL invoice/provider data. Start with overview or get_events. Times are UTC; amounts are dollars.',
      });
    }
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({ tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema, annotations: { readOnlyHint: true } })) });
    case 'tools/call': {
      const tool = TOOLS.find((t) => t.name === msg.params?.name);
      if (!tool) return fail(-32602, `Unknown tool: ${msg.params?.name}`);
      try {
        const out = await tool.run(msg.params?.arguments ?? {});
        return reply({ content: [{ type: 'text', text: JSON.stringify(out, null, 1) }] });
      } catch (err: any) {
        return reply({ content: [{ type: 'text', text: `Error: ${err?.message || err}` }], isError: true });
      }
    }
    default:
      return fail(-32601, `Method not found: ${msg.method}`);
  }
}

export async function POST(request: Request) {
  const admin = await adminForToken(request.headers.get('authorization'));
  if (!admin) return unauthorized();

  const body = await request.json().catch(() => null);
  if (!body) return NextResponse.json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, { status: 400 });

  const messages: Rpc[] = Array.isArray(body) ? body : [body];
  const requests = messages.filter((m) => m && m.id !== undefined && m.method);
  // Notifications and responses only (e.g. notifications/initialized): accepted, no body
  if (!requests.length) return new NextResponse(null, { status: 202 });

  const results = await Promise.all(requests.map(handle));
  return NextResponse.json(Array.isArray(body) ? results : results[0]);
}

export async function GET(request: Request) {
  // No server-sent stream: this server only answers POSTs
  const admin = await adminForToken(request.headers.get('authorization'));
  if (!admin) return unauthorized();
  return new NextResponse(null, { status: 405, headers: { Allow: 'POST' } });
}

export async function DELETE() {
  return new NextResponse(null, { status: 405, headers: { Allow: 'POST' } });
}
