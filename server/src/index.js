import { config } from './config.js';
import { logger } from './lib/logger.js';
import { connectDB, disconnectDB } from './db.js';
import { createApp } from './app.js';

await connectDB(config.mongoUri);
logger.info('database connected');

const server = createApp().listen(config.port, () => logger.info(`api listening on :${config.port}`));
server.headersTimeout = 20_000;
server.requestTimeout = 30_000;

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'shutting down');
  const force = setTimeout(() => process.exit(1), 10_000).unref();
  server.close(async () => {
    await disconnectDB();
    clearTimeout(force);
    process.exit(0);
  });
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
process.on('unhandledRejection', (err) => logger.error({ err }, 'unhandled rejection'));
