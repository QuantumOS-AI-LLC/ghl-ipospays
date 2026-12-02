import forge from 'node-forge';
import { toIposRef } from '@/lib/transactions';

interface IposTransactionResponse {
  status: string;
  rrn?: string;
  transactionReferenceId?: string;
  errorMsg?: string;
}

// iPOSpays wraps hosted-page results differently per endpoint: iposhpresponse / iposHPResponse,
// sometimes inside "data", sometimes as a JSON string or a list. Find the object that carries
// the result (the one with responseCode).
export function unwrapHp(body: any, depth = 0): any {
  if (depth > 6 || body == null) return body;
  if (typeof body === 'string') {
    const t = body.trim();
    if (t.startsWith('{') || t.startsWith('[')) {
      try { return unwrapHp(JSON.parse(t), depth + 1); } catch { return body; }
    }
    return body;
  }
  if (Array.isArray(body)) {
    for (const item of body) {
      const found = unwrapHp(item, depth + 1);
      if (found && typeof found === 'object' && 'responseCode' in found) return found;
    }
    return body[0] ?? body;
  }
  if (typeof body !== 'object') return body;
  if ('responseCode' in body || 'ResponseCode' in body) {
    return 'responseCode' in body ? body : { ...body, responseCode: body.ResponseCode };
  }
  for (const [k, v] of Object.entries(body)) {
    if (/^iposhpresponse$/i.test(k) || /^(data|result|response|transactionResponse)$/i.test(k)) {
      const found = unwrapHp(v, depth + 1);
      if (found && typeof found === 'object' && 'responseCode' in found) return found;
    }
  }
  return body.iposhpresponse ?? body.iposHPResponse ?? body.IposHPResponse ?? body;
}

// Copy of an iPOSpays reply that is safe to log: drops token-like values, keeps the shape.
export function safeShape(body: any, depth = 0): any {
  if (depth > 5 || body == null) return body;
  if (typeof body === 'string') return body.length > 300 ? body.slice(0, 300) + '…' : body;
  if (Array.isArray(body)) return body.slice(0, 5).map((v) => safeShape(v, depth + 1));
  if (typeof body !== 'object') return body;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(body)) {
    out[k] = /token|secret|key|auth|card(number)?$|ccnumber/i.test(k) ? '[redacted]' : safeShape(v, depth + 1);
  }
  return out;
}

// Card details a successful hosted-page payment returns (token is a vault reference, not card data).
export function savedCardFrom(statusData: any) {
  const hp = unwrapHp(statusData);
  const token = hp?.cardToken;
  if (!token || token === 'none') return null;
  return {
    cardToken: String(token),
    cardType: hp?.cardType ? String(hp.cardType) : null,
    last4: hp?.cardLast4Digit ? String(hp.cardLast4Digit).slice(-4) : null,
    expiry: hp?.cardExpiry || hp?.expiryDate ? String(hp.cardExpiry || hp.expiryDate) : null,
  };
}

class IposPaysService {
  private apiKey: string;
  private secretKey: string;
  private publicKey: string;
  private directToken: string;
  private baseUrl: string;
  private authUrl: string;
  private hppBaseUrl: string;
  private hppQueryUrl: string;
  private cachedToken: string | null = null;
  private tokenExpiry: number | null = null;

  constructor() {
    this.apiKey = process.env.IPOSPAYS_API_KEY || '';
    this.secretKey = process.env.IPOSPAYS_SECRET_KEY || '';
    this.publicKey = process.env.IPOSPAYS_PUBLIC_KEY || '';
    this.directToken = process.env.IPOSPAYS_AUTH_TOKEN || '';
    
    const isProd = process.env.NODE_ENV === 'production';
    this.baseUrl = 'https://payment.ipospays.com/api/v3';
    this.authUrl = 'https://auth.ipospays.com/v1/authenticate-token';
    
    // HPP URLs
    this.hppBaseUrl = 'https://payment.ipospays.com/api/v1'; // Production URL per sample curl
    this.hppQueryUrl = 'https://api.ipospays.com/v1';
  }

