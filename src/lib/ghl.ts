import prisma from '@/lib/db';
import { logEvent } from '@/lib/events';

const API = 'https://services.leadconnectorhq.com';

// The apiKey we register with GHL in the provider config (settings route). GHL sends it back on
// every queryUrl call, and our webhooks to GHL must include it. Set GHL_PROVIDER_API_KEY to a long
// random value and re-save each location's settings to rotate it.
export const PROVIDER_API_KEY = process.env.GHL_PROVIDER_API_KEY || 'internal-secret-key';

// The fallback value is public (it is in this repo), so it must never authorize anything.
// Incoming requests that read saved cards, move money or refund are refused until a private
// GHL_PROVIDER_API_KEY is set and each location's settings have been re-saved.
export const PROVIDER_KEY_IS_PRIVATE =
  !!process.env.GHL_PROVIDER_API_KEY && process.env.GHL_PROVIDER_API_KEY !== 'internal-secret-key';

export function isTrustedProviderKey(given: unknown): boolean {
  return PROVIDER_KEY_IS_PRIVATE && typeof given === 'string' && given === PROVIDER_API_KEY;
}

export type GhlWebhookEvent =
  | 'payment.captured'
  | 'subscription.charged'
  | 'subscription.trialing'
  | 'subscription.active'
  | 'subscription.updated';

export interface GhlChargeSnapshot {
  status: 'succeeded' | 'failed' | 'pending';
  amount: number; // minor units (cents)
  chargeId: string;
  chargedAt: number; // unix seconds
}

export interface GhlSubscriptionSnapshot {
  id: string;
  status: 'trialing' | 'active' | 'expired' | 'canceled' | 'unpaid' | 'pending';
  trialEnd?: number;
  createdAt: number; // unix seconds
  nextCharge?: number; // unix seconds
}

export interface GhlWebhookPayload {
  event: GhlWebhookEvent;
  locationId: string;
  apiKey?: string;
  chargeId?: string;
  ghlTransactionId?: string;
  ghlSubscriptionId?: string;
  chargeSnapshot?: GhlChargeSnapshot;
  subscriptionSnapshot?: GhlSubscriptionSnapshot;
}

export interface Recurring {
  interval: 'day' | 'week' | 'month' | 'year';
  intervalCount: number;
  totalCycles: number | null;
  trialDays: number;
}

const INTERVALS = ['day', 'week', 'month', 'year'] as const;

// Reads the recurring settings from a GHL price object. GHL has used both `recurring.interval`
// and flat fields over time, so check the common shapes.
export function parseRecurring(price: any): Recurring | null {
  if (!price || typeof price !== 'object') return null;
  const r = price.recurring ?? price;
  const interval = String(r.interval ?? '').toLowerCase().replace(/s$/, '').replace(/ly$/, '');
  const fixed = interval === 'dai' ? 'day' : interval;
  if (!INTERVALS.includes(fixed as Recurring['interval'])) return null;
  const count = Number(r.intervalCount ?? r.interval_count ?? 1) || 1;
  const cycles = Number(price.totalCycles ?? r.totalCycles ?? 0) || null;
  const trial = Number(price.trialPeriod ?? r.trialPeriod ?? 0) || 0;
  return { interval: fixed as Recurring['interval'], intervalCount: count, totalCycles: cycles, trialDays: trial };
}

class GhlService {
  private webhookUrl = `${API}/payments/custom-provider/webhook`;

