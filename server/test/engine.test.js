// Reconciliation engine: parsers, matching rules, money, deadlines, invariants and performance.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { gstinChecksum, makeGstin, normalizeGstin, validateGstin } from '../src/engine/gstin.js';
import { compareInvoiceNumbers, docTypeOf, invoiceKeys, parseDate, parsePeriod, toPaise } from '../src/engine/normalize.js';
import { ParseError, parseGstr2b } from '../src/engine/gstr2b.js';
import { BooksError, parseBooks } from '../src/engine/books.js';
import { reconcile, STATUS, vendorMessage } from '../src/engine/match.js';
import { SAMPLE_AS_OF, SAMPLE_CLIENT, SUPPLIERS, sample2b, sample2bNext, sampleBooksRows } from '../src/engine/sample.js';

const G1 = makeGstin('27', 'AABCM2222B');
const G2 = makeGstin('29', 'AABCB4444D');
const ME = makeGstin('36', 'AAJCS4321K');

describe('GSTIN', () => {
  test('accepts a real-world valid GSTIN and generated ones', () => {
    assert.equal(validateGstin('27AAPFU0939F1ZV').valid, true);
    assert.equal(validateGstin(G1).valid, true);
    assert.equal(validateGstin(' 27aapfu0939f1zv ').valid, true, 'case and spaces are normalised');
  });
  test('rejects typos, bad format and unknown states with a reason', () => {
    assert.match(validateGstin('27AAPFU0939F1ZA').reason, /checksum/);
    assert.match(validateGstin('27AAPFU0939F1Z').reason, /15 characters/);
    assert.match(validateGstin('2AAAPFU0939F1ZV').reason, /format/);
    assert.match(validateGstin(`99${G1.slice(2, 14)}${gstinChecksum(`99${G1.slice(2, 14)}`)}`).reason, /state/);
    assert.equal(validateGstin('').reason, 'missing');
    assert.equal(normalizeGstin(null), '');
  });
});

describe('amounts, dates, periods, types', () => {
  test('toPaise handles Indian formatting and rejects junk', () => {
    assert.equal(toPaise(1234.5), 123450);
    assert.equal(toPaise('1,23,456.78'), 12345678);
    assert.equal(toPaise('₹ 500'), 50000);
    assert.equal(toPaise('Rs. 99.99'), 9999);
    assert.equal(toPaise('(250.50)'), -25050);
    assert.equal(toPaise('100-'), -10000);
    assert.equal(toPaise(0.1 + 0.2), 30, 'no float drift');
    assert.equal(toPaise(''), null);
    assert.equal(toPaise(null), null);
    assert.ok(Number.isNaN(toPaise('abc')));
    assert.ok(Number.isNaN(toPaise(Infinity)));
  });
  test('parseDate understands Excel serials, Date objects and Indian text formats', () => {
    assert.equal(parseDate(new Date(Date.UTC(2026, 9, 5))), '2026-10-05');
    assert.equal(parseDate(46300), '2026-10-05');
    assert.equal(parseDate('05-10-2026'), '2026-10-05');
    assert.equal(parseDate('5/10/26'), '2026-10-05');
    assert.equal(parseDate('05.10.2026'), '2026-10-05');
    assert.equal(parseDate('2026-10-05'), '2026-10-05');
    assert.equal(parseDate('2026-10-05T00:00:00.000Z'), '2026-10-05');
    assert.equal(parseDate('05-Oct-2026'), '2026-10-05');
    assert.equal(parseDate('5 October 2026'), '2026-10-05');
    assert.equal(parseDate('31-02-2026'), null, 'impossible date');
    assert.equal(parseDate('01-01-2016'), null, 'before GST');
    assert.equal(parseDate('next tuesday'), null);
    assert.equal(parseDate(5), null);
  });
  test('parsePeriod and docTypeOf', () => {
    assert.equal(parsePeriod('102026'), '2026-10');
    assert.equal(parsePeriod('2026-10'), '2026-10');
    assert.equal(parsePeriod('132026'), null);
    assert.equal(docTypeOf('Credit Note'), 'CN');
    assert.equal(docTypeOf('C'), 'CN');
    assert.equal(docTypeOf('Debit note'), 'DN');
    assert.equal(docTypeOf('Tax Invoice'), 'INV');
    assert.equal(docTypeOf('', true), 'CN', 'negative amounts without a type are credit notes');
  });
});

