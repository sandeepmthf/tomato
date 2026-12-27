import { Queue } from 'bullmq';
import {
  DISPATCH_QUEUE_NAME,
  JOB_DISPATCH_ORDER,
  JOB_EXPIRE_OFFER,
  getQueueConnection,
  type DispatchOrderJobData,
  type ExpireOfferJobData,
} from './connections';
import { env } from '../config';
import { randomUUID } from 'crypto';

let dispatchQueue: Queue | null = null;

export function getDispatchQueue(): Queue {
  if (!dispatchQueue) {
    dispatchQueue = new Queue(DISPATCH_QUEUE_NAME, {
      connection: getQueueConnection(),
      defaultJobOptions: {
        removeOnComplete: { age: 3600, count: 1000 },
        removeOnFail: { age: 24 * 3600 },
        attempts: 3,
        backoff: { type: 'exponential', delay: 1000 },
      },
    });
  }
  return dispatchQueue;
}

export async function closeDispatchQueue(): Promise<void> {
  if (dispatchQueue) {
    await dispatchQueue.close();
    dispatchQueue = null;
  }
}

export async function enqueueDispatchJob(data: Omit<DispatchOrderJobData, 'attempt'>): Promise<string> {
  const queue = getDispatchQueue();
  // NOTE: BullMQ rejects custom job IDs containing ':' unless they split into
  // exactly 3 parts; we avoid colons entirely for safety.
  const job = await queue.add(
    JOB_DISPATCH_ORDER,
    { ...data, attempt: Date.now() },
    {
      jobId: `${JOB_DISPATCH_ORDER}-${data.orderId}-${randomUUID()}`,
      attempts: 3,
      backoff: { type: 'exponential', delay: 1000 },
    },
  );
  return job.id ?? randomUUID();
}

export async function enqueueOfferExpiryJob(data: ExpireOfferJobData, delayMs: number): Promise<string> {
  const queue = getDispatchQueue();
  const job = await queue.add(
    JOB_EXPIRE_OFFER,
    data,
    {
      jobId: `${JOB_EXPIRE_OFFER}-${data.offerId}`,
      delay: Math.max(0, delayMs),
      attempts: 3,
      backoff: { type: 'fixed', delay: 2000 },
      removeOnComplete: { age: 3600, count: 1000 },
      removeOnFail: false,
    },
  );
  return job.id ?? randomUUID();
}

export const offerTtlMs = env.DISPATCH_OFFER_TTL_SECONDS * 1000;