'use server';

import { redirect } from 'next/navigation';
import { requestLoginLink, safeNext, signInWithToken, signOut } from '@/lib/admin/auth';

export async function sendLinkAction(formData: FormData) {
  const email = String(formData.get('email') || '');
  try {
    await requestLoginLink(email, safeNext(formData.get('next')));
  } catch (err) {
    console.error('Admin sign-in email failed:', err);
  }
  // Same answer whether or not the address is allowed
  redirect('/admin/login?sent=1');
}

export async function verifyAction(formData: FormData) {
  const ok = await signInWithToken(String(formData.get('token') || ''));
  redirect(ok ? safeNext(formData.get('next')) || '/admin' : '/admin/login?invalid=1');
}

export async function signOutAction() {
  await signOut();
  redirect('/admin/login');
}
