import nodemailer from 'nodemailer';

// Admin portal email (sign-in links only), sent through the SMTP server set in Vercel:
//   SMTP_HOST, SMTP_PORT (default 587), SMTP_USER, SMTP_PASS,
//   SMTP_SECURE ("true" for port 465 / implicit TLS), ADMIN_EMAIL_FROM (defaults to SMTP_USER)

export function mailConfigured() {
  return Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
}

export async function sendMail(to: string, subject: string, text: string, html: string) {
  const port = Number(process.env.SMTP_PORT || 587);
  const transport = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port,
    secure: process.env.SMTP_SECURE ? process.env.SMTP_SECURE === 'true' : port === 465,
    requireTLS: port !== 465, // never send the sign-in link over an unencrypted connection
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  await transport.sendMail({
    from: process.env.ADMIN_EMAIL_FROM || process.env.SMTP_USER,
    to,
    subject,
    text,
    html,
  });
}
