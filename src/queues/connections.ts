import IORedis from 'ioredis';
import { env } from '../config';

export const DISPATCH_QUEUE_NAME = 'tomato-dispatch';

export const JOB_DISPATCH_ORDER = 'dispatch-order';
export const JOB_EXPIRE_OFFER = 'expire-offer';
export const JOB_DETECT_OFFLINE = 'detect-offline-riders';
export const JOB_SWEEP_EXPIRED_OFFERS = 'sweep-expired-offers';
export const JOB_PUBLISH_OUTBOX = 'publish-outbox';
export const JOB_RETRY_UNASSIGNED = 'retry-unassigned-orders';

export interface DispatchOrderJobData {
  orderId: string;
  attempt: number;
  trigger: 'ready' | 'offer-expired' | 'offer-rejected' | 'assignment-released' | 'manual';
}

export interface ExpireOfferJobData {
  offerId: string;
  orderId: string;
  riderId: string;
}

export interface OutboxDispatchPayload {
  orderId: string;
  trigger: DispatchOrderJobData['trigger'];
}

function createConnection(): IORedis {
  return new IORedis(env.REDIS_URL, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
  });
}

let queueConnection: IORedis | null = null;
let workerConnection: IORedis | null = null;

export function getQueueConnection(): IORedis {
  if (!queueConnection) {
    queueConnection = createConnection();
  }
  return queueConnection;
}

export function getWorkerConnection(): IORedis {
  if (!workerConnection) {
    workerConnection = createConnection();
  }
  return workerConnection;
}

export async function closeQueueConnections(): Promise<void> {
  await Promise.allSettled([queueConnection?.quit(), workerConnection?.quit()]);
  queueConnection = null;
  workerConnection = null;
}