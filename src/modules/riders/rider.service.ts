import { prisma } from '../../config/prisma';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from '../../shared/errors';
import { recordRiderLocation } from './rider.location.service';
import { dispatchService, OfferConflict } from '../dispatch/dispatch.service';
import type {
  RiderLocationInput,
  CreateRiderProfileInput,
  RiderAvailabilityInput,
} from './rider.validators';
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

  /** Self-service rider profile creation for an authenticated RIDER user. */
  async createProfile(actor: Actor, input: CreateRiderProfileInput) {
    if (actor.role !== 'RIDER') {
      throw new ForbiddenError('Only rider accounts can create a rider profile');
    }
    const existing = await prisma.rider.findUnique({ where: { userId: actor.id } });
    if (existing) {
      throw new ConflictError('A rider profile already exists for this user');
    }
    return prisma.rider.create({
      data: {
        userId: actor.id,
        name: input.name,
        vehicleType: input.vehicleType ?? 'bike',
        capacity: input.capacity ?? 2,
        status: 'OFFLINE',
      },
    });
  },

  async getMyProfile(actor: Actor) {
    if (actor.role !== 'RIDER') {
      throw new ForbiddenError('Only rider accounts have a rider profile');
    }
    const rider = await prisma.rider.findUnique({ where: { userId: actor.id } });
    if (!rider) {
      throw new NotFoundError('Rider profile');
    }
    return rider;
  },

  /**
   * Availability toggle. Going ONLINE only affects dispatch eligibility while
   * GPS pings keep the Redis lastseen fresh; without pings the offline
   * detector returns the rider to OFFLINE after RIDER_OFFLINE_SECONDS.
   */
  async setAvailability(riderId: string, actor: Actor, input: RiderAvailabilityInput) {
    await this.assertRiderAccess(riderId, actor);
    return prisma.rider.update({
      where: { id: riderId },
      data: { status: input.status },
    });
  },
};

export { OfferConflict };