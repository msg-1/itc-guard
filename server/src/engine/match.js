// Reconciles purchase register (books) against GSTR-2B. Every decision carries plain-English reasons.
import { stateOf, validateGstin } from './gstin.js';
import { ITC_REASONS } from './gstr2b.js';
import { addDays, compareInvoiceNumbers, daysBetween, invoiceKeys, rupees } from './normalize.js';

export const STATUS = {
  MATCHED: 'MATCHED',
  MATCHED_MINOR: 'MATCHED_MINOR',
  VALUE_MISMATCH: 'VALUE_MISMATCH',
  TAX_HEAD_MISMATCH: 'TAX_HEAD_MISMATCH',
  PROBABLE: 'PROBABLE',
  GSTIN_MISMATCH: 'GSTIN_MISMATCH',
  OTHER_PERIOD: 'OTHER_PERIOD',
  MISSING_IN_2B: 'MISSING_IN_2B',
  MISSING_IN_BOOKS: 'MISSING_IN_BOOKS',
  DUPLICATE_IN_BOOKS: 'DUPLICATE_IN_BOOKS',
  UNREGISTERED: 'UNREGISTERED',
};

export const STATUS_LABEL = {
  MATCHED: 'Matched',
  MATCHED_MINOR: 'Matched (minor differences)',
  VALUE_MISMATCH: 'Value mismatch',
  TAX_HEAD_MISMATCH: 'Tax head mismatch (IGST vs CGST/SGST)',
  PROBABLE: 'Probable match - review',
  GSTIN_MISMATCH: 'Supplier GSTIN mismatch',
  OTHER_PERIOD: 'Found in another period',
  MISSING_IN_2B: 'Missing in GSTR-2B',
  MISSING_IN_BOOKS: 'Missing in books',
  DUPLICATE_IN_BOOKS: 'Duplicate in books',
  UNREGISTERED: 'Unregistered supplier',
};

export const DEFAULT_OPTIONS = {
  tolerancePaise: 1000, // ₹10 per tax head and on taxable value
  dateToleranceDays: 0,
  asOf: null, // YYYY-MM-DD; defaults to today
  recipientGstin: null,
};