describe('invoice numbers', () => {
  const cmp = (a, b) => compareInvoiceNumbers(invoiceKeys(a), invoiceKeys(b)).score;
  test('formatting, leading zeros and case are the same document', () => {
    assert.equal(cmp('INV/001', 'INV/001'), 1);
    assert.equal(cmp('inv-001', 'INV/1'), 0.97);
    assert.equal(cmp('BMT 0077', 'bmt-77'), 0.97);
  });
  test('financial-year tags in any style are ignored', () => {
    for (const [a, b] of [['INV/24-25/0042', 'INV-42'], ['2024-25/42', '42/2024-25'], ['INV/2425/42', 'INV42'], ['SI/2024/25/9', 'SI-9']]) {
      assert.ok(cmp(a, b) >= 0.93, `${a} vs ${b} = ${cmp(a, b)}`);
    }
  });
  test('a bare number that looks like a year is not stripped', () => {
    assert.equal(invoiceKeys('2425').nofy, '2425');
    assert.equal(cmp('2425', '2526'), 0);
  });
  test('prefix change and typos are weaker matches; different documents score zero', () => {
    assert.equal(cmp('A-1234', '1234'), 0.8);
    assert.ok(cmp('PPC/7781', 'PPC/7718') > 0.6, 'transposed digits');
    assert.ok(cmp('PPC/7781', 'PPC/7718') < 0.92);
    assert.equal(cmp('INV-100', 'SR-100'), 0, 'different series');
    assert.equal(cmp('ABC', 'XYZ'), 0);
    assert.equal(cmp('', 'X'), 0);
  });
});

const twoB = (docdata, extra = {}) => ({ data: { gstin: ME, rtnprd: '102026', gendt: '14-11-2026', docdata, ...extra } });
const inv = (inum, dt, amt, extra = {}) => ({ inum, dt, val: amt.txval + (amt.igst || 0), pos: '36', rev: 'N', itcavl: 'Y', ...amt, ...extra });

