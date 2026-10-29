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

## Security (deferred)

1. `/api/payments/webhook` is unauthenticated: anyone who knows a transaction reference can
   POST `responseCode: 200` and GHL marks the invoice paid. Fix by re-querying iPOSpays
   (`queryPaymentStatus`) before trusting the webhook, or by verifying a signature if iPOSpays
   provides one.
2. The GHL provider `apiKey` is hardcoded as `"internal-secret-key"` (settings, webhook and
   query routes), and the query route never checks it. Generate a per-location secret,
   store it in the DB, and verify it on incoming queryUrl calls.
