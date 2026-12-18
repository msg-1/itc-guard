import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { config } from '../config.js';
import { User } from '../models/User.js';
import { Session } from '../models/Session.js';
import { AppError, parse } from '../lib/errors.js';
import { randomToken, sha256 } from '../lib/tokens.js';
import { sendPasswordResetEmail, sendVerificationEmail } from '../lib/mailer.js';
import {
  clearRefreshCookie, readRefreshCookie, revokeAllSessions, rotateSession, startSession,
} from '../lib/sessions.js';
import { requireAuth, requireXhr } from '../middleware/auth.js';

const router = Router();

const BCRYPT_ROUNDS = 12;
const MAX_FAILED_LOGINS = 5;
const LOCK_MS = 15 * 60 * 1000;
const VERIFY_TTL_MS = 24 * 60 * 60 * 1000;
const RESET_TTL_MS = 60 * 60 * 1000;
// Compared against when the email is unknown, so response time does not reveal which emails exist.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', BCRYPT_ROUNDS);

const limiter = (limit, windowMs = 15 * 60 * 1000) =>
  // shortcut: in-memory counters are per process; use a Redis store (rate-limit-redis) when running >1 instance.
  rateLimit({ windowMs, limit, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Too many requests, slow down.', code: 'RATE_LIMITED' } });
const authLimiter = limiter(config.authRateLimit);
const emailLimiter = limiter(Math.max(5, Math.floor(config.authRateLimit / 4)), 60 * 60 * 1000);

const email = z.string().trim().toLowerCase().email('Enter a valid email').max(254);
const name = z.string().trim().min(1, 'Name is required').max(80);
const newPassword = z
  .string()
  .min(10, 'Password must be at least 10 characters')
  .max(128)
  .refine((p) => Buffer.byteLength(p) <= 72, 'Password is too long'); // bcrypt ignores bytes after 72
const anyPassword = z.string().min(1, 'Password is required').max(128);
const token = z.string().min(20).max(200);

const hashPassword = (p) => bcrypt.hash(p, BCRYPT_ROUNDS);
const invalidCredentials = () => new AppError(401, 'Invalid email or password', 'INVALID_CREDENTIALS');

router.post('/signup', authLimiter, async (req, res) => {
  const data = parse(z.object({ name, email, password: newPassword }), req.body);
  if (await User.exists({ email: data.email })) {
    throw new AppError(409, 'An account with this email already exists', 'EMAIL_TAKEN');
  }
  const verifyToken = randomToken();
  const user = await User.create({
    name: data.name,
    email: data.email,
    passwordHash: await hashPassword(data.password),
    emailVerifyTokenHash: sha256(verifyToken),
    emailVerifyExpires: new Date(Date.now() + VERIFY_TTL_MS),
  });
  sendVerificationEmail(user.email, verifyToken);
  const { body } = await startSession(req, res, user);
  res.status(201).json(body);
});

router.post('/login', authLimiter, async (req, res) => {
  const data = parse(z.object({ email, password: anyPassword }), req.body);
  const user = await User.findOne({ email: data.email });
  if (!user) {
    await bcrypt.compare(data.password, DUMMY_HASH);
    throw invalidCredentials();
  }
  if (user.lockUntil && user.lockUntil > new Date()) {
    throw new AppError(429, 'Too many failed attempts. Try again in 15 minutes.', 'LOCKED');
  }
  if (!(await bcrypt.compare(data.password, user.passwordHash))) {
    const updated = await User.findOneAndUpdate({ _id: user._id }, { $inc: { failedLogins: 1 } }, { returnDocument: 'after' });
    if (updated.failedLogins >= MAX_FAILED_LOGINS) {
      await User.updateOne({ _id: user._id }, { failedLogins: 0, lockUntil: new Date(Date.now() + LOCK_MS) });
    }
    throw invalidCredentials();
  }
  if (user.disabled) throw new AppError(403, 'This account has been disabled', 'DISABLED');
  if (user.failedLogins || user.lockUntil) {
    await User.updateOne({ _id: user._id }, { failedLogins: 0, lockUntil: null });
  }
  const { body } = await startSession(req, res, user);
  res.json(body);
});

router.post('/refresh', requireXhr, async (req, res) => {
  const body = await rotateSession(req, res);
  if (!body) {
    clearRefreshCookie(res);
    throw new AppError(401, 'Session expired', 'REFRESH_INVALID');
  }
  res.json(body);
});

router.post('/logout', requireXhr, async (req, res) => {
  const raw = readRefreshCookie(req);
  if (raw) await Session.updateOne({ tokenHash: sha256(raw), revokedAt: null }, { revokedAt: new Date() });
  clearRefreshCookie(res);
  res.status(204).end();
});

router.post('/logout-all', requireAuth, async (req, res) => {
  await revokeAllSessions(req.user._id);
  await User.updateOne({ _id: req.user._id }, { $inc: { tokenVersion: 1 } });
  clearRefreshCookie(res);
  res.status(204).end();
});

router.post('/verify-email', authLimiter, async (req, res) => {
  const data = parse(z.object({ token }), req.body);
  const user = await User.findOne({
    emailVerifyTokenHash: sha256(data.token),
    emailVerifyExpires: { $gt: new Date() },
  });
  if (!user) throw new AppError(400, 'This verification link is invalid or has expired', 'TOKEN_INVALID');
  user.emailVerified = true;
  user.emailVerifyTokenHash = undefined;
  user.emailVerifyExpires = undefined;
  // Admin is granted only after the inbox is proven, so nobody can pre-register an admin email.
  if (config.adminEmails.includes(user.email)) user.role = 'admin';
  await user.save();
  res.json({ user: user.toPublic() });
});

router.post('/resend-verification', requireAuth, emailLimiter, async (req, res) => {
  if (req.user.emailVerified) throw new AppError(400, 'Email is already verified', 'ALREADY_VERIFIED');
  const verifyToken = randomToken();
  req.user.emailVerifyTokenHash = sha256(verifyToken);
  req.user.emailVerifyExpires = new Date(Date.now() + VERIFY_TTL_MS);
  await req.user.save();
  sendVerificationEmail(req.user.email, verifyToken);
  res.status(204).end();
});

// Always 204: the response never reveals whether the email has an account.
router.post('/forgot-password', emailLimiter, async (req, res) => {
  const data = parse(z.object({ email }), req.body);
  const user = await User.findOne({ email: data.email });
  if (user && !user.disabled) {
    const resetToken = randomToken();
    user.resetTokenHash = sha256(resetToken);
    user.resetExpires = new Date(Date.now() + RESET_TTL_MS);
    await user.save();
    sendPasswordResetEmail(user.email, resetToken);
  }
  res.status(204).end();
});

router.post('/reset-password', authLimiter, async (req, res) => {
  const data = parse(z.object({ token, password: newPassword }), req.body);
  const user = await User.findOne({ resetTokenHash: sha256(data.token), resetExpires: { $gt: new Date() } });
  if (!user) throw new AppError(400, 'This reset link is invalid or has expired', 'TOKEN_INVALID');
  user.passwordHash = await hashPassword(data.password);
  user.resetTokenHash = undefined;
  user.resetExpires = undefined;
  user.tokenVersion += 1;
  user.failedLogins = 0;
  user.lockUntil = undefined;
  user.emailVerified = true; // they just proved they own the inbox
  await user.save();
  await revokeAllSessions(user._id);
  res.status(204).end();
});

router.get('/me', requireAuth, (req, res) => {
  res.json({ user: req.user.toPublic() });
});

router.patch('/me', requireAuth, async (req, res) => {
  const data = parse(z.object({ name }).strict(), req.body);
  req.user.name = data.name;
  await req.user.save();
  res.json({ user: req.user.toPublic() });
});

router.post('/change-password', requireAuth, authLimiter, async (req, res) => {
  const data = parse(z.object({ currentPassword: anyPassword, newPassword }), req.body);
  if (!(await bcrypt.compare(data.currentPassword, req.user.passwordHash))) {
    throw new AppError(400, 'Current password is incorrect', 'WRONG_PASSWORD');
  }
  req.user.passwordHash = await hashPassword(data.newPassword);
  req.user.tokenVersion += 1;
  await req.user.save();
  await revokeAllSessions(req.user._id);
  const { body } = await startSession(req, res, req.user);
  res.json(body);
});

router.delete('/me', requireAuth, authLimiter, async (req, res) => {
  const data = parse(z.object({ password: anyPassword }), req.body);
  if (!(await bcrypt.compare(data.password, req.user.passwordHash))) {
    throw new AppError(400, 'Password is incorrect', 'WRONG_PASSWORD');
  }
  await Session.deleteMany({ userId: req.user._id });
  await User.deleteOne({ _id: req.user._id }); // payments are kept for accounting records
  clearRefreshCookie(res);
  res.status(204).end();
});

export default router;