  async sendWebhook(payload: GhlWebhookPayload) {
    const body = { ...payload, apiKey: payload.apiKey || PROVIDER_API_KEY };
    console.log(`Sending GHL Webhook: ${body.event} (tx ${body.ghlTransactionId ?? '-'}, sub ${body.ghlSubscriptionId ?? '-'})`);
    try {
      const response = await fetch(this.webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const text = await response.text().catch(() => '');
      await logEvent({
        type: 'ghl.webhook',
        ok: response.ok,
        message: `${body.event} -> HTTP ${response.status}${response.ok ? '' : `: ${text.slice(0, 300)}`}`,
        locationId: body.locationId,
        ghlTransactionId: body.ghlTransactionId,
        ghlSubscriptionId: body.ghlSubscriptionId,
        data: { event: body.event, chargeId: body.chargeId, chargeSnapshot: body.chargeSnapshot, subscriptionSnapshot: body.subscriptionSnapshot },
      });
      if (!response.ok) {
        console.error('GHL Webhook Error:', response.status, text);
        return false;
      }
      return true;
    } catch (err: any) {
      console.error('Failed to send GHL Webhook:', err);
      await logEvent({ type: 'ghl.webhook', ok: false, message: `${body.event}: ${err?.message}`, locationId: body.locationId, ghlSubscriptionId: body.ghlSubscriptionId });
      return false;
    }
  }

  // Location access token, refreshed when GHL rejects it (tokens last about a day).
  async accessToken(merchantId: string, forceRefresh = false): Promise<string | null> {
    const m = await prisma.merchantIntegration.findUnique({ where: { id: merchantId } });
    if (!m) return null;
    if (m.ghlAccessToken && !forceRefresh) return m.ghlAccessToken;
    if (!m.ghlRefreshToken) return m.ghlAccessToken ?? null;

    const res = await fetch(`${API}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: process.env.GHL_CLIENT_ID || '',
        client_secret: process.env.GHL_CLIENT_SECRET || '',
        grant_type: 'refresh_token',
        refresh_token: m.ghlRefreshToken,
        user_type: 'Location',
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.access_token) {
      console.error('GHL token refresh failed:', res.status, data?.message ?? data?.error);
      await logEvent({ type: 'ghl.token_refresh', ok: false, message: `HTTP ${res.status}: ${data?.message ?? data?.error ?? ''}`, locationId: m.ghlLocationId });
      return null;
    }
    await prisma.merchantIntegration.update({
      where: { id: m.id },
      data: { ghlAccessToken: data.access_token, ghlRefreshToken: data.refresh_token ?? m.ghlRefreshToken },
    });
    return data.access_token;
  }

  private async apiGet(merchantId: string, path: string, version = '2021-07-28') {
    for (const refresh of [false, true]) {
      const token = await this.accessToken(merchantId, refresh);
      if (!token) return null;
      const res = await fetch(`${API}${path}`, {
        headers: { Authorization: `Bearer ${token}`, Version: version, Accept: 'application/json' },
      });
      if (res.status === 401 && !refresh) continue;
      if (!res.ok) {
        console.error(`GHL GET ${path} failed:`, res.status, await res.text().catch(() => ''));
        return null;
      }
      return res.json();
    }
    return null;
  }

  // Raw GHL GET for troubleshooting: returns the HTTP status and body as GHL sent them.
  async apiRaw(merchantId: string, path: string, version = '2021-07-28') {
    for (const refresh of [false, true]) {
      const token = await this.accessToken(merchantId, refresh);
      if (!token) return { status: 0, body: 'No GHL token for this location (reinstall the app)' };
      const res = await fetch(`${API}${path}`, {
        headers: { Authorization: `Bearer ${token}`, Version: version, Accept: 'application/json' },
      });
      if (res.status === 401 && !refresh) continue;
      const text = await res.text().catch(() => '');
      let body: unknown = text;
      try { body = JSON.parse(text); } catch {}
      return { status: res.status, body };
    }
    return { status: 401, body: 'Unauthorized' };
  }

  // GHL POST with the location token (refreshed once on 401); returns status and body as sent.
  async apiPost(merchantId: string, path: string, payload: unknown, version = '2021-07-28') {
    for (const refresh of [false, true]) {
      const token = await this.accessToken(merchantId, refresh);
      if (!token) return { status: 0, body: 'No GHL token for this location' as unknown };
      const res = await fetch(`${API}${path}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, Version: version, Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (res.status === 401 && !refresh) continue;
      const text = await res.text().catch(() => '');
      let body: unknown = text;
      try { body = JSON.parse(text); } catch {}
      return { status: res.status, body };
    }
    return { status: 401, body: 'Unauthorized' as unknown };
  }

  /**
   * True when the invoice was generated by a recurring schedule whose auto-pay uses the
   * "Customer Card" (the card the customer pays the first invoice with). GHL's payment request
   * doesn't say this; the invoice (scheduleType/scheduleId) and its schedule (autoPayment) do.
   * Needs invoices.readonly + invoices/schedule.readonly. Fails closed (false) within ~4s.
   */
  async invoiceAutoPay(merchantId: string, locationId: string, invoiceId: string) {
    const alt = `altId=${encodeURIComponent(locationId)}&altType=location`;
    const work = (async () => {
      const inv: any = (await this.apiRaw(merchantId, `/invoices/${encodeURIComponent(invoiceId)}?${alt}`)).body;
      if (inv?.scheduleType !== 'recurring' || !inv?.scheduleId) return { autoPay: false, reason: 'not recurring' };
      let sched: any = null;
      const one = await this.apiRaw(merchantId, `/invoices/schedule/${encodeURIComponent(inv.scheduleId)}?${alt}`);
      if (one.status === 200) sched = (one.body as any)?.schedule ?? one.body;
      if (!sched?.autoPayment) {
        const list: any = (await this.apiRaw(merchantId, `/invoices/schedule?${alt}&limit=100&offset=0`)).body;
        sched = (list?.schedules ?? []).find((s: any) => s?._id === inv.scheduleId) ?? sched;
      }
      const ap = sched?.autoPayment;
      const autoPay = ap?.enable === true && ap?.type === 'customer_card';
      return { autoPay, reason: ap ? `autoPayment ${ap.enable ? 'on' : 'off'} (${ap.type})` : 'no autoPayment on schedule', scheduleId: inv.scheduleId };
    })().catch((e) => ({ autoPay: false, reason: `lookup failed: ${e?.message || e}` }));
    const timeout = new Promise<{ autoPay: boolean; reason: string; scheduleId?: string }>((r) => setTimeout(() => r({ autoPay: false, reason: 'lookup timed out' }), 4000));
    return Promise.race([work, timeout]);
  }

  // Billing interval for a recurring price (needs the products/prices.readonly scope).
  async priceRecurring(merchantId: string, locationId: string, productId: string, priceId: string) {
    const data = await this.apiGet(
      merchantId,
      `/products/${encodeURIComponent(productId)}/price/${encodeURIComponent(priceId)}?locationId=${encodeURIComponent(locationId)}`,
    );
    return parseRecurring(data?.price ?? data);
  }
}

export default new GhlService();