describe('GSTR-2B parser', () => {
  test('reads the portal layout, the API wrapper and a bare docdata', () => {
    const doc = { b2b: [{ ctin: G1, trdnm: 'A', supfildt: '11-11-2026', supprd: '102026', inv: [inv('X1', '01-10-2026', { txval: 100, igst: 18 })] }] };
    for (const wrapped of [twoB(doc), { data: twoB(doc) }, { gstin: ME, rtnprd: '102026', docdata: doc }]) {
      const r = parseGstr2b(wrapped);
      assert.equal(r.docs.length, 1);
      assert.equal(r.period, '2026-10');
      assert.equal(r.docs[0].igst, 1800);
      assert.equal(r.docs[0].supplierFiledOn, '2026-11-11');
    }
  });
  test('sums item-level amounts, types notes, honours itcavl and BOM', () => {
    const r = parseGstr2b(`\uFEFF${JSON.stringify(twoB({
      b2b: [{ ctin: G1, inv: [inv('X1', '01-10-2026', {}, { items: [{ txval: 100, igst: 18 }, { txval: 50, igst: 9 }], itcavl: 'N', rsn: 'P' })] }],
      cdnr: [{ ctin: G1, nt: [{ ntnum: 'C1', typ: 'C', dt: '02-10-2026', txval: 10, igst: 1.8 }, { ntnum: 'D1', typ: 'D', dt: '02-10-2026', txval: 20, igst: 3.6 }] }],
      isd: [{ ctin: G2, doclist: [{}, {}] }],
      impg: [{}],
    }))}`);
    const [x, c, d] = r.docs;
    assert.equal(x.taxable, 15000);
    assert.equal(x.igst, 2700);
    assert.equal(x.itcAvailable, false);
    assert.equal(x.itcReasonCode, 'P');
    assert.equal(c.docType, 'CN');
    assert.equal(d.docType, 'DN');
    assert.deepEqual(r.skipped, { isd: 2, impg: 1, other: 0 });
  });
  test('an amendment in the same statement replaces the original', () => {
    const r = parseGstr2b(twoB({
      b2b: [{ ctin: G1, inv: [inv('X1', '01-10-2026', { txval: 100, igst: 18 })] }],
      b2ba: [{ ctin: G1, inv: [inv('X1', '01-10-2026', { txval: 120, igst: 21.6 }, { oinum: 'X1', oidt: '01-10-2026' })] }],
    }));
    assert.equal(r.docs.length, 1);
    assert.equal(r.docs[0].section, 'B2BA');
    assert.equal(r.docs[0].taxable, 12000);
  });
  test('clear errors for wrong files and bad data', () => {
    assert.throws(() => parseGstr2b('{oops'), ParseError);
    assert.throws(() => parseGstr2b('{"hello":1}'), /does not look like a GSTR-2B/);
    assert.throws(() => parseGstr2b(twoB({ b2b: [{ ctin: G1, inv: [inv('X1', '32-13-2026', { txval: 1 })] }] })), /invalid date/);
    assert.throws(() => parseGstr2b(twoB({ b2b: [{ ctin: G1, inv: [inv('', '01-10-2026', { txval: 1 })] }] })), /no invoice number/);
    assert.throws(() => parseGstr2b(twoB({ b2b: [{ ctin: G1, inv: [inv('X', '01-10-2026', { txval: 'abc' })] }] })), /invalid txval/);
  });
  test('ignores malformed section shapes instead of crashing', () => {
    const r = parseGstr2b(twoB({ b2b: 'nope', cdnr: [{ ctin: G1, nt: null }] }));
    assert.equal(r.docs.length, 0);
  });
});

