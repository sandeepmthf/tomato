import request from 'supertest';
import { createApp } from '../../src/app';
import { resetState } from '../helpers/db';
import {
  createUser,
  createRestaurant,
  createRider,
  createOrderDirect,
  authHeader,
  makeIdempotencyKey,
  type TestUser,
  type TestRestaurant,
} from '../helpers/factories';
import { prisma } from '../../src/config/prisma';

const app = createApp();

let customer: TestUser;
let restaurant: TestRestaurant;

beforeEach(async () => {
  await resetState();
  customer = await createUser('CUSTOMER');
  restaurant = await createRestaurant();
});

function validOrderBody(overrides: Record<string, unknown> = {}) {
  return {
    restaurantId: restaurant.id,
    items: [
      { name: 'Pizza', quantity: 2, unitPrice: 250 },
      { name: 'Garlic Bread', quantity: 1, unitPrice: 120 },
    ],
    deliveryAddress: '42 Fake Avenue, Test City',
    deliveryLat: restaurant.lat + 0.004,
    deliveryLng: restaurant.lng + 0.004,
    ...overrides,
  };
}

describe('POST /api/orders', () => {
  it('requires authentication', async () => {
    const res = await request(app)
      .post('/api/orders')
      .set('Idempotency-Key', makeIdempotencyKey())
      .send(validOrderBody());
    expect(res.status).toBe(401);
  });

  it('requires Idempotency-Key header', async () => {
    const res = await request(app)
      .post('/api/orders')
      .set(authHeader(customer.token))
      .send(validOrderBody());
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/Idempotency-Key/i);
  });

  it('creates an order in PENDING_PAYMENT with server-computed totals', async () => {
    const res = await request(app)
      .post('/api/orders')
      .set(authHeader(customer.token))
      .set('Idempotency-Key', makeIdempotencyKey())
      .send(validOrderBody());

    expect(res.status).toBe(201);
    const order = res.body.data;
    expect(order.status).toBe('PENDING_PAYMENT');
    expect(order.paymentStatus).toBe('PENDING');
    // 2*250 + 1*120 = 620 subtotal + 30 delivery fee = 650
    expect(order.subtotal).toBe(620);
    expect(order.deliveryFee).toBe(30);
    expect(order.total).toBe(650);
    expect(order.items).toHaveLength(2);
    expect(order.restaurant.id).toBe(restaurant.id);

    const dbOrder = await prisma.order.findUnique({ where: { id: order.id } });
    expect(Number(dbOrder?.total)).toBe(650);
  });

  it('never trusts client-provided totals', async () => {
    const res = await request(app)
      .post('/api/orders')
      .set(authHeader(customer.token))
      .set('Idempotency-Key', makeIdempotencyKey())
      .send({ ...validOrderBody(), total: 1, subtotal: 1 });

    expect(res.status).toBe(201);
    expect(res.body.data.total).toBe(650);
  });

  it('rejects invalid items', async () => {
    const res = await request(app)
      .post('/api/orders')
      .set(authHeader(customer.token))
      .set('Idempotency-Key', makeIdempotencyKey())
      .send(validOrderBody({ items: [] }));
    expect(res.status).toBe(400);

    const res2 = await request(app)
      .post('/api/orders')
      .set(authHeader(customer.token))
      .set('Idempotency-Key', makeIdempotencyKey())
      .send(validOrderBody({ items: [{ name: 'X', quantity: 0, unitPrice: 10 }] }));
    expect(res2.status).toBe(400);
  });

  it('rejects unknown restaurant', async () => {
    const res = await request(app)
      .post('/api/orders')
      .set(authHeader(customer.token))
      .set('Idempotency-Key', makeIdempotencyKey())
      .send(validOrderBody({ restaurantId: '00000000-0000-4000-8000-000000000000' }));
    expect(res.status).toBe(404);
  });

  it('stores the idempotency key and returns the original order on replay', async () => {
    const key = makeIdempotencyKey();
    const first = await request(app)
      .post('/api/orders')
      .set(authHeader(customer.token))
      .set('Idempotency-Key', key)
      .send(validOrderBody());
    expect(first.status).toBe(201);

    const second = await request(app)
      .post('/api/orders')
      .set(authHeader(customer.token))
      .set('Idempotency-Key', key)
      .send(validOrderBody());
    expect(second.status).toBe(200);
    expect(second.body.data.id).toBe(first.body.data.id);

    const orderCount = await prisma.order.count();
    expect(orderCount).toBe(1);
  });

  it('rejects idempotency key reuse with a different payload', async () => {
    const key = makeIdempotencyKey();
    await request(app)
      .post('/api/orders')
      .set(authHeader(customer.token))
      .set('Idempotency-Key', key)
      .send(validOrderBody());

    const res = await request(app)
      .post('/api/orders')
      .set(authHeader(customer.token))
      .set('Idempotency-Key', key)
      .send(validOrderBody({ items: [{ name: 'Burger', quantity: 1, unitPrice: 99 }] }));

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CONFLICT');
    expect(res.body.error.message).toMatch(/different request/i);
  });

  it('handles concurrent identical requests with the same key (one order)', async () => {
    const key = makeIdempotencyKey();
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        request(app)
          .post('/api/orders')
          .set(authHeader(customer.token))
          .set('Idempotency-Key', key)
          .send(validOrderBody()),
      ),
    );

    const created = results.filter((r) => r.status === 201);
    const replayed = results.filter((r) => r.status === 200);
    const ids = new Set([...created, ...replayed].map((r) => r.body.data.id));

    expect(ids.size).toBe(1);
    expect(created.length + replayed.length).toBe(5);
    const orderCount = await prisma.order.count();
    expect(orderCount).toBe(1);
  });
});

