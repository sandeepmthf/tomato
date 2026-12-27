import { prisma } from './config/prisma';
import { logger } from './shared/logger';
import { startWorkers, stopWorkers } from './workers';
import { closeQueueConnections } from './queues/connections';
import { closeDispatchQueue } from './queues/dispatch.queue';
import { closeRedis } from './config/redis';

async function main(): Promise<void> {
  await prisma.$connect();
  logger.info('Worker process: database connection established');

  await startWorkers();

  let shuttingDown = false;

  async function shutdown(signal: string): Promise<void> {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Worker graceful shutdown started');

    const timeout = setTimeout(() => {
      logger.error('Worker forced shutdown timeout reached');
      process.exit(1);
    }, 15000);
    timeout.unref();

    try {
      await stopWorkers();
      await closeDispatchQueue();
      await closeQueueConnections();
      await Promise.allSettled([prisma.$disconnect(), closeRedis()]);
      logger.info('Worker graceful shutdown complete');
      process.exit(0);
    } catch (err) {
      logger.error({ err }, 'Error during worker shutdown');
      process.exit(1);
    }
  }

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  logger.info('Tomato Live worker process running');
}

main().catch((err) => {
  logger.error({ err }, 'Fatal worker startup error');
  process.exit(1);
});