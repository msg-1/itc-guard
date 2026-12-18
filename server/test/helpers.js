import crypto from 'node:crypto';
import { once } from 'node:events';
import { createApp } from '../src/app.js';

export async function startServer() {
  const server = createApp().listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) };
}

/** Minimal browser-like client: keeps the refresh cookie and the access token. */
export function client(base) {
  const c = {
    cookie: '',
    token: null,
    lastSetCookie: [],
    async req(method, path, body, headers = {}) {
      const res = await fetch(`${base}/api${path}`, {
        method,
        headers: {
          'content-type': 'application/json',
          'x-requested-with': 'XMLHttpRequest',
          ...(c.token ? { authorization: `Bearer ${c.token}` } : {}),
          ...(c.cookie ? { cookie: c.cookie } : {}),
          ...headers,
        },
        body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
      });
      c.lastSetCookie = res.headers.getSetCookie();
      for (const sc of c.lastSetCookie) {
        const [kv] = sc.split(';');
        if (kv.startsWith('rt=')) c.cookie = kv === 'rt=' ? '' : kv;
      }
      const text = await res.text();
      let data = text;
      try { data = JSON.parse(text); } catch { /* not json */ }
      if (data?.accessToken) c.token = data.accessToken;
      return { status: res.status, data, headers: res.headers };
    },
    async upload(path, filename, content, fields = {}) {
      const form = new FormData();
      for (const [k, v] of Object.entries(fields)) form.append(k, v);
      if (content !== undefined) form.append('file', new Blob([content]), filename);
      const res = await fetch(`${base}/api${path}`, {
        method: 'POST',
        headers: { 'x-requested-with': 'XMLHttpRequest', ...(c.token ? { authorization: `Bearer ${c.token}` } : {}) },
        body: form,
      });
      const text = await res.text();
      let data = text;
      try { data = JSON.parse(text); } catch { /* not json */ }
      return { status: res.status, data, headers: res.headers };
    },
    async download(path) {
      const res = await fetch(`${base}/api${path}`, { headers: c.token ? { authorization: `Bearer ${c.token}` } : {} });
      return { status: res.status, headers: res.headers, buffer: Buffer.from(await res.arrayBuffer()) };
    },
  };
  return c;
}

export const sign = (secret, value) => crypto.createHmac('sha256', secret).update(value).digest('hex');
