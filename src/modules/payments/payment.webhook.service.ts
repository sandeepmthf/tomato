import { Prisma } from '@prisma/client';
import { prisma } from '../../config/prisma';
import { logger } from '../../shared/logger';
import { ConflictError, NotFoundError, UnprocessableError } from '../../shared/errors';
import { publishTrackingEvent } from '../../realtime/bus';
import type { WebhookEventInput } from './webhook.validators';

const AMOUNT_TOLERANCE = 0.005;

export interface WebhookResult {
  duplicate: boolean;
  processed: boolean;
  eventType?: string;
}

export const paymentWebhookService = {
  /**
   * Idempotent webhook processing.
   *
   * 1. CLAIM: insert the event row (PK = provider event id). A unique violation
   *    means we have seen this event before:
   *      - PROCESSED  -> acknowledge as duplicate (no side effects).
   *      - RECEIVED   -> a previous delivery crashed mid-processing; reprocess.
   *      - FAILED     -> reject the replay with the recorded reason.
   * 2. PROCESS: apply the business effect in one transaction (order transition,
   *    payment record, status history). All effects are conditional/idempotent.
   * 3. SETTLE: mark the event PROCESSED or FAILED.
   */
  async handleEvent(event: WebhookEventInput): Promise<WebhookResult> {
    const claim = await this.claimEvent(event);

    if (claim === 'duplicate') {
      return { duplicate: true, processed: false };
    }
    if (claim === 'rejected') {
      const existing = await prisma.webhookEvent.findUnique({ where: { id: event.id } });
      throw new ConflictError(
        `Webhook event was previously failed: ${existing?.failureReason ?? 'unknown reason'}`,
      );
    }

    try {
      await this.processEvent(event);
      await prisma.webhookEvent.update({
        where: { id: event.id },
        data: { status: 'PROCESSED', processedAt: new Date(), failureReason: null },
      });
      return { duplicate: false, processed: true, eventType: event.type };
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'Unknown error';
      await prisma.webhookEvent.updateMany({
        where: { id: event.id },
        data: { status: 'FAILED', failureReason: reason.slice(0, 500) },
      });
      throw err;
    }
  },

  async claimEvent(event: WebhookEventInput): Promise<'claimed' | 'duplicate' | 'rejected'> {
    try {
      await prisma.webhookEvent.create({
        data: {
          id: event.id,
          eventType: event.type,
          orderId: event.data.orderId,
          status: 'RECEIVED',
          payload: event as unknown as Prisma.InputJsonValue,
        },
      });
      return 'claimed';
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        const existing = await prisma.webhookEvent.findUnique({ where: { id: event.id } });
        if (!existing) {
          return 'rejected';
        }
        if (existing.status === 'PROCESSED') {
          return 'duplicate';
        }
        if (existing.status === 'RECEIVED') {
          // Previous delivery crashed mid-processing; safe to reprocess because
          // all business effects are conditional and idempotent.
          return 'claimed';
        }
        return 'rejected';
      }
      throw err;
    }
  },

  async processEvent(event: WebhookEventInput): Promise<void> {
    switch (event.type) {
      case 'payment.success':
        await this.processPaymentSuccess(event);
        return;
      case 'payment.failed':
        await this.processPaymentFailed(event);
        return;
      default:
        logger.info({ eventType: event.type }, 'Ignoring unsupported webhook event type');
    }
  },

  async processPaymentSuccess(event: WebhookEventInput): Promise<void> {
    const { orderId, amount, currency } = event.data;

    const orderIdFinal = await prisma.$transaction(async (tx) => {
      const order = await tx.order.findUnique({
        where: { id: orderId },
        select: {
          id: true,
          status: true,
          paymentStatus: true,
          total: true,
          currency: true,
        },
      });
      if (!order) {
        throw new NotFoundError('Order referenced by webhook');
      }

      const orderTotal = Number(order.total);
      if (Math.abs(orderTotal - amount) > AMOUNT_TOLERANCE) {
        throw new ConflictError(
          `Webhook amount ${amount} does not match order total ${orderTotal}`,
        );
      }
      if (order.currency.toUpperCase() !== currency.toUpperCase()) {
        throw new UnprocessableError(
          `Webhook currency ${currency} does not match order currency ${order.currency}`,
        );
      }

      if (order.status !== 'PENDING_PAYMENT' && order.status !== 'PLACED') {
        throw new ConflictError(
          `Order is in status ${order.status}; payment cannot be applied`,
        );
      }

      // Idempotent: already placed and paid.
      if (order.status === 'PLACED' && order.paymentStatus === 'PAID') {
        return orderId;
      }

      const transitioned = await tx.order.updateMany({
        where: { id: orderId, status: 'PENDING_PAYMENT', paymentStatus: 'PENDING' },
        data: {
          status: 'PLACED',
          paymentStatus: 'PAID',
          placedAt: new Date(),
        },
      });
      if (transitioned.count !== 1) {
        // A concurrent delivery of the same (or a later) event may have just
        // applied the payment. Re-read: if the order is now paid and placed,
        // this delivery is an idempotent no-op rather than an error.
        const current = await tx.order.findUnique({
          where: { id: orderId },
          select: { status: true, paymentStatus: true },
        });
        if (current && current.status === 'PLACED' && current.paymentStatus === 'PAID') {
          await tx.payment.upsert({
            where: { orderId },
            create: {
              orderId,
              amount: new Prisma.Decimal(amount),
              currency: order.currency,
              status: 'PAID',
              provider: 'external',
              providerRef: event.data.paymentId ?? event.id,
            },
            update: {
              status: 'PAID',
              providerRef: event.data.paymentId ?? event.id,
              failureReason: null,
            },
          });
          return orderId;
        }
        throw new ConflictError('Order state changed concurrently; payment not applied');
      }

      await tx.payment.upsert({
        where: { orderId },
        create: {
          orderId,
          amount: new Prisma.Decimal(amount),
          currency: order.currency,
          status: 'PAID',
          provider: 'external',
          providerRef: event.data.paymentId ?? event.id,
        },
        update: {
          amount: new Prisma.Decimal(amount),
          currency: order.currency,
          status: 'PAID',
          providerRef: event.data.paymentId ?? event.id,
          failureReason: null,
        },
      });

      await tx.orderStatusHistory.create({
        data: {
          orderId,
          fromStatus: 'PENDING_PAYMENT',
          toStatus: 'PLACED',
          changedBy: null,
          reason: `payment.success webhook (${event.id})`,
        },
      });

      return orderId;
    });

    publishTrackingEvent({
      type: 'ORDER_STATUS_CHANGED',
      order_id: orderIdFinal,
      status: 'PLACED',
      timestamp: new Date().toISOString(),
    });
  },

  async processPaymentFailed(event: WebhookEventInput): Promise<void> {
    const { orderId, amount, currency } = event.data;

    await prisma.$transaction(async (tx) => {
      const order = await tx.order.findUnique({
        where: { id: orderId },
        select: { id: true, currency: true, total: true },
      });
      if (!order) {
        throw new NotFoundError('Order referenced by webhook');
      }

      await tx.payment.upsert({
        where: { orderId },
        create: {
          orderId,
          amount: new Prisma.Decimal(amount),
          currency: order.currency,
          status: 'FAILED',
          provider: 'external',
          providerRef: event.data.paymentId ?? event.id,
          failureReason: `payment.failed webhook (${event.id})`,
        },
        update: {
          status: 'FAILED',
          providerRef: event.data.paymentId ?? event.id,
          failureReason: `payment.failed webhook (${event.id})`,
        },
      });
    });

    logger.info({ orderId, currency }, 'Payment failed for order; order remains PENDING_PAYMENT');
  },
};