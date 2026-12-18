// Display metadata for reconciliation results. Order = order shown in filters.
export const STATUSES = [
  { key: 'MISSING_IN_2B', label: 'Missing in 2B', tone: 'bad', help: 'In your books, not reported by the supplier' },
  { key: 'VALUE_MISMATCH', label: 'Value mismatch', tone: 'bad', help: 'Same invoice, different amounts' },
  { key: 'TAX_HEAD_MISMATCH', label: 'Tax head mismatch', tone: 'bad', help: 'IGST vs CGST/SGST differs' },
  { key: 'GSTIN_MISMATCH', label: 'GSTIN mismatch', tone: 'bad', help: 'Supplier GSTIN in books differs from 2B' },
  { key: 'PROBABLE', label: 'Probable match', tone: 'warn', help: 'Likely the same invoice; confirm' },
  { key: 'MISSING_IN_BOOKS', label: 'Missing in books', tone: 'warn', help: 'Reported by supplier, not in your books' },
  { key: 'DUPLICATE_IN_BOOKS', label: 'Duplicate in books', tone: 'warn', help: 'Entered more than once' },
  { key: 'OTHER_PERIOD', label: 'Other period', tone: 'info', help: 'Found in another month' },
  { key: 'MATCHED_MINOR', label: 'Matched (minor)', tone: 'ok', help: 'Matched with small differences' },
  { key: 'MATCHED', label: 'Matched', tone: 'ok', help: 'Exact match' },
  { key: 'UNREGISTERED', label: 'Unregistered', tone: 'muted', help: 'No supplier GSTIN' },
];
export const STATUS_BY_KEY = Object.fromEntries(STATUSES.map((s) => [s.key, s]));
export const NEEDS_ACTION = STATUSES.filter((s) => ['bad', 'warn', 'info'].includes(s.tone)).map((s) => s.key);

export const ALERT_FLAGS = [
  { code: 'TIME_BARRED', label: 'Time-barred' },
  { code: 'DEADLINE_NEAR', label: 'Deadline near' },
  { code: 'RULE37_REVERSAL_DUE', label: '180-day reversal due' },
  { code: 'RULE37_DUE_SOON', label: '180-day due soon' },
  { code: 'ITC_NOT_AVAILABLE', label: 'ITC not available' },
  { code: 'REVERSE_CHARGE', label: 'Reverse charge' },
  { code: 'HEAD_CHECK', label: 'Check tax head' },
];

export const IMS_TONE = { ACCEPT: 'ok', PENDING: 'warn', REJECT: 'bad' };
