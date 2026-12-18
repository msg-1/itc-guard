import mongoose from 'mongoose';

const paymentSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    orderId: { type: String, required: true, unique: true },
    paymentId: { type: String, default: null },
    amount: { type: Number, required: true },
    currency: { type: String, required: true },
    plan: { type: String, enum: ['pro'], required: true },
    status: { type: String, enum: ['created', 'paid', 'failed'], default: 'created' },
    paidAt: Date,
  },
  { timestamps: true }
);

paymentSchema.methods.toPublic = function () {
  return {
    id: String(this._id),
    orderId: this.orderId,
    paymentId: this.paymentId,
    amount: this.amount,
    currency: this.currency,
    plan: this.plan,
    status: this.status,
    createdAt: this.createdAt,
    paidAt: this.paidAt,
  };
};

export const Payment = mongoose.model('Payment', paymentSchema);