describe('purchase register parser', () => {
  const H = ['Supplier GSTIN', 'Supplier Name', 'Invoice No', 'Invoice Date', 'Taxable Value', 'IGST', 'CGST', 'SGST'];
  test('finds the header below title rows and maps Tally-style names', () => {
    const r = parseBooks([
      ['My Company'], [],
      ['Party GSTIN', 'Party Name', 'Bill No', 'Bill Date', 'Assessable Value', 'Integrated Tax Amount', 'Central Tax Amount', 'State/UT Tax Amount', 'Voucher Type'],
      [G1, 'A', 'B-1', '01/10/2026', '1,000.00', '180', '', '', 'Purchase'],
    ]);
    assert.equal(r.headerRow, 3);
    assert.equal(r.docs[0].docNo, 'B-1');
    assert.equal(r.docs[0].igst, 18000);
    assert.equal(r.docs[0].taxable, 100000);
  });
  test('names every missing required column', () => {
    assert.throws(() => parseBooks([['Name', 'Amount'], ['x', 1]]), (e) => e instanceof BooksError && /Invoice number.*Invoice date.*Supplier GSTIN.*IGST/.test(e.message));
    assert.throws(() => parseBooks([]), /empty/);
  });
  test('bad rows are reported with row numbers while good rows survive', () => {
    const r = parseBooks([H,
      [G1, 'A', 'OK-1', '01-10-2026', 100, 18, 0, 0],
      [G1, 'A', 'BAD-DATE', '45-10-2026', 100, 18, 0, 0],
      [G1, 'A', 'BAD-NUM', '01-10-2026', 'ten', 18, 0, 0],
      [G1, 'A', '', '01-10-2026', 100, 18, 0, 0],
      ['Grand Total', '', '', '', 300, 54, 0, 0],
      [],
    ]);
    assert.equal(r.docs.length, 1);
    assert.deepEqual(r.errors.map((e) => e.row), [3, 4, 5]);
    assert.match(r.errors[0].message, /not a valid date/);
    assert.match(r.errors[1].message, /TAXABLE.*not a number/);
  });
  test('multi-line invoices are summed; negative rows become credit notes; taxable derived from total', () => {
    const r = parseBooks([[...H, 'Invoice Value'],
      [G1, 'A', 'M-1', '01-10-2026', 100, 18, 0, 0, 118],
      [G1, 'A', 'M-1', '01-10-2026', 50, 9, 0, 0, 59],
      [G1, 'A', 'CN-1', '02-10-2026', -20, -3.6, 0, 0, -23.6],
      [G2, 'B', 'T-1', '03-10-2026', '', 0, 9, 9, 118],
    ]);
    const [m, cn, t] = r.docs;
    assert.equal(m.lines, 2);
    assert.equal(m.taxable, 15000);
    assert.equal(m.igst, 2700);
    assert.equal(m.value, 17700);
    assert.equal(cn.docType, 'CN');
    assert.equal(cn.taxable, 2000);
    assert.equal(t.taxable, 10000);
  });
  test('unregistered and invalid GSTINs are warnings, not errors; payment status is read', () => {
    const r = parseBooks([[...H, 'Payment Date'],
      ['', 'Tea', 'T-9', '01-10-2026', 10, 0, 0, 0, ''],
      ['27AAPFU0939F1ZA', 'X', 'X-1', '01-10-2026', 10, 1.8, 0, 0, '05-10-2026'],
      [G1, 'Y', 'Y-1', '01-10-2026', 10, 1.8, 0, 0, ''],
    ]);
    assert.equal(r.docs.length, 3);
    assert.equal(r.warnings.length, 2);
    assert.equal(r.docs[1].paid, true);
    assert.equal(r.docs[2].paid, false);
  });
  test('row limit protects the server', () => {
    const rows = [H, ...Array.from({ length: 11 }, (_, i) => [G1, 'A', `I${i}`, '01-10-2026', 1, 0, 0, 0])];
    assert.throws(() => parseBooks(rows, { maxRows: 10 }), /limit is 10/);
  });
});

function runSample(options = {}) {
  const books = parseBooks(sampleBooksRows()).docs;
  const gst = parseGstr2b(sample2b()).docs;
  const next = parseGstr2b(sample2bNext()).docs;
  return reconcile({ books, gst, otherGst: [{ period: '2026-11', docs: next }] }, { asOf: SAMPLE_AS_OF, recipientGstin: SAMPLE_CLIENT.gstin, ...options });
}
const byBook = (r, no) => r.items.find((i) => i.book?.docNo === no);
const by2b = (r, no) => r.items.find((i) => !i.book && i.gst?.docNo === no);

