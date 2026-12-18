import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { config } from '../config.js';
import { User, isPro } from '../models/User.js';
import { Payment } from '../models/Payment.js';
import { WebhookEvent } from '../models/WebhookEvent.js';
import { AppError, parse } from '../lib/errors.js';
import { randomToken } from '../lib/tokens.js';
import { createOrder, verifyPaymentSignature, verifyWebhookSignature } from '../lib/razorpay.js';
import { requireAuth, requireVerified } from '../middleware/auth.js';

const router = Router();
const orderLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: 'draft-7', legacyHeaders: false });

const PRO_DAYS = 365;

/**
 * Idempotent: safe to call from both the browser callback and the webhook.
 * Only the call that flips the payment to "paid" extends the subscription, so Pro is never granted twice.
 */
async function markPaid(payment, paymentId) {
  const flipped = await Payment.updateOne(
    { _id: payment._id, status: { $ne: 'paid' } },
    { status: 'paid', paymentId, paidAt: new Date() }
  );
  if (flipped.modifiedCount !== 1) return;
  const user = await User.findById(payment.userId);
  if (!user) return;
  const from = user.proUntil && user.proUntil > new Date() ? user.proUntil : new Date();
  user.plan = 'pro';
  user.proUntil = new Date(from.getTime() + PRO_DAYS * 86400000);
  await user.save();
}

router.post('/order', requireAuth, requireVerified, orderLimiter, async (req, res) => {
  const { keyId, keySecret, apiBase } = config.razorpay;
  if (!keyId || !keySecret) throw new AppError(503, 'Payments are not configured', 'PAYMENTS_DISABLED');
  // Renewal opens 30 days before expiry; earlier purchases would only stack unused time.
  if (isPro(req.user) && req.user.proUntil > new Date(Date.now() + 30 * 86400000)) {
    throw new AppError(409, 'Your Pro plan is active. Renewal opens 30 days before it expires.', 'ALREADY_PRO');
  }

  const order = await createOrder({
    apiBase,
    keyId,
    keySecret,
    amount: config.proPricePaise,
    receipt: `rcpt_${randomToken().slice(0, 30)}`,
    notes: { userId: String(req.user._id), plan: 'pro' },
  });
  await Payment.create({
    userId: req.user._id,
    orderId: order.id,
    amount: order.amount,
    currency: order.currency,
    plan: 'pro',
  });
  res.status(201).json({
    orderId: order.id,
    amount: order.amount,
    currency: order.currency,
    keyId,
    name: config.appName,
    prefill: { name: req.user.name, email: req.user.email },
  });
});

const verifySchema = z.object({
  razorpay_order_id: z.string().regex(/^order_\w{1,40}$/),
  razorpay_payment_id: z.string().regex(/^pay_\w{1,40}$/),
  razorpay_signature: z.string().regex(/^[a-f0-9]{64}$/),
});

router.post('/verify', requireAuth, async (req, res) => {
  const data = parse(verifySchema, req.body);
  const valid = verifyPaymentSignature({
    orderId: data.razorpay_order_id,
    paymentId: data.razorpay_payment_id,
    signature: data.razorpay_signature,
    secret: config.razorpay.keySecret,
  });
  if (!valid) throw new AppError(400, 'Payment verification failed', 'BAD_SIGNATURE');

  const payment = await Payment.findOne({ orderId: data.razorpay_order_id, userId: req.user._id });
  if (!payment) throw new AppError(404, 'Order not found', 'ORDER_NOT_FOUND');
  await markPaid(payment, data.razorpay_payment_id);
  const user = await User.findById(req.user._id);
  res.json({ user: user.toPublic() });
});

router.get('/payments', requireAuth, async (req, res) => {
  // Abandoned checkouts stay "created"; they are not shown as billing history.
  const payments = await Payment.find({ userId: req.user._id, status: { $ne: 'created' } }).sort({ createdAt: -1 }).limit(50);
  res.json({ payments: payments.map((p) => p.toPublic()) });
});

/** Razorpay webhook: the source of truth even if the buyer closes the browser. Needs the raw body. */
export async function webhookHandler(req, res) {
  const valid = verifyWebhookSignature({
    rawBody: req.body,
    signature: req.get('x-razorpay-signature'),
    secret: config.razorpay.webhookSecret,
  });
  if (!valid) throw new AppError(400, 'Invalid signature', 'BAD_SIGNATURE');

  let event;
  try {
    event = JSON.parse(req.body.toString('utf8'));
  } catch {
    throw new AppError(400, 'Invalid JSON body', 'BAD_JSON');
  }
  const eventId = req.get('x-razorpay-event-id');
  if (eventId && (await WebhookEvent.exists({ eventId }))) return res.json({ received: true, duplicate: true });

  const entity = event?.payload?.payment?.entity;
  if (entity?.order_id) {
    const payment = await Payment.findOne({ orderId: entity.order_id });
    if (!payment) {
      req.log?.warn({ orderId: entity.order_id }, 'webhook for unknown order');
    } else if (event.event === 'payment.captured' || event.event === 'order.paid') {
      if (entity.amount !== payment.amount || entity.currency !== payment.currency) {
        req.log?.error({ orderId: entity.order_id, got: entity.amount, expected: payment.amount }, 'webhook amount mismatch');
      } else {
        await markPaid(payment, entity.id);
      }
    } else if (event.event === 'payment.failed') {
      await Payment.updateOne({ _id: payment._id, status: 'created' }, { status: 'failed' });
    }
  }

  // Recorded after processing, so a failed attempt is retried by Razorpay instead of skipped.
  if (eventId) await WebhookEvent.create({ eventId, type: event.event }).catch((e) => { if (e.code !== 11000) throw e; });
  res.json({ received: true });
}

export default router;
