import { Router } from 'express';
import mongoose from 'mongoose';
import multer from 'multer';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { Client } from '../models/Client.js';
import { Upload } from '../models/Upload.js';
import { ReconRun, VendorFollowup } from '../models/Recon.js';
import { isPro } from '../models/User.js';
import { AppError, parse } from '../lib/errors.js';
import { requireAuth } from '../middleware/auth.js';
import { makeGstin, normalizeGstin, validateGstin } from '../engine/gstin.js';
import { ParseError, parseGstr2b } from '../engine/gstr2b.js';
import { BooksError, parseBooks } from '../engine/books.js';
import { SAMPLE_AS_OF, SAMPLE_CLIENT, SAMPLE_PERIOD, sample2b, sample2bNext, sampleBooksRows } from '../engine/sample.js';
import { MAX_UPLOAD_BYTES, readJsonFile, readRegisterRows } from '../services/files.js';
import { deleteClientData, runReconciliation, saveUpload } from '../services/recon.js';

const router = Router();
router.use(requireAuth);

export const FREE_CLIENT_LIMIT = 2;
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 5 } });
const uploadLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 60, standardHeaders: 'draft-7', legacyHeaders: false });
const period = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Period must be YYYY-MM');
const gstin = z.string().transform(normalizeGstin).superRefine((g, ctx) => {
  const v = validateGstin(g);
  if (!v.valid) ctx.addIssue({ code: 'custom', message: `GSTIN is invalid (${v.reason})` });
});

/** Loads a client owned by the signed-in user. Unknown and foreign ids both 404, so ids can't be probed. */
export async function ownClient(req, id = req.params.clientId) {
  if (!mongoose.isValidObjectId(id)) throw new AppError(404, 'Client not found', 'NOT_FOUND');
  const client = await Client.findOne({ _id: id, ownerId: req.user._id });
  if (!client) throw new AppError(404, 'Client not found', 'NOT_FOUND');
  return client;
}

async function latestRuns(clientIds) {
  const runs = await Promise.all(clientIds.map((clientId) =>
    ReconRun.findOne({ clientId }).sort({ createdAt: -1 }).select('clientId period summary createdAt').lean()));
  return new Map(runs.filter(Boolean).map((r) => [String(r.clientId), r]));
}

router.get('/', async (req, res) => {
  const clients = await Client.find({ ownerId: req.user._id }).sort({ isSample: 1, name: 1 });
  const latest = await latestRuns(clients.map((c) => c._id));
  res.json({
    clients: clients.map((c) => {
      const run = latest.get(String(c._id));
      return { ...c.toPublic(), latestRun: run ? { id: String(run._id), period: run.period, createdAt: run.createdAt, summary: run.summary } : null };
    }),
    limit: isPro(req.user) ? null : FREE_CLIENT_LIMIT,
  });
});

router.post('/', async (req, res) => {
  const data = parse(z.object({ name: z.string().trim().min(1, 'Name is required').max(120), gstin, tolerance: z.number().min(0).max(1000).optional() }).strict(), req.body);
  if (!isPro(req.user)) {
    const count = await Client.countDocuments({ ownerId: req.user._id, isSample: false });
    if (count >= FREE_CLIENT_LIMIT) throw new AppError(402, `The free plan includes ${FREE_CLIENT_LIMIT} clients. Upgrade to Pro for unlimited clients.`, 'PLAN_LIMIT');
  }
  if (await Client.exists({ ownerId: req.user._id, gstin: data.gstin })) {
    throw new AppError(409, `You already have a client with GSTIN ${data.gstin}`, 'DUPLICATE_GSTIN');
  }
  const client = await Client.create({ ...data, ownerId: req.user._id });
  res.status(201).json({ client: client.toPublic() });
});

/** One-click demo: a realistic client with October data already reconciled. */
router.post('/sample', async (req, res) => {
  let client = await Client.findOne({ ownerId: req.user._id, isSample: true });
  if (!client) {
    // Own GSTIN (entity code 9) so the sample never collides with a real client of the same firm.
    client = await Client.create({ ownerId: req.user._id, name: `${SAMPLE_CLIENT.name} (sample)`, gstin: makeGstin('36', SAMPLE_CLIENT.gstin.slice(2, 12), '9'), isSample: true });
    const books = parseBooks(sampleBooksRows());
    const oct = parseGstr2b(sample2b());
    const nov = parseGstr2b(sample2bNext());
    await saveUpload({ client, kind: 'BOOKS', period: SAMPLE_PERIOD, filename: 'sample-purchase-register.xlsx', docs: books.docs, errors: books.errors, warnings: books.warnings });
    await saveUpload({ client, kind: '2B', period: SAMPLE_PERIOD, filename: 'sample-gstr2b-oct.json', docs: oct.docs });
    await saveUpload({ client, kind: '2B', period: '2026-11', filename: 'sample-gstr2b-nov.json', docs: nov.docs });
    await runReconciliation(client, SAMPLE_PERIOD, { asOf: SAMPLE_AS_OF });
  }
  res.status(201).json({ client: client.toPublic() });
});

router.get('/:clientId', async (req, res) => {
  const client = await ownClient(req);
  res.json({ client: client.toPublic() });
});

router.patch('/:clientId', async (req, res) => {
  const client = await ownClient(req);
  const data = parse(z.object({ name: z.string().trim().min(1).max(120).optional(), tolerance: z.number().min(0).max(1000).optional() }).strict()
    .refine((d) => Object.keys(d).length > 0, 'Nothing to update'), req.body);
  Object.assign(client, data);
  await client.save();
  res.json({ client: client.toPublic() });
});

