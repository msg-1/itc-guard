// Parser for the GSTR-2B JSON downloaded from the GST portal (also accepts the GSTN API "data.data" wrapper).
import { normalizeGstin, validateGstin } from './gstin.js';
import { parseDate, parsePeriod, toPaise } from './normalize.js';

export class ParseError extends Error {}

// GSTN reason codes for "ITC not available". Unknown codes are shown as-is.
export const ITC_REASONS = {
  P: 'Place of supply rule (POS in supplier state differs from your state)',
  C: 'Time limit under Section 16(4) has passed',
};

const AMOUNT_FIELDS = ['txval', 'igst', 'cgst', 'sgst', 'cess'];

function amounts(doc) {
  const sum = {};
  const source = Array.isArray(doc.items) && doc.items.length ? doc.items : [doc];
  for (const f of AMOUNT_FIELDS) {
    sum[f] = 0;
    for (const it of source) {
      const v = toPaise(it?.[f]);
      if (Number.isNaN(v)) throw new ParseError(`Document ${doc.inum || doc.ntnum || ''} has an invalid ${f} amount`);
      sum[f] += v ?? 0;
    }
  }
  return {
    taxable: Math.abs(sum.txval), igst: Math.abs(sum.igst), cgst: Math.abs(sum.cgst), sgst: Math.abs(sum.sgst), cess: Math.abs(sum.cess),
  };
}

function base(supplier, section) {
  const supplierGstin = normalizeGstin(supplier.ctin);
  return {
    source: '2B',
    section,
    supplierGstin,
    supplierName: String(supplier.trdnm || '').trim(),
    supplierFiledOn: parseDate(supplier.supfildt),
    supplierPeriod: parsePeriod(supplier.supprd),
    gstinValid: validateGstin(supplierGstin).valid,
  };
}

function common(raw) {
  const value = toPaise(raw.val);
  return {
    pos: raw.pos ? String(raw.pos).padStart(2, '0') : null,
    reverseCharge: String(raw.rev || 'N').toUpperCase() === 'Y',
    itcAvailable: String(raw.itcavl || 'Y').toUpperCase() !== 'N',
    itcReasonCode: raw.rsn ? String(raw.rsn) : null,
    diffPercent: raw.diffprcnt != null ? Number(raw.diffprcnt) : null,
    irn: raw.irn || null,
    value: Number.isNaN(value) || value === null ? null : Math.abs(value),
  };
}

function findRoot(json) {
  const candidates = [json?.data?.data, json?.data, json];
  for (const c of candidates) if (c && typeof c === 'object' && c.docdata) return c;
  return null;
}

/**
 * @param {string|object} input GSTR-2B JSON text or parsed object
 * @returns {{ gstin: string, period: string|null, generatedOn: string|null, docs: object[], skipped: object }}
 */
export function parseGstr2b(input) {
  let json = input;
  if (typeof input === 'string' || Buffer.isBuffer?.(input)) {
    try {
      json = JSON.parse(String(input).replace(/^\uFEFF/, ''));
    } catch {
      throw new ParseError('The file is not valid JSON. Download the GSTR-2B JSON again from the GST portal.');
    }
  }
  const root = findRoot(json);
  if (!root) throw new ParseError('This does not look like a GSTR-2B JSON file (no "docdata" section found).');

  const dd = root.docdata || {};
  const docs = [];
  const skipped = { isd: 0, impg: 0, other: 0 };
  let seq = 0;
  const push = (d) => docs.push({ ...d, ref: `2B-${++seq}` });

  const invoiceSection = (list, section) => {
    for (const sup of Array.isArray(list) ? list : []) {
      for (const inv of Array.isArray(sup.inv) ? sup.inv : []) {
        if (!inv.inum) throw new ParseError(`A ${section} invoice from ${sup.ctin} has no invoice number`);
        const docDate = parseDate(inv.dt);
        if (!docDate) throw new ParseError(`Invoice ${inv.inum} from ${sup.ctin} has an invalid date "${inv.dt}"`);
        push({
          ...base(sup, section),
          docType: 'INV',
          docNo: String(inv.inum).trim(),
          docDate,
          originalDocNo: inv.oinum ? String(inv.oinum) : null,
          originalDocDate: parseDate(inv.oidt),
          ...common(inv),
          ...amounts(inv),
        });
      }
    }
  };

  const noteSection = (list, section) => {
    for (const sup of Array.isArray(list) ? list : []) {
      for (const nt of Array.isArray(sup.nt) ? sup.nt : []) {
        if (!nt.ntnum) throw new ParseError(`A ${section} note from ${sup.ctin} has no note number`);
        const docDate = parseDate(nt.dt);
        if (!docDate) throw new ParseError(`Note ${nt.ntnum} from ${sup.ctin} has an invalid date "${nt.dt}"`);
        push({
          ...base(sup, section),
          docType: String(nt.typ || 'C').toUpperCase() === 'D' ? 'DN' : 'CN',
          docNo: String(nt.ntnum).trim(),
          docDate,
          originalDocNo: nt.ontnum ? String(nt.ontnum) : null,
          originalDocDate: parseDate(nt.ontdt),
          ...common(nt),
          ...amounts(nt),
        });
      }
    }
  };

  invoiceSection(dd.b2b, 'B2B');
  invoiceSection(dd.b2ba, 'B2BA');
  noteSection(dd.cdnr, 'CDNR');
  noteSection(dd.cdnra, 'CDNRA');
  skipped.isd = (Array.isArray(dd.isd) ? dd.isd : []).reduce((n, s) => n + (s.doclist?.length || 0), 0);
  skipped.impg = Array.isArray(dd.impg) ? dd.impg.length : 0;
  for (const k of Object.keys(dd)) if (!['b2b', 'b2ba', 'cdnr', 'cdnra', 'isd', 'impg'].includes(k)) skipped.other += 1;

  // An amendment (B2BA/CDNRA) supersedes the original document if both are in the same statement.
  const amended = new Set(docs.filter((d) => d.originalDocNo).map((d) => `${d.supplierGstin}|${d.docType}|${d.originalDocNo}`));
  const finalDocs = docs.filter((d) => d.originalDocNo || !amended.has(`${d.supplierGstin}|${d.docType}|${d.docNo}`));

  return {
    gstin: normalizeGstin(root.gstin),
    period: parsePeriod(root.rtnprd),
    generatedOn: parseDate(root.gendt),
    docs: finalDocs,
    skipped,
  };
}
