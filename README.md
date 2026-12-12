# ghl-ipospays

An open-source custom payment provider that connects **GoHighLevel (GHL)** to **iPOSpays (Dejavoo)**.

GHL's marketplace has built-in support for Stripe, but not for the many small businesses whose merchant accounts run on iPOSpays. This app lets those merchants take card payments from GHL invoices, payment links and checkout pages, and run recurring billing with saved cards.

> Status: early stage, used in production for real merchants. Feedback and contributions are welcome.

## Features

- One-time card payments from GHL invoices, payment links and checkout, with Apple Pay on the checkout page
- Optional "Save this card" at checkout (only with the customer's consent)
- Recurring subscriptions: GHL does not bill custom-provider subscriptions, so the app charges the saved card on schedule, retries failed renewals, and reports each charge back to GHL
- Recurring invoices with Customer Card auto-pay: the app charges the linked card and records the payment in GHL
- Add card on file from GHL (a $0 card validation through iPOSpays)
- Admin portal (`/admin`) with email-link sign-in: overview, transactions, subscriptions, saved cards (brand and last 4 only), recurring invoices, event log and a live GHL configuration check
- Read-only MCP connector (`/api/mcp`) so an AI assistant can read logs and data without any secret in a URL
- Payment events are stored in the database, because free hosting plans keep runtime logs only briefly. Card data and tokens are never logged.

Not done yet: refunds (see `docs/known-issues.md`), free trials, customer self-service card updates, automated tests.

## How it works

1. A GHL sub-account installs the marketplace app and selects it as its payment provider.
2. GHL sends payment requests to the app's `queryUrl` and opens the hosted checkout.
3. The app takes the payment through the iPOSpays API, confirms it with iPOSpays, then notifies GHL.
4. A scheduled job (`/api/cron/subscriptions`) charges due subscriptions and recurring invoices and records them in GHL.

## Tech stack

Next.js (App Router), React, TypeScript, Tailwind CSS, Prisma, Nodemailer. Deployed on Vercel.

## Getting started

Requirements: Node.js 20+, a database supported by Prisma, an iPOSpays merchant account with API access and tokenization enabled, and a GHL marketplace app.

```bash
git clone https://github.com/QuantumOS-AI-LLC/ghl-ipospays.git
cd ghl-ipospays
npm install
npm run dev
```

Configuration is through environment variables. Never commit real values: this repository is public.

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | Prisma database connection |
| `IPOSPAYS_*` | iPOSpays merchant credentials (for example `IPOSPAYS_API_KEY`, `IPOSPAYS_SECRET_KEY`, `IPOSPAYS_AUTH_TOKEN`) |
| `GHL_PROVIDER_API_KEY` | Private key GHL sends back with provider requests |
| `CRON_SECRET` | Bearer secret for the cron and admin API routes |
| `ADMIN_EMAILS` | Comma-separated emails allowed to sign in to `/admin` |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` | Mail server for admin sign-in links (optional `SMTP_SECURE`, `ADMIN_EMAIL_FROM`) |
| `BILLING_TIMEZONE`, `BILLING_HOUR` | When scheduled renewals are charged |
| `INVOICE_AUTOCHARGE` | Set to `off` to stop automatic invoice charging |

A full `.env.example` is still to be added.

## Deployment

Built for Vercel. The build runs `prisma generate`, `prisma db push` and `next build`. `vercel.json` defines a daily cron for subscriptions; for hourly runs, call `/api/cron/subscriptions` from any scheduler with `Authorization: Bearer <CRON_SECRET>`.

## Documentation

- `docs/known-issues.md`: open work, design decisions and behavior notes for recurring billing, the admin portal and the MCP connector
- `handoff.md`, `walkthrough.md`, `highlevelPaymentDoc.md`: background notes

## Security

This app handles payment data. Please report vulnerabilities privately to the maintainers rather than in a public issue.

## Contributing

Issues and pull requests are welcome. For larger changes, please open an issue first.

## License

No license has been chosen yet.
