import { prisma } from '../../src/config/prisma';
import { redis } from '../../src/config/redis';

const TABLES = [
  'outbox_events',
  'order_status_history',
  'idempotency_keys',
  'webhook_events',
  'rider_assignments',
  'dispatch_offers',
  'rider_locations',
  'payments',
  'order_items',
  'orders',
  'riders',
  'restaurants',
  'users',
];

export async function cleanDatabase(): Promise<void> {
  await prisma.$executeRawUnsafe(
    `TRUNCATE TABLE ${TABLES.join(', ')} RESTART IDENTITY CASCADE`,
  );
}

export async function flushRedis(): Promise<void> {
  await redis.flushdb();
}

export async function resetState(): Promise<void> {
  await cleanDatabase();
  await flushRedis();
}