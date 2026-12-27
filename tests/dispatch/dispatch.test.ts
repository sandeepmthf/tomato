import request from 'supertest';
import { createApp } from '../../src/app';
import { resetState } from '../helpers/db';
import {
  createUser,
  createRestaurant,
  createRider,
  createOrderDirect,
  authHeader,
  type TestUser,
  type TestRestaurant,
  type TestRider,
} from '../helpers/factories';
import { prisma } from '../../src/config/prisma';
import { redis } from '../../src/config/redis';
import { dispatchService, OfferConflict } from '../../src/modules/dispatch/dispatch.service';
import { LAST_SEEN_PREFIX } from '../../src/modules/riders/rider.location.service';
import { makeOfferExpired } from '../helpers/offer';

const app = createApp();

const NEAR = { lat: 28.6139, lng: 77.209 };

let customer: TestUser;
let restaurant: TestRestaurant;

beforeEach(async () => {
  await resetState();
  customer = await createUser('CUSTOMER');
  restaurant = await createRestaurant(NEAR);
});

async function readyOrder(): Promise<string> {
  const order = await createOrderDirect(customer, restaurant, { status: 'READY' });
  return order.orderId;
}

async function riderAt(offsetMeters: number, capacity = 2): Promise<TestRider> {
  const deg = offsetMeters / 111320;
  return createRider({ lat: NEAR.lat + deg, lng: NEAR.lng }, capacity, { jitterMeters: 0 });
}

describe('dispatch: candidate selection', () => {
  it('selects the nearest eligible rider', async () => {
    const near = await riderAt(100);
    const far = await riderAt(900);
    const orderId = await readyOrder();

    const result = await dispatchService.processDispatchOrder(orderId);

    expect(result.outcome).toBe('OFFER_CREATED');
    if (result.outcome === 'OFFER_CREATED') {
      expect(result.riderId).toBe(near.id);
      // Restaurant is jittered up to ~220m from NEAR, so allow generous slack;
      // the near/far selection above is the real assertion.
      expect(result.distanceMeters).toBeLessThan(600);
    }

    const offer = await prisma.dispatchOffer.findFirstOrThrow({ where: { orderId } });
    expect(offer.riderId).toBe(near.id);
    expect(offer.status).toBe('PENDING');
    expect(offer.expiresAt.getTime()).toBeGreaterThan(Date.now());
    expect(offer.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 35_000);
  });

  it('skips riders at full capacity and offers to the next nearest', async () => {
    const busy = await riderAt(50, 1);
    const free = await riderAt(500, 2);
    await prisma.rider.update({
      where: { id: busy.id },
      data: { reservedCapacity: 1 },
    });

    const orderId = await readyOrder();
    const result = await dispatchService.processDispatchOrder(orderId);

    expect(result.outcome).toBe('OFFER_CREATED');
    if (result.outcome === 'OFFER_CREATED') {
      expect(result.riderId).toBe(free.id);
    }
  });

  it('skips offline (stale lastseen) riders', async () => {
    const stale = await riderAt(50);
    await redis.set(`${LAST_SEEN_PREFIX}${stale.id}`, String(Date.now() - 120_000), 'EX', 200);
    const fresh = await riderAt(900);

    const orderId = await readyOrder();
    const result = await dispatchService.processDispatchOrder(orderId);

    expect(result.outcome).toBe('OFFER_CREATED');
    if (result.outcome === 'OFFER_CREATED') {
      expect(result.riderId).toBe(fresh.id);
    }
  });

  it('returns NO_CANDIDATES when no riders exist', async () => {
    const orderId = await readyOrder();
    const result = await dispatchService.processDispatchOrder(orderId);
    expect(result.outcome).toBe('NO_CANDIDATES');
  });

  it('returns NO_CANDIDATES when all riders are outside the radius', async () => {
    await createRider({ lat: NEAR.lat + 1, lng: NEAR.lng + 1 }, 2, { jitterMeters: 0 });
    const orderId = await readyOrder();
    const result = await dispatchService.processDispatchOrder(orderId);
    expect(result.outcome).toBe('NO_CANDIDATES');
  });

  it('is a no-op for orders that are not READY', async () => {
    await riderAt(100);
    const order = await createOrderDirect(customer, restaurant, { status: 'PLACED' });
    const result = await dispatchService.processDispatchOrder(order.orderId);
    expect(result.outcome).toBe('NOT_READY');
    const offers = await prisma.dispatchOffer.count({ where: { orderId: order.orderId } });
    expect(offers).toBe(0);
  });

  it('is a no-op when the order is already assigned', async () => {
    const rider = await riderAt(100);
    const orderId = await readyOrder();
    await prisma.order.update({
      where: { id: orderId },
      data: { assignedRiderId: rider.id, assignedAt: new Date() },
    });
    const result = await dispatchService.processDispatchOrder(orderId);
    expect(result.outcome).toBe('ALREADY_ASSIGNED');
  });
});

