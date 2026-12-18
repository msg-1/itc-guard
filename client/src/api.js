// Access token lives in memory only (never localStorage), so injected scripts cannot read a stored token.
// The refresh token is an httpOnly cookie the browser sends to /api/auth automatically.
let accessToken = null;
let refreshing = null;

export const setAccessToken = (token) => { accessToken = token; };

function send(path, { method = 'GET', body, form } = {}) {
  return fetch(`/api${path}`, {
    method: form ? 'POST' : method,
    credentials: 'same-origin',
    headers: {
      ...(form ? {} : { 'Content-Type': 'application/json' }),
      'X-Requested-With': 'XMLHttpRequest',
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
    },
    body: form ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
}

async function sendWithRefresh(path, options) {
  let res = await send(path, options);
  if (res.status === 401 && accessToken && !path.startsWith('/auth/refresh')) {
    if (await refreshSession()) res = await send(path, options);
  }
  return res;
}

async function failure(res) {
  const data = await res.json().catch(() => ({}));
  const err = new Error(data.error || `Request failed (${res.status})`);
  err.status = res.status;
  err.code = data.code;
  return err;
}

/** Multipart upload of one file plus text fields. */
export async function uploadFile(path, file, fields = {}) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  form.append('file', file);
  const res = await sendWithRefresh(path, { form });
  if (!res.ok) throw await failure(res);
  return res.json();
}

/** Downloads a file response and saves it with the server's filename. */
export async function downloadFile(path, fallbackName) {
  const res = await sendWithRefresh(path, {});
  if (!res.ok) throw await failure(res);
  const name = res.headers.get('content-disposition')?.match(/filename="([^"]+)"/)?.[1] || fallbackName;
  const url = URL.createObjectURL(await res.blob());
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Exchange the refresh cookie for a new access token. Concurrent callers share one request. */
export function refreshSession() {
  refreshing ??= send('/auth/refresh', { method: 'POST' })
    .then(async (res) => {
      const data = await res.json().catch(() => ({}));
      accessToken = res.ok ? data.accessToken : null;
      return res.ok ? data.user : null;
    })
    .catch(() => null)
    .finally(() => { refreshing = null; });
  return refreshing;
}

export async function api(path, options = {}) {
  const res = await sendWithRefresh(path, options);
  if (res.status === 204) return null;
  if (!res.ok) throw await failure(res);
  const data = await res.json().catch(() => ({}));
  if (data.accessToken) accessToken = data.accessToken;
  return data;
}

let razorpayLoader = null;
export function loadRazorpay() {
  razorpayLoader ??= new Promise((resolve, reject) => {
    if (window.Razorpay) return resolve(window.Razorpay);
    const s = document.createElement('script');
    s.src = 'https://checkout.razorpay.com/v1/checkout.js';
    s.onload = () => resolve(window.Razorpay);
    s.onerror = () => { razorpayLoader = null; reject(new Error('Could not load the payment window. Check your connection.')); };
    document.head.appendChild(s);
  });
  return razorpayLoader;
}

export const formatMoney = (paise, currency = 'INR') =>
  new Intl.NumberFormat('en-IN', { style: 'currency', currency }).format(paise / 100);

/** Rupees, Indian grouping, no paise for round numbers. */
export const inr = (rupees) => (rupees === null || rupees === undefined ? '—'
  : new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: Number.isInteger(rupees) ? 0 : 2 }).format(rupees));

export const monthLabel = (period) => new Date(`${period}-01T00:00:00Z`).toLocaleString('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' });
