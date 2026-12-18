import crypto from 'node:crypto';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { rateLimit } from 'express-rate-limit';
import mongoose from 'mongoose';
import { pinoHttp } from 'pino-http';
import { config } from './config.js';
import { logger } from './lib/logger.js';
import { errorHandler, notFound } from './lib/errors.js';
import authRoutes from './routes/auth.js';
import billingRoutes, { webhookHandler } from './routes/billing.js';
import adminRoutes from './routes/admin.js';
import clientRoutes from './routes/clients.js';
import runRoutes from './routes/runs.js';
import { templateWorkbook } from './services/template.js';

const safeRequestId = (id) => (typeof id === 'string' && /^[\w-]{1,64}$/.test(id) ? id : null);

export function createApp() {
  const app = express();
  app.set('trust proxy', config.trustProxy);

  app.use(
    pinoHttp({
      logger,
      genReqId: (req, res) => {
        const id = safeRequestId(req.headers['x-request-id']) || crypto.randomUUID();
        res.setHeader('x-request-id', id);
        return id;
      },
      autoLogging: { ignore: (req) => req.url.startsWith('/api/health') },
    })
  );
  app.use(helmet());
  app.use(cors({ origin: [config.clientUrl], credentials: true, maxAge: 600 }));

  app.get('/api/health', (_req, res) => res.json({ ok: true }));
  app.get('/api/ready', (_req, res) => {
    const ready = mongoose.connection.readyState === 1;
    res.status(ready ? 200 : 503).json({ ok: ready });
  });

  // Webhook needs the exact raw bytes for its signature, so it is registered before express.json().
  app.post('/api/billing/webhook', express.raw({ type: 'application/json', limit: '1mb' }), webhookHandler);

  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());
  app.use('/api', rateLimit({ windowMs: 15 * 60 * 1000, limit: 600, standardHeaders: 'draft-7', legacyHeaders: false }));

  app.use('/api/auth', authRoutes);
  app.use('/api/billing', billingRoutes);
  app.use('/api/admin', adminRoutes);

  app.use('/api/clients', clientRoutes);
  app.use('/api/runs', runRoutes);
  app.get('/api/template/purchase-register.xlsx', async (_req, res) => {
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="ITC-Guard-purchase-register-template.xlsx"');
    res.send(await templateWorkbook());
  });

  app.use('/api', notFound);
  app.use(errorHandler);
  return app;
}