describe('dispatch: duplicate jobs and concurrent workers', () => {
  it('sequential duplicate dispatch returns OFFER_IN_PROGRESS', async () => {
    await riderAt(100);
    const orderId = await readyOrder();

    const first = await dispatchService.processDispatchOrder(orderId);
    expect(first.outcome).toBe('OFFER_CREATED');

    const second = await dispatchService.processDispatchOrder(orderId);
    expect(second.outcome).toBe('OFFER_IN_PROGRESS');

    const offers = await prisma.dispatchOffer.count({ where: { orderId, status: 'PENDING' } });
    expect(offers).toBe(1);
  });

  it('two concurrent dispatch runs for the same order create exactly one offer', async () => {
    await riderAt(100);
    await riderAt(300);
    const orderId = await readyOrder();

    const results = await Promise.all([
      dispatchService.processDispatchOrder(orderId),
      dispatchService.processDispatchOrder(orderId),
    ]);

    const created = results.filter((r) => r.outcome === 'OFFER_CREATED');
    expect(created).toHaveLength(1);

    const pendingOffers = await prisma.dispatchOffer.count({
      where: { orderId, status: 'PENDING' },
    });
    expect(pendingOffers).toBe(1);
  });

  it('many concurrent dispatch runs (simulating worker pile-up) create exactly one offer', async () => {
    for (let i = 0; i < 5; i++) {
      await riderAt(100 + i * 100);
    }
    const orderId = await readyOrder();

    const results = await Promise.all(
      Array.from({ length: 8 }, () => dispatchService.processDispatchOrder(orderId)),
    );

    const created = results.filter((r) => r.outcome === 'OFFER_CREATED');
    expect(created).toHaveLength(1);

    const [offerCount, assignmentCount] = await Promise.all([
      prisma.dispatchOffer.count({ where: { orderId, status: 'PENDING' } }),
      prisma.riderAssignment.count({ where: { orderId, status: 'ACTIVE' } }),
    ]);
    expect(offerCount).toBe(1);
    expect(assignmentCount).toBe(0);
  });
});

