import mongoose from 'mongoose';

const SECRET_FIELDS = [
  'passwordHash', 'emailVerifyTokenHash', 'emailVerifyExpires', 'resetTokenHash', 'resetExpires',
  'tokenVersion', 'failedLogins', 'lockUntil',
];

const userSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 80 },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true, maxlength: 254 },
    passwordHash: { type: String, required: true },
    role: { type: String, enum: ['user', 'admin'], default: 'user' },
    plan: { type: String, enum: ['free', 'pro'], default: 'free' },
    proUntil: { type: Date, default: null },
    disabled: { type: Boolean, default: false },
    emailVerified: { type: Boolean, default: false },
    emailVerifyTokenHash: { type: String, index: { sparse: true } },
    emailVerifyExpires: Date,
    resetTokenHash: { type: String, index: { sparse: true } },
    resetExpires: Date,
    // Bumped on password change / logout-everywhere / disable: invalidates every issued access token.
    tokenVersion: { type: Number, default: 0 },
    failedLogins: { type: Number, default: 0 },
    lockUntil: Date,
  },
  {
    timestamps: true,
    toJSON: { transform: (_doc, ret) => { for (const f of SECRET_FIELDS) delete ret[f]; return ret; } },
  }
);

userSchema.methods.toPublic = function () {
  return {
    id: String(this._id),
    name: this.name,
    email: this.email,
    role: this.role,
    plan: isPro(this) ? 'pro' : 'free',
    proUntil: this.proUntil,
    emailVerified: this.emailVerified,
    disabled: this.disabled,
    createdAt: this.createdAt,
  };
};

/** Pro only counts while the paid period lasts. */
export const isPro = (user) => user?.plan === 'pro' && Boolean(user.proUntil) && user.proUntil > new Date();

export const User = mongoose.model('User', userSchema);
