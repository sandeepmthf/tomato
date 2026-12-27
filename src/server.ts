import { createApp } from './app';
import { env } from './config';
import { logger } from './shared/logger';
import { prisma } from './config/prisma';
import { closeRedis } from './config/redis';
import { startWorkers, stopWorkers } from './workers';
import { initRealtimeServer } from './realtime';
import { closeQueueConnections } from './queues/connections';
import { closeDispatchQueue } from './queues/dispatch.queue';
import http from 'http';

async function main(): Promise<void> {
  const app = createApp();

  await prisma.$connect();
  logger.info('Database connection established');

  const server = http.createServer(app);
  const realtime = initRealtimeServer(server);

  if (env.RUN_WORKERS_IN_API === 'true') {
    await startWorkers();
    logger.info('BullMQ workers started in-process');
  }

  server.listen(env.PORT, () => {
    logger.info({ port: env.PORT }, 'Tomato Live API listening');
  });

  let shuttingDown = false;

  async function shutdown(signal: string): Promise<void> {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Graceful shutdown started');

    const timeout = setTimeout(() => {
      logger.error('Forced shutdown timeout reached');
      process.exit(1);
    }, 15000);
    timeout.unref();

    try {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await realtime.close();
      await stopWorkers();
      await closeDispatchQueue();
      await closeQueueConnections();
      await Promise.allSettled([prisma.$disconnect(), closeRedis()]);
      logger.info('Graceful shutdown complete');
      process.exit(0);
    } catch (err) {
      logger.error({ err }, 'Error during shutdown');
      process.exit(1);
    }
  }

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  logger.error({ err }, 'Fatal startup error');
  process.exit(1);
});