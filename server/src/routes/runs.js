import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { Client } from '../models/Client.js';
import { ReconItem, ReconRun, VendorFollowup } from '../models/Recon.js';
import { AppError, parse } from '../lib/errors.js';
import { escapeRegex } from '../lib/tokens.js';
import { requireAuth } from '../middleware/auth.js';
import { STATUS, vendorMessage } from '../engine/match.js';
import { normalizeGstin } from '../engine/gstin.js';
import { buildWorkbook } from '../services/export.js';

const router = Router();
router.use(requireAuth);

async function ownRun(req) {
  if (!mongoose.isValidObjectId(req.params.runId)) throw new AppError(404, 'Reconciliation not found', 'NOT_FOUND');
  const run = await ReconRun.findOne({ _id: req.params.runId, ownerId: req.user._id });
  if (!run) throw new AppError(404, 'Reconciliation not found', 'NOT_FOUND');
  const client = await Client.findOne({ _id: run.clientId, ownerId: req.user._id });
  if (!client) throw new AppError(404, 'Reconciliation not found', 'NOT_FOUND');
  return { run, client };
}

const monthLabel = (p) => new Date(`${p}-01T00:00:00Z`).toLocaleString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });

router.get('/:runId', async (req, res) => {
  const { run, client } = await ownRun(req);
  const followups = await VendorFollowup.find({ clientId: client._id });
  const byGstin = new Map(followups.map((f) => [f.gstin, { state: f.state, note: f.note, contactedAt: f.contactedAt }]));
  const history = await ReconRun.find({ clientId: client._id, period: run.period }).sort({ createdAt: -1 }).select('createdAt summary.itcAtRisk');
  res.json({
    run: { ...run.toPublic(), vendors: run.vendors.map((v) => ({ ...v, followup: byGstin.get(v.gstin) || { state: 'TO_CONTACT', note: '' } })) },
    client: client.toPublic(),
    history: history.map((h) => ({ id: String(h._id), createdAt: h.createdAt, itcAtRisk: h.summary?.itcAtRisk })),
  });
});

const listQuery = z.object({
  status: z.string().max(300).optional().transform((s) => (s ? s.split(',').filter((x) => STATUS[x]) : [])),
  q: z.string().trim().max(100).optional(),
  flag: z.string().regex(/^[A-Z0-9_]{1,40}$/).optional(),
  review: z.enum(['OPEN', 'RESOLVED', 'IGNORED']).optional(),
  sort: z.enum(['risk', 'supplier', 'status']).default('risk'),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

router.get('/:runId/items', async (req, res) => {
  const { run } = await ownRun(req);
  const q = parse(listQuery, req.query);
  const filter = { runId: run._id };
  if (q.status.length) filter.status = { $in: q.status };
  if (q.flag) filter.flagCodes = q.flag;
  if (q.review) filter['review.state'] = q.review;
  if (q.q) {
    const rx = { $regex: escapeRegex(q.q), $options: 'i' };
    filter.$or = [{ 'item.book.docNo': rx }, { 'item.gst.docNo': rx }, { 'item.supplierName': rx }, { supplierGstin: rx }];
  }
  const sort = q.sort === 'risk' ? { itcAtRisk: -1, _id: 1 } : q.sort === 'supplier' ? { 'item.supplierName': 1, _id: 1 } : { status: 1, _id: 1 };
  const [items, total] = await Promise.all([
    ReconItem.find(filter).sort(sort).skip((q.page - 1) * q.pageSize).limit(q.pageSize),
    ReconItem.countDocuments(filter),
  ]);
  res.json({ items: items.map((i) => i.toPublic()), total, page: q.page, pages: Math.max(1, Math.ceil(total / q.pageSize)) });
});

router.patch('/:runId/items/:itemId', async (req, res) => {
  const { run } = await ownRun(req);
  if (!mongoose.isValidObjectId(req.params.itemId)) throw new AppError(404, 'Item not found', 'NOT_FOUND');
  const data = parse(z.object({ state: z.enum(['OPEN', 'RESOLVED', 'IGNORED']).optional(), note: z.string().max(1000).optional() }).strict()
    .refine((d) => Object.keys(d).length > 0, 'Nothing to update'), req.body);
  const set = { 'review.by': req.user.email, 'review.at': new Date() };
  if (data.state) set['review.state'] = data.state;
  if (data.note !== undefined) set['review.note'] = data.note;
  const item = await ReconItem.findOneAndUpdate({ _id: req.params.itemId, runId: run._id }, { $set: set }, { returnDocument: 'after', runValidators: true });
  if (!item) throw new AppError(404, 'Item not found', 'NOT_FOUND');
  res.json({ item: item.toPublic() });
});

router.get('/:runId/vendors/:gstin/message', async (req, res) => {
  const { run, client } = await ownRun(req);
  const vendor = run.vendors.find((v) => v.gstin === normalizeGstin(req.params.gstin));
  if (!vendor) throw new AppError(404, 'Supplier not found in this reconciliation', 'NOT_FOUND');
  if (!vendor.toChase.length) throw new AppError(400, 'Nothing to chase for this supplier', 'NOTHING_TO_CHASE');
  res.json(vendorMessage(vendor, { clientName: client.name.replace(/ \(sample\)$/, ''), clientGstin: client.gstin, period: monthLabel(run.period) }));
});

router.get('/:runId/export', async (req, res) => {
  const { run, client } = await ownRun(req);
  const items = (await ReconItem.find({ runId: run._id }).sort({ status: 1, itcAtRisk: -1 })).map((i) => i.toPublic());
  const buffer = await buildWorkbook({ client, run, items });
  const name = `ITC-Guard_${client.name}_${run.period}`.replace(/[^\w.-]+/g, '_').slice(0, 100);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${name}.xlsx"`);
  res.send(buffer);
});

export default router;
