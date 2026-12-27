import { Prisma } from '@prisma/client';
import { prisma } from '../../config/prisma';
import { env } from '../../config';
import { logger } from '../../shared/logger';
import { AppError } from '../../shared/errors';
import { enqueueDispatchJob, enqueueOfferExpiryJob } from '../../queues/dispatch.queue';
import {
  findNearbyRiders,
  areRidersFresh,
} from '../riders/rider.location.service';
import { publishTrackingEvent } from '../../realtime/bus';
import { getRiderLocationFromRedis } from '../tracking/tracking.service';

export type DispatchOutcome =
  | { outcome: 'OFFER_CREATED'; offerId: string; riderId: string; distanceMeters: number }
  | { outcome: 'ORDER_NOT_FOUND' }
  | { outcome: 'NOT_READY' }
  | { outcome: 'ALREADY_ASSIGNED' }
  | { outcome: 'OFFER_IN_PROGRESS'; offerId: string }
  | { outcome: 'NO_CANDIDATES' };

const OFFER_TTL_MS = env.DISPATCH_OFFER_TTL_SECONDS * 1000;

class SkipCandidateError extends Error {}

export const dispatchService = {
  /**
   * Main dispatch entrypoint, invoked asynchronously by the BullMQ worker.
   * Idempotent: safe to run concurrently for the same order from multiple workers.
   *
   * Locking strategy:
   *  1. The order row is locked with SELECT ... FOR UPDATE inside the offer-creation
   *     transaction, serializing offer creation per order.
   *  2. Capacity reservation is a single atomic conditional UPDATE
   *     (reserved_capacity < capacity), which PostgreSQL serializes via row locks
   *     and re-evaluates after lock acquisition (EvalPlanQual).
   *  3. A partial unique index (uniq_pending_offer_per_order) makes a second
   *     concurrent PENDING offer for the same order impossible; the loser rolls back
   *     (including its capacity increment) and moves on.
   *  4. A partial unique index (uniq_active_assignment_per_order) guarantees at most
   *     one active assignment per order at acceptance time.
   */
  async processDispatchOrder(orderId: string): Promise<DispatchOutcome> {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      include: { restaurant: { select: { latitude: true, longitude: true } } },
    });

    if (!order) {
      return { outcome: 'ORDER_NOT_FOUND' };
    }
    if (order.status !== 'READY') {
      return { outcome: 'NOT_READY' };
    }
    if (order.assignedRiderId) {
      return { outcome: 'ALREADY_ASSIGNED' };
    }

    const existingPending = await prisma.dispatchOffer.findFirst({
      where: { orderId, status: 'PENDING' },
    });
    if (existingPending) {
      if (existingPending.expiresAt.getTime() > Date.now()) {
        return { outcome: 'OFFER_IN_PROGRESS', offerId: existingPending.id };
      }
      await this.expireOffer(existingPending.id);
    }

    const activeAssignment = await prisma.riderAssignment.findFirst({
      where: { orderId, status: 'ACTIVE' },
    });
    if (activeAssignment) {
      return { outcome: 'ALREADY_ASSIGNED' };
    }

    const restaurantLat = Number(order.restaurant.latitude);
    const restaurantLng = Number(order.restaurant.longitude);

    const candidates = await findNearbyRiders(restaurantLat, restaurantLng);
    if (candidates.length === 0) {
      logger.warn({ orderId }, 'Dispatch found no candidates in radius');
      return { outcome: 'NO_CANDIDATES' };
    }

    const freshness = await areRidersFresh(candidates.map((c) => c.riderId));

    for (const candidate of candidates) {
      const fresh = freshness.get(candidate.riderId) ?? false;
      if (!fresh) {
        continue;
      }

      try {
        const result = await this.tryCreateOffer(orderId, candidate.riderId, candidate.distanceMeters);
        if (result) {
          return {
            outcome: 'OFFER_CREATED',
            offerId: result.offerId,
            riderId: candidate.riderId,
            distanceMeters: candidate.distanceMeters,
          };
        }
      } catch (err) {
        if (err instanceof SkipCandidateError) {
          continue;
        }
        throw err;
      }
    }

    logger.warn({ orderId, candidatesConsidered: candidates.length }, 'No eligible rider available for dispatch');
    return { outcome: 'NO_CANDIDATES' };
  },

  /**
   * Atomically reserves rider capacity and creates a PENDING offer for the order.
   * Returns the offer id, or null when the candidate was ineligible / lost a race.
   */
  async tryCreateOffer(
    orderId: string,
    riderId: string,
    distanceMeters: number,
  ): Promise<{ offerId: string } | null> {
    try {
      const offerId = await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM orders WHERE id = ${orderId}::uuid FOR UPDATE`;

        const fresh = await tx.order.findUnique({
          where: { id: orderId },
          select: { status: true, assignedRiderId: true },
        });
        if (!fresh || fresh.status !== 'READY' || fresh.assignedRiderId !== null) {
          return null;
        }

        const pendingExists = await tx.dispatchOffer.findFirst({
          where: { orderId, status: 'PENDING', expiresAt: { gt: new Date() } },
          select: { id: true },
        });
        if (pendingExists) {
          return null;
        }

        const reserved = await tx.$executeRaw`
          UPDATE riders
          SET reserved_capacity = reserved_capacity + 1, updated_at = now()
          WHERE id = ${riderId}::uuid
            AND reserved_capacity < capacity
            AND is_active = true
            AND status <> 'OFFLINE'
        `;
        if (reserved !== 1) {
          return null;
        }

        try {
          const offer = await tx.dispatchOffer.create({
            data: {
              orderId,
              riderId,
              status: 'PENDING',
              distanceMeters,
              offeredAt: new Date(),
              expiresAt: new Date(Date.now() + OFFER_TTL_MS),
            },
            select: { id: true },
          });
          return offer.id;
        } catch (err) {
          if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
            throw new SkipCandidateError('Active offer already exists for this order');
          }
          throw err;
        }
      });

      if (!offerId) {
        return null;
      }

      await enqueueOfferExpiryJob(
        { offerId, orderId, riderId },
        OFFER_TTL_MS,
      ).catch((err: Error) => {
        logger.error({ err, offerId }, 'Failed to schedule offer expiry job; sweeper will catch it');
      });

      return { offerId };
    } catch (err) {
      if (err instanceof SkipCandidateError) {
        throw err;
      }
      logger.error({ err, orderId, riderId }, 'Offer creation transaction failed');
      return null;
    }
  },

  /**
   * Idempotently expires a PENDING offer whose expiresAt has passed.
   * Releases the capacity reservation and re-queues dispatch when the order
   * still needs a rider. The database expiry check is authoritative; the BullMQ
   * delayed job is only a prompt.
   */
  async expireOffer(offerId: string): Promise<boolean> {
    const offer = await prisma.dispatchOffer.findUnique({
      where: { id: offerId },
      select: { id: true, orderId: true, riderId: true, status: true },
    });
    if (!offer || offer.status !== 'PENDING') {
      return false;
    }

    const expired = await prisma.$transaction(async (tx) => {
      const res = await tx.dispatchOffer.updateMany({
        where: { id: offerId, status: 'PENDING', expiresAt: { lte: new Date() } },
        data: { status: 'EXPIRED', respondedAt: new Date() },
      });
      if (res.count !== 1) {
        return false;
      }
      await releaseCapacity(tx, offer.riderId);
      return true;
    });

    if (!expired) {
      return false;
    }

    logger.info({ offerId, orderId: offer.orderId, riderId: offer.riderId }, 'Offer expired');
    await this.redispatchIfUnassigned(offer.orderId, 'offer-expired');
    return true;
  },

  async sweepExpiredOffers(): Promise<number> {
    const expired = await prisma.dispatchOffer.findMany({
      where: { status: 'PENDING', expiresAt: { lte: new Date() } },
      select: { id: true },
      take: 200,
    });
    let count = 0;
    for (const offer of expired) {
      const didExpire = await this.expireOffer(offer.id);
      if (didExpire) count += 1;
    }
    return count;
  },

  async redispatchIfUnassigned(orderId: string, trigger: 'offer-expired' | 'offer-rejected' | 'assignment-released'): Promise<void> {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      select: { status: true, assignedRiderId: true },
    });
    if (!order || order.status !== 'READY' || order.assignedRiderId !== null) {
      return;
    }
    await enqueueDispatchJob({ orderId, trigger });
  },

  /**
   * Safety-net re-dispatch for READY orders that never received an offer or
   * whose offers were all rejected/expired while riders were at capacity.
   * Runs periodically from the worker; orders that already have a pending
   * offer or an assignment are skipped, and the dispatch worker itself is
   * idempotent, so overlapping runs are harmless.
   */
  async retryUnassignedOrders(gracePeriodMs = 5000): Promise<number> {
    const stuck = await prisma.order.findMany({
      where: {
        status: 'READY',
        assignedRiderId: null,
        readyAt: { lt: new Date(Date.now() - gracePeriodMs) },
        offers: { none: { status: 'PENDING' } },
      },
      select: { id: true },
      take: 200,
    });
    for (const order of stuck) {
      await enqueueDispatchJob({ orderId: order.id, trigger: 'manual' });
    }
    return stuck.length;
  },

  /**
   * Atomically accepts an offer for the authenticated rider.
   * Verifies ownership, PENDING state, expiry (against DB clock), order eligibility
   * and creates the assignment + order linkage in one transaction.
   *
   * The transaction returns a discriminated result instead of throwing for
   * business conflicts that have committed side-effects (e.g. marking an
   * expired offer EXPIRED and releasing its reservation). Conflicts without
   * side-effects are thrown inside the transaction and roll it back cleanly.
   */
  async acceptOffer(params: {
    offerId: string;
    riderId: string;
  }): Promise<{ accepted: boolean; alreadyAccepted: boolean; orderId: string }> {
    const { offerId, riderId } = params;

    type AcceptResult =
      | { type: 'ACCEPTED'; orderId: string }
      | { type: 'ALREADY_ACCEPTED'; orderId: string }
      | { type: 'EXPIRED'; orderId: string; expiredAt: Date };

    const result = await prisma.$transaction(async (tx): Promise<AcceptResult> => {
      const dbNowRows = await tx.$queryRaw<Array<{ now: Date }>>`SELECT now() AS now`;
      const dbNow = dbNowRows[0]?.now ?? new Date();

      const offer = await tx.dispatchOffer.findUnique({
        where: { id: offerId },
        select: { id: true, orderId: true, riderId: true, status: true, expiresAt: true },
      });
      if (!offer) {
        throw new OfferConflict('OFFER_NOT_FOUND', 'Offer not found', 404);
      }
      if (offer.riderId !== riderId) {
        throw new OfferConflict('OFFER_NOT_FOUND', 'Offer not found', 404);
      }
      if (offer.status === 'ACCEPTED') {
        const assignment = await tx.riderAssignment.findFirst({
          where: { orderId: offer.orderId, status: 'ACTIVE' },
          select: { orderId: true },
        });
        if (assignment) {
          return { type: 'ALREADY_ACCEPTED', orderId: offer.orderId };
        }
        throw new OfferConflict('OFFER_STATE_INVALID', 'Offer is accepted but assignment is missing', 409);
      }
      if (offer.status !== 'PENDING') {
        throw new OfferConflict(
          `OFFER_${offer.status}`,
          `Offer has already been ${offer.status.toLowerCase()}`,
          409,
        );
      }

      if (offer.expiresAt.getTime() <= dbNow.getTime()) {
        const res = await tx.dispatchOffer.updateMany({
          where: { id: offerId, status: 'PENDING', expiresAt: { lte: dbNow } },
          data: { status: 'EXPIRED', respondedAt: dbNow },
        });
        if (res.count === 1) {
          await releaseCapacity(tx, riderId);
        }
        return { type: 'EXPIRED', orderId: offer.orderId, expiredAt: offer.expiresAt };
      }

      await tx.$queryRaw`SELECT id FROM orders WHERE id = ${offer.orderId}::uuid FOR UPDATE`;

      // Re-read the offer under the order lock: a concurrent acceptance for the
      // same offer may have committed between our initial read and this lock.
      // This makes double-click acceptance idempotent instead of a spurious 409.
      const freshOffer = await tx.dispatchOffer.findUnique({
        where: { id: offerId },
        select: { status: true },
      });
      if (freshOffer?.status === 'ACCEPTED') {
        const assignment = await tx.riderAssignment.findFirst({
          where: { orderId: offer.orderId, status: 'ACTIVE' },
          select: { orderId: true },
        });
        if (assignment) {
          return { type: 'ALREADY_ACCEPTED', orderId: offer.orderId };
        }
      }
      if (freshOffer && freshOffer.status !== 'PENDING') {
        throw new OfferConflict(
          `OFFER_${freshOffer.status}`,
          `Offer has already been ${freshOffer.status.toLowerCase()}`,
          409,
        );
      }

      const order = await tx.order.findUnique({
        where: { id: offer.orderId },
        select: { id: true, status: true, assignedRiderId: true },
      });
      if (!order) {
        throw new OfferConflict('ORDER_NOT_FOUND', 'Order not found', 404);
      }
      if (order.assignedRiderId !== null) {
        throw new OfferConflict('ORDER_ALREADY_ASSIGNED', 'Order is already assigned to a rider', 409);
      }
      if (order.status !== 'READY') {
        throw new OfferConflict(
          'ORDER_NOT_AVAILABLE',
          `Order is no longer available for assignment (status: ${order.status})`,
          409,
        );
      }

      const activeAssignment = await tx.riderAssignment.findFirst({
        where: { orderId: order.id, status: 'ACTIVE' },
        select: { id: true },
      });
      if (activeAssignment) {
        throw new OfferConflict('ORDER_ALREADY_ASSIGNED', 'Order is already assigned to a rider', 409);
      }

      try {
        await tx.riderAssignment.create({
          data: { orderId: order.id, riderId, status: 'ACTIVE' },
        });
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
          throw new OfferConflict('ORDER_ALREADY_ASSIGNED', 'Order is already assigned to a rider', 409);
        }
        throw err;
      }

      const accepted = await tx.dispatchOffer.updateMany({
        where: { id: offerId, status: 'PENDING', expiresAt: { gt: dbNow } },
        data: { status: 'ACCEPTED', respondedAt: dbNow },
      });
      if (accepted.count !== 1) {
        throw new OfferConflict(
          'OFFER_EXPIRED',
          'Offer expired before acceptance could be recorded',
          409,
        );
      }

      await tx.order.update({
        where: { id: order.id },
        data: { assignedRiderId: riderId, assignedAt: dbNow },
      });

      return { type: 'ACCEPTED', orderId: order.id };
    });

    if (result.type === 'EXPIRED') {
      logger.info({ offerId, orderId: result.orderId }, 'Acceptance arrived after expiry; offer finalized as EXPIRED');
      await this.redispatchIfUnassigned(result.orderId, 'offer-expired');
      throw new OfferConflict(
        'OFFER_EXPIRED',
        'Offer expired before acceptance was recorded',
        409,
        { expiredAt: result.expiredAt.toISOString() },
      );
    }

    if (result.type === 'ACCEPTED') {
      const rider = await prisma.rider.findUnique({
        where: { id: riderId },
        select: { id: true, name: true },
      });
      const location = await getRiderLocationFromRedis(riderId);
      publishTrackingEvent({
        type: 'ASSIGNMENT_CHANGED',
        order_id: result.orderId,
        rider: rider
          ? { id: rider.id, name: rider.name, lat: location?.lat ?? null, lng: location?.lng ?? null }
          : null,
        timestamp: new Date().toISOString(),
      });
    }

    return {
      accepted: true,
      alreadyAccepted: result.type === 'ALREADY_ACCEPTED',
      orderId: result.orderId,
    };
  },

  /**
   * Rider rejects an offer: releases the reservation and re-queues dispatch
   * for the next eligible rider.
   */
  async rejectOffer(params: { offerId: string; riderId: string }): Promise<{ orderId: string }> {
    const { offerId, riderId } = params;

    const offer = await prisma.dispatchOffer.findUnique({
      where: { id: offerId },
      select: { id: true, orderId: true, riderId: true, status: true },
    });
    if (!offer) {
      throw new OfferConflict('OFFER_NOT_FOUND', 'Offer not found', 404);
    }
    if (offer.riderId !== riderId) {
      throw new OfferConflict('OFFER_NOT_FOUND', 'Offer not found', 404);
    }
    if (offer.status !== 'PENDING') {
      throw new OfferConflict(`OFFER_${offer.status}`, `Offer has already been ${offer.status.toLowerCase()}`, 409);
    }

    const rejected = await prisma.$transaction(async (tx) => {
      const res = await tx.dispatchOffer.updateMany({
        where: { id: offerId, status: 'PENDING' },
        data: { status: 'REJECTED', respondedAt: new Date() },
      });
      if (res.count !== 1) {
        return false;
      }
      await releaseCapacity(tx, riderId);
      return true;
    });

    if (!rejected) {
      throw new OfferConflict('OFFER_STATE_INVALID', 'Offer state changed concurrently', 409);
    }

    await this.redispatchIfUnassigned(offer.orderId, 'offer-rejected');
    return { orderId: offer.orderId };
  },
};

export class OfferConflict extends AppError {
  constructor(code: string, message: string, statusCode: number, details?: unknown) {
    super(statusCode, code, message, details);
    this.name = 'OfferConflict';
  }
}

async function releaseCapacity(tx: Prisma.TransactionClient, riderId: string): Promise<void> {
  const res = await tx.rider.updateMany({
    where: { id: riderId, reservedCapacity: { gt: 0 } },
    data: { reservedCapacity: { decrement: 1 } },
  });
  if (res.count !== 1) {
    logger.error({ riderId }, 'Capacity release failed; reservation underflow prevented');
    throw new OfferConflict('CAPACITY_INCONSISTENT', 'Rider capacity reservation is inconsistent', 409);
  }
}