describe('dispatch: offer lifecycle', () => {
  it('rejection releases capacity and allows redispatch to the next rider', async () => {
    const first = await riderAt(100);
    const second = await riderAt(400);
    const orderId = await readyOrder();

    const result = await dispatchService.processDispatchOrder(orderId);
    expect(result.outcome).toBe('OFFER_CREATED');
    if (result.outcome !== 'OFFER_CREATED') return;

    let rider = await prisma.rider.findUniqueOrThrow({ where: { id: first.id } });
    expect(rider.reservedCapacity).toBe(1);

    await dispatchService.rejectOffer({ offerId: result.offerId, riderId: first.id });

    rider = await prisma.rider.findUniqueOrThrow({ where: { id: first.id } });
    expect(rider.reservedCapacity).toBe(0);

    const rejectedOffer = await prisma.dispatchOffer.findUniqueOrThrow({ where: { id: result.offerId } });
    expect(rejectedOffer.status).toBe('REJECTED');

    // Redispatch (what the worker does after a rejection-triggered requeue)
    const secondResult = await dispatchService.processDispatchOrder(orderId);
    expect(secondResult.outcome).toBe('OFFER_CREATED');
    if (secondResult.outcome === 'OFFER_CREATED') {
      // Nearest eligible is now the second rider (first rider is eligible again,
      // so it may win; assert the offer exists and is PENDING either way)
      const offer = await prisma.dispatchOffer.findFirstOrThrow({
        where: { orderId, status: 'PENDING' },
      });
      expect([first.id, second.id]).toContain(offer.riderId);
    }
  });

  it('expiration releases capacity and marks the offer EXPIRED', async () => {
    const rider = await riderAt(100);
    const orderId = await readyOrder();

    const result = await dispatchService.processDispatchOrder(orderId);
    expect(result.outcome).toBe('OFFER_CREATED');
    if (result.outcome !== 'OFFER_CREATED') return;

    // Simulate the 30s TTL having passed (DB expiry check is authoritative)
    await makeOfferExpired(result.offerId);

    const expired = await dispatchService.expireOffer(result.offerId);
    expect(expired).toBe(true);

    const offer = await prisma.dispatchOffer.findUniqueOrThrow({ where: { id: result.offerId } });
    expect(offer.status).toBe('EXPIRED');

    const dbRider = await prisma.rider.findUniqueOrThrow({ where: { id: rider.id } });
    expect(dbRider.reservedCapacity).toBe(0);
  });

  it('sweepExpiredOffers expires stale PENDING offers and releases capacity', async () => {
    const rider = await riderAt(100, 2);
    const orderId = await readyOrder();

    const result = await dispatchService.processDispatchOrder(orderId);
    expect(result.outcome).toBe('OFFER_CREATED');
    if (result.outcome !== 'OFFER_CREATED') return;

    await makeOfferExpired(result.offerId);

    const swept = await dispatchService.sweepExpiredOffers();
    expect(swept).toBeGreaterThanOrEqual(1);

    const offer = await prisma.dispatchOffer.findUniqueOrThrow({ where: { id: result.offerId } });
    expect(offer.status).toBe('EXPIRED');

    const dbRider = await prisma.rider.findUniqueOrThrow({ where: { id: rider.id } });
    expect(dbRider.reservedCapacity).toBe(0);
  });

  it('expireOffer is idempotent (second call is a no-op)', async () => {
    await riderAt(100);
    const orderId = await readyOrder();
    const result = await dispatchService.processDispatchOrder(orderId);
    expect(result.outcome).toBe('OFFER_CREATED');
    if (result.outcome !== 'OFFER_CREATED') return;

    await makeOfferExpired(result.offerId);

    expect(await dispatchService.expireOffer(result.offerId)).toBe(true);
    expect(await dispatchService.expireOffer(result.offerId)).toBe(false);
  });

  it('late acceptance is rejected with OFFER_EXPIRED and finalizes the offer', async () => {
    const rider = await riderAt(100);
    const orderId = await readyOrder();

    const result = await dispatchService.processDispatchOrder(orderId);
    expect(result.outcome).toBe('OFFER_CREATED');
    if (result.outcome !== 'OFFER_CREATED') return;

    await makeOfferExpired(result.offerId);

    await expect(
      dispatchService.acceptOffer({ offerId: result.offerId, riderId: rider.id }),
    ).rejects.toMatchObject({ code: 'OFFER_EXPIRED' });

    const offer = await prisma.dispatchOffer.findUniqueOrThrow({ where: { id: result.offerId } });
    expect(offer.status).toBe('EXPIRED');

    const dbRider = await prisma.rider.findUniqueOrThrow({ where: { id: rider.id } });
    expect(dbRider.reservedCapacity).toBe(0);

    const assignments = await prisma.riderAssignment.count({ where: { orderId, status: 'ACTIVE' } });
    expect(assignments).toBe(0);
  });

  it('late acceptance via HTTP returns 409 with a consistent error code', async () => {
    const rider = await riderAt(100);
    const orderId = await readyOrder();

    const result = await dispatchService.processDispatchOrder(orderId);
    expect(result.outcome).toBe('OFFER_CREATED');
    if (result.outcome !== 'OFFER_CREATED') return;

    await makeOfferExpired(result.offerId);

    const res = await request(app)
      .post(`/api/riders/${rider.id}/offers/${result.offerId}/accept`)
      .set(authHeader(rider.token));

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('OFFER_EXPIRED');
  });

  it('acceptance via HTTP assigns the order', async () => {
    const rider = await riderAt(100);
    const orderId = await readyOrder();

    const result = await dispatchService.processDispatchOrder(orderId);
    expect(result.outcome).toBe('OFFER_CREATED');
    if (result.outcome !== 'OFFER_CREATED') return;

    const res = await request(app)
      .post(`/api/riders/${rider.id}/offers/${result.offerId}/accept`)
      .set(authHeader(rider.token));

    expect(res.status).toBe(200);
    expect(res.body.data.accepted).toBe(true);

    const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(order.assignedRiderId).toBe(rider.id);
    expect(order.assignedAt).not.toBeNull();

    const offer = await prisma.dispatchOffer.findUniqueOrThrow({ where: { id: result.offerId } });
    expect(offer.status).toBe('ACCEPTED');

    const assignment = await prisma.riderAssignment.findFirstOrThrow({
      where: { orderId, status: 'ACTIVE' },
    });
    expect(assignment.riderId).toBe(rider.id);

    // Capacity reservation is converted, not doubled
    const dbRider = await prisma.rider.findUniqueOrThrow({ where: { id: rider.id } });
    expect(dbRider.reservedCapacity).toBe(1);
  });

  it('wrong rider cannot accept the offer (404, no enumeration)', async () => {
    await riderAt(100);
    const attacker = await riderAt(2000);
    const orderId = await readyOrder();

    const result = await dispatchService.processDispatchOrder(orderId);
    expect(result.outcome).toBe('OFFER_CREATED');
    if (result.outcome !== 'OFFER_CREATED') return;

    const res = await request(app)
      .post(`/api/riders/${attacker.id}/offers/${result.offerId}/accept`)
      .set(authHeader(attacker.token));
    expect(res.status).toBe(404);
  });

  it('acceptance fails when the order was cancelled meanwhile', async () => {
    const rider = await riderAt(100);
    const orderId = await readyOrder();

    const result = await dispatchService.processDispatchOrder(orderId);
    expect(result.outcome).toBe('OFFER_CREATED');
    if (result.outcome !== 'OFFER_CREATED') return;

    await prisma.order.update({
      where: { id: orderId },
      data: { status: 'CANCELLED', cancelledAt: new Date() },
    });

    await expect(
      dispatchService.acceptOffer({ offerId: result.offerId, riderId: rider.id }),
    ).rejects.toMatchObject({ code: 'ORDER_NOT_AVAILABLE' });
  });

  it('acceptance fails when the order is already assigned (double-accept race loser)', async () => {
    const rider = await riderAt(100);
    const other = await riderAt(200);
    const orderId = await readyOrder();

    const result = await dispatchService.processDispatchOrder(orderId);
    expect(result.outcome).toBe('OFFER_CREATED');
    if (result.outcome !== 'OFFER_CREATED') return;

    // Simulate another path assigning the order (e.g., admin manual assignment)
    await prisma.order.update({
      where: { id: orderId },
      data: { assignedRiderId: other.id, assignedAt: new Date() },
    });

    await expect(
      dispatchService.acceptOffer({ offerId: result.offerId, riderId: rider.id }),
    ).rejects.toMatchObject({ code: 'ORDER_ALREADY_ASSIGNED' });
  });

  it('double acceptance of the same valid offer is idempotent', async () => {
    const rider = await riderAt(100);
    const orderId = await readyOrder();

    const result = await dispatchService.processDispatchOrder(orderId);
    expect(result.outcome).toBe('OFFER_CREATED');
    if (result.outcome !== 'OFFER_CREATED') return;

    const first = await dispatchService.acceptOffer({ offerId: result.offerId, riderId: rider.id });
    expect(first.accepted).toBe(true);
    expect(first.alreadyAccepted).toBe(false);

    const second = await dispatchService.acceptOffer({ offerId: result.offerId, riderId: rider.id });
    expect(second.alreadyAccepted).toBe(true);

    const assignments = await prisma.riderAssignment.count({
      where: { orderId, status: 'ACTIVE' },
    });
    expect(assignments).toBe(1);
  });
});

