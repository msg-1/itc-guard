import 'dotenv/config';
import { z } from 'zod';

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    PORT: z.coerce.number().int().default(4000),
    APP_NAME: z.string().default('ITC Guard'),
    MONGO_URI: z.string().min(1),
    JWT_SECRET: z.string().min(32, 'must be at least 32 characters'),
    CLIENT_URL: z.string().url(),
    TRUST_PROXY: z.coerce.number().int().min(0).default(0),
    ADMIN_EMAILS: z.string().default(''),
    RAZORPAY_KEY_ID: z.string().default(''),
    RAZORPAY_KEY_SECRET: z.string().default(''),
    RAZORPAY_WEBHOOK_SECRET: z.string().default(''),
    RAZORPAY_API_BASE: z.string().url().default('https://api.razorpay.com/v1'),
    PRO_PRICE_PAISE: z.coerce.number().int().min(100).default(499900),
    SMTP_URL: z.string().default(''),
    MAIL_FROM: z.string().default('ITC Guard <no-reply@example.com>'),
    AUTH_RATE_LIMIT: z.coerce.number().int().min(1).default(20),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV !== 'production') return;
    for (const key of ['RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET', 'SMTP_URL']) {
      if (!env[key]) ctx.addIssue({ code: 'custom', path: [key], message: 'required in production' });
    }
    if (!env.CLIENT_URL.startsWith('https://')) {
      ctx.addIssue({ code: 'custom', path: ['CLIENT_URL'], message: 'must use https in production' });
    }
  });

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment configuration:');
  for (const issue of parsed.error.issues) console.error(`  ${issue.path.join('.')}: ${issue.message}`);
  process.exit(1);
}
const env = parsed.data;

export const config = {
  env: env.NODE_ENV,
  isProd: env.NODE_ENV === 'production',
  port: env.PORT,
  appName: env.APP_NAME,
  mongoUri: env.MONGO_URI,
  jwtSecret: env.JWT_SECRET,
  clientUrl: env.CLIENT_URL.replace(/\/$/, ''),
  trustProxy: env.TRUST_PROXY,
  adminEmails: env.ADMIN_EMAILS.split(',').map((e) => e.trim().toLowerCase()).filter(Boolean),
  razorpay: {
    keyId: env.RAZORPAY_KEY_ID,
    keySecret: env.RAZORPAY_KEY_SECRET,
    webhookSecret: env.RAZORPAY_WEBHOOK_SECRET,
    apiBase: env.RAZORPAY_API_BASE,
  },
  proPricePaise: env.PRO_PRICE_PAISE,
  smtpUrl: env.SMTP_URL,
  mailFrom: env.MAIL_FROM,
  authRateLimit: env.AUTH_RATE_LIMIT,
  logLevel: env.LOG_LEVEL,
};