describe('GET /api/orders/:id', () => {
  it('owner can fetch their order', async () => {
    const order = await createOrderDirect(customer, restaurant);
    const res = await request(app)
      .get(`/api/orders/${order.orderId}`)
      .set(authHeader(customer.token));
    expect(res.status).toBe(200);
    expect(res.body.data.id).toBe(order.orderId);
    expect(res.body.data.items.length).toBeGreaterThan(0);
  });

  it('another customer cannot fetch the order', async () => {
    const order = await createOrderDirect(customer, restaurant);
    const intruder = await createUser('CUSTOMER');
    const res = await request(app)
      .get(`/api/orders/${order.orderId}`)
      .set(authHeader(intruder.token));
    expect(res.status).toBe(403);
  });

  it('the owning restaurant can fetch the order', async () => {
    const order = await createOrderDirect(customer, restaurant);
    const res = await request(app)
      .get(`/api/orders/${order.orderId}`)
      .set(authHeader(restaurant.token));
    expect(res.status).toBe(200);
  });

  it('unassigned rider cannot fetch the order', async () => {
    const order = await createOrderDirect(customer, restaurant);
    const rider = await createRider();
    const res = await request(app)
      .get(`/api/orders/${order.orderId}`)
      .set(authHeader(rider.token));
    expect(res.status).toBe(403);
  });

  it('returns 404 for unknown order', async () => {
    const res = await request(app)
      .get('/api/orders/00000000-0000-4000-8000-000000000001')
      .set(authHeader(customer.token));
    expect(res.status).toBe(404);
  });
});