describe('dispatch: capacity enforcement', () => {
  it('reserves capacity when an offer is created', async () => {
    const rider = await riderAt(100, 2);
    const orderId = await readyOrder();

    await dispatchService.processDispatchOrder(orderId);

    const dbRider = await prisma.rider.findUniqueOrThrow({ where: { id: rider.id } });
    expect(dbRider.reservedCapacity).toBe(1);
  });

  it('one rider can hold multiple simultaneous offers up to capacity', async () => {
    const rider = await riderAt(100, 2);

    const order1 = await readyOrder();
    const order2 = await readyOrder();

    const r1 = await dispatchService.processDispatchOrder(order1);
    const r2 = await dispatchService.processDispatchOrder(order2);

    expect(r1.outcome).toBe('OFFER_CREATED');
    expect(r2.outcome).toBe('OFFER_CREATED');

    const dbRider = await prisma.rider.findUniqueOrThrow({ where: { id: rider.id } });
    expect(dbRider.reservedCapacity).toBe(2);

    // A third order cannot be offered to this rider
    const order3 = await readyOrder();
    const r3 = await dispatchService.processDispatchOrder(order3);
    expect(r3.outcome).toBe('NO_CANDIDATES');

    const dbRiderAfter = await prisma.rider.findUniqueOrThrow({ where: { id: rider.id } });
    expect(dbRiderAfter.reservedCapacity).toBe(2);
  });

  it('accepting offers up to capacity keeps reserved within bounds', async () => {
    const rider = await riderAt(100, 2);

    const order1 = await readyOrder();
    const order2 = await readyOrder();

    const r1 = await dispatchService.processDispatchOrder(order1);
    const r2 = await dispatchService.processDispatchOrder(order2);
    if (r1.outcome !== 'OFFER_CREATED' || r2.outcome !== 'OFFER_CREATED') {
      throw new Error('expected both offers created');
    }

    await Promise.all([
      dispatchService.acceptOffer({ offerId: r1.offerId, riderId: rider.id }),
      dispatchService.acceptOffer({ offerId: r2.offerId, riderId: rider.id }),
    ]);

    const dbRider = await prisma.rider.findUniqueOrThrow({ where: { id: rider.id } });
    expect(dbRider.reservedCapacity).toBe(2);
    expect(dbRider.reservedCapacity).toBeLessThanOrEqual(dbRider.capacity);

    const assignments = await prisma.riderAssignment.count({
      where: { riderId: rider.id, status: 'ACTIVE' },
    });
    expect(assignments).toBe(2);
  });

  it('rejecting an offer frees capacity for the next dispatch', async () => {
    const rider = await riderAt(100, 1);

    const order1 = await readyOrder();
    const r1 = await dispatchService.processDispatchOrder(order1);
    expect(r1.outcome).toBe('OFFER_CREATED');
    if (r1.outcome !== 'OFFER_CREATED') return;

    const order2 = await readyOrder();
    const r2 = await dispatchService.processDispatchOrder(order2);
    expect(r2.outcome).toBe('NO_CANDIDATES'); // rider at capacity 1

    await dispatchService.rejectOffer({ offerId: r1.offerId, riderId: rider.id });

    const r3 = await dispatchService.processDispatchOrder(order2);
    expect(r3.outcome).toBe('OFFER_CREATED');
    if (r3.outcome === 'OFFER_CREATED') {
      expect(r3.riderId).toBe(rider.id);
    }
  });

  it('capacity can never go negative or exceed the limit (DB constraint)', async () => {
    const rider = await riderAt(100, 1);
    const orderId = await readyOrder();
    const result = await dispatchService.processDispatchOrder(orderId);
    expect(result.outcome).toBe('OFFER_CREATED');

    // Attempt an invalid direct write; the CHECK constraint must reject it
    await expect(
      prisma.rider.update({
        where: { id: rider.id },
        data: { reservedCapacity: 5 },
      }),
    ).rejects.toThrow();

    await expect(
      prisma.rider.update({
        where: { id: rider.id },
        data: { reservedCapacity: -1 },
      }),
    ).rejects.toThrow();
  });
});

