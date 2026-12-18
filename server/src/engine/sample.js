// Realistic sample client covering every reconciliation scenario. Used by tests, demo and "Try sample data".
import { makeGstin } from './gstin.js';

export const SAMPLE_CLIENT = { name: 'Sharma Textiles Pvt Ltd', gstin: makeGstin('36', 'AAJCS4321K') };

const sup = (state, pan, name) => ({ gstin: makeGstin(state, pan), name });
export const SUPPLIERS = {
  local: sup('36', 'AABCL1111A', 'Laxmi Yarns'),
  mumbai: sup('27', 'AABCM2222B', 'Mumbai Dyes & Chemicals'),
  pune: sup('27', 'AABCP3333C', 'Pune Packaging Co'),
  blr: sup('29', 'AABCB4444D', 'Bengaluru Machine Tools'),
  chennai: sup('33', 'AABCC5555E', 'Chennai Cotton Mills'),
  delhi: sup('07', 'AABCD6666F', 'Delhi Logistics'),
  hyd: sup('36', 'AABCH7777G', 'Hyderabad Electricals'),
  surat: sup('24', 'AABCS8888H', 'Surat Fabrics'),
  kochi: sup('32', 'AABCK9999J', 'Kochi Spices Traders'),
  agra: sup('09', 'AABCA1212K', 'Agra Leather Works'),
};

const intra = (taxable, rate = 18) => ({ taxable, igst: 0, cgst: +(taxable * rate / 200).toFixed(2), sgst: +(taxable * rate / 200).toFixed(2) });
const inter = (taxable, rate = 18) => ({ taxable, igst: +(taxable * rate / 100).toFixed(2), cgst: 0, sgst: 0 });
const dmy = (iso) => iso.split('-').reverse().join('-');

