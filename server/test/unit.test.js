// Runs without a database: security behaviour that must hold before any query is made.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { verifyPaymentSignature, verifyWebhookSignature } from '../src/lib/razorpay.js';
import { startServer, client, sign } from './helpers.js';

let srv;
before(async () => { srv = await startServer(); });
after(() => srv.close());

test('checkout signature: valid passes, tampered fails', () => {
  const secret = 'sk';
  const sig = sign(secret, 'order_1|pay_1');
  assert.equal(verifyPaymentSignature({ orderId: 'order_1', paymentId: 'pay_1', signature: sig, secret }), true);
  assert.equal(verifyPaymentSignature({ orderId: 'order_1', paymentId: 'pay_2', signature: sig, secret }), false);
  assert.equal(verifyPaymentSignature({ orderId: 'order_1', paymentId: 'pay_1', signature: 'abc', secret }), false);
  assert.equal(verifyPaymentSignature({ orderId: 'order_1', paymentId: 'pay_1', signature: sig, secret: '' }), false);
});

test('webhook signature is computed over the raw body', () => {
  const body = Buffer.from('{"event":"payment.captured"}');
  const sig = sign('wh', body);
  assert.equal(verifyWebhookSignature({ rawBody: body, signature: sig, secret: 'wh' }), true);
  assert.equal(verifyWebhookSignature({ rawBody: Buffer.from('{}'), signature: sig, secret: 'wh' }), false);
  assert.equal(verifyWebhookSignature({ rawBody: '{"event":"payment.captured"}', signature: sig, secret: 'wh' }), false);
});

test('health is up, readiness reports the missing database', async () => {
  const c = client(srv.base);
  assert.equal((await c.req('GET', '/health')).status, 200);
  assert.equal((await c.req('GET', '/ready')).status, 503);
});

test('security headers are set and the framework is not advertised', async () => {
  const { headers } = await client(srv.base).req('GET', '/health');
  assert.equal(headers.get('x-content-type-options'), 'nosniff');
  assert.equal(headers.get('x-powered-by'), null);
  assert.ok(headers.get('strict-transport-security'));
  assert.ok(headers.get('content-security-policy'));
  assert.match(headers.get('x-request-id'), /^[\w-]+$/);
});

test('request ids from clients are only echoed when safe', async () => {
  const c = client(srv.base);
  assert.equal((await c.req('GET', '/health', undefined, { 'x-request-id': 'abc-123' })).headers.get('x-request-id'), 'abc-123');
  const injected = (await c.req('GET', '/health', undefined, { 'x-request-id': 'a b<script>' })).headers.get('x-request-id');
  assert.notEqual(injected, 'a b<script>');
});

test('CORS only allows the configured client origin', async () => {
  const c = client(srv.base);
  const evil = await c.req('GET', '/health', undefined, { origin: 'https://evil.example' });
  assert.equal(evil.headers.get('access-control-allow-origin'), null);
  const good = await c.req('GET', '/health', undefined, { origin: 'http://localhost:5173' });
  assert.equal(good.headers.get('access-control-allow-origin'), 'http://localhost:5173');
  assert.equal(good.headers.get('access-control-allow-credentials'), 'true');
});

test('protected routes reject missing, forged and alg:none tokens', async () => {
  const c = client(srv.base);
  assert.equal((await c.req('GET', '/auth/me')).status, 401);
  c.token = 'garbage';
  assert.equal((await c.req('GET', '/auth/me')).status, 401);
  c.token = jwt.sign({ tv: 0 }, 'some-other-secret-that-is-long-enough!!', { subject: '64b000000000000000000000', issuer: 'itcguard', audience: 'itcguard-api' });
  assert.equal((await c.req('GET', '/auth/me')).status, 401);
  const header = Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url');
  const payload = Buffer.from(JSON.stringify({ sub: '64b000000000000000000000', tv: 0, iss: 'itcguard', aud: 'itcguard-api' })).toString('base64url');
  c.token = `${header}.${payload}.`;
  assert.equal((await c.req('GET', '/auth/me')).status, 401);
  c.token = null;
  assert.equal((await c.req('GET', '/admin/stats')).status, 401);
  assert.equal((await c.req('GET', '/clients')).status, 401);
  assert.equal((await c.req('GET', '/runs/64b000000000000000000000')).status, 401);
  assert.equal((await c.req('POST', '/billing/order')).status, 401);
});

test('cookie-authenticated endpoints require the CSRF header', async () => {
  const c = client(srv.base);
  const r = await c.req('POST', '/auth/refresh', undefined, { 'x-requested-with': '' });
  assert.equal(r.status, 403);
  assert.equal(r.data.code, 'CSRF');
  assert.equal((await c.req('POST', '/auth/logout', undefined, { 'x-requested-with': '' })).status, 403);
});

test('input validation blocks NoSQL operator injection before the database', async () => {
  const c = client(srv.base);
  const r = await c.req('POST', '/auth/login', { email: { $gt: '' }, password: { $ne: null } });
  assert.equal(r.status, 400);
  assert.equal(r.data.code, 'VALIDATION');
  assert.equal((await c.req('POST', '/auth/signup', { name: 'A', email: 'a@b.co', password: 'short' })).status, 400);
  assert.equal((await c.req('POST', '/auth/reset-password', { token: { $ne: 1 }, password: 'longenough123' })).status, 400);
});

test('auth endpoints send rate-limit headers', async () => {
  const r = await client(srv.base).req('POST', '/auth/login', {});
  assert.ok(r.headers.get('ratelimit'), 'RateLimit header missing');
});

test('webhook rejects bad signatures', async () => {
  const c = client(srv.base);
  assert.equal((await c.req('POST', '/billing/webhook', '{}', { 'x-razorpay-signature': 'bad' })).status, 400);
  assert.equal((await c.req('POST', '/billing/webhook', '{}')).status, 400);
});

test('malformed JSON, oversized bodies and unknown routes return clean JSON errors', async () => {
  const c = client(srv.base);
  const bad = await c.req('POST', '/auth/login', '{not json');
  assert.equal(bad.status, 400);
  assert.equal(bad.data.code, 'BAD_JSON');
  const big = await c.req('POST', '/auth/login', JSON.stringify({ x: 'a'.repeat(200_000) }));
  assert.equal(big.status, 413);
  const missing = await c.req('GET', '/nope');
  assert.equal(missing.status, 404);
  assert.equal(missing.data.code, 'NOT_FOUND');
});
