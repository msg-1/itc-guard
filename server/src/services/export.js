import writeExcelFile from 'write-excel-file/node';
import { STATUS_LABEL } from '../engine/match.js';

const H = (value) => ({ value, fontWeight: 'bold', backgroundColor: '#E8EDF7' });
const money = (value) => (value === null || value === undefined ? null : { value, type: Number, format: '#,##0.00' });

const ITEM_COLUMNS = [
  ['Status', (i) => i.label],
  ['Supplier GSTIN', (i) => i.supplierGstin],
  ['Supplier', (i) => i.supplierName],
  ['Doc type', (i) => i.docType],
  ['Books invoice no', (i) => i.book?.docNo],
  ['Books date', (i) => i.book?.docDate],
  ['Books GSTIN', (i) => i.bookGstin],
  ['2B invoice no', (i) => i.gst?.docNo],
  ['2B date', (i) => i.gst?.docDate],
  ['Books taxable', (i) => money(i.book?.taxable)],
  ['2B taxable', (i) => money(i.gst?.taxable)],
  ['Books tax', (i) => money(i.book?.tax)],
  ['2B tax', (i) => money(i.gst?.tax)],
  ['ITC claimable', (i) => money(i.claimableItc)],
  ['ITC at risk', (i) => money(i.itcAtRisk)],
  ['Reversal required', (i) => money(i.reversalRequired)],
  ['IMS action', (i) => i.imsAction],
  ['Why', (i) => i.reasons.join(' ')],
  ['Alerts', (i) => i.flags.map((f) => f.message).join(' ')],
  ['Review', (i) => i.review?.state],
  ['Review note', (i) => i.review?.note],
];
const WIDTHS = [26, 17, 26, 9, 16, 11, 17, 18, 11, 13, 13, 12, 12, 13, 12, 13, 10, 60, 50, 10, 30];

const cell = (v) => (v === undefined || v === '' ? null : v);
const itemSheet = (sheet, items) => ({
  sheet,
  data: [ITEM_COLUMNS.map(([h]) => H(h)), ...items.map((i) => ITEM_COLUMNS.map(([, f]) => cell(f(i))))],
  columns: WIDTHS.map((width) => ({ width })),
  stickyRowsCount: 1,
});

/** Builds the client-ready workbook for one reconciliation run. */
export async function buildWorkbook({ client, run, items }) {
  const s = run.summary;
  const summary = [
    [{ value: 'ITC Guard - GSTR-2B Reconciliation', fontWeight: 'bold', fontSize: 14 }],
    ['Client', client.name],
    ['GSTIN', client.gstin],
    ['Period', run.period],
    ['Prepared on', run.asOf],
    ['Tolerance (₹ per tax head)', client.tolerance],
    [],
    [H('ITC position'), H('Amount (₹)')],
    ['ITC as per purchase register', money(s.itcAsPerBooks)],
    ['ITC available as per GSTR-2B', money(s.itcAsPer2b)],
    ['ITC claimable (matched)', money(s.claimableItc)],
    ['ITC at risk', money(s.itcAtRisk)],
    ['Reversal required (credit notes)', money(s.reversalRequired)],
    ['ITC marked not available in GSTR-2B', money(s.itcNotAvailableIn2b)],
    [],
    [H('Result'), H('Documents')],
    ...Object.entries(s.counts).map(([k, v]) => [STATUS_LABEL[k], v]),
    [],
    ['Match rate', `${s.matchRate}%`],
    ['Documents needing action', s.needsAction],
    ['Deadline alerts', s.deadlineAlerts],
  ];
  const vendorRows = [
    ['Supplier GSTIN', 'Supplier', 'Reported this period', 'Documents', 'Matched', 'Issues', 'ITC at risk', 'Invoices to chase'].map(H),
    ...run.vendors.map((v) => [v.gstin, v.name, v.reportedThisPeriod ? 'Yes' : 'No', v.documents, v.matched, v.issues, money(v.itcAtRisk), v.toChase.map((d) => d.docNo).join(', ')]),
  ];
  const is = (...st) => (i) => st.includes(i.status);
  return writeExcelFile([
    { sheet: 'Summary', data: summary, columns: [{ width: 38 }, { width: 22 }] },
    itemSheet('All documents', items),
    itemSheet('Missing in 2B', items.filter(is('MISSING_IN_2B', 'GSTIN_MISMATCH', 'OTHER_PERIOD'))),
    itemSheet('Mismatches', items.filter(is('VALUE_MISMATCH', 'TAX_HEAD_MISMATCH', 'PROBABLE', 'DUPLICATE_IN_BOOKS'))),
    itemSheet('Missing in books', items.filter(is('MISSING_IN_BOOKS'))),
    itemSheet('IMS actions', items.filter((i) => i.imsAction)),
    { sheet: 'Suppliers', data: vendorRows, columns: [17, 28, 12, 10, 9, 8, 13, 50].map((width) => ({ width })), stickyRowsCount: 1 },
  ]).toBuffer();
}
