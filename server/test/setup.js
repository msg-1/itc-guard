// Preloaded before every test file (see the "test" script): test env + a fake Razorpay Orders API.
import http from 'node:http';

Object.assign(process.env, {
  NODE_ENV: 'test',
  MONGO_URI: process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/itcguard_test',
  JWT_SECRET: 'test-only-secret-'.padEnd(48, 'x'),
  CLIENT_URL: 'http://localhost:5173',
  ADMIN_EMAILS: 'admin@example.com',
  RAZORPAY_KEY_ID: 'rzp_test_key',
  RAZORPAY_KEY_SECRET: 'test_key_secret',
  RAZORPAY_WEBHOOK_SECRET: 'test_webhook_secret',
  PRO_PRICE_PAISE: '49900',
  SMTP_URL: '',
  AUTH_RATE_LIMIT: '1000',
  LOG_LEVEL: 'silent',
});

const expectedAuth = 'Basic ' + Buffer.from('rzp_test_key:test_key_secret').toString('base64');
let counter = 0;
const fakeRazorpay = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    if (req.method !== 'POST' || req.url !== '/v1/orders' || req.headers.authorization !== expectedAuth) {
      res.writeHead(401, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: { description: 'auth failed' } }));
    }
    const { amount, currency, receipt } = JSON.parse(body);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: `order_test${Date.now()}${counter++}`, amount, currency, receipt, status: 'created' }));
  });
});
await new Promise((resolve) => fakeRazorpay.listen(0, '127.0.0.1', resolve));
fakeRazorpay.unref();
process.env.RAZORPAY_API_BASE = `http://127.0.0.1:${fakeRazorpay.address().port}/v1`;