const TAX_HEADS = ['igst', 'cgst', 'sgst', 'cess'];
const taxOf = (d) => d.igst + d.cgst + d.sgst + d.cess;
const fmt = (paise) => `₹${rupees(paise).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const reducesItc = (d) => d.docType === 'CN';

function summarizeDoc(d) {
  if (!d) return null;
  return {
    ref: d.ref, docType: d.docType, docNo: d.docNo, docDate: d.docDate, supplierGstin: d.supplierGstin, supplierName: d.supplierName,
    taxable: rupees(d.taxable), igst: rupees(d.igst), cgst: rupees(d.cgst), sgst: rupees(d.sgst), cess: rupees(d.cess),
    tax: rupees(taxOf(d)), value: d.value == null ? null : rupees(d.value), pos: d.pos ?? null, reverseCharge: !!d.reverseCharge,
    ...(d.source === '2B' ? {
      section: d.section, itcAvailable: d.itcAvailable, itcReasonCode: d.itcReasonCode, supplierFiledOn: d.supplierFiledOn,
      supplierPeriod: d.supplierPeriod, originalDocNo: d.originalDocNo ?? null,
    } : { rows: d.rows, lines: d.lines, paid: d.paid, paidDate: d.paidDate, voucherNo: d.voucherNo ?? null }),
  };
}

function compareAmounts(b, g, tol) {
  const diffs = { taxable: b.taxable - g.taxable };
  for (const h of TAX_HEADS) diffs[h] = b[h] - g[h];
  diffs.tax = taxOf(b) - taxOf(g);
  const headsOk = TAX_HEADS.every((h) => Math.abs(diffs[h]) <= tol);
  const totalTaxOk = Math.abs(diffs.tax) <= tol;
  const taxableOk = Math.abs(diffs.taxable) <= tol;
  const igstSideB = b.igst > 0; const igstSideG = g.igst > 0;
  const headSwap = totalTaxOk && taxableOk && !headsOk && igstSideB !== igstSideG;
  return { diffs, ok: headsOk && taxableOk, headSwap, exactAmounts: Object.values(diffs).every((v) => v === 0) };
}

function candidatePairs(books, gst, tol, { requireSameGstin = true, minNumScore = 0.6 } = {}) {
  const byBucket = new Map();
  for (const g of gst) {
    const k = requireSameGstin ? `${g.supplierGstin}|${g.docType}` : `${g.docType}|${g._keys.nofy}`;
    if (!byBucket.has(k)) byBucket.set(k, []);
    byBucket.get(k).push(g);
  }
  const pairs = [];
  for (const b of books) {
    const bucket = byBucket.get(requireSameGstin ? `${b.supplierGstin}|${b.docType}` : `${b.docType}|${b._keys.nofy}`) || [];
    for (const g of bucket) {
      if (!requireSameGstin && g.supplierGstin === b.supplierGstin) continue;
      const num = compareInvoiceNumbers(b._keys, g._keys);
      if (num.score < minNumScore) continue;
      const amt = compareAmounts(b, g, tol);
      const strong = num.score >= 0.92;
      if (!strong && !amt.ok) continue; // a fuzzy number is only trusted when the money agrees
      const dateGap = Math.abs(daysBetween(b.docDate, g.docDate));
      const closeness = amt.ok ? 0.3 : Math.max(0, 0.3 - Math.min(1, Math.abs(amt.diffs.tax) / Math.max(1, taxOf(g))) * 0.3);
      const score = num.score * 0.6 + closeness + (dateGap === 0 ? 0.1 : dateGap <= 3 ? 0.05 : 0);
      pairs.push({ b, g, num, amt, dateGap, score });
    }
  }
  return pairs.sort((x, y) => y.score - x.score);
}

function assign(pairs, takenB, takenG) {
  const out = [];
  for (const p of pairs) {
    if (takenB.has(p.b) || takenG.has(p.g)) continue;
    takenB.add(p.b); takenG.add(p.g);
    out.push(p);
  }
  return out;
}

function section164Deadline(docDate) {
  const [y, m] = docDate.split('-').map(Number);
  const fyEndYear = m >= 4 ? y + 1 : y;
  return `${fyEndYear}-11-30`;
}

function deadlineFlags(item, asOf) {
  const flags = [];
  const b = item._b;
  if (!b || reducesItc(b)) return flags;
  const deadline = section164Deadline(b.docDate);
  item.section164Deadline = deadline;
  const notIn2B = [STATUS.MISSING_IN_2B, STATUS.GSTIN_MISMATCH].includes(item.status);
  if (notIn2B) {
    const left = daysBetween(asOf, deadline);
    if (left < 0) flags.push({ code: 'TIME_BARRED', message: `Section 16(4) deadline (${deadline}) has passed. This ITC can no longer be claimed.` });
    else if (left <= 60) flags.push({ code: 'DEADLINE_NEAR', message: `Only ${left} days left to claim this ITC (Section 16(4) deadline ${deadline}). Chase the supplier now.` });
  }
  if (b.paid === false) {
    const due = addDays(b.docDate, 180);
    item.rule37DueDate = due;
    const left = daysBetween(asOf, due);
    if (left < 0) flags.push({ code: 'RULE37_REVERSAL_DUE', message: `Not paid within 180 days (due ${due}). Reverse ${fmt(taxOf(b))} ITC with interest under Rule 37, re-claim after payment.` });
    else if (left <= 30) flags.push({ code: 'RULE37_DUE_SOON', message: `Pay this supplier by ${due} (${left} days) to avoid ITC reversal under Rule 37.` });
  }
  return flags;
}

function imsAdvice(item) {
  const g = item._g;
  if (!g) return { action: null, reason: null };
  if (!g.itcAvailable) {
    return { action: 'ACCEPT', reason: 'ITC is not available on this document per GSTR-2B; accepting only records it. Do not claim the credit.' };
  }
  switch (item.status) {
    case STATUS.MATCHED:
    case STATUS.MATCHED_MINOR:
    case STATUS.OTHER_PERIOD:
      return reducesItc(g)
        ? { action: 'ACCEPT', reason: 'Credit note agrees with your books. Accept it and reduce ITC accordingly.' }
        : { action: 'ACCEPT', reason: 'Agrees with your books.' };
    case STATUS.GSTIN_MISMATCH:
      return { action: 'ACCEPT', reason: 'The supplier reported it correctly; fix the supplier GSTIN in your books.' };
    case STATUS.VALUE_MISMATCH:
    case STATUS.TAX_HEAD_MISMATCH:
      return { action: 'PENDING', reason: 'Keep pending until the supplier corrects the document (GSTR-1A / amendment) or you correct your books.' };
    case STATUS.PROBABLE:
      return { action: 'PENDING', reason: 'Confirm this is the same document as the one in your books, then accept.' };
    case STATUS.MISSING_IN_BOOKS:
      return reducesItc(g)
        ? { action: 'PENDING', reason: 'Credit note not in your books. If it is genuine, record it and accept (ITC reduces). Reject only if the supplier issued it wrongly.' }
        : { action: 'PENDING', reason: 'Not in your books. If you received these goods/services, book it and accept. If not, reject it.' };
    default:
      return { action: null, reason: null };
  }
}

/**
 * @param {object} input
 * @param {object[]} input.books purchase register docs for the period (parseBooks().docs)
 * @param {object[]} input.gst GSTR-2B docs for the period (parseGstr2b().docs)
 * @param {{period:string, docs:object[]}[]} [input.otherGst] 2B of other periods for the same client
 * @param {{period:string, docs:object[]}[]} [input.otherBooks] books of other periods for the same client
 * @param {object} [options]
 */
export function reconcile({ books, gst, otherGst = [], otherBooks = [] }, options = {}) {
  const opt = { ...DEFAULT_OPTIONS, ...options };
  const tol = opt.tolerancePaise;
  const asOf = opt.asOf || new Date().toISOString().slice(0, 10);
  const recipientState = opt.recipientGstin ? stateOf(opt.recipientGstin) : null;
  const withKeys = (d) => ({ ...d, _keys: invoiceKeys(d.docNo) });
  const B = books.map(withKeys);
  const G = gst.map(withKeys);
  const items = [];
  const add = (status, b, g, extra = {}) => items.push({ status, _b: b, _g: g, reasons: [], flags: [], ...extra });

  // 1. Unregistered suppliers never appear in 2B.
  const registered = [];
  for (const b of B) {
    if (b.supplierGstin) registered.push(b);
    else add(STATUS.UNREGISTERED, b, null, { reasons: ['No supplier GSTIN in books; unregistered purchases do not appear in GSTR-2B.'] });
  }

  // 2. Duplicates in books: same supplier, type and invoice number entered more than once.
  const seen = new Map();
  const unique = [];
  for (const b of registered) {
    const k = `${b.supplierGstin}|${b.docType}|${b._keys.norm}`;
    const first = seen.get(k);
    if (first) add(STATUS.DUPLICATE_IN_BOOKS, b, null, { duplicateOf: first.ref, reasons: [`Same invoice already entered (${first.docNo} dated ${first.docDate}, rows ${first.rows?.join(', ')}). Claiming twice would double the ITC.`] });
    else { seen.set(k, b); unique.push(b); }
  }

  // 3. Same supplier GSTIN: best pairs first.
  const takenB = new Set(); const takenG = new Set();
  for (const p of assign(candidatePairs(unique, G, tol), takenB, takenG)) {
    const reasons = [];
    if (p.num.reason) reasons.push(`${p.num.reason}: books "${p.b.docNo}" vs 2B "${p.g.docNo}".`);
    if (p.dateGap > 0) reasons.push(`Invoice date differs by ${p.dateGap} day(s): books ${p.b.docDate} vs 2B ${p.g.docDate}.`);
    let status;
    if (p.num.score < 0.92) status = STATUS.PROBABLE;
    else if (p.amt.headSwap) {
      status = STATUS.TAX_HEAD_MISMATCH;
      reasons.push(`Books show ${p.b.igst > 0 ? 'IGST' : 'CGST+SGST'} but the supplier reported ${p.g.igst > 0 ? 'IGST' : 'CGST+SGST'} (place of supply issue). ITC under the wrong head is not allowed.`);
    } else if (!p.amt.ok) {
      status = STATUS.VALUE_MISMATCH;
      const parts = [];
      if (Math.abs(p.amt.diffs.taxable) > tol) parts.push(`taxable value books ${fmt(p.b.taxable)} vs 2B ${fmt(p.g.taxable)}`);
      for (const h of TAX_HEADS) if (Math.abs(p.amt.diffs[h]) > tol) parts.push(`${h.toUpperCase()} books ${fmt(p.b[h])} vs 2B ${fmt(p.g[h])}`);
      reasons.push(`Amounts differ: ${parts.join('; ')}.`);
    } else if (p.num.score === 1 && p.dateGap <= opt.dateToleranceDays && p.amt.exactAmounts) {
      status = STATUS.MATCHED;
    } else {
      status = STATUS.MATCHED_MINOR;
      if (!p.amt.exactAmounts) reasons.push(`Small difference within the ${fmt(tol)} tolerance (tax differs by ${fmt(Math.abs(p.amt.diffs.tax))}).`);
    }
    add(status, p.b, p.g, { score: Math.round(p.score * 100), diffs: p.amt.diffs, reasons });
  }

  // 4. Same document, different supplier GSTIN (typo or wrong registration in books).
  const restB = unique.filter((b) => !takenB.has(b));
  const restG = G.filter((g) => !takenG.has(g));
  const gstinPairs = candidatePairs(restB, restG, tol, { requireSameGstin: false, minNumScore: 0.92 })
    .filter((p) => p.amt.ok && p.dateGap <= 3);
  for (const p of assign(gstinPairs, takenB, takenG)) {
    const v = validateGstin(p.b.supplierGstin);
    add(STATUS.GSTIN_MISMATCH, p.b, p.g, {
      score: Math.round(p.score * 100),
      diffs: p.amt.diffs,
      reasons: [`Books use GSTIN ${p.b.supplierGstin}${v.valid ? '' : ` (${v.reason})`} but the supplier reported this invoice under ${p.g.supplierGstin}. The ITC sits against the 2B GSTIN; correct your books.`],
    });
  }

  // 5. Timing differences: present in another period's 2B / books.
  const searchOther = (docs, others, side) => {
    const found = new Map();
    for (const { period, docs: od } of others) {
      const ok = od.map(withKeys);
      const pairs = side === 'books' ? candidatePairs(docs, ok, tol, { minNumScore: 0.92 }) : candidatePairs(ok, docs, tol, { minNumScore: 0.92 });
      for (const p of pairs) {
        const mine = side === 'books' ? p.b : p.g;
        if (p.amt.ok && !found.has(mine)) found.set(mine, period);
      }
    }
    return found;
  };
  const leftB = unique.filter((b) => !takenB.has(b));
  const leftG = G.filter((g) => !takenG.has(g));
  const bElsewhere = searchOther(leftB, otherGst, 'books');
  const gElsewhere = searchOther(leftG, otherBooks, '2b');

  // 6. Whatever is left is missing on one side.
  const suppliersIn2B = new Set(G.map((g) => g.supplierGstin));
  for (const b of leftB) {
    if (bElsewhere.has(b)) {
      add(STATUS.OTHER_PERIOD, b, null, { otherPeriod: bElsewhere.get(b), reasons: [`Not in this GSTR-2B, but found in the GSTR-2B for ${bElsewhere.get(b)} (supplier reported it in a different month). Claim ITC in that month.`] });
      continue;
    }
    const reasons = [];
    if (reducesItc(b)) reasons.push('Credit note is in your books but the supplier has not reported it. No ITC at risk, but confirm with the supplier.');
    else if (!suppliersIn2B.has(b.supplierGstin)) reasons.push('This supplier has not reported any document to you this period, so they have probably not filed GSTR-1/IFF yet.');
    else reasons.push('The supplier reported other invoices to you this period but not this one. Ask them to report it.');
    if (!validateGstin(b.supplierGstin).valid) reasons.push(`Supplier GSTIN in books is invalid (${validateGstin(b.supplierGstin).reason}).`);
    add(STATUS.MISSING_IN_2B, b, null, { reasons });
  }
  for (const g of leftG) {
    if (gElsewhere.has(g)) {
      add(STATUS.OTHER_PERIOD, null, g, { otherPeriod: gElsewhere.get(g), reasons: [`Booked in ${gElsewhere.get(g)} in your books; the supplier reported it in this period.`] });
      continue;
    }
    add(STATUS.MISSING_IN_BOOKS, null, g, {
      reasons: [reducesItc(g)
        ? 'Supplier issued a credit note that is not in your books. ITC must be reduced if it is genuine.'
        : 'Supplier reported this to you but it is not in your purchase register.'],
    });
  }

  // 7. Money, eligibility, deadlines and IMS advice.
  let seq = 0;
  for (const it of items) {
    const b = it._b; const g = it._g;
    it.id = `R${++seq}`;
    it.docType = (b || g).docType;
    it.supplierGstin = (g || b).supplierGstin;
    it.supplierName = (g?.supplierName || b?.supplierName || '').trim();
    it.bookGstin = b?.supplierGstin ?? null;
    if (g && !g.itcAvailable) {
      const code = g.itcReasonCode;
      it.flags.push({ code: 'ITC_NOT_AVAILABLE', message: `GSTR-2B marks ITC as not available${code ? `: ${ITC_REASONS[code] || `reason code ${code}`}` : ''}. Do not claim it.` });
    }
    if (g?.reverseCharge) it.flags.push({ code: 'REVERSE_CHARGE', message: 'Reverse charge: you must pay this tax in cash before claiming ITC.' });
    if (b && recipientState && b.supplierGstin && !b.reverseCharge) {
      const interState = (b.pos || stateOf(b.supplierGstin)) !== recipientState;
      if (!interState && b.igst > 0) it.flags.push({ code: 'HEAD_CHECK', message: 'Books show IGST on what looks like an intra-state purchase. Check the place of supply.' });
      if (interState && (b.cgst > 0 || b.sgst > 0) && !b.pos) it.flags.push({ code: 'HEAD_CHECK', message: 'Books show CGST/SGST from an out-of-state supplier. Check the place of supply.' });
    }

    const bTax = b ? taxOf(b) : 0;
    const gTax = g ? taxOf(g) : 0;
    let risk = 0; let reversal = 0; let claimable = 0;
    const eligible = !g || g.itcAvailable;
    switch (it.status) {
      case STATUS.MATCHED: case STATUS.MATCHED_MINOR: case STATUS.OTHER_PERIOD:
        if (g && !reducesItc(g) && eligible) claimable = Math.min(gTax, b ? bTax : gTax);
        if (g && !eligible && b) risk = bTax;
        if (g && reducesItc(g) && it.status === STATUS.OTHER_PERIOD && !b) reversal = gTax;
        break;
      case STATUS.VALUE_MISMATCH:
        if (!reducesItc(b)) { risk = Math.max(0, bTax - gTax); if (eligible) claimable = Math.min(bTax, gTax); }
        else reversal = Math.max(0, gTax - bTax);
        break;
      case STATUS.PROBABLE:
        if (!reducesItc(b) && eligible) claimable = Math.min(bTax, gTax);
        break;
      case STATUS.TAX_HEAD_MISMATCH: case STATUS.GSTIN_MISMATCH: case STATUS.MISSING_IN_2B:
        if (!reducesItc(b)) risk = bTax;
        break;
      case STATUS.MISSING_IN_BOOKS:
        if (reducesItc(g)) reversal = gTax;
        break;
      default:
        break;
    }
    it.itcAtRisk = rupees(risk);
    it.reversalRequired = rupees(reversal);
    it.claimableItc = rupees(claimable);
    it.flags.push(...deadlineFlags(it, asOf));
    const ims = imsAdvice(it);
    it.imsAction = ims.action;
    it.imsReason = ims.reason;
    if (it.diffs) it.diffs = Object.fromEntries(Object.entries(it.diffs).map(([k, v]) => [k, rupees(v)]));
    it.book = summarizeDoc(b);
    it.gst = summarizeDoc(g);
    it.label = STATUS_LABEL[it.status];
  }
  for (const it of items) { delete it._b; delete it._g; }

  return { items, summary: summarize(items, B, G), vendors: vendorSummary(items, G) };
}

function summarize(items, B, G) {
  const counts = Object.fromEntries(Object.keys(STATUS).map((s) => [s, 0]));
  for (const it of items) counts[it.status] += 1;
  const sumTax = (docs, pred) => rupees(docs.filter(pred).reduce((s, d) => s + (reducesItc(d) ? -taxOf(d) : taxOf(d)), 0));
  const round = (n) => Math.round(n * 100) / 100;
  const total = (f) => round(items.reduce((s, it) => s + it[f], 0));
  const needsAction = items.filter((it) => ![STATUS.MATCHED, STATUS.MATCHED_MINOR, STATUS.UNREGISTERED].includes(it.status)).length;
  return {
    counts,
    totalBooksDocs: B.length,
    total2bDocs: G.length,
    itcAsPerBooks: sumTax(B, (d) => !!d.supplierGstin),
    itcAsPer2b: sumTax(G, (d) => d.itcAvailable),
    itcNotAvailableIn2b: sumTax(G, (d) => !d.itcAvailable),
    claimableItc: total('claimableItc'),
    itcAtRisk: total('itcAtRisk'),
    reversalRequired: total('reversalRequired'),
    needsAction,
    matchRate: B.length ? Math.round(((counts.MATCHED + counts.MATCHED_MINOR) / B.length) * 1000) / 10 : 0,
    deadlineAlerts: items.filter((it) => it.flags.some((f) => ['TIME_BARRED', 'DEADLINE_NEAR', 'RULE37_REVERSAL_DUE', 'RULE37_DUE_SOON'].includes(f.code))).length,
  };
}

const CHASE = new Set([STATUS.MISSING_IN_2B, STATUS.VALUE_MISMATCH, STATUS.TAX_HEAD_MISMATCH]);

function vendorSummary(items, G) {
  const suppliersIn2B = new Set(G.map((g) => g.supplierGstin));
  const map = new Map();
  for (const it of items) {
    if (!it.supplierGstin) continue;
    if (!map.has(it.supplierGstin)) {
      map.set(it.supplierGstin, {
        gstin: it.supplierGstin, name: it.supplierName, gstinValid: validateGstin(it.supplierGstin).valid,
        reportedThisPeriod: suppliersIn2B.has(it.supplierGstin), documents: 0, matched: 0, issues: 0, itcAtRisk: 0, toChase: [],
      });
    }
    const v = map.get(it.supplierGstin);
    if (!v.name && it.supplierName) v.name = it.supplierName;
    v.documents += 1;
    if ([STATUS.MATCHED, STATUS.MATCHED_MINOR].includes(it.status)) v.matched += 1; else v.issues += 1;
    v.itcAtRisk = Math.round((v.itcAtRisk + it.itcAtRisk) * 100) / 100;
    if (CHASE.has(it.status) && it.book && it.book.docType !== 'CN') {
      v.toChase.push({ itemId: it.id, status: it.status, label: it.label, docNo: it.book.docNo, docDate: it.book.docDate, taxable: it.book.taxable, tax: it.book.tax, gstDocNo: it.gst?.docNo ?? null, gstTax: it.gst?.tax ?? null });
    }
  }
  return [...map.values()].sort((a, b) => b.itcAtRisk - a.itcAtRisk || b.issues - a.issues);
}

/** Polite follow-up the CA can send to a supplier. */
export function vendorMessage(vendor, { clientName, clientGstin, period }) {
  const lines = vendor.toChase.map((d, i) => {
    const what = d.status === STATUS.MISSING_IN_2B
      ? 'not reported in your GSTR-1/IFF'
      : d.status === STATUS.TAX_HEAD_MISMATCH
        ? 'reported under the wrong tax head (IGST vs CGST/SGST)'
        : `reported with a different value (our tax ${fmt(Math.round(d.tax * 100))}, reported ${fmt(Math.round((d.gstTax ?? 0) * 100))})`;
    return `${i + 1}. Invoice ${d.docNo} dated ${d.docDate}, taxable ${fmt(Math.round(d.taxable * 100))}, GST ${fmt(Math.round(d.tax * 100))}: ${what}`;
  });
  const total = vendor.toChase.reduce((s, d) => s + d.tax, 0);
  return {
    subject: `GST ITC mismatch for ${period}: ${vendor.toChase.length} invoice(s) need correction`,
    body: [
      `Dear ${vendor.name || 'Sir/Madam'},`,
      '',
      `While reconciling GSTR-2B for ${period}, we found that the following invoices issued by you (GSTIN ${vendor.gstin}) to ${clientName} (GSTIN ${clientGstin}) are not correctly reflected:`,
      '',
      ...lines,
      '',
      `Input tax credit of ${fmt(Math.round(total * 100))} is held up because of this. Please report or correct these invoices in your next GSTR-1/IFF (or GSTR-1A) and confirm once done.`,
      '',
      'Thank you,',
      clientName,
    ].join('\n'),
  };
}
