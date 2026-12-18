import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { User } from '../models/User.js';
import { Payment } from '../models/Payment.js';
import { AppError, parse } from '../lib/errors.js';
import { escapeRegex } from '../lib/tokens.js';
import { revokeAllSessions } from '../lib/sessions.js';
import { requireAuth, requireRole } from '../middleware/auth.js';

const router = Router();
router.use(requireAuth, requireRole('admin'));

const PAGE_SIZE = 20;

router.get('/stats', async (_req, res) => {
  const [users, pro, revenue] = await Promise.all([
    User.countDocuments(),
    User.countDocuments({ plan: 'pro', proUntil: { $gt: new Date() } }),
    Payment.aggregate([
      { $match: { status: 'paid' } },
      { $group: { _id: '$currency', total: { $sum: '$amount' }, count: { $sum: 1 } } },
    ]),
  ]);
  res.json({ users, pro, revenue: revenue.map((r) => ({ currency: r._id, total: r.total, count: r.count })) });
});

router.get('/users', async (req, res) => {
  const q = parse(
    z.object({
      page: z.coerce.number().int().min(1).max(10_000).default(1),
      search: z.string().trim().max(100).default(''),
    }),
    req.query
  );
  const filter = q.search
    ? { $or: [{ email: { $regex: escapeRegex(q.search), $options: 'i' } }, { name: { $regex: escapeRegex(q.search), $options: 'i' } }] }
    : {};
  const [users, total] = await Promise.all([
    User.find(filter).sort({ createdAt: -1 }).skip((q.page - 1) * PAGE_SIZE).limit(PAGE_SIZE),
    User.countDocuments(filter),
  ]);
  res.json({ users: users.map((u) => u.toPublic()), total, page: q.page, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)) });
});

const patchSchema = z
  .object({
    disabled: z.boolean().optional(),
    role: z.enum(['user', 'admin']).optional(),
    plan: z.enum(['free', 'pro']).optional(),
  })
  .strict()
  .refine((d) => Object.keys(d).length > 0, 'Nothing to update');

router.patch('/users/:id', async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw new AppError(400, 'Invalid user id', 'VALIDATION');
  const data = parse(patchSchema, req.body);
  if (req.params.id === String(req.user._id)) {
    throw new AppError(400, 'You cannot change your own account here', 'SELF_UPDATE');
  }
  const signOut = data.disabled === true || data.role !== undefined;
  const set = { ...data };
  if (data.plan === 'pro') set.proUntil = new Date(Date.now() + 365 * 86400000); // admin grant: 12 months
  if (data.plan === 'free') set.proUntil = null;
  const user = await User.findByIdAndUpdate(
    req.params.id,
    { $set: set, ...(signOut ? { $inc: { tokenVersion: 1 } } : {}) },
    { returnDocument: 'after', runValidators: true }
  );
  if (!user) throw new AppError(404, 'User not found', 'NOT_FOUND');
  if (signOut) await revokeAllSessions(user._id);
  req.log?.info({ admin: String(req.user._id), target: String(user._id), change: data }, 'admin updated user');
  res.json({ user: user.toPublic() });
});

export default router;
