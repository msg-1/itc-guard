import mongoose from 'mongoose';
import { Upload } from '../models/Upload.js';
import { DocRecord } from '../models/DocRecord.js';
import { ReconItem, ReconRun } from '../models/Recon.js';
import { AppError } from '../lib/errors.js';
import { reconcile } from '../engine/match.js';
import { invoiceKeys } from '../engine/normalize.js';

/** Stores a parsed upload, replacing any earlier upload for the same client/period/kind. */
export async function saveUpload({ client, kind, period, filename, docs, errors = [], warnings = [], meta = {} }) {
  const old = await Upload.findOne({ clientId: client._id, period, kind });
  if (old) {
    await DocRecord.deleteMany({ uploadId: old._id });
    await old.deleteOne();
  }
  const upload = await Upload.create({
    ownerId: client.ownerId, clientId: client._id, kind, period, filename: String(filename || '').slice(0, 200),
    docCount: docs.length, rowErrors: errors.slice(0, 1000), rowWarnings: warnings.slice(0, 1000), meta,
  });
  for (let i = 0; i < docs.length; i += 1000) {
    await DocRecord.insertMany(docs.slice(i, i + 1000).map((doc) => ({ uploadId: upload._id, clientId: client._id, kind, period, doc })), { ordered: false });
  }
  return upload;
}

const shift = (period, months) => {
  const [y, m] = period.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + months, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};

async function docsFor(clientId, kind, periods) {
  const rows = await DocRecord.find({ clientId, kind, period: { $in: periods } }).lean();
  const byPeriod = new Map(periods.map((p) => [p, []]));
  for (const r of rows) byPeriod.get(r.period)?.push(r.doc);
  return byPeriod;
}

// Same document across runs, so a CA's review notes survive a re-upload.
const itemKey = (it) => [it.supplierGstin, it.docType, it.book ? invoiceKeys(it.book.docNo).norm : '-', it.gst ? invoiceKeys(it.gst.docNo).norm : '-'].join('|');

/** Runs the engine for one client and period and stores the results. */
export async function runReconciliation(client, period, { asOf } = {}) {
  const [twoB, books] = await Promise.all([
    Upload.findOne({ clientId: client._id, period, kind: '2B' }),
    Upload.findOne({ clientId: client._id, period, kind: 'BOOKS' }),
  ]);
  if (!twoB || !books) {
    const missing = [!twoB && 'GSTR-2B', !books && 'purchase register'].filter(Boolean).join(' and ');
    throw new AppError(409, `Upload the ${missing} for ${period} first`, 'MISSING_UPLOADS');
  }
  // Neighbouring months catch invoices reported or booked in a different month.
  const nearby = [-3, -2, -1, 1, 2, 3].map((n) => shift(period, n));
  const [gstMap, bookMap] = await Promise.all([
    docsFor(client._id, '2B', [period, ...nearby]),
    docsFor(client._id, 'BOOKS', [period, ...nearby]),
  ]);
  const others = (map) => nearby.filter((p) => map.get(p)?.length).map((p) => ({ period: p, docs: map.get(p) }));
  const options = { tolerancePaise: Math.round(client.tolerance * 100), recipientGstin: client.gstin, asOf: asOf || new Date().toISOString().slice(0, 10) };
  const result = reconcile({ books: bookMap.get(period), gst: gstMap.get(period), otherGst: others(gstMap), otherBooks: others(bookMap) }, options);

  const previous = await ReconRun.findOne({ clientId: client._id, period }).sort({ createdAt: -1 });
  const carried = new Map();
  if (previous) {
    const reviewed = await ReconItem.find({ runId: previous._id, 'review.state': { $ne: 'OPEN' } }).lean();
    for (const r of reviewed) carried.set(r.key, r.review);
    const noted = await ReconItem.find({ runId: previous._id, 'review.state': 'OPEN', 'review.note': { $ne: '' } }).lean();
    for (const r of noted) carried.set(r.key, r.review);
  }

  const run = await ReconRun.create({
    ownerId: client.ownerId, clientId: client._id, period, asOf: options.asOf, options: { tolerance: client.tolerance },
    summary: result.summary, vendors: result.vendors, uploads: { twoB: twoB._id, books: books._id },
  });
  const docs = result.items.map((item) => {
    const key = itemKey(item);
    return {
      runId: run._id, clientId: client._id, key, status: item.status, supplierGstin: item.supplierGstin, itcAtRisk: item.itcAtRisk,
      flagCodes: item.flags.map((f) => f.code), item, review: carried.get(key) || { state: 'OPEN', note: '' },
    };
  });
  for (let i = 0; i < docs.length; i += 1000) await ReconItem.insertMany(docs.slice(i, i + 1000), { ordered: false });

  // Keep the 5 most recent runs per period.
  const old = await ReconRun.find({ clientId: client._id, period }).sort({ createdAt: -1 }).skip(5).select('_id');
  if (old.length) {
    const ids = old.map((r) => r._id);
    await ReconItem.deleteMany({ runId: { $in: ids } });
    await ReconRun.deleteMany({ _id: { $in: ids } });
  }
  return run;
}

export async function deleteClientData(clientId) {
  const id = new mongoose.Types.ObjectId(String(clientId));
  await Promise.all([
    DocRecord.deleteMany({ clientId: id }),
    Upload.deleteMany({ clientId: id }),
    ReconItem.deleteMany({ clientId: id }),
    ReconRun.deleteMany({ clientId: id }),
    mongoose.model('VendorFollowup').deleteMany({ clientId: id }),
  ]);
}
