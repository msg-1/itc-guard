// End-to-end API flows against a real MongoDB (MONGO_URI) and a fake Razorpay (see setup.js).
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { connectDB, disconnectDB } from '../src/db.js';
import { outbox } from '../src/lib/mailer.js';
import { Session } from '../src/models/Session.js';
import { REUSE_GRACE_MS } from '../src/lib/sessions.js';
import { startServer, client, sign } from './helpers.js';
import { makeGstin } from '../src/engine/gstin.js';

let dbReady = false;
// FerretDB (used when real MongoDB is unavailable) lacks TTL indexes; production MongoDB and CI keep them.
if (process.env.TEST_DB_NO_TTL === '1') {
  for (const m of Object.values(mongoose.models)) {
    m.schema.eachPath((_, type) => { if (type._index?.expireAfterSeconds !== undefined) type._index = true; });
  }
}
try {
  await connectDB(process.env.MONGO_URI, { serverSelectionTimeoutMS: 2000 });
  await mongoose.connection.dropDatabase();
  await Promise.all(Object.values(mongoose.models).map((m) => m.syncIndexes()));
  dbReady = true;
} catch (err) {
  await disconnectDB().catch(() => {});
  console.warn(`[integration] skipped: MongoDB not reachable at ${process.env.MONGO_URI} (${err.message})`);
}

const PASSWORD = 'correct-horse-42';
const flush = () => new Promise((r) => setTimeout(r, 50)); // background emails
const tokenFromEmail = async (to, kind) => {
  await flush();
  const mail = [...outbox].reverse().find((m) => m.to === to && m.text.includes(kind));
  assert.ok(mail, `no ${kind} email for ${to}`);
  return mail.text.match(/token=([\w-]+)/)[1];
};
const webhook = (c, event, { eventId, secret = 'test_webhook_secret' } = {}) => {
  const raw = JSON.stringify(event);
  return c.req('POST', '/billing/webhook', raw, {
    'x-razorpay-signature': sign(secret, raw),
    ...(eventId ? { 'x-razorpay-event-id': eventId } : {}),
  });
};
const paymentEvent = (type, orderId, amount, id = `pay_${Date.now()}`) => ({
  event: type,
  payload: { payment: { entity: { id, order_id: orderId, amount, currency: 'INR' } } },
});

