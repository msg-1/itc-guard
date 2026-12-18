// ITC Guard product API end to end: clients, uploads, reconciliation, review, vendors, export, isolation.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import writeExcelFile from 'write-excel-file/node';
import readExcelFile from 'read-excel-file/node';
import { connectDB, disconnectDB } from '../src/db.js';
import { outbox } from '../src/lib/mailer.js';
import { DocRecord } from '../src/models/DocRecord.js';
import { ReconItem } from '../src/models/Recon.js';
import { makeGstin } from '../src/engine/gstin.js';
import { SAMPLE_CLIENT, sample2b, sample2bNext, sampleBooksRows } from '../src/engine/sample.js';
import { startServer, client } from './helpers.js';

let dbReady = false;
if (process.env.TEST_DB_NO_TTL === '1') {
  for (const m of Object.values(mongoose.models)) {
    m.schema.eachPath((_, type) => { if (type._index?.expireAfterSeconds !== undefined) type._index = true; });
  }
}
try {
  await connectDB(process.env.MONGO_URI.replace(/\/[^/]*$/, '/itcguard_product_test'), { serverSelectionTimeoutMS: 2000 });
  await mongoose.connection.dropDatabase();
  await Promise.all(Object.values(mongoose.models).map((m) => m.syncIndexes()));
  dbReady = true;
} catch (err) {
  await disconnectDB().catch(() => {});
  console.warn(`[product] skipped: MongoDB not reachable (${err.message})`);
}

const PASSWORD = 'correct-horse-42';
const xlsx = (rows) => writeExcelFile([{ sheet: 'Register', data: rows.map((r) => r.map((v) => (v === '' ? null : v))) }]).toBuffer();
const ME = SAMPLE_CLIENT.gstin;