router.delete('/:clientId', async (req, res) => {
  const client = await ownClient(req);
  await deleteClientData(client._id);
  await client.deleteOne();
  res.status(204).end();
});

router.get('/:clientId/periods', async (req, res) => {
  const client = await ownClient(req);
  const [uploads, runs] = await Promise.all([
    Upload.find({ clientId: client._id }).sort({ period: -1 }),
    ReconRun.find({ clientId: client._id }).sort({ createdAt: -1 }).select('period summary createdAt'),
  ]);
  const periods = new Map();
  const get = (p) => periods.get(p) || periods.set(p, { period: p, twoB: null, books: null, latestRun: null }).get(p);
  for (const u of uploads) get(u.period)[u.kind === '2B' ? 'twoB' : 'books'] = u.toPublic();
  for (const r of runs) if (!get(r.period).latestRun) get(r.period).latestRun = { id: String(r._id), createdAt: r.createdAt, summary: r.summary };
  res.json({ periods: [...periods.values()].sort((a, b) => b.period.localeCompare(a.period)) });
});

const fileField = (req, res) => new Promise((resolve, reject) => {
  upload.single('file')(req, res, (err) => {
    if (!err) return resolve();
    if (err.code === 'LIMIT_FILE_SIZE') return reject(new AppError(413, `File is larger than ${MAX_UPLOAD_BYTES / 1024 / 1024} MB`, 'TOO_LARGE'));
    return reject(new AppError(400, 'Upload one file in the "file" field', 'BAD_UPLOAD'));
  });
});

router.post('/:clientId/uploads/2b', uploadLimiter, async (req, res) => {
  const client = await ownClient(req);
  await fileField(req, res);
  let parsed;
  try {
    parsed = parseGstr2b(readJsonFile(req.file));
  } catch (err) {
    if (err instanceof ParseError) throw new AppError(400, err.message, 'BAD_2B');
    throw err;
  }
  if (parsed.gstin && parsed.gstin !== client.gstin) {
    throw new AppError(400, `This GSTR-2B belongs to GSTIN ${parsed.gstin}, not ${client.name} (${client.gstin}).`, 'WRONG_CLIENT');
  }
  const p = parsed.period || parse(z.object({ period }), req.body).period;
  if (req.body?.period && parsed.period && req.body.period !== parsed.period) {
    throw new AppError(400, `This GSTR-2B is for ${parsed.period}, not ${req.body.period}.`, 'WRONG_PERIOD');
  }
  const saved = await saveUpload({ client, kind: '2B', period: p, filename: req.file.originalname, docs: parsed.docs, meta: { generatedOn: parsed.generatedOn, skipped: parsed.skipped } });
  res.status(201).json({ upload: saved.toPublic() });
});

router.post('/:clientId/uploads/books', uploadLimiter, async (req, res) => {
  const client = await ownClient(req);
  await fileField(req, res);
  const { period: p } = parse(z.object({ period }), req.body);
  const rows = await readRegisterRows(req.file);
  let parsed;
  try {
    parsed = parseBooks(rows);
  } catch (err) {
    if (err instanceof BooksError) throw new AppError(400, err.message, 'BAD_REGISTER');
    throw err;
  }
  const saved = await saveUpload({
    client, kind: 'BOOKS', period: p, filename: req.file.originalname, docs: parsed.docs, errors: parsed.errors, warnings: parsed.warnings,
    meta: { headerRow: parsed.headerRow, mappedColumns: Object.keys(parsed.mapping) },
  });
  res.status(201).json({ upload: saved.toPublic() });
});

router.delete('/:clientId/uploads/:uploadId', async (req, res) => {
  const client = await ownClient(req);
  if (!mongoose.isValidObjectId(req.params.uploadId)) throw new AppError(404, 'Upload not found', 'NOT_FOUND');
  const found = await Upload.findOne({ _id: req.params.uploadId, clientId: client._id });
  if (!found) throw new AppError(404, 'Upload not found', 'NOT_FOUND');
  await mongoose.model('DocRecord').deleteMany({ uploadId: found._id });
  await found.deleteOne();
  res.status(204).end();
});

router.post('/:clientId/periods/:period/reconcile', async (req, res) => {
  const client = await ownClient(req);
  const { period: p } = parse(z.object({ period }), req.params);
  const run = await runReconciliation(client, p, { asOf: client.isSample ? SAMPLE_AS_OF : undefined });
  res.status(201).json({ run: run.toPublic() });
});

router.put('/:clientId/followups/:gstin', async (req, res) => {
  const client = await ownClient(req);
  const g = normalizeGstin(req.params.gstin);
  if (!/^[0-9A-Z]{15}$/.test(g)) throw new AppError(400, 'Invalid GSTIN', 'VALIDATION');
  const data = parse(z.object({ state: z.enum(['TO_CONTACT', 'CONTACTED', 'RESOLVED']), note: z.string().max(2000).optional() }).strict(), req.body);
  const followup = await VendorFollowup.findOneAndUpdate(
    { clientId: client._id, gstin: g },
    { $set: { ...data, ...(data.state === 'CONTACTED' ? { contactedAt: new Date() } : {}) } },
    { upsert: true, returnDocument: 'after', runValidators: true }
  );
  res.json({ followup: { gstin: followup.gstin, state: followup.state, note: followup.note, contactedAt: followup.contactedAt } });
});

export default router;
