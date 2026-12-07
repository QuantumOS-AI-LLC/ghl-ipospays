# Known issues

Open work, deferred on 2026-10-30. Update this file as items are fixed.

## Refunds (broken)

GHL sends refunds to the queryUrl (`/api/payments/query`, `type: "refund"` → `handleRefund`).
`/api/payments/refund/route.ts` is not called by GHL.

1. `processRefund` in `src/lib/ipospays.ts` ignores its params and always uses env
   `IPOSPAYS_MERCHANT_ID` / `IPOSPAYS_TEST_TPN`, so production refunds hit the test terminal.
2. The success check (`status === 'OK' | 'success'`) is a guess. iPOSpays webhooks report
   `responseCode` 200/400, so real successes are likely reported to GHL as failures.
3. No check that the original payment is `SUCCESS`, no refund records, and no cap on
   cumulative partial refunds (GHL allows several, total ≤ original amount).
4. `iposRrn` can be the literal `'N/A'`, which is sent instead of falling back to `chargeId`.
5. Same-day unsettled transactions need a void, not a refund.

Items 2 and 5 need the iPOSpays refund/void API docs or a real sample response. Don't guess
the format.

## Security

1. Fixed (2026-12): `/api/payments/webhook` now confirms every claimed success with iPOSpays
   (`queryPaymentStatus`) before trusting it. While the webhook call is still open, iPOSpays'
   status API doesn't show the payment (3 checks 2 s apart failed every time on 2026-12-02/03,
   while the checkout's check a second later succeeded). So the webhook answers 200 at once and
   confirms in `after()` (5 checks over ~19 s, `maxDuration` 30); whichever path marks the
   transaction paid first (atomic PENDING→SUCCESS) sends the GHL notice. Unconfirmed replies are
   logged with `safeShape`.
4. Amounts sent to GHL (`chargeSnapshot.amount` in verify, `payment.captured`,
   `subscription.charged`, `charge_payment` / `create_subscription` replies) are in dollars, as in
   GHL's examples (`"amount": 100.00`). Before 2026-12-03 they were cents (and verify sent
   amount/100). GHL's docs don't state the unit; GHL recorded invoices correctly either way.
2. Partly fixed (2026-12): the provider `apiKey` comes from env `GHL_PROVIDER_API_KEY`. The
   old fallback `"internal-secret-key"` is public (this repo is public), so it never authorizes
   anything: queryUrl refuses `list_payment_methods`, `charge_payment`, `create_subscription`,
   `cancel_subscription` and `refund` until a private key is set and each location's settings
   are re-saved (that sends the key to GHL). Still open: a per-location key, and `verify`
   (read-only) does not check it.
3. Never commit tokens, TPNs, keys or database URLs: the repo is public. Real values live only in
   Vercel environment variables.

## Recurring payments (added 2026-12)

GHL does not bill custom-provider subscriptions; this app does (`src/lib/subscriptions.ts`).
- First payment (`mode: "subscription"`): the hosted page is created with `requestCardToken`,
  the card token is saved as a `PaymentMethod`, and a `Subscription` is scheduled. `verify`
  returns `subscriptionStatus` + `subscriptionSnapshot` so GHL marks it active.
- Renewals: `/api/cron/subscriptions` runs daily (vercel.json, needs env `CRON_SECRET`),
  charges due subscriptions with iPOS Transact + card token and sends `subscription.charged`.
  Three failed attempts mark it `unpaid` (`subscription.updated`). Since the job runs hourly (n8n),
  a failed renewal waits 23 h after its last failed try (`RETRY_GAP_MS`), so the three tries span
  about 3 days. Before 2026-12-06 they ran an hour apart. "Charge renewal now" in the admin skips the wait.
  Manual test run: `/api/cron/subscriptions?renewNow=<subscription id>` with header
  `Authorization: Bearer <CRON_SECRET>` makes that subscription due now and runs the job (event
  `cron.renew_now`). The admin portal's "Charge renewal now" is the easier way.
- queryUrl also handles `list_payment_methods`, `charge_payment`, `create_subscription`,
  `cancel_subscription`.
- Interval comes from GHL productDetails, else the GHL price API (`products/prices.readonly`),
  else monthly (logged).
- Add card on file (2026-12): the checkout announces `addCardOnFileSupported`; on
  `setup_initiate_props` it opens iPOSpays' $0 card-validation page (the normal
  getHostedPaymentPage call, `/api/v1/external-payment-transaction` with the merchant token,
  `transactionType: 2`, `amount: "0"`, per docs.ipospays.com/hosted-payment-page/apidocs) and
  saves the returned card token as a `PaymentMethod`. Manual subscriptions from a contact then go
  through `create_subscription` with that card.
