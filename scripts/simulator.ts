/**
 * Tomato Live dispatch simulator.
 *
 * Creates 200 orders and 100 riders, moves riders through realistic GPS
 * coordinates with 5-second location updates, drives orders through the real
 * lifecycle (create -> pay -> accept -> READY -> dispatch -> offer ->
 * accept/reject/expire -> pickup -> delivery) and reports the results.
 *
 * The simulation runs the REAL pipeline in-process: transactional outbox ->
 * BullMQ -> dispatch worker -> offers -> acceptance transactions. Offer TTL is
 * shortened (default 5s) so offer timeouts occur naturally during the run.
 *
 * Usage:
 *   npm run simulator
 *
 * Environment overrides (set before imports take effect):
 *   SIM_DATABASE_URL   (default: postgresql://tomato:tomato_dev_password@127.0.0.1:5432/tomato_sim?schema=public)
 *   SIM_REDIS_URL      (default: redis://127.0.0.1:6379/2)
 *   SIM_RIDERS         (default: 100)
 *   SIM_ORDERS         (default: 200)
 *   SIM_OFFER_TTL      (default: 5 seconds)
 *   SIM_DURATION_MAX   (default: 240 seconds)
 *
 * WARNING: truncates the target database and flushes the target Redis DB.
 */

// ---- Environment must be configured BEFORE src modules are imported ----
process.env.NODE_ENV = process.env.NODE_ENV ?? 'production';
process.env.DATABASE_URL =
  process.env.SIM_DATABASE_URL ??
  'postgresql://tomato:tomato_dev_password@127.0.0.1:5432/tomato_sim?schema=public';
process.env.REDIS_URL = process.env.SIM_REDIS_URL ?? 'redis://127.0.0.1:6379/2';
process.env.JWT_SECRET = process.env.JWT_SECRET ?? 'simulator-jwt-secret-at-least-32-chars!';
process.env.WEBHOOK_SECRET = process.env.WEBHOOK_SECRET ?? 'whsec_aiopen_r2_test';
process.env.DISPATCH_OFFER_TTL_SECONDS = process.env.SIM_OFFER_TTL ?? '5';
process.env.RIDER_OFFLINE_SECONDS = '60';
process.env.RIDER_LOCATION_TTL_SECONDS = '120';
process.env.RIDER_RADIUS_METERS = '5000';
process.env.MAX_DISPATCH_CANDIDATES = '100';
process.env.DELIVERY_FEE = '30';
process.env.WORKER_CONCURRENCY = '16';
process.env.LOG_LEVEL = process.env.SIM_LOG_LEVEL ?? 'warn';

const SIM = {
  riders: Number(process.env.SIM_RIDERS ?? 100),
  orders: Number(process.env.SIM_ORDERS ?? 200),
  restaurants: 5,
  customers: 25,
  durationMaxMs: Number(process.env.SIM_DURATION_MAX ?? 240) * 1000,
  near: { lat: 28.6139, lng: 77.209 },
  riderCapacity: 2,
  pingIntervalMs: 5000,
  offerPollIntervalMs: 400,
  acceptProbability: 0.75,
  rejectProbability: 0.15, // remaining 10% are ignored until timeout
  pickupDelayMs: 4000,
  deliveryDelayMs: 12000,
};

interface SimReport {
  ordersCreated: number;
  successfulAssignments: number;
  failedAssignments: number;
  doubleAssignments: number;
  capacityViolations: number;
  expiredOffers: number;
  rejectedOffers: number;
  acceptedOffers: number;
  cancelledOrDelivered: number;
  averageDispatchLatencySec: number | null;
  assignmentDistribution: { min: number; max: number; avg: number; histogram: Record<string, number> };
  durationSec: number;
}

