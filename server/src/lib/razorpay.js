import crypto from 'node:crypto';
import { AppError } from './errors.js';

function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

/** Checkout success signature: HMAC_SHA256(order_id|payment_id, key_secret). */
export function verifyPaymentSignature({ orderId, paymentId, signature, secret }) {
  if (!orderId || !paymentId || !signature || !secret) return false;
  const expected = crypto.createHmac('sha256', secret).update(`${orderId}|${paymentId}`).digest('hex');
  return safeEqual(expected, signature);
}

/** Webhook signature: HMAC_SHA256(raw request body, webhook_secret). */
export function verifyWebhookSignature({ rawBody, signature, secret }) {
  if (!Buffer.isBuffer(rawBody) || !signature || !secret) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  return safeEqual(expected, signature);
}

/** Create an order with the Razorpay Orders API. */
export async function createOrder({ apiBase, keyId, keySecret, amount, receipt, notes }) {
  let res;
  try {
    res = await fetch(`${apiBase}/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Basic ' + Buffer.from(`${keyId}:${keySecret}`).toString('base64'),
      },
      body: JSON.stringify({ amount, currency: 'INR', receipt, notes }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new AppError(502, 'Payment provider is unreachable. Please try again.', 'PROVIDER_DOWN');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.id || data.amount !== amount) {
    throw new AppError(502, 'Could not start the payment. Please try again.', 'PROVIDER_ERROR');
  }
  return data;
}