describe('POST /api/orders/:id/status', () => {
  async function placeOrder(status: 'PLACED' | 'ACCEPTED' | 'READY' = 'PLACED') {
    const order = await createOrderDirect(customer, restaurant, { status });
    return order;
  }

  it('customer cannot move PENDING_PAYMENT to PLACED (webhook only)', async () => {
    const order = await createOrderDirect(customer, restaurant);
    const res = await request(app)
      .post(`/api/orders/${order.orderId}/status`)
      .set(authHeader(customer.token))
      .send({ status: 'PLACED' });
    expect(res.status).toBe(403);
  });

  it('restaurant accepts a placed order', async () => {
    const order = await placeOrder('PLACED');
    const res = await request(app)
      .post(`/api/orders/${order.orderId}/status`)
      .set(authHeader(restaurant.token))
      .send({ status: 'ACCEPTED' });
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('ACCEPTED');
  });

  it('restaurant cannot accept before payment (PLACED requires PAID)', async () => {
    const order = await createOrderDirect(customer, restaurant, { status: 'PENDING_PAYMENT' });
    // force to PLACED without payment at DB level to simulate an inconsistent state
    await prisma.order.update({ where: { id: order.orderId }, data: { status: 'PLACED' } });
    const res = await request(app)
      .post(`/api/orders/${order.orderId}/status`)
      .set(authHeader(restaurant.token))
      .send({ status: 'ACCEPTED' });
    expect([403, 422]).toContain(res.status);
  });

  it('rejects illegal transitions', async () => {
    const order = await createOrderDirect(customer, restaurant);
    const res = await request(app)
      .post(`/api/orders/${order.orderId}/status`)
      .set(authHeader(restaurant.token))
      .send({ status: 'DELIVERED' });
    expect(res.status).toBe(409);
    expect(res.body.error.message).toMatch(/Illegal status transition/);
  });

  it('rejects backward transitions', async () => {
    const order = await placeOrder('ACCEPTED');
    const res = await request(app)
      .post(`/api/orders/${order.orderId}/status`)
      .set(authHeader(restaurant.token))
      .send({ status: 'PLACED' });
    expect(res.status).toBe(409);
  });

  it('restaurant marks READY, outbox event is written', async () => {
    const order = await placeOrder('ACCEPTED');
    const res = await request(app)
      .post(`/api/orders/${order.orderId}/status`)
      .set(authHeader(restaurant.token))
      .send({ status: 'READY' });
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('READY');
    expect(res.body.data.readyAt).not.toBeNull();

    const outbox = await prisma.outboxEvent.findFirst({
      where: { aggregateId: order.orderId, eventType: 'order.ready' },
    });
    expect(outbox).not.toBeNull();
    expect(outbox?.published).toBe(false);
  });

  it('maintains status history', async () => {
    const order = await placeOrder('PLACED');
    await request(app)
      .post(`/api/orders/${order.orderId}/status`)
      .set(authHeader(restaurant.token))
      .send({ status: 'ACCEPTED' });

    const history = await prisma.orderStatusHistory.findMany({
      where: { orderId: order.orderId },
      orderBy: { createdAt: 'asc' },
    });
    expect(history.length).toBeGreaterThanOrEqual(2);
    const statuses = history.map((h) => h.toStatus);
    expect(statuses).toContain('ACCEPTED');
  });

  it('a different restaurant cannot transition the order', async () => {
    const order = await placeOrder('PLACED');
    const otherRestaurant = await createRestaurant();
    const res = await request(app)
      .post(`/api/orders/${order.orderId}/status`)
      .set(authHeader(otherRestaurant.token))
      .send({ status: 'ACCEPTED' });
    expect(res.status).toBe(403);
  });

  it('customer can cancel before restaurant accepts', async () => {
    const order = await createOrderDirect(customer, restaurant, { status: 'PLACED' });
    const res = await request(app)
      .post(`/api/orders/${order.orderId}/status`)
      .set(authHeader(customer.token))
      .send({ status: 'CANCELLED', reason: 'Changed my mind' });
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('CANCELLED');
  });

  it('customer cannot cancel after restaurant accepted', async () => {
    const order = await placeOrder('ACCEPTED');
    const res = await request(app)
      .post(`/api/orders/${order.orderId}/status`)
      .set(authHeader(customer.token))
      .send({ status: 'CANCELLED' });
    expect(res.status).toBe(422);
  });

  it('rider cannot cancel an order', async () => {
    const order = await placeOrder('PLACED');
    const rider = await createRider();
    const res = await request(app)
      .post(`/api/orders/${order.orderId}/status`)
      .set(authHeader(rider.token))
      .send({ status: 'CANCELLED' });
    expect(res.status).toBe(403);
  });

  it('assigned rider can pick up and deliver', async () => {
    const order = await placeOrder('READY');
    const rider = await createRider({ lat: restaurant.lat, lng: restaurant.lng });
    await prisma.order.update({
      where: { id: order.orderId },
      data: { assignedRiderId: rider.id, assignedAt: new Date() },
    });

    const pickup = await request(app)
      .post(`/api/orders/${order.orderId}/status`)
      .set(authHeader(rider.token))
      .send({ status: 'PICKED_UP' });
    expect(pickup.status).toBe(200);
    expect(pickup.body.data.status).toBe('PICKED_UP');

    const deliver = await request(app)
      .post(`/api/orders/${order.orderId}/status`)
      .set(authHeader(rider.token))
      .send({ status: 'DELIVERED' });
    expect(deliver.status).toBe(200);
    expect(deliver.body.data.status).toBe('DELIVERED');
  });

  it('non-assigned rider cannot pick up', async () => {
    const order = await placeOrder('READY');
    const rider = await createRider();
    await prisma.order.update({
      where: { id: order.orderId },
      data: { assignedRiderId: (await createRider()).id },
    });
    const res = await request(app)
      .post(`/api/orders/${order.orderId}/status`)
      .set(authHeader(rider.token))
      .send({ status: 'PICKED_UP' });
    expect(res.status).toBe(403);
  });

  it('rejects concurrent identical transitions (exactly one wins)', async () => {
    const order = await placeOrder('PLACED');
    const results = await Promise.all(
      Array.from({ length: 4 }, () =>
        request(app)
          .post(`/api/orders/${order.orderId}/status`)
          .set(authHeader(restaurant.token))
          .send({ status: 'ACCEPTED' }),
      ),
    );
    const ok = results.filter((r) => r.status === 200);
    const conflicts = results.filter((r) => r.status === 409);
    expect(ok.length).toBe(1);
    expect(conflicts.length).toBe(3);
  });
});