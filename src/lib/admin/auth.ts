import { cache } from 'react';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { createHash, randomBytes } from 'crypto';
import prisma from '@/lib/db';
import { mailConfigured, sendMail } from '@/lib/admin/mail';

// Admin portal sign-in: an email link (no passwords). Only addresses in env ADMIN_EMAILS
// (comma-separated) can sign in. Link and session tokens are random; only their SHA-256 hashes
// are stored, so a database leak can't be used to sign in.

const COOKIE = 'admin_session';
const COOKIE_PATH = '/admin';
const LINK_MINUTES = 15;
const SESSION_DAYS = 7;
const LINKS_PER_HOUR = 5;

export const hash = (token: string) => createHash('sha256').update(token).digest('hex');
export const newToken = () => randomBytes(32).toString('base64url');
const normalize = (email: string) => email.trim().toLowerCase();

export function allowedEmails(): string[] {
  return (process.env.ADMIN_EMAILS || '').split(',').map(normalize).filter(Boolean);
}

export function isAllowed(email: string) {
  return allowedEmails().includes(normalize(email));
}

/** A page to return to after sign-in: only paths inside the admin portal (never another site). */
export function safeNext(next: unknown): string | null {
  const v = typeof next === 'string' ? next : '';
  return v.startsWith('/admin/') && !v.startsWith('//') && !v.includes('\\') ? v : null;
}

export function loginReady() {
  return allowedEmails().length > 0 && mailConfigured();
}

/**
 * Emails a one-time sign-in link to an allowed address. Says nothing about whether the address
 * is allowed (the caller shows the same message either way). Max 5 links per address per hour.
 */
export async function requestLoginLink(rawEmail: string, next?: string | null): Promise<void> {
  const email = normalize(rawEmail);
  if (!email || !isAllowed(email) || !mailConfigured()) return;

  const recent = await prisma.adminLoginToken.count({
    where: { email, createdAt: { gte: new Date(Date.now() - 3600_000) } },
  });
  if (recent >= LINKS_PER_HOUR) return;

  const token = newToken();
  await prisma.adminLoginToken.create({
    data: { email, tokenHash: hash(token), expiresAt: new Date(Date.now() + LINK_MINUTES * 60_000) },
  });

  const base = (process.env.NEXT_PUBLIC_APP_URL || '').replace(/\/$/, '');
  const back = safeNext(next);
  const link = `${base}/admin/login/verify?token=${encodeURIComponent(token)}${back ? `&next=${encodeURIComponent(back)}` : ''}`;
  await sendMail(
    email,
    'Your iPOSpays admin sign-in link',
    `Sign in to the iPOSpays admin portal:\n\n${link}\n\nThe link works once and expires in ${LINK_MINUTES} minutes. If you didn't ask for it, ignore this email.`,
    `<p>Sign in to the iPOSpays admin portal:</p>
     <p><a href="${link}">Sign in</a></p>
     <p style="color:#666">The link works once and expires in ${LINK_MINUTES} minutes. If you didn't ask for it, ignore this email.</p>`,
  );
}

/** Uses a sign-in link (once) and starts a session. Returns false if the link isn't valid. */
export async function signInWithToken(token: string): Promise<boolean> {
  if (!token) return false;
  const row = await prisma.adminLoginToken.findUnique({ where: { tokenHash: hash(token) } });
  if (!row || row.usedAt || row.expiresAt < new Date() || !isAllowed(row.email)) return false;

  // Mark used atomically, so the same link can't start two sessions
  const used = await prisma.adminLoginToken.updateMany({
    where: { id: row.id, usedAt: null },
    data: { usedAt: new Date() },
  });
  if (!used.count) return false;

  const sessionToken = newToken();
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 86400_000);
  await prisma.adminSession.create({ data: { email: row.email, tokenHash: hash(sessionToken), expiresAt } });
  (await cookies()).set(COOKIE, sessionToken, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: COOKIE_PATH,
    expires: expiresAt,
  });
  return true;
}

/** The signed-in admin, or null. Checked against the database on every request. */
export const getAdmin = cache(async (): Promise<{ email: string } | null> => {
  const token = (await cookies()).get(COOKIE)?.value;
  if (!token) return null;
  const session = await prisma.adminSession.findUnique({ where: { tokenHash: hash(token) } });
  if (!session || session.revokedAt || session.expiresAt < new Date() || !isAllowed(session.email)) return null;
  // Light touch: record activity at most once per 10 minutes
  if (Date.now() - session.lastSeenAt.getTime() > 600_000) {
    await prisma.adminSession.update({ where: { id: session.id }, data: { lastSeenAt: new Date() } }).catch(() => null);
  }
  return { email: session.email };
});

/** For admin pages and actions: the signed-in admin, or a redirect to the sign-in page. */
export async function requireAdmin(next?: string) {
  const admin = await getAdmin();
  if (!admin) {
    const back = safeNext(next);
    redirect(back ? `/admin/login?next=${encodeURIComponent(back)}` : '/admin/login');
  }
  return admin;
}

export async function signOut() {
  const store = await cookies();
  const token = store.get(COOKIE)?.value;
  if (token) {
    await prisma.adminSession.updateMany({
      where: { tokenHash: hash(token), revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }
  store.delete({ name: COOKIE, path: COOKIE_PATH });
}
