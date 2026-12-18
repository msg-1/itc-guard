import nodemailer from 'nodemailer';
import { config } from '../config.js';
import { logger } from './logger.js';

const transport = config.smtpUrl
  ? nodemailer.createTransport(config.smtpUrl)
  : nodemailer.createTransport({ jsonTransport: true });

/** Emails captured when no SMTP is configured (development and tests). */
export const outbox = [];

async function send({ to, subject, text }) {
  await transport.sendMail({ from: config.mailFrom, to, subject, text });
  if (!config.smtpUrl) {
    outbox.push({ to, subject, text });
    if (outbox.length > 100) outbox.shift();
    logger.info({ to, subject, text }, 'email (SMTP_URL not set, not sent)');
  }
}

// Fire-and-forget so response time never reveals whether an email was sent.
function sendInBackground(message) {
  send(message).catch((err) => logger.error({ err, to: message.to }, 'email failed'));
}

export function sendVerificationEmail(to, token) {
  sendInBackground({
    to,
    subject: `Verify your email for ${config.appName}`,
    text: `Confirm your email address:\n\n${config.clientUrl}/verify-email?token=${token}\n\nThis link expires in 24 hours.`,
  });
}

export function sendPasswordResetEmail(to, token) {
  sendInBackground({
    to,
    subject: `Reset your ${config.appName} password`,
    text: `Reset your password:\n\n${config.clientUrl}/reset-password?token=${token}\n\nThis link expires in 1 hour. If you did not ask for this, ignore this email.`,
  });
}
