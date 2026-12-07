import prisma from '@/lib/db';
import ghlService from '@/lib/ghl';

// Read-only admin tools for the MCP connector. Nothing here charges, refunds or changes data, and
// nothing returns card tokens, access tokens or keys (fields are selected explicitly).

type Args = Record<string, unknown>;
type Tool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  run: (args: Args) => Promise<unknown>;
};

const num = (v: unknown, def: number, max: number) => Math.min(max, Math.max(1, Number(v) || def));
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const since = (hours: unknown, def: number) => new Date(Date.now() - num(hours, def, 24 * 90) * 3600_000);

const TX_FIELDS = {
  id: true, createdAt: true, updatedAt: true, status: true, mode: true, amount: true, currency: true,
  ghlTransactionId: true, ghlInvoiceId: true, ghlSubscriptionId: true, ghlContactId: true, ghlScheduleId: true,
  iposRrn: true, subscriptionId: true, merchant: { select: { ghlLocationId: true } },
} as const;

const CARD_FIELDS = {
  id: true, ghlContactId: true, cardType: true, last4: true, expiry: true, disabledAt: true, disabledReason: true,
  createdAt: true, updatedAt: true, merchant: { select: { ghlLocationId: true } },
} as const;

/**
 * The location to ask GHL with. Given explicitly, or found from our own records of the invoice
 * (an automatic charge, a linked schedule, or a payment), or the only connected location.
 */
async function merchantFor(locationId: unknown, invoiceId?: string) {
  const id = str(locationId);
  if (id) return prisma.merchantIntegration.findUnique({ where: { ghlLocationId: id } });
  if (invoiceId) {
    const known =
      (await prisma.invoiceCharge.findUnique({ where: { ghlInvoiceId: invoiceId }, select: { merchantId: true } }))?.merchantId ??
      (await prisma.invoiceSchedule.findFirst({ where: { firstInvoiceId: invoiceId }, select: { merchantId: true } }))?.merchantId ??
      (await prisma.transaction.findFirst({ where: { ghlInvoiceId: invoiceId }, select: { merchantId: true } }))?.merchantId;
    if (known) return prisma.merchantIntegration.findUnique({ where: { id: known } });
  }
  const all = await prisma.merchantIntegration.findMany({ take: 2 });
  return all.length === 1 ? all[0] : null; // only one location: no need to name it
}

async function locationHint() {
  const all = await prisma.merchantIntegration.findMany({ select: { ghlLocationId: true }, take: 20 });
  return { error: 'Which location? Pass locationId', locations: all.map((m) => m.ghlLocationId) };
}

function mask(v: any): any {
  if (Array.isArray(v)) return v.map(mask);
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v).map(([k, val]) =>
      /key|secret|token|password/i.test(k) && typeof val === 'string' ? [k, `${val.slice(0, 3)}…(${val.length})`] : [k, mask(val)]));
  }
  return v;
}

