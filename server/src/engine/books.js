// Purchase register parser: finds the header row, maps columns by name, validates every row.
import { normalizeGstin, validateGstin } from './gstin.js';
import { docTypeOf, invoiceKeys, parseDate, toPaise } from './normalize.js';

export class BooksError extends Error {}

const key = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

// Ordered by preference: when two headers map to one field, the earlier synonym wins.
export const FIELDS = {
  supplierGstin: ['suppliergstin', 'gstinofsupplier', 'partygstin', 'vendorgstin', 'gstinuin', 'gstin', 'suppliergstno', 'gstno', 'gstnumber', 'gstinno', 'ctin'],
  supplierName: ['suppliername', 'partyname', 'vendorname', 'tradename', 'ledgername', 'supplier', 'party', 'vendor', 'name', 'particulars'],
  docNo: ['supplierinvoiceno', 'supplierinvoicenumber', 'invoiceno', 'invoicenumber', 'invno', 'billno', 'billnumber', 'documentno', 'documentnumber', 'docno', 'notenumber', 'noteno', 'refno', 'referenceno', 'voucherrefno', 'inum'],
  docDate: ['supplierinvoicedate', 'invoicedate', 'invdate', 'billdate', 'documentdate', 'docdate', 'notedate', 'date', 'dt'],
  docType: ['documenttype', 'doctype', 'invoicetype', 'notetype', 'vouchertype', 'type'],
  voucherNo: ['voucherno', 'vouchernumber', 'vchno', 'entryno'],
  taxable: ['taxablevalue', 'taxableamount', 'taxableamt', 'assessablevalue', 'taxable', 'txval', 'basicamount', 'basicvalue'],
  igst: ['igstamount', 'igst', 'integratedtaxamount', 'integratedtax', 'iamt'],
  cgst: ['cgstamount', 'cgst', 'centraltaxamount', 'centraltax', 'camt'],
  sgst: ['sgstamount', 'sgst', 'sgstutgstamount', 'sgstutgst', 'utgstamount', 'utgst', 'statetaxamount', 'statetax', 'stateuttax', 'samt'],
  cess: ['cessamount', 'cess', 'csamt'],
  total: ['invoicevalue', 'invoiceamount', 'totalinvoicevalue', 'totalvalue', 'billamount', 'grandtotal', 'totalamount', 'total', 'val'],
  pos: ['placeofsupply', 'pos'],
  reverseCharge: ['reversecharge', 'rcm', 'rev'],
  paidDate: ['paymentdate', 'paiddate', 'dateofpayment'],
  paymentStatus: ['paymentstatus', 'paid', 'ispaid'],
};

function mapHeader(row) {
  const mapping = {};
  const used = new Set();
  for (const [field, synonyms] of Object.entries(FIELDS)) {
    for (const syn of synonyms) {
      const idx = row.findIndex((cell, i) => !used.has(i) && key(cell) === syn);
      if (idx >= 0) { mapping[field] = idx; used.add(idx); break; }
    }
  }
  // Loose pass for headers like "IGST (Rs.)" or "Tax - CGST".
  for (const field of ['igst', 'cgst', 'sgst', 'cess', 'taxable']) {
    if (mapping[field] !== undefined) continue;
    const idx = row.findIndex((cell, i) => !used.has(i) && key(cell).includes(field === 'taxable' ? 'taxable' : field));
    if (idx >= 0) { mapping[field] = idx; used.add(idx); }
  }
  return mapping;
}

function headerScore(mapping) {
  let s = Object.keys(mapping).length;
  if (mapping.docNo === undefined) s -= 10;
  return s;
}

const cellText = (v) => (v === null || v === undefined ? '' : v instanceof Date ? v.toISOString() : String(v).trim());

/**
 * @param {Array<Array<any>>} rows 2D array from a sheet or CSV
 * @param {{ maxRows?: number }} [opts]
 * @returns {{ docs: object[], errors: {row:number,message:string}[], warnings: {row:number,message:string}[], mapping: object, headerRow: number }}
 */
