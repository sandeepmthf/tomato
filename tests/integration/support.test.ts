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
} from '../helpers/factories';
import { prisma } from '../../src/config/prisma';
import { redis } from '../../src/config/redis';
import { recordRiderLocation } from '../../src/modules/riders/rider.location.service';

const app = createApp();

let customer: TestUser;
let restaurant: TestRestaurant;

beforeEach(async () => {
  await resetState();
  customer = await createUser('CUSTOMER');
  restaurant = await createRestaurant({ lat: 28.6139, lng: 77.209 });
});

describe('POST /api/support/ask', () => {
  it('requires authentication', async () => {
    const res = await request(app)
      .post('/api/support/ask')
      .send({ question: 'Where is my order?' });
    expect(res.status).toBe(401);
  });

  it('answers "where is my order" with real order data', async () => {
    const order = await createOrderDirect(customer, restaurant, { status: 'READY' });
    const rider = await createRider({ lat: restaurant.lat, lng: restaurant.lng }, 2);
    await prisma.order.update({
      where: { id: order.orderId },
      data: { assignedRiderId: rider.id, assignedAt: new Date() },
    });
    await recordRiderLocation({
      riderId: rider.id,
      lat: 28.62,
      lng: 77.215,
      timestamp: new Date(),
    });

    const res = await request(app)
      .post('/api/support/ask')
      .set(authHeader(customer.token))
      .send({ question: 'Where is my order?', orderId: order.orderId });

    expect(res.status).toBe(200);
    const { answer, data, sources, provider, grounded } = res.body.data;
    expect(grounded).toBe(true);
    expect(provider).toBe('deterministic'); // LLM_PROVIDER=none in tests
    expect(typeof answer).toBe('string');
    expect(answer).toMatch(/READY/i);
    expect(data.orderStatus).toBe('READY');
    expect(data.orderId).toBe(order.orderId);
    expect(sources).toContain('getOrderStatus');
    expect(sources).toContain('getRiderLocation');
    expect(data.riderLocation).toEqual({ lat: 28.62, lng: 77.215 });
  });

  it('reports ETA from real data, never fabricates', async () => {
    const order = await createOrderDirect(customer, restaurant, { status: 'READY' });
    const rider = await createRider({ lat: restaurant.lat, lng: restaurant.lng }, 2);
    await prisma.order.update({
      where: { id: order.orderId },
      data: { assignedRiderId: rider.id, assignedAt: new Date() },
    });
    await recordRiderLocation({
      riderId: rider.id,
      lat: Number(order.deliveryLat),
      lng: Number(order.deliveryLng),
      timestamp: new Date(),
    });

    const res = await request(app)
      .post('/api/support/ask')
      .set(authHeader(customer.token))
      .send({ question: 'What is the ETA for my order?', orderId: order.orderId });

    expect(res.status).toBe(200);
    const { data } = res.body.data;
    // Rider is AT the destination; ETA must be a small positive number (buffer), not fabricated
    expect(data.etaMinutes).toBeGreaterThan(0);
    expect(data.etaMinutes).toBeLessThan(10);
  });

  it('states ETA unavailable when rider location is missing (no fabrication)', async () => {
    const order = await createOrderDirect(customer, restaurant, { status: 'READY' });
    const rider = await createRider({ lat: restaurant.lat, lng: restaurant.lng }, 2, { seedLocation: false });
    await prisma.order.update({
      where: { id: order.orderId },
      data: { assignedRiderId: rider.id, assignedAt: new Date() },
    });

    const res = await request(app)
      .post('/api/support/ask')
      .set(authHeader(customer.token))
      .send({ question: 'Where is my order and when will it arrive?', orderId: order.orderId });

    expect(res.status).toBe(200);
    const { data, answer } = res.body.data;
    expect(data.etaMinutes).toBeNull();
    expect(data.riderLocation).toBeNull();
    expect(answer).toMatch(/unavailable|not available/i);
  });

  it('validates customer ownership of the order', async () => {
    const order = await createOrderDirect(customer, restaurant);
    const intruder = await createUser('CUSTOMER');

    const res = await request(app)
      .post('/api/support/ask')
      .set(authHeader(intruder.token))
      .send({ question: 'Where is my order?', orderId: order.orderId });

    expect(res.status).toBe(403);
  });

  it('handles missing order id gracefully', async () => {
    const res = await request(app)
      .post('/api/support/ask')
      .set(authHeader(customer.token))
      .send({ question: 'Where is my order?', orderId: '00000000-0000-4000-8000-000000000007' });
    expect(res.status).toBe(404);
  });

  it('handles customer with no orders', async () => {
    const lonely = await createUser('CUSTOMER');
    const res = await request(app)
      .post('/api/support/ask')
      .set(authHeader(lonely.token))
      .send({ question: 'Where is my order?' });
    expect(res.status).toBe(200);
    expect(res.body.data.answer).toMatch(/could not find an active order/i);
    expect(res.body.data.data.orderId).toBeNull();
  });

  it('classifies delay reason for a late restaurant', async () => {
    const order = await createOrderDirect(customer, restaurant, { status: 'ACCEPTED' });
    await prisma.order.update({
      where: { id: order.orderId },
      data: { placedAt: new Date(Date.now() - 40 * 60 * 1000) },
    });

    const res = await request(app)
      .post('/api/support/ask')
      .set(authHeader(customer.token))
      .send({ question: 'Why is my order late?', orderId: order.orderId });

    expect(res.status).toBe(200);
    const { data, sources } = res.body.data;
    expect(data.delayReason).toBe('RESTAURANT_PREPARATION');
    expect(sources).toContain('classifyDelayReason');
    expect(sources).toContain('getOrderTimeline');
  });

  it('classifies RIDER_UNAVAILABLE for unassigned READY order', async () => {
    const order = await createOrderDirect(customer, restaurant, { status: 'READY' });
    // No riders seeded at all
    const res = await request(app)
      .post('/api/support/ask')
      .set(authHeader(customer.token))
      .send({ question: 'Why is my order taking so long?', orderId: order.orderId });
    expect(res.status).toBe(200);
    expect(res.body.data.data.delayReason).toBe('RIDER_UNAVAILABLE');
  });

  it('includes an actual timeline in the response', async () => {
    const order = await createOrderDirect(customer, restaurant, { status: 'PLACED' });
    const res = await request(app)
      .post('/api/support/ask')
      .set(authHeader(customer.token))
      .send({ question: 'What is the status of my order?', orderId: order.orderId });
    expect(res.status).toBe(200);
    const timeline = res.body.data.data.timeline;
    expect(Array.isArray(timeline)).toBe(true);
    expect(timeline.length).toBeGreaterThanOrEqual(1);
  });
});