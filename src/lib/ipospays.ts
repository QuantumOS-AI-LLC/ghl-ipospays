import forge from 'node-forge';
import { toIposRef } from '@/lib/transactions';

interface IposTransactionResponse {
  status: string;
  rrn?: string;
  transactionReferenceId?: string;
  errorMsg?: string;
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
  async queryPaymentStatus(tpn: string, txRefId: string) {
    const token = await this.getAuthToken();

    const response = await fetch(
      `${this.hppQueryUrl}/queryPaymentStatus?tpn=${tpn}&transactionReferenceId=${toIposRef(txRefId)}`,
      {
        method: 'GET',
        headers: {
          'token': token, // Raw token per sample curl
        },
      }
    );

    const data = await response.json();
    return data;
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
