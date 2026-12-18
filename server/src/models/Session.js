import mongoose from 'mongoose';

/** One refresh token. Rotated on every use; reuse of a rotated token revokes the whole family. */
const sessionSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    tokenHash: { type: String, required: true, unique: true },
    family: { type: String, required: true, index: true },
    expiresAt: { type: Date, required: true, index: { expireAfterSeconds: 0 } },
    revokedAt: { type: Date, default: null },
    replacedBy: { type: mongoose.Schema.Types.ObjectId, default: null },
    userAgent: String,
    ip: String,
  },
  { timestamps: true }
);

export const Session = mongoose.model('Session', sessionSchema);