export function parseBooks(rows, opts = {}) {
  const maxRows = opts.maxRows ?? 50000;
  if (!Array.isArray(rows) || rows.length === 0) throw new BooksError('The file is empty.');

  let best = { score: -Infinity, index: -1, mapping: {} };
  for (let i = 0; i < Math.min(rows.length, 20); i++) {
    const mapping = mapHeader((rows[i] || []).map(cellText));
    const score = headerScore(mapping);
    if (score > best.score) best = { score, index: i, mapping };
  }
  const { mapping } = best;
  const missing = [];
  if (mapping.docNo === undefined) missing.push('Invoice number');
  if (mapping.docDate === undefined) missing.push('Invoice date');
  if (mapping.supplierGstin === undefined) missing.push('Supplier GSTIN');
  const hasTax = ['igst', 'cgst', 'sgst'].some((f) => mapping[f] !== undefined);
  if (!hasTax) missing.push('IGST / CGST / SGST amount');
  if (missing.length) {
    throw new BooksError(`Could not find these columns: ${missing.join(', ')}. Rename the header cells or use the ITC Guard template.`);
  }

  const dataRows = rows.length - best.index - 1;
  if (dataRows > maxRows) throw new BooksError(`The register has ${dataRows} rows; the limit is ${maxRows}. Split it by month.`);

  const errors = [];
  const warnings = [];
  const groups = new Map();
  const get = (row, field) => (mapping[field] === undefined ? undefined : row[mapping[field]]);

  for (let i = best.index + 1; i < rows.length; i++) {
    const row = rows[i] || [];
    const rowNo = i + 1; // 1-based like Excel
    if (row.every((c) => cellText(c) === '')) continue;
    const docNoRaw = cellText(get(row, 'docNo'));
    const looksLikeTotal = row.some((c) => /^(grand\s*)?total\b/i.test(cellText(c)));
    if (!docNoRaw) {
      if (!looksLikeTotal) errors.push({ row: rowNo, message: 'Invoice number is empty' });
      continue;
    }
    const docDate = parseDate(get(row, 'docDate'));
    if (!docDate) { errors.push({ row: rowNo, message: `Invoice date "${cellText(get(row, 'docDate'))}" is not a valid date` }); continue; }

    const amounts = {};
    let bad = null;
    for (const f of ['taxable', 'igst', 'cgst', 'sgst', 'cess', 'total']) {
      const v = toPaise(get(row, f));
      if (Number.isNaN(v)) { bad = f; break; }
      amounts[f] = v;
    }
    if (bad) { errors.push({ row: rowNo, message: `${bad.toUpperCase()} amount "${cellText(get(row, bad))}" is not a number` }); continue; }

    const negative = ['taxable', 'igst', 'cgst', 'sgst', 'total'].some((f) => amounts[f] < 0);
    const docType = docTypeOf(get(row, 'docType'), negative);
    const tax = ['igst', 'cgst', 'sgst', 'cess'].reduce((s, f) => s + Math.abs(amounts[f] ?? 0), 0);
    let taxable = amounts.taxable === null || amounts.taxable === undefined ? null : Math.abs(amounts.taxable);
    if (taxable === null && amounts.total !== null && amounts.total !== undefined) taxable = Math.max(0, Math.abs(amounts.total) - tax);
    if (taxable === null) { errors.push({ row: rowNo, message: 'Taxable value is empty and there is no invoice value to derive it from' }); continue; }

    const supplierGstin = normalizeGstin(get(row, 'supplierGstin'));
    if (!supplierGstin) warnings.push({ row: rowNo, message: `Invoice ${docNoRaw} has no supplier GSTIN (unregistered supplier, not in GSTR-2B)` });
    else if (!validateGstin(supplierGstin).valid) warnings.push({ row: rowNo, message: `Supplier GSTIN ${supplierGstin} is invalid (${validateGstin(supplierGstin).reason})` });

    const paidRaw = get(row, 'paymentStatus');
    const paidDate = parseDate(get(row, 'paidDate'));
    let paid = null;
    if (mapping.paidDate !== undefined || mapping.paymentStatus !== undefined) {
      paid = Boolean(paidDate) || /^(y|yes|paid|true|1)$/i.test(cellText(paidRaw));
    }

    // Multi-line invoices (one row per item) are summed into one document.
    const voucher = cellText(get(row, 'voucherNo'));
    const groupKey = `${supplierGstin}|${docType}|${invoiceKeys(docNoRaw).norm}|${docDate}|${voucher}`;
    const existing = groups.get(groupKey);
    const lineAmounts = {
      taxable, igst: Math.abs(amounts.igst ?? 0), cgst: Math.abs(amounts.cgst ?? 0), sgst: Math.abs(amounts.sgst ?? 0), cess: Math.abs(amounts.cess ?? 0),
    };
    if (existing) {
      for (const f of Object.keys(lineAmounts)) existing[f] += lineAmounts[f];
      if (amounts.total !== null && amounts.total !== undefined) existing.value = (existing.value ?? 0) + Math.abs(amounts.total);
      existing.lines += 1;
      existing.rows.push(rowNo);
    } else {
      groups.set(groupKey, {
        source: 'BOOKS',
        supplierGstin,
        supplierName: cellText(get(row, 'supplierName')),
        gstinValid: supplierGstin ? validateGstin(supplierGstin).valid : false,
        docType,
        docNo: docNoRaw,
        docDate,
        voucherNo: voucher || null,
        pos: cellText(get(row, 'pos')).match(/^\d{1,2}/)?.[0]?.padStart(2, '0') ?? null,
        reverseCharge: /^(y|yes|true)$/i.test(cellText(get(row, 'reverseCharge'))),
        paid,
        paidDate,
        value: amounts.total === null || amounts.total === undefined ? null : Math.abs(amounts.total),
        ...lineAmounts,
        lines: 1,
        rows: [rowNo],
      });
    }
  }

  let seq = 0;
  const docs = [...groups.values()].map((d) => ({ ...d, ref: `BK-${++seq}` }));
  if (docs.length === 0) throw new BooksError(errors.length ? `No valid rows. First problem: row ${errors[0].row}: ${errors[0].message}` : 'The register has no invoice rows.');
  return { docs, errors, warnings, mapping, headerRow: best.index + 1 };
}

/** Header row of the downloadable template. */
export const TEMPLATE_HEADERS = [
  'Supplier GSTIN', 'Supplier Name', 'Document Type', 'Invoice No', 'Invoice Date', 'Place of Supply',
  'Taxable Value', 'IGST', 'CGST', 'SGST', 'Cess', 'Invoice Value', 'Reverse Charge', 'Payment Date',
];
