# iPOSpays HighLevel Integration Handoff

This document outlines the final structure and deployment requirements for the iPOSpays payment gateway integration.

## 📋 Project Summary
A custom payment provider for the GoHighLevel marketplace that allows subaccounts to process payments via the iPOSpays Hosted Payment Page (HPP).

## 🔑 Environment Variables (.env)
Ensure these are set in your production environment:
- `DATABASE_URL`: Neon PostgreSQL connection string.
- `NEXT_PUBLIC_APP_URL`: Your live domain (e.g., `https://your-app.com`).
- `GHL_CLIENT_ID`: From GHL Marketplace App.
- `GHL_CLIENT_SECRET`: From GHL Marketplace App.
- `IPOSPAYS_AUTH_TOKEN`: Default auth token (used if no merchant-specific token is provided).

## 🚀 Deployment Checklist
1. **Database Migration**:
   Run `npx prisma db push` to ensure the `iposAuthToken` and `amount` (Float) fields are live.
2. **Webhook URL**:
   Ensure the `postAPI` in `src/app/api/payments/initiate-hpp/route.ts` is using your live domain.
3. **GHL App Configuration**:
   - **Payments URL**: `https://your-app.com/checkout`
   - **Options URL**: `https://your-app.com/settings`
   - **Redirect URL**: `https://your-app.com/api/connect/callback`

## 🛠️ Maintenance & Troubleshooting
- **Logs**: Backend logs are standard `console.log`.
- **Database**: Use Prisma Studio (`npx prisma studio`) to inspect transactions and merchant settings.
- **Sanitization**: Names and emails are automatically sanitized to prevent iPOSpays API rejections.

## 📦 Tech Stack
- **Framework**: Next.js 15 (App Router)
- **Database**: Prisma + Neon (PostgreSQL)
- **CSS**: Vanilla CSS + Tailwind
- **handshake**: Window postMessage (Stringified JSON)

---
**Status**: Ready for Production Deployment.

## 🔗 Direct pay links (Apple Pay / Google Pay)
`https://payment.quantumos.ai/pay/<GHL invoice id>` — send this to a customer by text or email.
It opens as a normal page, so the iPOSpays checkout is top-level and Apple Pay / Google Pay work
(they are blocked inside GHL's invoice iframe). The amount always comes from the invoice's
current amount due in GHL. When iPOSpays confirms the payment, it is recorded on the GHL invoice
automatically (Record Payment, mode card when the last 4 digits are known).

Setup (Vercel env vars):
- `GHL_INVOICE_TOKEN`: a GHL **Private Integration** token for the sub-account with
  `invoices.readonly` and `invoices.write` scopes (the marketplace app's OAuth token only has
  payment-provider scopes).
- `GHL_INVOICE_LOCATION_ID`: that sub-account's location ID. It must match a merchant row
  with an iPOSpays TPN.

Only the 24-character GHL invoice ID is accepted (not the invoice number), so links can't be
guessed. Files: `src/app/pay/`, `src/app/api/pay/`, `src/lib/ghl-invoices.ts`, `src/lib/paylink.ts`.