describe('reconciliation on a realistic client', () => {
  const r = runSample();

  test('every scenario lands in the right bucket', () => {
    const expect = {
      'LY/1001': STATUS.MATCHED, 'MD/2026/551': STATUS.MATCHED, 'INV-42': STATUS.MATCHED_MINOR, 'bmt 0077': STATUS.MATCHED_MINOR,
      'LY/1003': STATUS.MATCHED_MINOR, 'CCM/889': STATUS.VALUE_MISMATCH, 'SF-3307': STATUS.TAX_HEAD_MISMATCH, 'PPC/7781': STATUS.PROBABLE,
      'PPC/7790': STATUS.MISSING_IN_2B, 'DL/55': STATUS.MISSING_IN_2B, 'ALW-219': STATUS.GSTIN_MISMATCH, 'SF-3350': STATUS.OTHER_PERIOD,
      'LY-1001': STATUS.DUPLICATE_IN_BOOKS, 'T-9': STATUS.UNREGISTERED, 'LY-CN-12': STATUS.MATCHED, 'HE-1880': STATUS.MATCHED,
    };
    for (const [no, status] of Object.entries(expect)) assert.equal(byBook(r, no)?.status, status, no);
    assert.equal(by2b(r, 'KST/404').status, STATUS.MISSING_IN_BOOKS);
    assert.equal(by2b(r, 'MD-CN-7').status, STATUS.MISSING_IN_BOOKS);
  });

  test('money: ITC at risk, reversals and claimable credit', () => {
    assert.equal(byBook(r, 'CCM/889').itcAtRisk, 2500, '5% of ₹50,000 excess');
    assert.equal(byBook(r, 'CCM/889').claimableItc, 22500);
    assert.equal(byBook(r, 'DL/55').itcAtRisk, 12600);
    assert.equal(byBook(r, 'SF-3307').itcAtRisk, 3000);
    assert.equal(byBook(r, 'LY/1001').claimableItc, 18000);
    assert.equal(byBook(r, 'LY/1001').itcAtRisk, 0);
    assert.equal(by2b(r, 'MD-CN-7').reversalRequired, 2160, 'credit note not booked must reduce ITC');
    assert.equal(byBook(r, 'BMT-80').claimableItc, 0, 'not claimable when 2B says ITC not available');
    assert.equal(byBook(r, 'BMT-80').itcAtRisk, 2880);
    assert.equal(byBook(r, 'LY-1001').itcAtRisk, 0, 'the duplicate is not counted as extra risk');
    const sum = r.items.reduce((s, i) => s + i.itcAtRisk, 0);
    assert.equal(r.summary.itcAtRisk, Math.round(sum * 100) / 100);
  });

  test('explanations name the evidence', () => {
    assert.match(byBook(r, 'INV-42').reasons[0], /financial-year tag.*"INV-42".*"INV\/26-27\/0042"/);
    assert.match(byBook(r, 'bmt 0077').reasons.join(' '), /differs by 2 day/);
    assert.match(byBook(r, 'CCM/889').reasons[0], /taxable value books ₹5,00,000.00 vs 2B ₹4,50,000.00/);
    assert.match(byBook(r, 'ALW-219').reasons[0], /checksum/);
    assert.match(byBook(r, 'DL/55').reasons[0], /not reported any document/);
    assert.match(byBook(r, 'PPC/7790').reasons[0], /reported other invoices/);
    assert.match(byBook(r, 'SF-3350').reasons[0], /2026-11/);
    assert.match(byBook(r, 'LY-1001').reasons[0], /already entered/);
  });

  test('deadline and eligibility flags', () => {
    const codes = (it) => it.flags.map((f) => f.code);
    assert.ok(codes(byBook(r, 'CCM/301')).includes('TIME_BARRED'));
    assert.ok(codes(byBook(r, 'HE-1880')).includes('RULE37_REVERSAL_DUE'));
    assert.ok(codes(byBook(r, 'BMT-80')).includes('ITC_NOT_AVAILABLE'));
    assert.match(byBook(r, 'BMT-80').flags[0].message, /Place of supply/);
    assert.equal(byBook(r, 'CCM/301').section164Deadline, '2026-11-30');
    const near = reconcile({ books: [byBookDoc('CCM/301')], gst: [] }, { asOf: '2026-10-15' }).items[0];
    assert.ok(near.flags.some((f) => f.code === 'DEADLINE_NEAR' && /46 days/.test(f.message)));
  });

  test('IMS advice for each 2B document', () => {
    assert.equal(byBook(r, 'LY/1001').imsAction, 'ACCEPT');
    assert.equal(byBook(r, 'CCM/889').imsAction, 'PENDING');
    assert.equal(byBook(r, 'ALW-219').imsAction, 'ACCEPT');
    assert.equal(by2b(r, 'KST/404').imsAction, 'PENDING');
    assert.match(by2b(r, 'KST/404').imsReason, /reject/i);
    assert.equal(byBook(r, 'DL/55').imsAction, null, 'nothing to act on in IMS when the supplier never reported it');
  });

  test('vendor list is ranked by money at risk and only chases what the supplier must fix', () => {
    assert.equal(r.vendors[0].gstin, SUPPLIERS.delhi.gstin);
    assert.equal(r.vendors[0].reportedThisPeriod, false);
    assert.equal(r.vendors[0].toChase.length, 2);
    for (let i = 1; i < r.vendors.length; i++) assert.ok(r.vendors[i - 1].itcAtRisk >= r.vendors[i].itcAtRisk);
    const mumbai = r.vendors.find((v) => v.gstin === SUPPLIERS.mumbai.gstin);
    assert.equal(mumbai.toChase.length, 0, 'credit notes are never chased');
    const msg = vendorMessage(r.vendors[0], { clientName: SAMPLE_CLIENT.name, clientGstin: SAMPLE_CLIENT.gstin, period: 'October 2026' });
    assert.match(msg.subject, /2 invoice/);
    assert.match(msg.body, /DL\/55.*not reported/);
    assert.match(msg.body, /₹16,740.00/);
  });

  test('summary counts add up', () => {
    const total = Object.values(r.summary.counts).reduce((a, b) => a + b, 0);
    assert.equal(total, r.items.length);
    assert.equal(r.summary.counts.MATCHED + r.summary.counts.MATCHED_MINOR, 11);
  });

  test('a stricter tolerance turns rounding differences into mismatches', () => {
    const strict = runSample({ tolerancePaise: 0 });
    assert.equal(byBook(strict, 'LY/1003').status, STATUS.VALUE_MISMATCH);
  });
});