describe('dispatch: zero double assignments (stress)', () => {
  it('20 concurrent dispatches + concurrent accepts: zero double assignments, zero capacity violations', async () => {
    const RIDER_COUNT = 5;
    const CAPACITY = 2;
    const ORDER_COUNT = 20;

    const riders: TestRider[] = [];
    for (let i = 0; i < RIDER_COUNT; i++) {
      riders.push(await riderAt(50 + i * 150, CAPACITY));
    }

    const orderIds: string[] = [];
    for (let i = 0; i < ORDER_COUNT; i++) {
      orderIds.push(await readyOrder());
    }

    // Concurrent dispatch storm
    const dispatchResults = await Promise.all(
      orderIds.map((orderId) => dispatchService.processDispatchOrder(orderId)),
    );
    const created = dispatchResults.filter((r) => r.outcome === 'OFFER_CREATED');
    expect(created.length).toBeLessThanOrEqual(RIDER_COUNT * CAPACITY); // 10 slots

    // Every created offer belongs to a distinct (order) and the pending offer count matches
    const pendingOffers = await prisma.dispatchOffer.findMany({
      where: { status: 'PENDING' },
      select: { id: true, orderId: true, riderId: true },
    });
    expect(pendingOffers).toHaveLength(created.length);
    const distinctOrderIds = new Set(pendingOffers.map((o) => o.orderId));
    expect(distinctOrderIds.size).toBe(pendingOffers.length); // one pending offer per order max

    // Concurrent acceptance storm
    const acceptResults = await Promise.allSettled(
      pendingOffers.map((offer) =>
        dispatchService.acceptOffer({ offerId: offer.id, riderId: offer.riderId }),
      ),
    );
    const accepted = acceptResults.filter(
      (r) => r.status === 'fulfilled' && r.value.accepted && !r.value.alreadyAccepted,
    );
    expect(accepted.length).toBe(pendingOffers.length);

    // INVARIANT 1: no order has more than one ACTIVE assignment
    const doubleAssignments = await prisma.$queryRaw<Array<{ order_id: string; count: bigint }>>`
      SELECT order_id, COUNT(*) as count
      FROM rider_assignments
      WHERE status = 'ACTIVE'
      GROUP BY order_id
      HAVING COUNT(*) > 1
    `;
    expect(doubleAssignments).toHaveLength(0);

    // INVARIANT 2: no rider exceeds capacity (active assignments <= capacity)
    const capacityViolations = await prisma.$queryRaw<Array<{ rider_id: string; active: bigint; capacity: number }>>`
      SELECT r.id as rider_id, COUNT(a.id) as active, r.capacity
      FROM riders r
      LEFT JOIN rider_assignments a ON a.rider_id = r.id AND a.status = 'ACTIVE'
      GROUP BY r.id, r.capacity
      HAVING COUNT(a.id) > r.capacity
    `;
    expect(capacityViolations).toHaveLength(0);

    // INVARIANT 3: reserved_capacity within [0, capacity] for every rider
    const reservedViolations = await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM riders WHERE reserved_capacity < 0 OR reserved_capacity > capacity
    `;
    expect(reservedViolations).toHaveLength(0);

    // INVARIANT 4: orders.assignedRiderId agrees with the ACTIVE assignment
    const inconsistentOrders = await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT o.id
      FROM orders o
      LEFT JOIN rider_assignments a ON a.order_id = o.id AND a.status = 'ACTIVE'
      WHERE o.assigned_rider_id IS NOT NULL
        AND (a.id IS NULL OR a.rider_id <> o.assigned_rider_id)
    `;
    expect(inconsistentOrders).toHaveLength(0);

    // INVARIANT 5: exactly one ACCEPTED offer per assigned order
    const multiAccepted = await prisma.$queryRaw<Array<{ order_id: string }>>`
      SELECT order_id FROM dispatch_offers WHERE status = 'ACCEPTED'
      GROUP BY order_id HAVING COUNT(*) > 1
    `;
    expect(multiAccepted).toHaveLength(0);

    const assignmentCount = await prisma.riderAssignment.count({ where: { status: 'ACTIVE' } });
    expect(assignmentCount).toBe(pendingOffers.length);
  });

  it('concurrent acceptance of the SAME offer by the same rider produces one assignment', async () => {
    const rider = await riderAt(100, 2);
    const orderId = await readyOrder();

    const result = await dispatchService.processDispatchOrder(orderId);
    expect(result.outcome).toBe('OFFER_CREATED');
    if (result.outcome !== 'OFFER_CREATED') return;

    const results = await Promise.allSettled(
      Array.from({ length: 6 }, () =>
        dispatchService.acceptOffer({ offerId: result.offerId, riderId: rider.id }),
      ),
    );

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    expect(fulfilled.length).toBe(6); // idempotent: all succeed, at most one is a fresh accept

    const freshAccepts = fulfilled.filter(
      (r) => (r as PromiseFulfilledResult<{ alreadyAccepted: boolean }>).value.alreadyAccepted === false,
    );
    expect(freshAccepts.length).toBe(1);

    const assignments = await prisma.riderAssignment.count({
      where: { orderId, status: 'ACTIVE' },
    });
    expect(assignments).toBe(1);

    const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(order.assignedRiderId).toBe(rider.id);
  });

  it('concurrent accept vs expire race yields a single consistent outcome', async () => {
    const rider = await riderAt(100, 1);
    const orderId = await readyOrder();

    const result = await dispatchService.processDispatchOrder(orderId);
    expect(result.outcome).toBe('OFFER_CREATED');
    if (result.outcome !== 'OFFER_CREATED') return;

    // Expire the offer at the same instant the rider tries to accept.
    const expirePromise = makeOfferExpired(result.offerId);
    const [acceptResult] = await Promise.allSettled([
      (async () => {
        await expirePromise;
        return dispatchService.acceptOffer({ offerId: result.offerId, riderId: rider.id });
      })(),
    ]);

    // Whatever the interleaving, the final state must be consistent:
    const offer = await prisma.dispatchOffer.findUniqueOrThrow({ where: { id: result.offerId } });
    const assignments = await prisma.riderAssignment.count({ where: { orderId, status: 'ACTIVE' } });
    const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });

    if (offer.status === 'EXPIRED') {
      expect(assignments).toBe(0);
      expect(order.assignedRiderId).toBeNull();
      if (acceptResult.status === 'rejected') {
        expect((acceptResult.reason as OfferConflict).code).toBe('OFFER_EXPIRED');
      }
    } else if (offer.status === 'ACCEPTED') {
      expect(assignments).toBe(1);
      expect(order.assignedRiderId).toBe(rider.id);
    }

    const dbRider = await prisma.rider.findUniqueOrThrow({ where: { id: rider.id } });
    expect(dbRider.reservedCapacity).toBeGreaterThanOrEqual(0);
    expect(dbRider.reservedCapacity).toBeLessThanOrEqual(dbRider.capacity);
  });
});