import { Worker, type Job } from 'bullmq';
import {
  DISPATCH_QUEUE_NAME,
  JOB_DISPATCH_ORDER,
  JOB_EXPIRE_OFFER,
  JOB_DETECT_OFFLINE,
  JOB_SWEEP_EXPIRED_OFFERS,
  JOB_PUBLISH_OUTBOX,
  JOB_RETRY_UNASSIGNED,
  getWorkerConnection,
  type DispatchOrderJobData,
  type ExpireOfferJobData,
} from '../queues/connections';
import { getDispatchQueue, enqueueDispatchJob } from '../queues/dispatch.queue';
import { dispatchService } from '../modules/dispatch/dispatch.service';
import { detectOfflineRiders } from '../modules/riders/rider.location.service';
import { prisma } from '../config/prisma';
import { logger } from '../shared/logger';
import { purgeExpiredIdempotencyKeys } from '../shared/idempotency';

const OUTBOX_POLL_INTERVAL_MS = 1000;
const IDEMPOTENCY_PURGE_INTERVAL_MS = 60_000;

let worker: Worker | null = null;
let outboxTimer: NodeJS.Timeout | null = null;
let lastPurge = 0;

async function processJob(job: Job): Promise<unknown> {
  switch (job.name) {
    case JOB_DISPATCH_ORDER: {
      const data = job.data as DispatchOrderJobData;
      const result = await dispatchService.processDispatchOrder(data.orderId);
      logger.info({ orderId: data.orderId, outcome: result.outcome, trigger: data.trigger }, 'Dispatch job processed');
      return result;
    }
    case JOB_EXPIRE_OFFER: {
      const data = job.data as ExpireOfferJobData;
      const expired = await dispatchService.expireOffer(data.offerId);
      return { expired };
    }
    case JOB_DETECT_OFFLINE: {
      const count = await detectOfflineRiders();
      return { markedOffline: count };
    }
    case JOB_SWEEP_EXPIRED_OFFERS: {
      const count = await dispatchService.sweepExpiredOffers();
      if (count > 0) {
        logger.info({ count }, 'Sweeper expired stale offers');
      }
      return { swept: count };
    }
    case JOB_PUBLISH_OUTBOX: {
      const count = await publishOutboxEvents();
      return { published: count };
    }
    case JOB_RETRY_UNASSIGNED: {
      const count = await dispatchService.retryUnassignedOrders();
      if (count > 0) {
        logger.info({ count }, 'Re-queued dispatch for unassigned READY orders');
      }
      return { requeued: count };
    }
    default:
      logger.warn({ jobName: job.name }, 'Unknown job name; ignoring');
      return { ignored: true };
  }
}

export async function startWorkers(): Promise<void> {
  if (worker) {
    return;
  }

  worker = new Worker(DISPATCH_QUEUE_NAME, processJob, {
    connection: getWorkerConnection(),
    concurrency: Number(process.env.WORKER_CONCURRENCY ?? 8),
  });

  worker.on('failed', (job, err) => {
    logger.error({ jobName: job?.name, jobId: job?.id, err }, 'Job failed');
  });
  worker.on('error', (err) => {
    logger.error({ err }, 'Worker error');
  });

  const queue = getDispatchQueue();

  await queue.upsertJobScheduler(
    `${JOB_DETECT_OFFLINE}-scheduler`,
    { every: 15_000 },
    { name: JOB_DETECT_OFFLINE, data: {}, opts: { removeOnComplete: true, removeOnFail: false } },
  );
  await queue.upsertJobScheduler(
    `${JOB_SWEEP_EXPIRED_OFFERS}-scheduler`,
    { every: 10_000 },
    { name: JOB_SWEEP_EXPIRED_OFFERS, data: {}, opts: { removeOnComplete: true, removeOnFail: false } },
  );
  await queue.upsertJobScheduler(
    `${JOB_PUBLISH_OUTBOX}-scheduler`,
    { every: OUTBOX_POLL_INTERVAL_MS },
    { name: JOB_PUBLISH_OUTBOX, data: {}, opts: { removeOnComplete: true, removeOnFail: false } },
  );
  await queue.upsertJobScheduler(
    `${JOB_RETRY_UNASSIGNED}-scheduler`,
    { every: 10_000 },
    { name: JOB_RETRY_UNASSIGNED, data: {}, opts: { removeOnComplete: true, removeOnFail: false } },
  );

  outboxTimer = setInterval(() => {
    const now = Date.now();
    if (now - lastPurge >= IDEMPOTENCY_PURGE_INTERVAL_MS) {
      lastPurge = now;
      purgeExpiredIdempotencyKeys(prisma).catch((err: Error) =>
        logger.warn({ err }, 'Idempotency key purge failed'),
      );
    }
  }, IDEMPOTENCY_PURGE_INTERVAL_MS);
  outboxTimer.unref();

  logger.info('BullMQ workers started');
}

export async function stopWorkers(): Promise<void> {
  if (outboxTimer) {
    clearInterval(outboxTimer);
    outboxTimer = null;
  }
  if (worker) {
    await worker.close();
    worker = null;
  }
  logger.info('BullMQ workers stopped');
}

/**
 * Transactional outbox publisher.
 *
 * Rows are locked with FOR UPDATE SKIP LOCKED inside a transaction so multiple
 * worker instances can publish concurrently without double-enqueueing. A job
 * enqueue that succeeds but whose marking fails is retried on the next poll;
 * duplicate dispatch jobs are harmless because the dispatch worker is
 * idempotent (DB-level guards make repeats no-ops).
 */
export async function publishOutboxEvents(): Promise<number> {
  const events = await prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<Array<{ id: string; event_type: string; payload: unknown }>>`
      SELECT id, event_type, payload
      FROM outbox_events
      WHERE published = false
      ORDER BY created_at
      LIMIT 100
      FOR UPDATE SKIP LOCKED
    `;

    for (const row of rows) {
      if (row.event_type === 'order.ready') {
        const payload = row.payload as { orderId?: string };
        if (payload?.orderId) {
          await enqueueDispatchJob({ orderId: payload.orderId, trigger: 'ready' });
        }
      }
      await tx.outboxEvent.update({
        where: { id: row.id },
        data: { published: true, publishedAt: new Date() },
      });
    }

    return rows;
  });

  return events.length;
}