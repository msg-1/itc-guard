// Parsing helpers for messy real-world registers. All money is handled in integer paise.

/** @returns {number|null|typeof NaN} paise; null when blank; NaN when not a number */
export function toPaise(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? Math.round(value * 100) : NaN;
  let s = String(value).trim();
  if (!s || s === '-') return null;
  let negative = false;
  if (/^\(.*\)$/.test(s)) { negative = true; s = s.slice(1, -1); }
  s = s.replace(/₹|rs\.?|inr/gi, '').replace(/[,\s]/g, '');
  if (/-$/.test(s)) { negative = true; s = s.slice(0, -1); }
  if (/^\s*(cr)$/i.test(s)) return NaN;
  if (!/^[-+]?\d*\.?\d+$/.test(s)) return NaN;
  const n = Math.round(parseFloat(s) * 100);
  return negative ? -n : n;
}

export const rupees = (paise) => Math.round(paise) / 100;

const MONTHS = { JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, SEPT: 9, OCT: 10, NOV: 11, DEC: 12 };
const pad = (n) => String(n).padStart(2, '0');

function iso(y, m, d) {
  if (y < 100) y += 2000;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null; // e.g. 31-02
  if (y < 2017 || y > 2100) return null; // GST began July 2017
  return `${y}-${pad(m)}-${pad(d)}`;
}

/** Accepts Date objects, Excel serial numbers and the common Indian text formats. Returns YYYY-MM-DD or null. */
export function parseDate(value) {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    return iso(value.getUTCFullYear(), value.getUTCMonth() + 1, value.getUTCDate());
  }
  if (typeof value === 'number') {
    if (value < 20000 || value > 80000) return null; // Excel serials for ~1954..2119
    const dt = new Date(Date.UTC(1899, 11, 30) + Math.round(value) * 86400000);
    return iso(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
  }
  const s = String(value).trim().toUpperCase();
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T ].*)?$/);
  if (m) return iso(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/);
  if (m) return iso(+m[3], +m[2], +m[1]); // Indian order: day first
  m = s.match(/^(\d{1,2})[-/. ]([A-Z]{3})[A-Z]*[-/., ]+(\d{2}|\d{4})$/);
  if (m && MONTHS[m[2]]) return iso(+m[3], MONTHS[m[2]], +m[1]);
  return null;
}

export const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
export const addDays = (isoDate, days) => new Date(Date.parse(isoDate) + days * 86400000).toISOString().slice(0, 10);

/** "042025" (GSTN rtnprd) or "2025-04" -> "2025-04" */
export function parsePeriod(value) {
  const s = String(value ?? '').trim();
  let m = s.match(/^(\d{2})(\d{4})$/);
  if (m && +m[1] >= 1 && +m[1] <= 12) return `${m[2]}-${m[1]}`;
  m = s.match(/^(\d{4})-(\d{2})$/);
  if (m && +m[2] >= 1 && +m[2] <= 12) return s;
  return null;
}

export function docTypeOf(value, negative = false) {
  const s = String(value ?? '').trim().toUpperCase().replace(/[^A-Z]/g, '');
  if (['C', 'CN', 'CREDIT', 'CREDITNOTE', 'CDNC', 'CREDITNOTES'].includes(s) || s.includes('CREDITNOTE')) return 'CN';
  if (['D', 'DN', 'DEBIT', 'DEBITNOTE', 'CDND', 'DEBITNOTES'].includes(s) || s.includes('DEBITNOTE')) return 'DN';
  if (!s && negative) return 'CN';
  return 'INV';
}

// ---------- invoice numbers ----------

function tokens(raw) {
  return String(raw ?? '').toUpperCase().match(/[A-Z]+|\d+/g) || [];
}

function isFyPair(a, b) {
  const y1 = a.length === 4 ? +a.slice(2) : a.length === 2 ? +a : NaN;
  const y2 = b.length === 4 ? +b.slice(2) : b.length === 2 ? +b : NaN;
  if (a.length === 4 && !a.startsWith('20')) return false;
  if (b.length === 4 && !b.startsWith('20')) return false;
  return y1 >= 17 && y2 === (y1 + 1) % 100;
}

/**
 * Comparable forms of an invoice number:
 *  exact - letters+digits only ("INV/24-25/0042" -> "INV24250042")
 *  norm  - leading zeros removed from each number ("INV24250042" -> "INV242542")
 *  nofy  - financial-year tag removed as well ("INV42")
 *  core  - the last number on its own ("42")
 *  alpha - the letters only ("INV")
 */
export function invoiceKeys(raw) {
  const t = tokens(raw);
  const strip = (x) => (/^\d+$/.test(x) ? x.replace(/^0+(?=\d)/, '') : x);
  const exact = t.join('');
  const norm = t.map(strip).join('');
  const kept = [];
  const numericCount = t.filter((x) => /^\d+$/.test(x)).length;
  for (let i = 0; i < t.length; i++) {
    const cur = t[i];
    // A FY tag is only dropped when another number remains to identify the invoice.
    if (/^\d{4}$/.test(cur) && isFyPair(cur.slice(0, 2), cur.slice(2)) && numericCount > 1) continue; // "2425"
    if (/^\d+$/.test(cur) && t[i + 1] && /^\d+$/.test(t[i + 1]) && isFyPair(cur, t[i + 1]) && numericCount > 2) { i++; continue; } // "24","25"
    kept.push(strip(cur));
  }
  const digits = t.filter((x) => /^\d+$/.test(x));
  return {
    exact,
    norm,
    nofy: kept.join(''),
    core: digits.length ? strip(digits[digits.length - 1]) : '',
    alpha: t.filter((x) => /^[A-Z]+$/.test(x)).join(''),
  };
}

// Optimal string alignment distance: like Levenshtein, but a swap of two neighbours ("7781"/"7718") costs 1.
function editDistance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

/** @returns {{ score: number, reason: string|null }} score 0..1 that two invoice numbers are the same document */
export function compareInvoiceNumbers(ka, kb) {
  if (!ka.exact || !kb.exact) return { score: 0, reason: null };
  if (ka.exact === kb.exact) return { score: 1, reason: null };
  if (ka.norm === kb.norm) return { score: 0.97, reason: 'Invoice number formatting differs (separators, leading zeros or case)' };
  if (ka.nofy && ka.nofy === kb.nofy) return { score: 0.93, reason: 'Invoice number differs only by the financial-year tag' };
  if (ka.core && ka.core === kb.core && ka.core.length >= 2 && (!ka.alpha || !kb.alpha || ka.alpha === kb.alpha)) {
    return { score: 0.8, reason: 'Same serial number but the invoice prefix/series differs' };
  }
  const longest = Math.max(ka.norm.length, kb.norm.length);
  if (longest >= 4) {
    const similarity = 1 - editDistance(ka.norm, kb.norm) / longest;
    if (similarity >= 0.8) return { score: Math.round(similarity * 0.8 * 100) / 100, reason: 'Invoice number looks like a typo of the other' };
  }
  return { score: 0, reason: null };
}
