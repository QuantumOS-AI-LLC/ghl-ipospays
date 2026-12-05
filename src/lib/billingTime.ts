// Time zone used for subscription start dates picked in GHL. GHL only sends a date
// ("2026-12-07"); reading it as midnight UTC charged US customers the afternoon before.
// Defaults: Arizona time (no daylight saving), 9 AM. Override with env BILLING_TIMEZONE
// (IANA name) and BILLING_HOUR (0-23).

export const BILLING_TIMEZONE = process.env.BILLING_TIMEZONE || 'America/Phoenix';
export const BILLING_HOUR = Math.min(23, Math.max(0, Number(process.env.BILLING_HOUR ?? 9) || 0));

/** Today's date (YYYY-MM-DD) in the billing time zone. */
export function todayInBillingZone(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: BILLING_TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

// Minutes the zone is ahead of UTC at a given instant (Arizona: -420)
function offsetMinutes(at: Date, timeZone: string): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(at).map((p) => [p.type, p.value]),
  );
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return Math.round((asUtc - at.getTime()) / 60000);
}

/** The instant of BILLING_HOUR:00 on a YYYY-MM-DD date in the billing time zone. */
export function billingTimeOn(date: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  const wall = Date.UTC(y, m - 1, d, BILLING_HOUR);
  let guess = wall - offsetMinutes(new Date(wall), BILLING_TIMEZONE) * 60000;
  // Second pass in case the offset differs at the guessed instant (daylight-saving zones)
  guess = wall - offsetMinutes(new Date(guess), BILLING_TIMEZONE) * 60000;
  return new Date(guess);
}
