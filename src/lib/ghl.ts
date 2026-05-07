export interface GhlWebhookPayload {
  event: 'subscription.charged' | 'subscription.trialing' | 'subscription.active' | 'subscription.updated' | 'payment.captured';
  chargeId: string;
  ghlTransactionId: string;
  locationId: string;
  apiKey: string;
  chargeSnapshot: {
    status: 'succeeded' | 'failed' | 'pending';
    amount: number; // minor units (cents)
    chargeId: string;
    chargedAt: number; // unix timestamp
  };
}

class GhlService {
  private webhookUrl = 'https://backend.leadconnectorhq.com/payments/custom-provider/webhook';

  async sendWebhook(payload: GhlWebhookPayload) {
    console.log(`Sending GHL Webhook: ${payload.event} for tx: ${payload.ghlTransactionId}`);
    
    try {
      const response = await fetch(this.webhookUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        const error = await response.json();
        console.error('GHL Webhook Error:', error);
        return false;
      }

      console.log('✅ GHL Webhook sent successfully');
      return true;
    } catch (err) {
      console.error('Failed to send GHL Webhook:', err);
      return false;
    }
  }
}

export default new GhlService();