describe('API integration', { skip: !dbReady && 'MongoDB not reachable' }, () => {
  let srv;
  let base;
  before(async () => { srv = await startServer(); base = srv.base; });
  after(async () => { await srv?.close(); await disconnectDB(); });

  async function verifiedUser(email, name = 'Test User') {
    const c = client(base);
    const r = await c.req('POST', '/auth/signup', { name, email, password: PASSWORD });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const v = await c.req('POST', '/auth/verify-email', { token: await tokenFromEmail(email, 'verify-email') });
    assert.equal(v.status, 200);
    return c;
  }

  test('signup: validation, secure cookie, no secrets leaked, duplicates rejected', async () => {
    const c = client(base);
    assert.equal((await c.req('POST', '/auth/signup', { name: 'A', email: 'nope', password: PASSWORD })).status, 400);
    const r = await c.req('POST', '/auth/signup', { name: 'Asha', email: 'Asha@Example.com ', password: PASSWORD });
    assert.equal(r.status, 201);
    assert.equal(r.data.user.email, 'asha@example.com');
    assert.equal(r.data.user.emailVerified, false);
    assert.equal(r.data.user.role, 'user');
    assert.ok(r.data.accessToken);
    const cookie = c.lastSetCookie.find((s) => s.startsWith('rt='));
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /SameSite=Strict/i);
    assert.match(cookie, /Path=\/api\/auth/i);
    const body = JSON.stringify(r.data);
    for (const secret of ['passwordHash', 'emailVerifyTokenHash', 'tokenVersion', PASSWORD]) assert.ok(!body.includes(secret));
    const dup = await client(base).req('POST', '/auth/signup', { name: 'X', email: 'asha@example.com', password: PASSWORD });
    assert.equal(dup.status, 409);
  });

  test('email verification gates payments and is single-use', async () => {
    const c = client(base);
    await c.req('POST', '/auth/signup', { name: 'Ravi', email: 'ravi@example.com', password: PASSWORD });
    assert.equal((await c.req('POST', '/billing/order')).data.code, 'EMAIL_UNVERIFIED');
    assert.equal((await c.req('POST', '/auth/verify-email', { token: 'x'.repeat(43) })).status, 400);
    const token = await tokenFromEmail('ravi@example.com', 'verify-email');
    const ok = await c.req('POST', '/auth/verify-email', { token });
    assert.equal(ok.data.user.emailVerified, true);
    assert.equal((await c.req('POST', '/auth/verify-email', { token })).status, 400);
    assert.equal((await c.req('POST', '/auth/resend-verification')).status, 400);
  });

  test('login: generic errors, lockout after 5 failures', async () => {
    await verifiedUser('lock@example.com');
    const c = client(base);
    const unknown = await c.req('POST', '/auth/login', { email: 'ghost@example.com', password: PASSWORD });
    const wrong = await c.req('POST', '/auth/login', { email: 'lock@example.com', password: 'wrong-password' });
    assert.equal(unknown.status, 401);
    assert.equal(wrong.status, 401);
    assert.equal(unknown.data.error, wrong.data.error);
    for (let i = 0; i < 4; i++) await c.req('POST', '/auth/login', { email: 'lock@example.com', password: 'wrong-password' });
    const locked = await c.req('POST', '/auth/login', { email: 'lock@example.com', password: PASSWORD });
    assert.equal(locked.status, 429);
    assert.equal(locked.data.code, 'LOCKED');
  });

  test('refresh tokens rotate, and reusing a stolen one kills the whole session family', async () => {
    const c = await verifiedUser('rotate@example.com');
    const first = c.cookie;
    const r1 = await c.req('POST', '/auth/refresh');
    assert.equal(r1.status, 200);
    assert.notEqual(c.cookie, first);
    const current = c.cookie;

    // Attacker replays the old token after the grace window.
    await Session.updateOne({ revokedAt: { $ne: null }, replacedBy: { $ne: null } }, { revokedAt: new Date(Date.now() - REUSE_GRACE_MS - 1000) });
    const attacker = client(base);
    attacker.cookie = first;
    assert.equal((await attacker.req('POST', '/auth/refresh')).status, 401);
    // The legitimate (latest) token is now revoked too.
    assert.equal((await c.req('POST', '/auth/refresh')).status, 401);
    assert.equal(c.cookie, '', 'cookie should be cleared');
    void current;
  });

  test('logout revokes the refresh token; logout-all also kills access tokens', async () => {
    const c = await verifiedUser('logout@example.com');
    const saved = c.cookie;
    assert.equal((await c.req('POST', '/auth/logout')).status, 204);
    const replay = client(base);
    replay.cookie = saved;
    assert.equal((await replay.req('POST', '/auth/refresh')).status, 401);

    const d = client(base);
    await d.req('POST', '/auth/login', { email: 'logout@example.com', password: PASSWORD });
    const token = d.token;
    assert.equal((await d.req('POST', '/auth/logout-all')).status, 204);
    d.token = token;
    assert.equal((await d.req('GET', '/auth/me')).status, 401);
  });

  test('full payment flow: order, signature check, Pro unlock, history', async () => {
    const c = await verifiedUser('buyer@example.com', 'Buyer');
    const g = (pan) => makeGstin('27', pan);
    assert.equal((await c.req('POST', '/clients', { name: 'C1', gstin: g('AAACX1111A') })).status, 201);
    assert.equal((await c.req('POST', '/clients', { name: 'C2', gstin: g('AAACX2222B') })).status, 201);
    assert.equal((await c.req('POST', '/clients', { name: 'C3', gstin: g('AAACX3333C') })).data.code, 'PLAN_LIMIT');
    const order = await c.req('POST', '/billing/order');
    assert.equal(order.status, 201, JSON.stringify(order.data));
    assert.equal(order.data.amount, 49900);
    assert.equal(order.data.keyId, 'rzp_test_key');
    assert.match(order.data.orderId, /^order_/);

    const paymentId = 'pay_buyer001';
    const forged = await c.req('POST', '/billing/verify', {
      razorpay_order_id: order.data.orderId, razorpay_payment_id: paymentId, razorpay_signature: sign('wrong-secret', `${order.data.orderId}|${paymentId}`),
    });
    assert.equal(forged.status, 400);
    assert.equal((await c.req('GET', '/auth/me')).data.user.plan, 'free');

    const ok = await c.req('POST', '/billing/verify', {
      razorpay_order_id: order.data.orderId, razorpay_payment_id: paymentId, razorpay_signature: sign('test_key_secret', `${order.data.orderId}|${paymentId}`),
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.data.user.plan, 'pro');
    assert.equal((await c.req('POST', '/clients', { name: 'C3', gstin: g('AAACX3333C') })).status, 201, 'Pro removes the client limit');
    const until = new Date(ok.data.user.proUntil).getTime();
    assert.ok(Math.abs(until - (Date.now() + 365 * 86400000)) < 60_000, 'Pro lasts 12 months');
    assert.equal((await c.req('POST', '/billing/order')).status, 409);

    const history = await c.req('GET', '/billing/payments');
    assert.equal(history.data.payments.length, 1);
    assert.equal(history.data.payments[0].status, 'paid');
    assert.equal(history.data.payments[0].paymentId, paymentId);
  });

  test("a user cannot claim someone else's order", async () => {
    const owner = await verifiedUser('owner@example.com');
    const thief = await verifiedUser('thief@example.com');
    const order = await owner.req('POST', '/billing/order');
    const r = await thief.req('POST', '/billing/verify', {
      razorpay_order_id: order.data.orderId, razorpay_payment_id: 'pay_x1', razorpay_signature: sign('test_key_secret', `${order.data.orderId}|pay_x1`),
    });
    assert.equal(r.status, 404);
    assert.equal((await thief.req('GET', '/auth/me')).data.user.plan, 'free');
  });

  test('webhook: wrong amount ignored, correct amount unlocks Pro, replays are idempotent', async () => {
    const c = await verifiedUser('webhook@example.com');
    const order = await c.req('POST', '/billing/order');
    const orderId = order.data.orderId;

    assert.equal((await webhook(c, paymentEvent('payment.captured', orderId, 49900), { secret: 'wrong' })).status, 400);
    assert.equal((await webhook(c, paymentEvent('payment.captured', orderId, 100), { eventId: 'evt_low' })).status, 200);
    assert.equal((await c.req('GET', '/auth/me')).data.user.plan, 'free');

    const first = await webhook(c, paymentEvent('payment.captured', orderId, 49900, 'pay_wh1'), { eventId: 'evt_ok' });
    assert.equal(first.status, 200);
    assert.equal((await c.req('GET', '/auth/me')).data.user.plan, 'pro');
    const until1 = (await c.req('GET', '/auth/me')).data.user.proUntil;
    const replay = await webhook(c, paymentEvent('payment.captured', orderId, 49900, 'pay_wh1'), { eventId: 'evt_ok' });
    assert.equal(replay.data.duplicate, true);
    await webhook(c, paymentEvent('order.paid', orderId, 49900, 'pay_wh1'), { eventId: 'evt_ok_2' });
    assert.equal((await c.req('GET', '/auth/me')).data.user.proUntil, until1, 'a second confirmation of the same payment does not extend Pro');
    const payments = (await c.req('GET', '/billing/payments')).data.payments;
    assert.equal(payments.length, 1);
    assert.equal(payments[0].paymentId, 'pay_wh1');
  });

  test('webhook: payment.failed marks a pending order failed; unknown orders are ignored', async () => {
    const c = await verifiedUser('failed@example.com');
    const order = await c.req('POST', '/billing/order');
    assert.equal((await webhook(c, paymentEvent('payment.failed', order.data.orderId, 49900), { eventId: 'evt_fail' })).status, 200);
    assert.equal((await c.req('GET', '/billing/payments')).data.payments[0].status, 'failed');
    assert.equal((await webhook(c, paymentEvent('payment.captured', 'order_unknown', 49900), { eventId: 'evt_unk' })).status, 200);
  });

  test('password reset: no enumeration, single-use token, signs out every session', async () => {
    const c = await verifiedUser('reset@example.com');
    const oldToken = c.token;
    const oldCookie = c.cookie;
    const sentBefore = outbox.length;
    assert.equal((await client(base).req('POST', '/auth/forgot-password', { email: 'nobody@example.com' })).status, 204);
    await flush();
    assert.equal(outbox.length, sentBefore, 'no email for unknown accounts');

    assert.equal((await client(base).req('POST', '/auth/forgot-password', { email: 'reset@example.com' })).status, 204);
    const token = await tokenFromEmail('reset@example.com', 'reset-password');
    const anon = client(base);
    assert.equal((await anon.req('POST', '/auth/reset-password', { token, password: 'short' })).status, 400);
    assert.equal((await anon.req('POST', '/auth/reset-password', { token, password: 'brand-new-password-1' })).status, 204);
    assert.equal((await anon.req('POST', '/auth/reset-password', { token, password: 'another-password-22' })).status, 400);

    c.token = oldToken;
    assert.equal((await c.req('GET', '/auth/me')).status, 401);
    c.cookie = oldCookie;
    assert.equal((await c.req('POST', '/auth/refresh')).status, 401);
    assert.equal((await anon.req('POST', '/auth/login', { email: 'reset@example.com', password: PASSWORD })).status, 401);
    assert.equal((await anon.req('POST', '/auth/login', { email: 'reset@example.com', password: 'brand-new-password-1' })).status, 200);
  });

  test('profile update and change password', async () => {
    const c = await verifiedUser('profile@example.com');
    assert.equal((await c.req('PATCH', '/auth/me', { name: 'New Name' })).data.user.name, 'New Name');
    assert.equal((await c.req('PATCH', '/auth/me', { name: 'X', role: 'admin' })).status, 400, 'mass assignment blocked');
    assert.equal((await c.req('POST', '/auth/change-password', { currentPassword: 'nope-nope-nope', newPassword: 'another-pass-123' })).status, 400);
    const old = c.token;
    const r = await c.req('POST', '/auth/change-password', { currentPassword: PASSWORD, newPassword: 'another-pass-123' });
    assert.equal(r.status, 200);
    assert.equal((await c.req('GET', '/auth/me')).status, 200, 'new token works');
    c.token = old;
    assert.equal((await c.req('GET', '/auth/me')).status, 401, 'old token revoked');
  });

  test('admin: granted only after verification, can manage users, cannot lock themselves out', async () => {
    const admin = client(base);
    await admin.req('POST', '/auth/signup', { name: 'Admin', email: 'admin@example.com', password: PASSWORD });
    assert.equal((await admin.req('GET', '/admin/stats')).status, 403, 'not admin before verifying');
    await admin.req('POST', '/auth/verify-email', { token: await tokenFromEmail('admin@example.com', 'verify-email') });

    const stats = await admin.req('GET', '/admin/stats');
    assert.equal(stats.status, 200);
    assert.ok(stats.data.users >= 1);
    assert.ok(stats.data.pro >= 2);
    assert.equal(stats.data.revenue[0].currency, 'INR');

    const search = await admin.req('GET', '/admin/users?search=buyer');
    assert.equal(search.data.users.length, 1);
    assert.equal((await admin.req('GET', '/admin/users?search=.*')).data.users.length, 0, 'regex is escaped');
    assert.equal((await admin.req('GET', '/admin/users?page=0')).status, 400);

    const victim = await verifiedUser('victim@example.com');
    const victimId = (await victim.req('GET', '/auth/me')).data.user.id;
    const disabled = await admin.req('PATCH', `/admin/users/${victimId}`, { disabled: true });
    assert.equal(disabled.data.user.disabled, true);
    assert.equal((await victim.req('GET', '/auth/me')).status, 401);
    assert.equal((await victim.req('POST', '/auth/refresh')).status, 401);
    assert.equal((await client(base).req('POST', '/auth/login', { email: 'victim@example.com', password: PASSWORD })).status, 403);

    const adminId = (await admin.req('GET', '/auth/me')).data.user.id;
    assert.equal((await admin.req('PATCH', `/admin/users/${adminId}`, { role: 'user' })).status, 400);
    assert.equal((await admin.req('PATCH', `/admin/users/${victimId}`, { passwordHash: 'x' })).status, 400);
    assert.equal((await admin.req('PATCH', '/admin/users/not-an-id', { disabled: false })).status, 400);
    assert.equal((await victim.req('GET', '/admin/stats')).status, 401);
    const normal = await verifiedUser('normal@example.com');
    assert.equal((await normal.req('GET', '/admin/users')).status, 403);
  });

  test('delete account requires the password and removes access', async () => {
    const c = await verifiedUser('leaver@example.com');
    assert.equal((await c.req('DELETE', '/auth/me', { password: 'wrong-password' })).status, 400);
    assert.equal((await c.req('DELETE', '/auth/me', { password: PASSWORD })).status, 204);
    assert.equal((await c.req('GET', '/auth/me')).status, 401);
    assert.equal((await client(base).req('POST', '/auth/login', { email: 'leaver@example.com', password: PASSWORD })).status, 401);
  });
});