- Manual subscriptions need the app-level capability `supportsSubscriptionSchedules`
  (`PUT /payments/custom-provider/capabilities`), else GHL answers "Marketplace payment does not
  support subscription schedules". Saving the settings page turns it on (event `ghl.capabilities`).
- One-time payments (invoices): the checkout shows an unticked "Save this card" box (only when GHL
  sends a contact). Ticking it re-creates the iPOSpays page with `requestCardToken`, and the card is
  saved to the contact after payment (event `card.saved` "(from a payment)"). Without consent no
  token is requested. Subscriptions always save the card; the checkout says so. Recurring invoices with auto-pay
  on "Customer Card" need this: the first invoice is paid by hand, later ones charge that card.
  Not yet confirmed that GHL picks the saved card up for the next invoice.
  `checkout.started` events keep the full GHL payload (`data.ghlPayload`, contact reduced to its
  keys). GHL's payment request has no auto-pay flag (price shows `one_time`), but GHL's invoice has
  `scheduleType: "recurring"` + `scheduleId`, and that schedule has
  `autoPayment: { enable, type: "customer_card" | ... }`. `ghlService.invoiceAutoPay` reads both
  (scopes `invoices.readonly` + `invoices/schedule.readonly`, 4s timeout, fails to "no") and the
  checkout then always saves the card and shows an auto-pay notice instead of the box (no opt-out,
  like subscriptions).
  `/api/admin/ghl-invoice?locationId=&invoiceId=` (Bearer CRON_SECRET), or the MCP tool
  `get_ghl_invoice`, shows GHL's raw invoice + schedule.
- Saved cards: one row per (merchant, contact, card token), enforced in code (no unique index, so
  `prisma db push` needs no --accept-data-loss). Before 2026-12-03 the unique index was per card token
  only, so saving the same card for a second contact moved it off the first one.
- iPOSpays declined a renewal with "REPRINT PREV TXN" (400) one minute after a $0.01 charge on the
  same card: most likely its duplicate check (same card + amount within a short window). The
  window isn't documented; two same-amount charges on one card close together may hit it.
- Cancelling in GHL works (2026-12-03: `cancel_subscription` → status canceled → `subscription.updated`
  HTTP 201). It fails with "Config for custom provider not found. Cannot cancel subscription." for
  subscriptions created before the app was last reinstalled on the location: a reinstall replaces
  GHL's provider config (confirmed: config createdAt 2026-12-02 18:44 UTC, failing subscription
  14:57). Don't reinstall on a location with live subscriptions; save settings instead. Stop
  stranded ones with "Stop renewals" in the admin portal (or `/api/admin/cancel-subscription`).
- Start dates: GHL sends only a date. A date after today (Arizona time) is charged at 9 AM Arizona
  that day (`src/lib/billingTime.ts`, env `BILLING_TIMEZONE` / `BILLING_HOUR`); renewals keep that
  time. Today or no date = first payment charged at once. Before 2026-12-06 dates were read as
  midnight UTC (the afternoon before in the US). Twice-weekly billing (e.g. Mon + Fri) = two weekly
  subscriptions with start dates on each day. The hourly n8n run charges them at ~9:05; Vercel's
  daily run (15:00 UTC = 8 AM Arizona) is only a next-day backup.
- Rejected saved cards (2026-12-05): while a card was blocked, iPOSpays answered "MTERR_008: Invalid
  Token" (HTTP 400, no RRN) for its saved token. Saving the card again (a payment with "Save this
  card") returned the SAME token, so it's not yet known whether the token recovers by itself once the
  card is unblocked or only after a new save. The app:
  - marks the `PaymentMethod` `disabledAt` / `disabledReason` on that reply (`isDeadCardReply`,
    event `card.disabled`), and refuses later charges on it without calling iPOSpays;
  - leaves it out of `list_payment_methods` (GHL stops offering it) and refuses it for
    `create_subscription`;
  - skips renewals on it (no retries burned); the admin overview lists those subscriptions;
  - admin "Switch card" moves a subscription to another working card of the same contact, resets
    failed tries, reactivates an `unpaid` one (tells GHL), and the next run charges anything due.
  - clears the mark when the same card is saved again (same token → `savePaymentMethod` re-enables
    the row, event `card.reenabled`); a different token creates a new row instead.
  Cards rejected before this change are marked on their next rejected charge.
