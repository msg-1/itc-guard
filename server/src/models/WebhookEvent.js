import mongoose from 'mongoose';

/** Processed Razorpay webhook event ids, so retried deliveries are handled once. Kept 30 days. */
const webhookEventSchema = new mongoose.Schema({
  eventId: { type: String, required: true, unique: true },
  type: String,
  createdAt: { type: Date, default: Date.now, index: { expireAfterSeconds: 60 * 60 * 24 * 30 } },
});

export const WebhookEvent = mongoose.model('WebhookEvent', webhookEventSchema);
