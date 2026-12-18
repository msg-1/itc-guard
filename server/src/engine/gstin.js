// GSTIN: 2-digit state code + 10-char PAN + entity number + 'Z' + checksum (mod-36).
const CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const FORMAT = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

export const STATES = {
  '01': 'Jammu and Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand',
  '06': 'Haryana', '07': 'Delhi', '08': 'Rajasthan', '09': 'Uttar Pradesh', '10': 'Bihar', '11': 'Sikkim',
  '12': 'Arunachal Pradesh', '13': 'Nagaland', '14': 'Manipur', '15': 'Mizoram', '16': 'Tripura', '17': 'Meghalaya',
  '18': 'Assam', '19': 'West Bengal', '20': 'Jharkhand', '21': 'Odisha', '22': 'Chhattisgarh', '23': 'Madhya Pradesh',
  '24': 'Gujarat', '25': 'Daman and Diu', '26': 'Dadra and Nagar Haveli and Daman and Diu', '27': 'Maharashtra',
  '28': 'Andhra Pradesh (old)', '29': 'Karnataka', '30': 'Goa', '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu',
  '34': 'Puducherry', '35': 'Andaman and Nicobar Islands', '36': 'Telangana', '37': 'Andhra Pradesh', '38': 'Ladakh',
  '97': 'Other Territory',
};

export function gstinChecksum(first14) {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const product = CHARS.indexOf(first14[i]) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return CHARS[(36 - (sum % 36)) % 36];
}

export const normalizeGstin = (v) => String(v ?? '').toUpperCase().replace(/\s+/g, '');

/** @returns {{ valid: boolean, reason?: string }} */
export function validateGstin(raw) {
  const g = normalizeGstin(raw);
  if (!g) return { valid: false, reason: 'missing' };
  if (g.length !== 15) return { valid: false, reason: 'must be 15 characters' };
  if (!FORMAT.test(g)) return { valid: false, reason: 'invalid format' };
  if (!STATES[g.slice(0, 2)]) return { valid: false, reason: 'unknown state code' };
  if (gstinChecksum(g.slice(0, 14)) !== g[14]) return { valid: false, reason: 'checksum digit is wrong (likely a typo)' };
  return { valid: true };
}

export const stateOf = (gstin) => normalizeGstin(gstin).slice(0, 2);
export const panOf = (gstin) => normalizeGstin(gstin).slice(2, 12);

/** Builds a valid GSTIN from state + PAN + entity code. Used for sample data and tests. */
export function makeGstin(state, pan, entity = '1') {
  const first14 = `${state}${pan}${entity}Z`;
  return first14 + gstinChecksum(first14);
}
