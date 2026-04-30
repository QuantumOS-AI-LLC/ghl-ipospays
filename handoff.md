# GHL iPOSpays Integration - AI Handoff Document

## Project Overview
This project is a standalone Next.js application designed to act as a **Custom Payment Provider** for the GoHighLevel (GHL) Marketplace, specifically integrating the **iPOSpays** payment gateway. It bridges GHL invoices with the iPOSpays API so that GoHighLevel users can process payments.

## Tech Stack
- **Framework:** Next.js (App Router, React)
- **Styling:** Tailwind CSS
- **Database:** Neon (Serverless PostgreSQL)
- **ORM:** Prisma (v5.22.0)
- **Language:** TypeScript

## Architecture & System Flows
1. **OAuth Flow (`/api/ghl/oauth/*`)**: 
   Handles the GHL marketplace installation. Exchanges authorization codes for access/refresh tokens and maps them to a GHL `locationId` in the database.
2. **Settings UI (`/settings`)**:
   A visually rich React page intended to be iframed directly inside the GoHighLevel dashboard. Allows agencies to securely input their iPOSpays `TPN`, `API Key`, and `Secret Key`.
3. **Custom Payment Endpoints (`/api/payments/*`)**:
   - `initiate`: Webhook triggered by GHL when an invoice is being paid. Creates a pending transaction in DB and responds with a redirect URL to our custom checkout page.
   - `verify`: Webhook from GHL polling for transaction status (returns `pending`, `succeeded`, `failed`, etc.).
   - `refund`: Webhook from GHL to trigger a refund directly from their dashboard.
4. **Checkout UI (`/checkout`)**:
   A custom frontend payment page where the customer reviews the total and enters card details. It submits to `/api/payments/process` which acts as the backend handler for hitting the iPOSpays API.

## Current Status
- **COMPLETED**: Scaffolding, Prisma schema creation, OAuth flow, Settings UI, Custom Checkout UI, and GHL required webhooks.
- **COMPLETED**: The app successfully compiles via `npm run build`. TypeScript errors have been resolved, and static prerendering issues have been patched.

## Next Steps / Pending Work
1. **Connect Real Database**: The `DATABASE_URL` in the `.env` needs to be populated with the actual Neon DB connection string, followed by running `npx prisma db push` to generate the database tables.
2. **iPOSpays API Payload Mapping**: The `/api/payments/process/route.ts` endpoint currently mocks a successful server-to-server call. The actual HTTP POST payload (sending data to `https://payment.ipospays.tech/api/v3/iposTransact`) needs to be fully constructed once sandbox credentials are provided.
3. **GHL Server-side Callbacks**: GHL might require an explicit API call back to their systems to confirm the payment immediately upon success. The simulator block in `/api/payments/process` indicates where this logic should go.
4. **Deployment**: The app is built and ready to be hosted on a Linux server via PM2 or pushed directly to Vercel.

## Important Notes for Future Agents
- **Do not upgrade Prisma to v7+.** Stay on `v5.22.0`. Upgrading to v7+ breaks the `url = env("DATABASE_URL")` schema parsing and introduces sweeping config changes.
- The GHL Custom Payment Provider endpoints must return the specific JSON schemas that GHL expects (e.g., `initiate` expects `{ url: "..." }`).
- The settings page must maintain "Rich Aesthetics" and remain responsive, as it loads inside a restrictive GHL iframe.