function byBookDoc(no) {
  return parseBooks(sampleBooksRows()).docs.find((d) => d.docNo === no);
}

describe('edge cases', () => {
  const doc = (source, no, gstin, amt = {}, extra = {}) => ({
    source, ref: `${source}-${no}`, supplierGstin: gstin, supplierName: 'S', docType: 'INV', docNo: no, docDate: '2026-10-01',
    taxable: 10000, igst: 1800, cgst: 0, sgst: 0, cess: 0, itcAvailable: true, ...amt, ...extra,
  });
  test('empty sides', () => {
    assert.equal(reconcile({ books: [], gst: [] }).items.length, 0);
    const onlyBooks = reconcile({ books: [doc('BOOKS', 'A', G1)], gst: [] });
    assert.equal(onlyBooks.items[0].status, STATUS.MISSING_IN_2B);
    assert.equal(onlyBooks.summary.matchRate, 0);
    const only2b = reconcile({ books: [], gst: [doc('2B', 'A', G1)] });
    assert.equal(only2b.items[0].status, STATUS.MISSING_IN_BOOKS);
  });
  test('the best candidate wins and each document is used once', () => {
    const r = reconcile({
      books: [doc('BOOKS', 'INV-5', G1)],
      gst: [doc('2B', 'INV/0005', G1, { taxable: 9000 }), doc('2B', 'INV-5', G1)],
    });
    const matched = r.items.find((i) => i.status === STATUS.MATCHED);
    assert.equal(matched.gst.docNo, 'INV-5');
    assert.equal(r.items.find((i) => i.status === STATUS.MISSING_IN_BOOKS).gst.docNo, 'INV/0005');
  });
  test('same invoice number from two different suppliers is not confused', () => {
    const r = reconcile({ books: [doc('BOOKS', '1', G1), doc('BOOKS', '1', G2)], gst: [doc('2B', '1', G2), doc('2B', '1', G1)] });
    assert.ok(r.items.every((i) => i.status === STATUS.MATCHED && i.book.supplierGstin === i.gst.supplierGstin));
  });
  test('a fuzzy number with different money is never paired', () => {
    const r = reconcile({ books: [doc('BOOKS', 'PPC/7781', G1)], gst: [doc('2B', 'PPC/7718', G1, { taxable: 50000, igst: 9000 })] });
    assert.deepEqual(r.items.map((i) => i.status).sort(), [STATUS.MISSING_IN_2B, STATUS.MISSING_IN_BOOKS]);
  });
  test('invoices and credit notes with the same number stay apart', () => {
    const r = reconcile({ books: [doc('BOOKS', 'X1', G1, {}, { docType: 'CN' })], gst: [doc('2B', 'X1', G1)] });
    assert.equal(r.items.length, 2);
  });
});