// [supplierKey, docType, booksNo, 2bNo, booksDate, 2bDate, booksAmounts, 2bAmounts, extra]
function scenarios() {
  const S = SUPPLIERS;
  return [
    // exact matches
    ['local', 'INV', 'LY/1001', 'LY/1001', '2026-10-03', '2026-10-03', intra(100000), intra(100000), { note: 'exact' }],
    ['local', 'INV', 'LY/1002', 'LY/1002', '2026-10-09', '2026-10-09', intra(45250.5), intra(45250.5), { note: 'exact' }],
    ['hyd', 'INV', 'HE-2210', 'HE-2210', '2026-10-12', '2026-10-12', intra(18000), intra(18000), { note: 'exact' }],
    ['mumbai', 'INV', 'MD/2026/551', 'MD/2026/551', '2026-10-05', '2026-10-05', inter(250000), inter(250000), { note: 'exact' }],
    // formatting / FY tag / date / rounding differences -> matched with minor differences
    ['mumbai', 'INV', 'INV-42', 'INV/26-27/0042', '2026-10-14', '2026-10-14', inter(80000), inter(80000), { note: 'fy-tag' }],
    ['blr', 'INV', 'bmt 0077', 'BMT-77', '2026-10-15', '2026-10-17', inter(120000, 28), inter(120000, 28), { note: 'format+date' }],
    ['local', 'INV', 'LY/1003', 'LY/1003', '2026-10-20', '2026-10-20', { ...intra(30000), cgst: 2700.4 }, intra(30000), { note: 'rounding' }],
    // value mismatch
    ['chennai', 'INV', 'CCM/889', 'CCM/889', '2026-10-08', '2026-10-08', inter(500000, 5), inter(450000, 5), { note: 'value' }],
    // tax head mismatch: supplier charged IGST, books CGST+SGST
    ['surat', 'INV', 'SF-3307', 'SF-3307', '2026-10-10', '2026-10-10', intra(60000, 5), inter(60000, 5), { note: 'head' }],
    // probable: typo in invoice number
    ['pune', 'INV', 'PPC/7781', 'PPC/7718', '2026-10-21', '2026-10-21', inter(36000), inter(36000), { note: 'typo' }],
    // supplier reported others but not this one
    ['pune', 'INV', 'PPC/7790', null, '2026-10-25', null, inter(42000), null, { note: 'missing-2b' }],
    ['pune', 'INV', 'PPC/7700', 'PPC/7700', '2026-10-02', '2026-10-02', inter(15000), inter(15000), { note: 'exact' }],
    // supplier filed nothing this period
    ['delhi', 'INV', 'DL/55', null, '2026-10-06', null, inter(70000), null, { note: 'not-filed' }],
    ['delhi', 'INV', 'DL/61', null, '2026-10-18', null, inter(23000), null, { note: 'not-filed' }],
    // in 2B only
    ['kochi', 'INV', null, 'KST/404', null, '2026-10-11', null, inter(9800, 5), { note: 'missing-books' }],
    // GSTIN typo in books (checksum broken)
    ['agra', 'INV', 'ALW-219', 'ALW-219', '2026-10-13', '2026-10-13', inter(54000, 12), inter(54000, 12), { note: 'gstin-typo', bookGstin: 'typo' }],
    // ITC not available in 2B (POS rule)
    ['blr', 'INV', 'BMT-80', 'BMT-80', '2026-10-22', '2026-10-22', inter(16000), inter(16000), { note: 'itc-na', itcavl: 'N', rsn: 'P' }],
    // credit notes
    ['local', 'CN', 'LY-CN-12', 'LY-CN-12', '2026-10-24', '2026-10-24', intra(5000), intra(5000), { note: 'cn-match' }],
    ['mumbai', 'CN', null, 'MD-CN-7', null, '2026-10-26', null, inter(12000), { note: 'cn-missing-books' }],
    // unpaid for more than 180 days: matched but Rule 37 reversal due
    ['hyd', 'INV', 'HE-1880', 'HE-1880', '2026-06-01', '2026-06-01', intra(40000), intra(40000), { note: 'rule37', paid: false }],
    // old invoice still missing: Section 16(4) time-barred
    ['chennai', 'INV', 'CCM/301', null, '2025-09-10', null, inter(66000, 5), null, { note: 'time-barred' }],
    // reported by supplier in November instead of October (timing)
    ['surat', 'INV', 'SF-3350', null, '2026-10-29', null, inter(22000, 5), null, { note: 'next-period' }],
  ];
}

/** Books as a 2D array (with two title rows above the header, as real exports have). */
export function sampleBooksRows() {
  const rows = [
    ['Sharma Textiles Pvt Ltd - Purchase Register'],
    ['Period: October 2026'],
    ['Supplier GSTIN', 'Supplier Name', 'Document Type', 'Invoice No', 'Invoice Date', 'Taxable Value', 'IGST', 'CGST', 'SGST', 'Cess', 'Invoice Value', 'Payment Date'],
  ];
  for (const [key, type, bNo, , bDate, , bAmt, , extra] of scenarios()) {
    if (!bNo) continue;
    const s = SUPPLIERS[key];
    let gstin = s.gstin;
    if (extra.bookGstin === 'typo') gstin = `${gstin.slice(0, 14)}${gstin[14] === 'A' ? 'B' : 'A'}`;
    const value = +(bAmt.taxable + bAmt.igst + bAmt.cgst + bAmt.sgst).toFixed(2);
    const paidDate = extra.paid === false ? '' : dmy(bDate);
    const docType = type === 'CN' ? 'Credit Note' : 'Invoice';
    if (extra.note === 'exact' && bNo === 'MD/2026/551') {
      // multi-line invoice: two item rows that add up to the 2B amounts
      const half = (n) => +(n / 2).toFixed(2);
      rows.push([gstin, s.name, docType, bNo, dmy(bDate), half(bAmt.taxable), half(bAmt.igst), 0, 0, 0, half(value), paidDate]);
      rows.push([gstin, s.name, docType, bNo, dmy(bDate), half(bAmt.taxable), half(bAmt.igst), 0, 0, 0, half(value), paidDate]);
      continue;
    }
    rows.push([gstin, s.name, docType, bNo, dmy(bDate), bAmt.taxable, bAmt.igst, bAmt.cgst, bAmt.sgst, 0, value, paidDate]);
  }
  // duplicate entry of an exact-match invoice
  const d = SUPPLIERS.local;
  rows.push([d.gstin, d.name, 'Invoice', 'LY-1001', '04-10-2026', 100000, 0, 9000, 9000, 0, 118000, '04-10-2026']);
  // unregistered supplier
  rows.push(['', 'Local Tea Stall', 'Invoice', 'T-9', '07-10-2026', 2000, 0, 0, 0, 0, 2000, '07-10-2026']);
  rows.push(['Total', '', '', '', '', '', '', '', '', '', '', '']);
  return rows;
}