  async getAuthToken(): Promise<string> {
    // If a direct token is provided in .env, use it immediately
    if (this.directToken) {
      return this.directToken;
    }

    if (this.cachedToken && this.tokenExpiry && Date.now() < this.tokenExpiry) {
      return this.cachedToken;
    }

    try {
      const response = await fetch(this.authUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          apiKey: this.apiKey,
          secretKey: this.secretKey,
          scope: 'PaymentTokenization',
        }),
      });

      const data = await response.json();

      if (!response.ok || !data.token) {
        throw new Error('Failed to authenticate with iPOSpays');
      }

      this.cachedToken = data.token;
      this.tokenExpiry = Date.now() + 23 * 60 * 60 * 1000;

      return this.cachedToken as string;
    } catch (error) {
      console.error('iPOSpays Auth Error:', error);
      throw error;
    }
  }

  encryptCardData(cardNumber: string, expiry: string, cvv: string): string | null {
    // If no public key is provided, we return null to indicate raw data should be used
    if (!this.publicKey) {
      return null;
    }

    try {
      const cardObj = JSON.stringify({
        ccNumber: cardNumber.replace(/\s+/g, ''),
        ccExpiry: expiry.replace(/\//g, ''), // Expecting MMYY
        ccCvv: cvv,
      });

      const publicKey = forge.pki.publicKeyFromPem(this.formatPublicKey(this.publicKey));
      const encrypted = publicKey.encrypt(cardObj, 'RSA-OAEP', {
        md: forge.md.sha256.create(),
        mgf1: {
          md: forge.md.sha256.create(),
        },
      });

      return forge.util.encode64(encrypted);
    } catch (err) {
      console.error('Encryption Error:', err);
      return null;
    }
  }

  private formatPublicKey(key: string): string {
    if (key.includes('BEGIN PUBLIC KEY')) return key;
    return `-----BEGIN PUBLIC KEY-----\n${key}\n-----END PUBLIC KEY-----`;
  }

  /**
   * HPP: getHostedPaymentPage API
   * Retrieves the URL for the hosted payment page.
   */
  async getHostedPaymentPage(params: {
    tpn: string;
    amount: number; // in cents
    txRefId: string;
    returnUrl: string;
    cancelUrl?: string;
    failureUrl?: string;
    customerEmail?: string;
    customerName?: string;
    merchantName?: string;
    description?: string;
    authToken?: string;
    // Ask iPOSpays to save the card and return a reusable token (needed for subscriptions)
    requestCardToken?: boolean;
  }) {
    const token = params.authToken || await this.getAuthToken();

    const sanitizedTxRefId = toIposRef(params.txRefId);
    
    const payload = {
      merchantAuthentication: {
        merchantId: params.tpn.toString(), // Use TPN as merchantId per sample curl
        transactionReferenceId: sanitizedTxRefId,
      },
      transactionRequest: {
        transactionType: 1, // SALE
        amount: Math.round(params.amount * 100).toString(), // Must be integer cents as a string
        tipsInputPrompt: false,
        calculateTax: false,
        calculateFee: false,
        requestCardToken: !!params.requestCardToken,
      },
      notificationOption: {
        notifyBySMS: false,
        notifyByPOST: true,
        postAPI: `${process.env.NEXT_PUBLIC_APP_URL}/api/payments/webhook`,
        notifyByRedirect: true,
        returnUrl: params.returnUrl,
        failureUrl: params.failureUrl || params.returnUrl,
        cancelUrl: params.cancelUrl || params.returnUrl,
      },
      preferences: {
        integrationType: 1, // E-Commerce portal
        avsVerification: true,
        eReceipt: false,
        customerName: this.sanitizeName(params.customerName),
        customerEmail: this.sanitizeEmail(params.customerEmail),
        requestCardToken: !!params.requestCardToken,
      },
      personalization: {
        merchantName: params.merchantName || 'iPOSpays Payment',
        description: (params.description || 'Payment Transaction').substring(0, 50),
      }
    };

    console.log('Sending iPOSpays HPP Request:', JSON.stringify(payload, null, 2));

    const response = await fetch(`${this.hppBaseUrl}/external-payment-transaction`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'token': token,
      },
      body: JSON.stringify(payload),
    });

    const data = await response.json();
    return data;
  }

  /**
   * Hosted page that validates and saves a card without charging it ($0 card validation),
   * used when GHL asks to add a card on file. The card token is read afterwards with
   * queryPaymentStatus, like a normal payment.
   */
  async getCardValidationPage(params: {
    tpn: string;
    txRefId: string;
    returnUrl: string;
    customerEmail?: string;
    customerName?: string;
    authToken?: string;
  }) {
    // The v3 endpoint wants the token made from the API key + secret (the old merchant token is
    // refused with 401), so try that first and fall back to the merchant token.
    const tokens: string[] = [];
    if (this.apiKey && this.secretKey) {
      try { tokens.push(await this.getTransactToken()); } catch {}
    }
    for (const t of [params.authToken, this.directToken]) if (t && !tokens.includes(t)) tokens.push(t);
    const payload = {
      merchantAuthentication: {
        merchantId: params.tpn.toString(),
        transactionReferenceId: toIposRef(params.txRefId),
      },
      transactionRequest: {
        transactionType: 2, // card validation
        amount: '0',
        tipsInputPrompt: false,
        calculateTax: false,
        calculateFee: false,
        requestCardToken: true,
      },
      notificationOption: {
        notifyBySMS: false,
        notifyByPOST: true,
        postAPI: `${process.env.NEXT_PUBLIC_APP_URL}/api/payments/webhook`,
        notifyByRedirect: true,
        returnUrl: params.returnUrl,
        failureUrl: params.returnUrl,
        cancelUrl: params.returnUrl,
      },
      preferences: {
        integrationType: 1,
        avsVerification: true,
        eReceipt: false,
        customerName: this.sanitizeName(params.customerName),
        customerEmail: this.sanitizeEmail(params.customerEmail),
        requestCardToken: true,
      },
      personalization: {
        merchantName: 'iPOSpays Payment',
        description: 'Save card for future payments',
      },
    };
    let result: any = { httpStatus: 0, message: 'No iPOSpays credentials (set IPOSPAYS_API_KEY and IPOSPAYS_SECRET_KEY)' };
    for (const token of tokens) {
      const response = await fetch('https://payment.ipospays.com/api/v3/external-payment-transaction/card-validation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', token },
        body: JSON.stringify(payload),
      });
      const data = await response.json().catch(() => ({}));
      result = { httpStatus: response.status, ...data };
      if (response.status !== 401 && response.status !== 403) break;
    }
    return result;
  }

  private sanitizeName(name?: string): string {
    if (!name) return 'Valued Customer';
    // Remove numbers and special chars to check for real names
    const cleanName = name.replace(/[^a-zA-Z\s]/g, '').trim();
    if (cleanName.length < 2) return 'Valued Customer';
    return name.substring(0, 35); 
  }

  private sanitizeEmail(email?: string): string {
    if (!email) return '';
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email)) return '';
    return email.substring(0, 50);
  }

  /**
   * HPP: queryPaymentStatus API
   * Checks the status of a payment.
   */
  async queryPaymentStatus(tpn: string, txRefId: string, merchantToken?: string | null) {
    // iPOSpays' status API reads the merchant's Ecom token from the Authorization header (the
    // old code only sent a "token" header, so every lookup failed). Send both, and fall back to
    // the API-key token if the merchant token is refused.
    const url = `${this.hppQueryUrl}/queryPaymentStatus?tpn=${encodeURIComponent(tpn)}&transactionReferenceId=${toIposRef(txRefId)}`;
    const candidates: string[] = [];
    const first = merchantToken || this.directToken || (this.apiKey ? '' : await this.getAuthToken());
    if (first) candidates.push(first);
    if (this.apiKey && this.secretKey) {
      try {
        const t = await this.getTransactToken();
        if (!candidates.includes(t)) candidates.push(t);
      } catch {}
    }

    let last: { httpStatus: number; body: any } = { httpStatus: 0, body: null };
    for (const tok of candidates) {
      const response = await fetch(url, { method: 'GET', headers: { Authorization: tok, token: tok } });
      const text = await response.text().catch(() => '');
      let body: any = text;
      try { body = JSON.parse(text); } catch {}
      if (typeof body === 'string') {
        try { body = JSON.parse(body); } catch {}
      }
      last = { httpStatus: response.status, body };
      if (response.status !== 401 && response.status !== 403) break;
    }
    const hp = unwrapHp(last.body);
    // Callers read .iposHPResponse; iPOSpays may name it iposhpresponse
    const base = last.body && typeof last.body === 'object' && !Array.isArray(last.body) ? last.body : { raw: last.body };
    return { ...base, iposHPResponse: hp, httpStatus: last.httpStatus };
  }

  /**
   * Token for iPOS Transact (saved-card charges). Uses IPOSPAYS_API_KEY + IPOSPAYS_SECRET_KEY when
   * set (sent as headers, as iPOSpays' authenticate-token expects), otherwise the merchant's token.
   */
  private transactToken: { value: string; expiresAt: number } | null = null;

  async getTransactToken(fallback?: string | null): Promise<string> {
    if (this.apiKey && this.secretKey) {
      if (this.transactToken && this.transactToken.expiresAt > Date.now() + 120_000) {
        return this.transactToken.value;
      }
      const res = await fetch(this.authUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apiKey: this.apiKey,
          secretKey: this.secretKey,
          TokenExpiryMinutes: '720',
        },
      });
      const data = await res.json().catch(() => ({}));
      const tok = data?.token ?? data?.data?.token;
      if (!res.ok || !tok) throw new Error(`iPOSpays authentication failed (${res.status})`);
      this.transactToken = { value: tok, expiresAt: Date.now() + 720 * 60_000 };
      return tok;
    }
    const tok = fallback || this.directToken;
    if (!tok) throw new Error('No iPOSpays credentials for saved-card charges (set IPOSPAYS_API_KEY and IPOSPAYS_SECRET_KEY)');
    return tok;
  }

  /**
   * Charges a card token saved by an earlier hosted-page payment (no customer present).
   * Returns approved=true only for iPOSpays responseCode 200.
   */
  async chargeCardToken(params: {
    tpn: string;
    amountCents: number;
    txRefId: string;
    cardToken: string;
    authToken?: string | null;
    customerName?: string;
    customerEmail?: string;
  }) {
    const token = await this.getTransactToken(params.authToken);
    const payload = {
      merchantAuthentication: {
        merchantId: params.tpn.toString(),
        transactionReferenceId: toIposRef(params.txRefId),
      },
      transactionRequest: {
        transactionType: 1, // Sale
        amount: String(Math.round(params.amountCents)),
        cardToken: params.cardToken,
        applySteamSettingTipFeeTax: false,
      },
      preferences: {
        eReceipt: !!params.customerEmail,
        customerName: params.customerName ? this.sanitizeName(params.customerName) : '',
        customerEmail: this.sanitizeEmail(params.customerEmail),
        customerMobile: '',
        requestCardToken: false,
      },
    };

    const response = await fetch(`${this.baseUrl}/iposTransact`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', token },
      body: JSON.stringify(payload),
    });
    const data = await response.json().catch(() => ({}));
    const hp = unwrapHp(data);
    const errors = Array.isArray(data?.errors) && data.errors.length
      ? data.errors.map((e: any) => [e.field, e.message].filter(Boolean).join(': ')).join('; ')
      : undefined;
    const approved = response.ok && !errors && Number(hp?.responseCode) === 200;
    return {
      approved,
      httpStatus: response.status,
      responseCode: hp?.responseCode,
      message: errors || hp?.errResponseMessage || hp?.responseMessage || (approved ? 'Approved' : 'Declined'),
      rrn: hp?.rrn as string | undefined,
      transactionId: hp?.transactionId as string | undefined,
      amountCents: Number(hp?.totalAmount ?? hp?.amount ?? params.amountCents),
    };
  }

  async processSale(params: {
    merchantId: string;
    tpn: string;
    amount: number; // in cents
    txRefId: string;
    cardData: {
       number: string;
       expiry: string;
       cvv: string;
    };
    customerEmail?: string;
    customerName?: string;
  }): Promise<IposTransactionResponse> {
    const token = await this.getAuthToken();

    // Official V3 Structure
    const payload = {
      merchantAuthentication: {
        merchantId: process.env.IPOSPAYS_MERCHANT_CODE, // Using Merchant Code here
        tpn: process.env.IPOSPAYS_TEST_TPN,
        transactionReferenceId: params.txRefId,
      },
      transactionRequest: {
        transactionType: 1, // Sale
        amount: params.amount, // Sending as pure integer (e.g. 100)
        cardData: {
          ccNumber: params.cardData.number.replace(/\s+/g, ''),
          ccExpiry: params.cardData.expiry.replace(/\//g, ''),
          ccCvv: params.cardData.cvv
        }
      }
    };

    const response = await fetch(`${this.baseUrl}/iposTransact`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify(payload),
    });

    return await response.json();
  }

  async processRefund(params: {
    merchantId: string;
    amount: number;
    txRefId: string;
    rrn: string;
  }): Promise<IposTransactionResponse> {
    const token = await this.getAuthToken();

    const payload = {
      merchantAuthentication: {
        merchantId: process.env.IPOSPAYS_MERCHANT_ID,
        tpn: process.env.IPOSPAYS_TEST_TPN,
        token: token,
        transactionReferenceId: params.txRefId,
      },
      transactionRequest: {
        transactionType: 3, // Refund
        amount: params.amount,
        rrn: params.rrn,
      }
    };

    const response = await fetch(`${this.baseUrl}/iposTransact`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'token': token,
        'x-access-token': token,
        'Authorization': `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    });

    return await response.json();
  }
}

export default new IposPaysService();