- Saved card missing from GHL's Cards on File / recurring-invoice "Saved Card" picker (2026-12-05) while
  GHL's manual Charge screen shows it. Cards were sent to GHL with an empty `expiry` (GHL's example has
  `"12/25"`) and no `imageUrl`. Now `savedCardFrom` reads the expiry from more iPOSpays field names and
  sends it as MM/YY (iPOSpays' field is `expireDate`, MMYY, e.g. "0731"; brand is `label`, since
  `cardType` can be just DEBIT), `imageUrl` is the app logo, `card.saved` logs `hasExpiry` + the card-related field
  names iPOSpays returned (names only), and every `list_payment_methods` answer is logged as
  `query.list_payment_methods.result`. A re-save without expiry keeps the stored one. Unconfirmed that
  expiry is what GHL needs; if the card still doesn't show with an expiry, ask GHL support.
  Answer (2026-12-05, from GHL's own network calls): it is NOT the expiry. GHL's "Manage Payment
  Methods" and the recurring invoice "Saved Card" picker both request
  `/payments/integrations/customer/payment-methods?...&skipCustomProvider=true`, so GHL leaves
  custom-provider cards out on purpose; only screens without that flag (manual "Charge") show them.
  So recurring invoices can't auto-pay "Saved Card" through this app: use "Customer Card" auto-pay
  or this app's subscriptions. iPOSpays' payment status reply has no top-level expiry (fields:
  cardType, cardLast4Digit, cardPaymentMethod, card, cardToken); `card` may hold it.
- One GHL transaction can have several of our records: ticking "Save this card" re-creates the
  iPOSpays page and leaves the first attempt PENDING. Until 2026-12-05 verify picked any record by
  GHL id, found the stale PENDING one and answered "pending", so GHL showed "Error verifying payment"
  although the invoice was paid (by our `payment.captured`). Lookups now go through
  `findTransactionForGhl` (checkout's chargeId first, then a paid record, then the newest).
- Invoice payments GHL opens without a `transactionId` are refused (2026-12-05, event
  `checkout.refused`, customer asked to reload, nothing charged). Once, after abandoned attempts and
  an edited invoice, GHL sent none: the card was charged, GHL answered 422, the invoice stayed unpaid
  and the customer paid again. Setup (add card) requests never carry one and are not affected.
- Not yet: free trials / $0 first payments, customer self-service card updates, refunds of renewals.
- Saved-card charges authenticate with `IPOSPAYS_API_KEY` + `IPOSPAYS_SECRET_KEY` when set,
  else the merchant / `IPOSPAYS_AUTH_TOKEN` token. Tokenization must be enabled on the TPN.

## Recurring invoices: automatic charging (added 2026-12)

GHL never charges a custom provider for recurring invoices. Tested 2026-12-06: GHL created invoice
#000731 of a Customer Card auto-pay schedule and called nothing at all on our queryUrl. GHL support
confirmed it: only Stripe Connect is charged automatically, and other providers must record payments.
So this app does it (`src/lib/invoiceAutoCharge.ts`, run from the hourly cron):
- The customer pays the first invoice by hand. The checkout sees Customer Card auto-pay
  (`invoiceAutoPay`), stores `Transaction.ghlScheduleId`, saves the card, and links schedule → card
  (`InvoiceSchedule`, event `invoice.link`). If a later invoice is paid by hand with another card,
  the link moves to that card.
- Each run lists the location's schedules. For linked schedules that still have Customer Card
  auto-pay, it takes invoices created after the link that are sent/partially_paid with an amount due.
  It re-reads each one, charges `amountDue` on the linked card (`chargeSavedCard`, mode `invoice`),
  then records the payment in GHL: `POST /invoices/{id}/record-payment`, mode `card`, brand, last 4,
  RRN in the notes. This needs the **`invoices.write`** scope. In GHL the payment shows as recorded
  by card, not under the iPOSpays provider (GHL only links payments it starts itself).
- `InvoiceCharge` has one row per invoice (unique), created as `charging` before money moves, so an
  invoice is never charged twice.
  - `charged` = paid but not yet recorded in GHL. Later runs only retry the recording.
  - Declines retry after 23 h, three tries in all, then `gave_up`. A card iPOSpays rejected is not charged.
  - `skipped` = paid or voided meanwhile, contact mismatch, or not USD.
  - A row stuck in `charging` means a run stopped mid-charge. Check iPOSpays by hand.
  - Events: `invoice.autocharge`, `invoice.recorded`.
- The checkout refuses a manual payment of an invoice that is charging, charged or recorded
  (`checkout.refused`).
- Admin portal → **Recurring invoices** (`/admin/invoices`): every automatic charge with its status
  and RRN; "Retry now" (failed or gave_up: charges now through the same checks, a given-up invoice
  gets one more try) and "Mark paid in GHL now" (charged: records only, never charges); linked
  schedules with their first invoice's manual payment (amount, date, RRN) and "Stop auto-charge" /
  "Resume" (`InvoiceSchedule.stoppedAt`, nothing deleted).
  The overview counts failed, given-up, unrecorded and stuck invoice charges under "Needs attention".
- GHL sends nothing when a schedule is ended. The hourly run reads the schedule's status instead.
  - When it is `cancelled` or `completed` and none of its invoices is still waiting to be charged, the
    link gets `endedAt` / `endedReason` (event `invoice.link_ended`) and is no longer checked.
  - A completed schedule's last invoice is charged first: GHL marks the schedule completed as soon as
    it creates the last invoice.
  - A schedule missing from a full listing counts as deleted in GHL.
  - The admin shows such links as "ended".
- Schedules whose first invoice was paid before this feature have no link and are never charged.
  Env `INVOICE_AUTOCHARGE=off` stops it.
- Reconnecting the app (OAuth again, e.g. for a new scope) no longer re-posts the provider config
  when the location already has one (event `ghl.connect`). Re-posting it is the likely cause of the
  2026-12-02 "Config for custom provider not found" on older subscriptions.

## Stuck PENDING payments (added 2026-12)

The cleanup run (`reconcilePending`, inside the cron) re-checks PENDING checkouts for 72 h. An
iPOSpays reply of `{"status":"Expired"}` now marks the transaction FAILED. Abandoned or test
checkouts can be closed in the admin portal, or with `/api/admin/close-pending?ids=<id>,<id>` and
header `Authorization: Bearer <CRON_SECRET>` (preview), adding `&confirm=1` (marks the still-PENDING
ones FAILED, logs `admin.close_pending`).
Rows are never deleted.

## Admin portal (added 2026-12)

`/admin` (code only in `src/app/admin` and `src/lib/admin`; payment code is not changed, admin
actions only call existing functions). Pages: overview, transactions, subscriptions (charge renewal
now / stop renewals), saved cards (brand + last 4 only), event log, locations (live GHL config check).
- Sign-in: email link to addresses in env `ADMIN_EMAILS` (comma-separated). Mail goes through SMTP:
  `SMTP_HOST`, `SMTP_PORT` (587), `SMTP_USER`, `SMTP_PASS`, optional `SMTP_SECURE`, `ADMIN_EMAIL_FROM`.
  Links last 15 min, work once, max 5 per address per hour; the link opens a page with a "Sign in"
  button so mail scanners can't use it up. Sessions last 7 days, cookie `admin_session` (httpOnly,
  path `/admin`); only SHA-256 hashes of link and session tokens are stored (`AdminLoginToken`,
  `AdminSession`). Removing an address from `ADMIN_EMAILS` locks it out at once.
- Every admin action checks the session and is logged (`admin.*` events with the admin's email).
- The `/api/admin/*` and cron routes take CRON_SECRET only as `Authorization: Bearer` (n8n and Vercel
  cron send it that way). Since 2026-12-07 a `?key=` in the URL is refused: it ended up in browser
  history and request logs.

## Troubleshooting log (added 2026-12)

Vercel's free plan keeps runtime logs for about an hour, so payment activity is also written to
the `PaymentEvent` table (`src/lib/events.ts`, never card data or tokens): checkout starts,
verify results, iPOSpays webhooks, card saves, charges, GHL webhooks, cron runs and rejected
queryUrl calls. Read it in the admin portal (Event log), through the MCP connector below, or at
`/api/admin/events` with `Authorization: Bearer <CRON_SECRET>`, optionally `?type=charge`,
`?sub=<subscription id>`, `?hours=48`, `?limit=200`.

## Admin MCP connector (added 2026-12)

`/api/mcp` is a read-only MCP server, so Claude can read the log and data directly, with no key
in a URL.
- **Tools** (`src/lib/mcp/tools.ts`): `overview`, `get_events`, `list_transactions`,
  `get_transaction`, `list_subscriptions`, `list_invoice_charges`, `list_saved_cards` (brand and
  last 4 only, never tokens), `list_locations` (presence of tokens only), `get_ghl_invoice`,
  `get_ghl_provider_config` (keys masked). `get_ghl_invoice` finds the location from the app's own
  records of the invoice when none is given (several locations are connected). None of them charge, refund or change anything.
- **Sign-in:** OAuth 2.1 with PKCE S256 and dynamic client registration (`src/lib/mcp/oauth.ts`).
  - Discovery: `/.well-known/oauth-protected-resource` and `/.well-known/oauth-authorization-server`.
  - Registration accepts only claude.ai / claude.com / localhost callbacks.
  - The consent page `/admin/connect` needs the normal admin email sign-in (the login now returns to
    the page you came from, admin paths only).
  - Tokens: access 1 h, refresh 30 days, rotated. Only SHA-256 hashes are stored (`McpClient`,
    `McpAuthCode`, `McpToken`).
  - Every call re-checks ADMIN_EMAILS, so removing an address cuts its connector off at once.
  - Events: `mcp.connect`, `admin.mcp_approve`.
- **Setup in Claude:** Settings → Connectors → Add custom connector, URL
  `https://payment.quantumos.ai/api/mcp`, then sign in and click Allow.
