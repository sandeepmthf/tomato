import { prisma } from '../src/config/prisma';
import { redis } from '../src/config/redis';
import { closeQueueConnections } from '../src/queues/connections';
import { closeDispatchQueue } from '../src/queues/dispatch.queue';

afterAll(async () => {
  await closeDispatchQueue().catch(() => undefined);
  await closeQueueConnections().catch(() => undefined);
  await prisma.$disconnect().catch(() => undefined);
  await redis.quit().catch(() => undefined);
});