describe('ITC Guard API', { skip: !dbReady && 'MongoDB not reachable' }, () => {
  let srv;
  let alice; // owns the main client
  let mallory; // another firm, must never see Alice's data
  let clientId;
  let runId;

  async function user(email) {
    const c = client(srv.base);
    const r = await c.req('POST', '/auth/signup', { name: email.split('@')[0], email, password: PASSWORD });
    assert.equal(r.status, 201);
    return c;
  }

  before(async () => {
    srv = await startServer();
    alice = await user('alice@firm.in');
    mallory = await user('mallory@other.in');
  });
  after(async () => { await srv?.close(); await disconnectDB(); });

  test('clients: GSTIN is validated, duplicates refused, free plan limited to 2 (sample excluded)', async () => {
    const bad = await alice.req('POST', '/clients', { name: 'Typo Co', gstin: `${ME.slice(0, 14)}${ME[14] === 'A' ? 'B' : 'A'}` });
    assert.equal(bad.status, 400);
    assert.match(bad.data.error, /checksum/);
    assert.equal((await alice.req('POST', '/clients', { name: '', gstin: ME })).status, 400);
    assert.equal((await alice.req('POST', '/clients', { name: 'X', gstin: ME, ownerId: 'x' })).status, 400, 'unknown fields rejected');

    const created = await alice.req('POST', '/clients', { name: 'Sharma Textiles', gstin: ME.toLowerCase() });
    assert.equal(created.status, 201);
    assert.equal(created.data.client.gstin, ME, 'GSTIN normalised to upper case');
    clientId = created.data.client.id;
    assert.equal((await alice.req('POST', '/clients', { name: 'Again', gstin: ME })).data.code, 'DUPLICATE_GSTIN');

    assert.equal((await alice.req('POST', '/clients/sample')).status, 201);
    assert.equal((await alice.req('POST', '/clients', { name: 'Second', gstin: makeGstin('29', 'AAACZ1234Q') })).status, 201);
    const third = await alice.req('POST', '/clients', { name: 'Third', gstin: makeGstin('29', 'AAACZ5678R') });
    assert.equal(third.status, 402);
    assert.equal(third.data.code, 'PLAN_LIMIT');
    const list = await alice.req('GET', '/clients');
    assert.equal(list.data.clients.length, 3);
    assert.equal(list.data.limit, 2);
  });

  test('another firm cannot see, change, upload to or reconcile Alice\'s client', async () => {
    for (const [method, path, body] of [
      ['GET', `/clients/${clientId}`], ['PATCH', `/clients/${clientId}`, { name: 'pwned' }], ['DELETE', `/clients/${clientId}`],
      ['GET', `/clients/${clientId}/periods`], ['POST', `/clients/${clientId}/periods/2026-10/reconcile`],
      ['PUT', `/clients/${clientId}/followups/${ME}`, { state: 'RESOLVED' }],
    ]) {
      assert.equal((await mallory.req(method, path, body)).status, 404, `${method} ${path}`);
    }
    assert.equal((await mallory.upload(`/clients/${clientId}/uploads/2b`, '2b.json', JSON.stringify(sample2b()))).status, 404);
    assert.equal((await mallory.req('GET', '/clients')).data.clients.length, 0);
    assert.equal((await mallory.req('GET', '/clients/not-an-id')).status, 404);
  });

  test('2B upload: wrong file type, wrong client, bad JSON and missing file are explained', async () => {
    const path = `/clients/${clientId}/uploads/2b`;
    assert.match((await alice.upload(path, '2b.xlsx', 'x')).data.error, /\.json file/);
    assert.match((await alice.upload(path, '2b.json', '{not json')).data.error, /not valid JSON/);
    assert.match((await alice.upload(path, '2b.json', '{"a":1}')).data.error, /does not look like a GSTR-2B/);
    assert.equal((await alice.upload(path, undefined, undefined)).data.code, 'NO_FILE');
    const other = sample2b();
    other.data.gstin = makeGstin('27', 'AAPFU0939F');
    const wrong = await alice.upload(path, '2b.json', JSON.stringify(other));
    assert.equal(wrong.data.code, 'WRONG_CLIENT');
    assert.match(wrong.data.error, /belongs to GSTIN/);
    assert.equal((await alice.upload(path, '2b.json', JSON.stringify(sample2b()), { period: '2026-09' })).data.code, 'WRONG_PERIOD');
    const big = await alice.upload(path, '2b.json', Buffer.alloc(16 * 1024 * 1024, 32));
    assert.equal(big.status, 413);
  });

  test('reconcile refuses to run until both files are in', async () => {
    const r = await alice.req('POST', `/clients/${clientId}/periods/2026-10/reconcile`);
    assert.equal(r.status, 409);
    assert.match(r.data.error, /GSTR-2B and purchase register/);
    assert.equal((await alice.req('POST', `/clients/${clientId}/periods/2026-13/reconcile`)).status, 400);
  });

  test('uploads: real 2B and an Excel register with row errors', async () => {
    const twoB = await alice.upload(`/clients/${clientId}/uploads/2b`, 'GSTR2B_102026.json', JSON.stringify(sample2b()));
    assert.equal(twoB.status, 201, JSON.stringify(twoB.data));
    assert.equal(twoB.data.upload.period, '2026-10');
    assert.equal(twoB.data.upload.docCount, 17);
    assert.equal((await alice.upload(`/clients/${clientId}/uploads/2b`, 'nov.json', JSON.stringify(sample2bNext()))).status, 201);

    const rows = sampleBooksRows();
    rows.splice(5, 0, [makeGstin('27', 'AABCM2222B'), 'Bad row', 'Invoice', 'X-1', '99-99-2026', 100, 18, 0, 0, 0, 118, '']);
    const path = `/clients/${clientId}/uploads/books`;
    assert.equal((await alice.upload(path, 'pr.xlsx', await xlsx(rows))).data.code, 'VALIDATION', 'period is required');
    assert.match((await alice.upload(path, 'pr.xls', 'x', { period: '2026-10' })).data.error, /Save As/);
    assert.match((await alice.upload(path, 'pr.xlsx', 'not a zip', { period: '2026-10' })).data.error, /not a valid .xlsx/);
    assert.match((await alice.upload(path, 'pr.csv', 'a,b\n1,2', { period: '2026-10' })).data.error, /Could not find these columns/);
    const ok = await alice.upload(path, 'Purchase register Oct.xlsx', await xlsx(rows), { period: '2026-10' });
    assert.equal(ok.status, 201, JSON.stringify(ok.data));
    assert.equal(ok.data.upload.docCount, 22);
    assert.equal(ok.data.upload.errorCount, 1);
    assert.equal(ok.data.upload.errors[0].row, 6);
    assert.match(ok.data.upload.errors[0].message, /not a valid date/);
    assert.equal(ok.data.upload.warningCount, 2);
  });

  test('a semicolon CSV export with a BOM also works, and replaces the previous upload', async () => {
    const rows = sampleBooksRows().slice(2).map((r) => r.map((v) => (typeof v === 'string' && v.includes(';') ? `"${v}"` : v)).join(';'));
    const r = await alice.upload(`/clients/${clientId}/uploads/books`, 'pr.csv', `\uFEFF${rows.join('\r\n')}`, { period: '2026-10' });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.equal(r.data.upload.docCount, 22);
    assert.equal(r.data.upload.errorCount, 0);
    const periods = await alice.req('GET', `/clients/${clientId}/periods`);
    const oct = periods.data.periods.find((p) => p.period === '2026-10');
    assert.equal(oct.books.filename, 'pr.csv');
    assert.equal(await DocRecord.countDocuments({ clientId, kind: 'BOOKS' }), 22, 'old upload\'s documents were removed');
  });

  test('reconcile: results, filters, search and pagination', async () => {
    const r = await alice.req('POST', `/clients/${clientId}/periods/2026-10/reconcile`);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    runId = r.data.run.id;
    const s = r.data.run.summary;
    assert.equal(s.counts.MATCHED + s.counts.MATCHED_MINOR, 11);
    assert.equal(s.counts.OTHER_PERIOD, 1, 'November 2B was used for the timing difference');
    assert.ok(s.itcAtRisk > 0);

    const missing = await alice.req('GET', `/runs/${runId}/items?status=MISSING_IN_2B`);
    assert.equal(missing.data.total, 4);
    assert.ok(missing.data.items.every((i) => i.status === 'MISSING_IN_2B'));
    assert.ok(missing.data.items[0].itcAtRisk >= missing.data.items[1].itcAtRisk, 'sorted by money at risk');
    const search = await alice.req('GET', `/runs/${runId}/items?q=ccm/889`);
    assert.equal(search.data.total, 1);
    assert.equal(search.data.items[0].status, 'VALUE_MISMATCH');
    assert.equal((await alice.req('GET', `/runs/${runId}/items?q=.*`)).data.total, 0, 'search is literal, not regex');
    const flagged = await alice.req('GET', `/runs/${runId}/items?flag=RULE37_REVERSAL_DUE`);
    assert.equal(flagged.data.items[0].book.docNo, 'HE-1880');
    const page = await alice.req('GET', `/runs/${runId}/items?pageSize=5&page=2`);
    assert.equal(page.data.items.length, 5);
    assert.equal(page.data.pages, 5);
    assert.equal((await alice.req('GET', `/runs/${runId}/items?pageSize=500`)).status, 400);
    assert.equal((await alice.req('GET', `/runs/${runId}/items?status=BOGUS`)).data.total, 24, 'unknown statuses are ignored');
  });

  test('review notes survive a re-run after the register is re-uploaded', async () => {
    const item = (await alice.req('GET', `/runs/${runId}/items?q=DL/55`)).data.items[0];
    const patched = await alice.req('PATCH', `/runs/${runId}/items/${item.id}`, { state: 'RESOLVED', note: 'Supplier promised to file by 20th' });
    assert.equal(patched.data.item.review.state, 'RESOLVED');
    assert.equal(patched.data.item.review.by, 'alice@firm.in');
    assert.equal((await alice.req('PATCH', `/runs/${runId}/items/${item.id}`, { state: 'DONE' })).status, 400);
    assert.equal((await alice.req('PATCH', `/runs/${runId}/items/${item.id}`, {})).status, 400);

    await alice.upload(`/clients/${clientId}/uploads/books`, 'pr2.xlsx', await xlsx(sampleBooksRows()), { period: '2026-10' });
    const rerun = await alice.req('POST', `/clients/${clientId}/periods/2026-10/reconcile`);
    const again = (await alice.req('GET', `/runs/${rerun.data.run.id}/items?q=DL/55`)).data.items[0];
    assert.equal(again.review.state, 'RESOLVED');
    assert.equal(again.review.note, 'Supplier promised to file by 20th');
    const detail = await alice.req('GET', `/runs/${rerun.data.run.id}`);
    assert.equal(detail.data.history.length, 2);
    runId = rerun.data.run.id;
  });

  test('vendors: ranked list, ready-to-send message, follow-up tracking', async () => {
    const run = (await alice.req('GET', `/runs/${runId}`)).data.run;
    const delhi = run.vendors[0];
    assert.equal(delhi.name, 'Delhi Logistics');
    assert.equal(delhi.followup.state, 'TO_CONTACT');
    const msg = await alice.req('GET', `/runs/${runId}/vendors/${delhi.gstin}/message`);
    assert.match(msg.data.subject, /October 2026/);
    assert.match(msg.data.body, /Dear Delhi Logistics/);
    assert.match(msg.data.body, /Sharma Textiles \(GSTIN/);
    const matchedOnly = run.vendors.find((v) => v.toChase.length === 0);
    assert.equal((await alice.req('GET', `/runs/${runId}/vendors/${matchedOnly.gstin}/message`)).data.code, 'NOTHING_TO_CHASE');
    assert.equal((await alice.req('GET', `/runs/${runId}/vendors/27AAAAA0000A1Z5/message`)).status, 404);

    const put = await alice.req('PUT', `/clients/${clientId}/followups/${delhi.gstin}`, { state: 'CONTACTED', note: 'Emailed accounts@' });
    assert.equal(put.data.followup.state, 'CONTACTED');
    assert.ok(put.data.followup.contactedAt);
    const after = (await alice.req('GET', `/runs/${runId}`)).data.run.vendors[0];
    assert.equal(after.followup.note, 'Emailed accounts@');
  });

  test('Excel export is a real workbook with every sheet', async () => {
    const r = await alice.download(`/runs/${runId}/export`);
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-disposition'), /ITC-Guard_Sharma_Textiles_2026-10\.xlsx/);
    const sheets = await readExcelFile(r.buffer);
    assert.deepEqual(sheets.map((s) => s.sheet), ['Summary', 'All documents', 'Missing in 2B', 'Mismatches', 'Missing in books', 'IMS actions', 'Suppliers']);
    assert.equal(sheets[1].data.length, 25, 'header + 24 documents');
    assert.ok(sheets[1].data.some((row) => row.includes('Supplier promised to file by 20th')), 'review notes exported');
    const tpl = await client(srv.base).download('/template/purchase-register.xlsx');
    assert.equal(tpl.status, 200);
    assert.equal((await readExcelFile(tpl.buffer))[0].data[0][0], 'Supplier GSTIN');
  });

  test('runs and items of another firm are invisible', async () => {
    assert.equal((await mallory.req('GET', `/runs/${runId}`)).status, 404);
    assert.equal((await mallory.req('GET', `/runs/${runId}/items`)).status, 404);
    assert.equal((await mallory.download(`/runs/${runId}/export`)).status, 404);
    const anItem = (await alice.req('GET', `/runs/${runId}/items?pageSize=1`)).data.items[0];
    assert.equal((await mallory.req('PATCH', `/runs/${runId}/items/${anItem.id}`, { state: 'IGNORED' })).status, 404);
    assert.equal((await mallory.req('GET', `/runs/${runId}/vendors/${anItem.supplierGstin}/message`)).status, 404);
  });

  test('sample client is created once and already reconciled', async () => {
    const again = await alice.req('POST', '/clients/sample');
    const list = (await alice.req('GET', '/clients')).data.clients;
    const sample = list.find((c) => c.isSample);
    assert.equal(sample.id, again.data.client.id);
    assert.equal(list.filter((c) => c.isSample).length, 1);
    assert.equal(sample.latestRun.summary.counts.PROBABLE, 1);
    assert.equal(sample.latestRun.period, '2026-10');
  });

  test('deleting a client removes all of its data', async () => {
    const sample = (await alice.req('GET', '/clients')).data.clients.find((c) => c.isSample);
    assert.ok(await DocRecord.countDocuments({ clientId: sample.id }) > 0);
    assert.equal((await alice.req('DELETE', `/clients/${sample.id}`)).status, 204);
    assert.equal(await DocRecord.countDocuments({ clientId: sample.id }), 0);
    assert.equal(await ReconItem.countDocuments({ clientId: sample.id }), 0);
    assert.equal((await alice.req('GET', `/clients/${sample.id}`)).status, 404);
    void outbox;
  });
});
