import { prisma } from '../../config/prisma';
import { BadRequestError, ForbiddenError, NotFoundError } from '../../shared/errors';
import { recordRiderLocation } from './rider.location.service';
import { dispatchService, OfferConflict } from '../dispatch/dispatch.service';
import type { RiderLocationInput } from './rider.validators';
import type { Actor } from '../orders/order.service';

export const riderService = {
  async resolveRider(riderId: string) {
    const rider = await prisma.rider.findUnique({
      where: { id: riderId },
      select: { id: true, userId: true, name: true, status: true, capacity: true, reservedCapacity: true },
    });
    if (!rider) {
      throw new NotFoundError('Rider');
    }
    return rider;
  },

  async assertRiderAccess(riderId: string, actor: Actor): Promise<void> {
    if (actor.role === 'ADMIN') return;
    const rider = await this.resolveRider(riderId);
    if (rider.userId !== actor.id) {
      throw new ForbiddenError('Riders can only access their own resources');
    }
  },

  async updateLocation(riderId: string, actor: Actor, input: RiderLocationInput): Promise<void> {
    await this.assertRiderAccess(riderId, actor);

    const now = Date.now();
    const ts = input.timestamp ?? new Date();
    const maxFutureSkewMs = 5 * 60 * 1000;
    const maxAgeMs = 60 * 60 * 1000;
    if (ts.getTime() > now + maxFutureSkewMs) {
      throw new BadRequestError('Location timestamp is too far in the future');
    }
    if (now - ts.getTime() > maxAgeMs) {
      throw new BadRequestError('Location timestamp is too old');
    }
    if (!Number.isFinite(ts.getTime())) {
      throw new BadRequestError('Invalid location timestamp');
    }

    await recordRiderLocation({ riderId, lat: input.lat, lng: input.lng, timestamp: ts });
  },

  async listOffers(riderId: string, actor: Actor): Promise<Array<{ offer_id: string; order_id: string }>> {
    await this.assertRiderAccess(riderId, actor);

    const offers = await prisma.dispatchOffer.findMany({
      where: {
        riderId,
        status: 'PENDING',
        expiresAt: { gt: new Date() },
      },
      select: { id: true, orderId: true, expiresAt: true },
      orderBy: { expiresAt: 'asc' },
    });

    return offers.map((offer) => ({
      offer_id: offer.id,
      order_id: offer.orderId,
    }));
  },

  async acceptOffer(riderId: string, offerId: string, actor: Actor) {
    await this.assertRiderAccess(riderId, actor);
    return dispatchService.acceptOffer({ offerId, riderId });
  },

  async rejectOffer(riderId: string, offerId: string, actor: Actor) {
    await this.assertRiderAccess(riderId, actor);
    return dispatchService.rejectOffer({ offerId, riderId });
  },
};

export { OfferConflict };