async function main(): Promise<void> {
  const { prisma } = await import('../src/config/prisma');
  const { redis } = await import('../src/config/redis');
  const { recordRiderLocation } = await import('../src/modules/riders/rider.location.service');
  const { orderService } = await import('../src/modules/orders/order.service');
  const { paymentWebhookService } = await import('../src/modules/payments/payment.webhook.service');
  const { evalService } = await import('../src/modules/eval/eval.service');
  const { dispatchService } = await import('../src/modules/dispatch/dispatch.service');
  const { startWorkers, stopWorkers } = await import('../src/workers');
  const crypto = await import('crypto');

  const startedAt = Date.now();
  console.log('=== Tomato Live dispatch simulator ===');
  console.log(`Database: ${process.env.DATABASE_URL?.replace(/:[^:@/]*@/, ':***@')}`);
  console.log(`Redis:    ${process.env.REDIS_URL}`);
  console.log(
    `Plan: ${SIM.orders} orders, ${SIM.riders} riders (capacity ${SIM.riderCapacity}), offer TTL ${process.env.DISPATCH_OFFER_TTL_SECONDS}s`,
  );

  // --- Clean target environment ---
  await prisma.$executeRawUnsafe(
    `TRUNCATE TABLE outbox_events, order_status_history, idempotency_keys, webhook_events,
     rider_assignments, dispatch_offers, rider_locations, payments, order_items, orders,
     riders, restaurants, users RESTART IDENTITY CASCADE`,
  );
  await redis.flushdb();

  // --- Seed actors ---
  console.log('Seeding actors...');
  const actors = await evalService.createActors({
    riders: SIM.riders,
    restaurants: SIM.restaurants,
    customers: SIM.customers,
    near: SIM.near,
    rider_capacity: SIM.riderCapacity,
  });

  const riderRows = await prisma.rider.findMany({ select: { id: true, userId: true } });
  const riderUserIdById = new Map(riderRows.map((r) => [r.id, r.userId]));
  const restaurantRows = await prisma.restaurant.findMany({ select: { id: true, userId: true } });

  // --- Rider movement: random walk with 5s GPS updates ---
  const riderPositions = new Map<string, { lat: number; lng: number }>();
  for (const rider of actors.riders) {
    const deg = 300 / 111320;
    riderPositions.set(rider.id, {
      lat: SIM.near.lat + (Math.random() * 2 - 1) * deg,
      lng: SIM.near.lng + (Math.random() * 2 - 1) * deg,
    });
  }

  const movementTimer = setInterval(() => {
    for (const [riderId, pos] of riderPositions) {
      // Random walk of 20-80 meters per tick
      const stepDeg = (20 + Math.random() * 60) / 111320;
      const next = {
        lat: pos.lat + (Math.random() * 2 - 1) * stepDeg,
        lng: pos.lng + (Math.random() * 2 - 1) * stepDeg,
      };
      riderPositions.set(riderId, next);
      recordRiderLocation({ riderId, lat: next.lat, lng: next.lng, timestamp: new Date() }).catch(
        () => undefined,
      );
    }
  }, SIM.pingIntervalMs);

  await startWorkers();
  console.log('Workers started (outbox publisher, dispatch, sweepers, offline detector).');

  // --- Order lifecycle drivers ---
  const assignedOrderIds = new Set<string>();
  const deliveredOrderIds = new Set<string>();

  async function createAndPlaceOrder(customerIndex: number): Promise<string | null> {
    const customer = actors.customers[customerIndex % actors.customers.length]!;
    const restaurant = restaurantRows[customerIndex % restaurantRows.length]!;
    const items = [
      { name: 'Butter Chicken', quantity: 1 + Math.floor(Math.random() * 2), unitPrice: 220 + Math.floor(Math.random() * 80) },
      { name: 'Roti', quantity: 2, unitPrice: 15 },
      { name: 'Lassi', quantity: 1, unitPrice: 60 },
    ];
    const deliveryOffset = () => (Math.random() * 2 - 1) * 0.01;

    try {
      const { order } = await orderService.createOrder(
        customer.id,
        {
          restaurantId: restaurant.id,
          items,
          deliveryAddress: `${10 + Math.floor(Math.random() * 90)} Simulation Road, Test City`,
          deliveryLat: SIM.near.lat + deliveryOffset(),
          deliveryLng: SIM.near.lng + deliveryOffset(),
        },
        `sim-${crypto.randomUUID()}`,
      );

      // Pay via the real webhook processing path (service level)
      await paymentWebhookService.handleEvent({
        id: `sim-evt-${crypto.randomUUID()}`,
        type: 'payment.success',
        data: { orderId: order.id, amount: order.total, currency: 'INR' },
      });

      // Restaurant accepts and marks READY (real transition rules)
      const restaurantActor = { id: restaurant.userId, role: 'RESTAURANT' as const };
      await orderService.transitionOrder(order.id, restaurantActor, { status: 'ACCEPTED' });
      await orderService.transitionOrder(order.id, restaurantActor, { status: 'READY' });
      return order.id;
    } catch (err) {
      console.error('Order lifecycle failed:', err instanceof Error ? err.message : err);
      return null;
    }
  }

  // Create orders in concurrent bursts (dispatch storm at READY)
  console.log(`Creating ${SIM.orders} orders in bursts...`);
  let ordersCreated = 0;
  const orderIds: string[] = [];
  const BURST = 10;
  for (let i = 0; i < SIM.orders; i += BURST) {
    const burst = await Promise.all(
      Array.from({ length: Math.min(BURST, SIM.orders - i) }, (_, j) => createAndPlaceOrder(i + j)),
    );
    for (const id of burst) {
      if (id) {
        ordersCreated++;
        orderIds.push(id);
      }
    }
    if ((i / BURST) % 5 === 0) {
      process.stdout.write(`\r  created ${ordersCreated}/${SIM.orders} orders...`);
    }
  }
  process.stdout.write('\n');

  // --- Offer responder: accept / reject / ignore-until-timeout ---
  // The decision is made ONCE per offer; ignored offers are remembered so they
  // actually expire instead of being re-rolled on every poll.
  const ignoredOfferIds = new Set<string>();
  const offerTimer = setInterval(async () => {
    try {
      const offers = await prisma.dispatchOffer.findMany({
        where: { status: 'PENDING', expiresAt: { gt: new Date() } },
        select: { id: true, orderId: true, riderId: true },
        take: 50,
      });
      for (const offer of offers) {
        if (ignoredOfferIds.has(offer.id)) {
          continue;
        }
        const roll = Math.random();
        if (roll >= SIM.acceptProbability + SIM.rejectProbability) {
          ignoredOfferIds.add(offer.id);
          continue;
        }
        try {
          if (roll < SIM.acceptProbability) {
            const result = await dispatchService.acceptOffer({ offerId: offer.id, riderId: offer.riderId });
            if (result.accepted && !result.alreadyAccepted) {
              assignedOrderIds.add(offer.orderId);
              scheduleFulfilment(offer.orderId, offer.riderId);
            }
          } else {
            await dispatchService.rejectOffer({ offerId: offer.id, riderId: offer.riderId });
          }
        } catch {
          // Concurrent state changes (expiry/rejection races) are expected; the
          // database invariants guarantee consistency regardless.
        }
      }
    } catch {
      // transient DB errors during shutdown are fine
    }
  }, SIM.offerPollIntervalMs);

  function scheduleFulfilment(orderId: string, riderId: string): void {
    const riderUserId = riderUserIdById.get(riderId);
    if (!riderUserId) return;
    const riderActor = { id: riderUserId, role: 'RIDER' as const };

    setTimeout(() => {
      orderService
        .transitionOrder(orderId, riderActor, { status: 'PICKED_UP' })
        .catch(() => undefined);
    }, SIM.pickupDelayMs);

    setTimeout(() => {
      orderService
        .transitionOrder(orderId, riderActor, { status: 'DELIVERED' })
        .then(() => deliveredOrderIds.add(orderId))
        .catch(() => undefined);
    }, SIM.pickupDelayMs + SIM.deliveryDelayMs);
  }

  // --- Wait for the simulation to settle ---
  const deadline = startedAt + SIM.durationMaxMs;
  let lastDeliveredCount = -1;
  let stagnantSince = Date.now();
  while (Date.now() < deadline) {
    const [readyUnassigned, pendingOffers] = await Promise.all([
      prisma.order.count({
        where: {
          status: 'READY',
          assignedRiderId: null,
          id: { in: orderIds },
        },
      }),
      prisma.dispatchOffer.count({ where: { status: 'PENDING' } }),
    ]);
    const inFlight = readyUnassigned + pendingOffers;
    const undelivered = orderIds.filter((id) => !deliveredOrderIds.has(id)).length;
    process.stdout.write(
      `\r  awaiting dispatch: ready=${readyUnassigned} pendingOffers=${pendingOffers} undelivered=${undelivered}/${orderIds.length}   `,
    );

    if (deliveredOrderIds.size !== lastDeliveredCount) {
      lastDeliveredCount = deliveredOrderIds.size;
      stagnantSince = Date.now();
    } else if (inFlight === 0 && Date.now() - stagnantSince > 20_000) {
      // Nothing in flight and no deliveries progressing for 20s: settled.
      break;
    }
    if (inFlight === 0 && undelivered === 0) break;

    await new Promise((r) => setTimeout(r, 1000));
  }

  clearInterval(movementTimer);
  clearInterval(offerTimer);

  // Give in-flight fulfilment timers a moment, then collect final state.
  await new Promise((r) => setTimeout(r, 2000));

  // --- Collect results ---
  const orders = await prisma.order.findMany({
    where: { id: { in: orderIds } },
    select: {
      id: true,
      status: true,
      readyAt: true,
      assignedAt: true,
      assignedRiderId: true,
    },
  });

  const offerCounts = await prisma.dispatchOffer.groupBy({
    by: ['status'],
    where: { orderId: { in: orderIds } },
    _count: { _all: true },
  });
  const offerCountBy = (status: string): number =>
    offerCounts.find((c) => c.status === status)?._count._all ?? 0;

  const doubleAssignmentRows = await prisma.$queryRaw<Array<{ order_id: string; count: bigint }>>`
    SELECT order_id, COUNT(*) as count FROM rider_assignments
    WHERE status = 'ACTIVE' GROUP BY order_id HAVING COUNT(*) > 1
  `;
  const doubleAcceptedOfferRows = await prisma.$queryRaw<Array<{ order_id: string }>>`
    SELECT order_id FROM dispatch_offers WHERE status = 'ACCEPTED'
    GROUP BY order_id HAVING COUNT(*) > 1
  `;
  const capacityViolationRows = await prisma.$queryRaw<Array<{ rider_id: string; active: bigint; capacity: number }>>`
    SELECT r.id as rider_id, COUNT(a.id) as active, r.capacity
    FROM riders r
    LEFT JOIN rider_assignments a ON a.rider_id = r.id AND a.status = 'ACTIVE'
    GROUP BY r.id, r.capacity
    HAVING COUNT(a.id) > r.capacity
  `;
  const reservedViolationRows = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM riders WHERE reserved_capacity < 0 OR reserved_capacity > capacity
  `;
  const ridersHoldingReservations = await prisma.rider.count({
    where: { reservedCapacity: { gt: 0 } },
  });

  const perRiderAssignments = await prisma.riderAssignment.groupBy({
    by: ['riderId'],
    where: { orderId: { in: orderIds } },
    _count: { _all: true },
  });
  const assignmentCounts = perRiderAssignments.map((g) => g._count._all);
  const histogram: Record<string, number> = {};
  for (const count of assignmentCounts) {
    const key = String(count);
    histogram[key] = (histogram[key] ?? 0) + 1;
  }

  const latencies = orders
    .filter((o) => o.readyAt && o.assignedAt)
    .map((o) => (o.assignedAt!.getTime() - o.readyAt!.getTime()) / 1000);
  const averageDispatchLatencySec =
    latencies.length > 0
      ? Math.round((latencies.reduce((a, b) => a + b, 0) / latencies.length) * 100) / 100
      : null;

  const successfulAssignments = orders.filter((o) => o.assignedRiderId !== null).length;
  const failedAssignments = orders.filter(
    (o) => o.status === 'READY' && o.assignedRiderId === null,
  ).length;
  const delivered = orders.filter((o) => o.status === 'DELIVERED').length;

  const report: SimReport = {
    ordersCreated,
    successfulAssignments,
    failedAssignments,
    doubleAssignments: doubleAssignmentRows.length + doubleAcceptedOfferRows.length,
    capacityViolations: capacityViolationRows.length + reservedViolationRows.length,
    expiredOffers: offerCountBy('EXPIRED'),
    rejectedOffers: offerCountBy('REJECTED'),
    acceptedOffers: offerCountBy('ACCEPTED'),
    cancelledOrDelivered: delivered,
    averageDispatchLatencySec,
    assignmentDistribution: {
      min: assignmentCounts.length ? Math.min(...assignmentCounts) : 0,
      max: assignmentCounts.length ? Math.max(...assignmentCounts) : 0,
      avg:
        assignmentCounts.length > 0
          ? Math.round((assignmentCounts.reduce((a, b) => a + b, 0) / assignmentCounts.length) * 100) / 100
          : 0,
      histogram,
    },
    durationSec: Math.round((Date.now() - startedAt) / 1000),
  };

  console.log('\n=== SIMULATION REPORT ===');
  console.log(JSON.stringify(report, null, 2));
  console.log(`Orders delivered:            ${delivered}/${ordersCreated}`);
  console.log(`Riders holding reservations at end (in-flight orders): ${ridersHoldingReservations}`);

  const pass = report.doubleAssignments === 0 && report.capacityViolations === 0;
  console.log(
    pass
      ? '\nRESULT: PASS — zero double assignments, zero capacity violations.'
      : '\nRESULT: FAIL — invariant violation detected!',
  );

  await stopWorkers();
  await prisma.$disconnect();
  await redis.quit();
  process.exit(pass ? 0 : 1);
}

main().catch((err) => {
  console.error('Simulator crashed:', err);
  process.exit(1);
});