export const TOOLS: Tool[] = [
  {
    name: 'overview',
    description: 'Payment overview across all locations: paid totals for 24 h and 7 days, active subscriptions, failed renewals, stuck pending payments, recurring-invoice charges needing attention, and problems logged in the last 24 h.',
    inputSchema: { type: 'object', properties: {} },
    run: async () => {
      const now = Date.now();
      const total = async (hours: number) => {
        const [paid, failed] = await Promise.all([
          prisma.transaction.aggregate({ where: { status: 'SUCCESS', createdAt: { gte: new Date(now - hours * 3600_000) } }, _count: true, _sum: { amount: true } }),
          prisma.transaction.count({ where: { status: 'FAILED', createdAt: { gte: new Date(now - hours * 3600_000) } } }),
        ]);
        return { payments: paid._count, amount: paid._sum.amount ?? 0, failed };
      };
      const [day, week, activeSubscriptions, failedRenewals, stuckPending, invoiceCharges, problems] = await Promise.all([
        total(24), total(24 * 7),
        prisma.subscription.count({ where: { status: { in: ['active', 'trialing'] } } }),
        prisma.subscription.findMany({
          where: { OR: [{ status: 'unpaid' }, { status: { in: ['active', 'trialing'] }, failedAttempts: { gt: 0 } }] },
          select: { id: true, ghlSubscriptionId: true, status: true, failedAttempts: true, lastError: true, nextChargeAt: true, amount: true },
          take: 20,
        }),
        prisma.transaction.findMany({
          where: { status: 'PENDING', createdAt: { lte: new Date(now - 3600_000), gte: new Date(now - 7 * 86400_000) } },
          select: TX_FIELDS, orderBy: { createdAt: 'desc' }, take: 20,
        }),
        prisma.invoiceCharge.findMany({
          where: { OR: [{ status: { in: ['failed', 'gave_up', 'charged'] } }, { status: 'charging', updatedAt: { lte: new Date(now - 15 * 60_000) } }] },
          orderBy: { updatedAt: 'desc' }, take: 20,
        }),
        prisma.paymentEvent.findMany({ where: { ok: false, createdAt: { gte: new Date(now - 86400_000) } }, orderBy: { createdAt: 'desc' }, take: 20 }),
      ]);
      return { now: new Date(now).toISOString(), last24h: day, last7d: week, activeSubscriptions, failedRenewals, stuckPending, invoiceChargesNeedingAttention: invoiceCharges, problemsLast24h: problems };
    },
  },
  {
    name: 'get_events',
    description: 'The payment event log, newest first: checkout starts, verify answers, iPOSpays webhooks, card saves, charges, GHL webhooks, cron runs, recurring-invoice charges, admin actions. Filter by type (exact, or a prefix ending in "." like "invoice."), success, text in the message, transaction or subscription.',
    inputSchema: {
      type: 'object',
      properties: {
        hours: { type: 'number', description: 'How far back, in hours (default 24)' },
        type: { type: 'string', description: 'Event type, e.g. "charge", "verify", or a prefix like "invoice."' },
        ok: { type: 'boolean', description: 'Only successes (true) or only problems (false)' },
        search: { type: 'string', description: 'Text the message contains (case-insensitive)' },
        id: { type: 'string', description: 'A transaction, subscription, GHL transaction or GHL subscription id' },
        limit: { type: 'number', description: 'Max events (default 100, max 500)' },
      },
    },
    run: async (a) => {
      const type = str(a.type);
      const id = str(a.id);
      const events = await prisma.paymentEvent.findMany({
        where: {
          createdAt: { gte: since(a.hours, 24) },
          ...(type ? (type.endsWith('.') ? { type: { startsWith: type } } : { type }) : {}),
          ...(typeof a.ok === 'boolean' ? { ok: a.ok } : {}),
          ...(str(a.search) ? { message: { contains: str(a.search), mode: 'insensitive' as const } } : {}),
          ...(id ? { OR: [{ transactionId: id }, { subscriptionId: id }, { ghlTransactionId: id }, { ghlSubscriptionId: id }] } : {}),
        },
        orderBy: { createdAt: 'desc' },
        take: num(a.limit, 100, 500),
      });
      return { now: new Date().toISOString(), count: events.length, events };
    },
  },
  {
    name: 'list_transactions',
    description: 'Payments recorded by the app (one-time payments, subscription first payments, renewals, invoice auto-charges, add-card validations), newest first. Amounts are in dollars.',
    inputSchema: {
      type: 'object',
      properties: {
        hours: { type: 'number', description: 'How far back, in hours (default 168)' },
        status: { type: 'string', enum: ['SUCCESS', 'PENDING', 'FAILED', 'REFUNDED'] },
        mode: { type: 'string', enum: ['payment', 'subscription', 'renewal', 'invoice', 'setup'] },
        contactId: { type: 'string', description: 'GHL contact id' },
        limit: { type: 'number', description: 'Max rows (default 50, max 300)' },
      },
    },
    run: async (a) => ({
      transactions: await prisma.transaction.findMany({
        where: {
          createdAt: { gte: since(a.hours, 168) },
          ...(str(a.status) ? { status: str(a.status) } : {}),
          ...(str(a.mode) ? { mode: str(a.mode) } : {}),
          ...(str(a.contactId) ? { ghlContactId: str(a.contactId) } : {}),
        },
        select: TX_FIELDS, orderBy: { createdAt: 'desc' }, take: num(a.limit, 50, 300),
      }),
    }),
  },
  {
    name: 'get_transaction',
    description: 'One payment with every event logged for it. Accepts our transaction id, the GHL transaction id, the iPOSpays RRN, or the iPOSpays reference (our id without dashes).',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    run: async (a) => {
      const id = str(a.id) || '';
      const dashed = /^[0-9a-f]{32}$/i.test(id) ? id.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5') : id;
      const txs = await prisma.transaction.findMany({
        where: { OR: [{ id: dashed }, { ghlTransactionId: id }, { iposRrn: id }] },
        select: TX_FIELDS, orderBy: { createdAt: 'desc' }, take: 10,
      });
      const ids = txs.map((t) => t.id);
      const ghlIds = txs.map((t) => t.ghlTransactionId).filter(Boolean) as string[];
      const events = await prisma.paymentEvent.findMany({
        where: { OR: [{ transactionId: { in: ids } }, { ghlTransactionId: { in: ghlIds } }] },
        orderBy: { createdAt: 'asc' }, take: 200,
      });
      return { transactions: txs, events };
    },
  },
  {
    name: 'list_subscriptions',
    description: 'Subscriptions the app bills (GHL does not bill custom-provider subscriptions), with next charge, failed tries and the card (brand and last 4).',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['active', 'trialing', 'unpaid', 'canceled', 'expired'] },
        contactId: { type: 'string' },
        id: { type: 'string', description: 'Our id or the GHL subscription id' },
      },
    },
    run: async (a) => ({
      subscriptions: await prisma.subscription.findMany({
        where: {
          ...(str(a.status) ? { status: str(a.status) } : {}),
          ...(str(a.contactId) ? { ghlContactId: str(a.contactId) } : {}),
          ...(str(a.id) ? { OR: [{ id: str(a.id) }, { ghlSubscriptionId: str(a.id) }] } : {}),
        },
        orderBy: { updatedAt: 'desc' }, take: 100,
        select: {
          id: true, ghlSubscriptionId: true, ghlContactId: true, status: true, amount: true, currency: true,
          interval: true, intervalCount: true, totalCycles: true, cyclesCharged: true, nextChargeAt: true,
          failedAttempts: true, lastError: true, createdAt: true, updatedAt: true,
          merchant: { select: { ghlLocationId: true } },
          paymentMethod: { select: { id: true, cardType: true, last4: true, disabledAt: true } },
        },
      }),
    }),
  },
  {
    name: 'list_invoice_charges',
    description: 'Recurring-invoice automatic charges (GHL never charges custom providers for recurring invoices, so the app charges each new invoice of a linked Customer Card auto-pay schedule and records it in GHL), plus the linked schedules.',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['charging', 'charged', 'recorded', 'failed', 'gave_up', 'skipped'] },
        invoiceId: { type: 'string', description: 'GHL invoice id or invoice number' },
        limit: { type: 'number', description: 'Max charges (default 50, max 300)' },
      },
    },
    run: async (a) => {
      const inv = str(a.invoiceId);
      const [charges, schedules] = await Promise.all([
        prisma.invoiceCharge.findMany({
          where: { ...(str(a.status) ? { status: str(a.status) } : {}), ...(inv ? { OR: [{ ghlInvoiceId: inv }, { invoiceNumber: inv }] } : {}) },
          orderBy: { createdAt: 'desc' }, take: num(a.limit, 50, 300),
        }),
        prisma.invoiceSchedule.findMany({ orderBy: { createdAt: 'desc' }, take: 100 }),
      ]);
      return { charges, linkedSchedules: schedules };
    },
  },
  {
    name: 'list_saved_cards',
    description: 'Saved cards per GHL contact: brand, last 4, expiry and whether iPOSpays rejected the card. Never returns card tokens.',
    inputSchema: { type: 'object', properties: { contactId: { type: 'string' } } },
    run: async (a) => ({
      cards: await prisma.paymentMethod.findMany({
        where: str(a.contactId) ? { ghlContactId: str(a.contactId) } : undefined,
        select: CARD_FIELDS, orderBy: { updatedAt: 'desc' }, take: 200,
      }),
    }),
  },
  {
    name: 'list_locations',
    description: 'GHL locations (sub-accounts) connected to the app, with whether GHL tokens and an iPOSpays TPN are set (values are never returned).',
    inputSchema: { type: 'object', properties: {} },
    run: async () => {
      const rows = await prisma.merchantIntegration.findMany({ orderBy: { createdAt: 'asc' } });
      return {
        locations: rows.map((m) => ({
          id: m.id, ghlLocationId: m.ghlLocationId, createdAt: m.createdAt,
          hasGhlToken: !!m.ghlAccessToken, hasRefreshToken: !!m.ghlRefreshToken,
          hasTpn: !!m.iposTpn, hasIposAuthToken: !!m.iposAuthToken,
        })),
      };
    },
  },
  {
    name: 'get_ghl_invoice',
    description: "What GHL itself returns for an invoice, and the recurring schedule that created it (autoPayment, rrule, its invoices). locationId may be omitted: it is found from the app's records of the invoice.",
    inputSchema: {
      type: 'object',
      properties: { invoiceId: { type: 'string' }, locationId: { type: 'string' } },
      required: ['invoiceId'],
    },
    run: async (a) => {
      const invoiceId = str(a.invoiceId) || '';
      const merchant = await merchantFor(a.locationId, invoiceId);
      if (!merchant) return locationHint();
      const alt = `altId=${encodeURIComponent(merchant.ghlLocationId)}&altType=location`;
      const invoice = await ghlService.apiRaw(merchant.id, `/invoices/${encodeURIComponent(invoiceId)}?${alt}`);
      const body: any = invoice.body;
      let schedule: unknown = null;
      if (body?.scheduleId) {
        const list = await ghlService.apiRaw(merchant.id, `/invoices/schedule?${alt}&limit=100&offset=0`);
        schedule = ((list.body as any)?.schedules ?? []).find((s: any) => s?._id === body.scheduleId) ?? { status: list.status, note: 'schedule not in the first 100' };
      }
      return { locationId: merchant.ghlLocationId, invoice: { status: invoice.status, body: mask(body) }, schedule: mask(schedule) };
    },
  },
  {
    name: 'get_ghl_provider_config',
    description: "The iPOSpays payment-provider config GHL has for a location (live/test settings, created date). Keys are masked. locationId may be omitted when only one location is connected.",
    inputSchema: { type: 'object', properties: { locationId: { type: 'string' } } },
    run: async (a) => {
      const merchant = await merchantFor(a.locationId);
      if (!merchant) return locationHint();
      const res = await ghlService.apiRaw(merchant.id, `/payments/custom-provider/connect?locationId=${encodeURIComponent(merchant.ghlLocationId)}`);
      return { locationId: merchant.ghlLocationId, status: res.status, config: mask(res.body) };
    },
  },
];