describe('invariants on random data', () => {
  // Small deterministic PRNG so failures are reproducible.
  let seed = 42;
  const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const gstins = Array.from({ length: 30 }, (_, i) => makeGstin(String(1 + (i % 37)).padStart(2, '0'), `AABC${String.fromCharCode(65 + (i % 26))}${String(1000 + i)}${String.fromCharCode(65 + ((i * 7) % 26))}`));
  const mk = (source, i) => {
    const taxable = Math.round(rand() * 10000000);
    return {
      source, ref: `${source}-${i}`, supplierGstin: gstins[Math.floor(rand() * gstins.length)], supplierName: 'S', docType: rand() < 0.1 ? 'CN' : 'INV',
      docNo: `INV/${Math.floor(rand() * 400)}`, docDate: `2026-10-${String(1 + Math.floor(rand() * 28)).padStart(2, '0')}`,
      taxable, igst: Math.round(taxable * 0.18), cgst: 0, sgst: 0, cess: 0, itcAvailable: rand() > 0.05,
    };
  };

  test('no document is lost or used twice, and money is never negative', () => {
    for (let round = 0; round < 5; round++) {
      const books = Array.from({ length: 400 }, (_, i) => mk('BOOKS', i));
      const gst = [...books.filter(() => rand() < 0.7).map((b, i) => ({ ...b, source: '2B', ref: `2B-${i}`, taxable: rand() < 0.1 ? b.taxable + 500000 : b.taxable })),
        ...Array.from({ length: 60 }, (_, i) => mk('2B', 1000 + i))];
      const r = reconcile({ books, gst });
      const bookRefs = r.items.filter((i) => i.book).map((i) => i.book.ref);
      const gstRefs = r.items.filter((i) => i.gst).map((i) => i.gst.ref);
      assert.equal(new Set(bookRefs).size, books.length, 'every book doc exactly once');
      assert.equal(bookRefs.length, books.length);
      assert.equal(new Set(gstRefs).size, gst.length, 'every 2B doc exactly once');
      assert.equal(gstRefs.length, gst.length);
      for (const it of r.items) {
        assert.ok(it.itcAtRisk >= 0 && it.reversalRequired >= 0 && it.claimableItc >= 0, it.id);
        if (it.book && it.gst && it.status !== STATUS.GSTIN_MISMATCH) assert.equal(it.book.supplierGstin, it.gst.supplierGstin);
      }
    }
  });

  test('deterministic: same input, same output', () => {
    const books = Array.from({ length: 200 }, (_, i) => mk('BOOKS', i));
    const gst = books.map((b, i) => ({ ...b, source: '2B', ref: `2B-${i}` }));
    assert.deepEqual(reconcile({ books, gst }, { asOf: '2026-12-01' }), reconcile({ books, gst }, { asOf: '2026-12-01' }));
  });

  test('performance: 10,000 invoices on each side within the time budget', () => {
    const books = Array.from({ length: 10000 }, (_, i) => ({ ...mk('BOOKS', i), docNo: `INV/${i}` }));
    const gst = books.map((b, i) => ({ ...b, source: '2B', ref: `2B-${i}`, docNo: i % 3 ? b.docNo : `INV-${String(i).padStart(5, '0')}` }));
    const t = performance.now();
    const r = reconcile({ books, gst });
    const ms = performance.now() - t;
    assert.ok(ms < 20000, // generous: shared CI runners are several times slower than a laptop
      `took ${Math.round(ms)}ms`);
    assert.equal(r.summary.counts.MATCHED + r.summary.counts.MATCHED_MINOR, 10000);
  });
});