function build2b(period, entries) {
  const rtnprd = `${period.slice(5)}${period.slice(0, 4)}`;
  const b2b = new Map(); const cdnr = new Map();
  const bucket = (map, s, filed) => {
    if (!map.has(s.gstin)) map.set(s.gstin, { ctin: s.gstin, trdnm: s.name, supfildt: filed, supprd: rtnprd, [map === b2b ? 'inv' : 'nt']: [] });
    return map.get(s.gstin);
  };
  for (const e of entries) {
    const val = +(e.amt.taxable + e.amt.igst + e.amt.cgst + e.amt.sgst).toFixed(2);
    const amounts = { txval: e.amt.taxable, igst: e.amt.igst, cgst: e.amt.cgst, sgst: e.amt.sgst, cess: 0 };
    const common = { dt: dmy(e.date), val, pos: e.pos, rev: 'N', itcavl: e.itcavl || 'Y', rsn: e.rsn || '', diffprcnt: 1 };
    if (e.type === 'CN') bucket(cdnr, e.s, `11-${period.slice(5)}-${period.slice(0, 4)}`).nt.push({ ntnum: e.no, typ: 'C', suptyp: 'R', ...common, ...amounts });
    else {
      const inv = { inum: e.no, typ: 'R', ...common };
      // half of the suppliers use the item-level layout of the GSTN API
      bucket(b2b, e.s, `11-${period.slice(5)}-${period.slice(0, 4)}`).inv.push(e.s.gstin < 'Z' && e.no.length % 2 ? { ...inv, items: [{ num: 1, rt: 18, ...amounts }] } : { ...inv, ...amounts });
    }
  }
  return {
    data: {
      gstin: SAMPLE_CLIENT.gstin,
      rtnprd,
      version: '1.0',
      gendt: `14-${String(+period.slice(5) + 1).padStart(2, '0')}-${period.slice(0, 4)}`,
      docdata: { b2b: [...b2b.values()], cdnr: [...cdnr.values()] },
    },
  };
}

/** GSTR-2B JSON for October 2026 in the portal download layout. */
export function sample2b() {
  const entries = [];
  for (const [key, type, , gNo, , gDate, , gAmt, extra] of scenarios()) {
    if (!gNo) continue;
    const s = SUPPLIERS[key];
    entries.push({ s, type, no: gNo, date: gDate, amt: gAmt, pos: extra.note === 'itc-na' ? '29' : s.gstin.slice(0, 2) === '36' ? '36' : '36', itcavl: extra.itcavl, rsn: extra.rsn });
  }
  return build2b('2026-10', entries);
}

/** GSTR-2B for November 2026, containing the invoice the supplier reported late. */
export function sample2bNext() {
  const s = SUPPLIERS.surat;
  return build2b('2026-11', [{ s, type: 'INV', no: 'SF-3350', date: '2026-10-29', amt: inter(22000, 5), pos: '36' }]);
}

export const SAMPLE_PERIOD = '2026-10';
export const SAMPLE_AS_OF = '2026-12-18';
