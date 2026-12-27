import request from 'supertest';
import { createApp } from '../../src/app';
import { resetState } from '../helpers/db';
import { authHeader } from '../helpers/factories';
import { prisma } from '../../src/config/prisma';
import { redis } from '../../src/config/redis';
import { RIDER_GEO_KEY, LAST_SEEN_PREFIX } from '../../src/modules/riders/rider.location.service';
import jwt from 'jsonwebtoken';

const app = createApp();

beforeEach(async () => {
  await resetState();
});

describe('POST /api/eval/actors', () => {
  const NEAR = { lat: 28.6139, lng: 77.209 };

  it('creates the exact response contract', async () => {
    const res = await request(app)
      .post('/api/eval/actors')
      .send({
        riders: 3,
        restaurants: 2,
        customers: 4,
        near: NEAR,
        rider_capacity: 2,
      });

    expect(res.status).toBe(201);
    expect(Object.keys(res.body).sort()).toEqual(['customers', 'restaurants', 'riders']);

    expect(res.body.riders).toHaveLength(3);
    expect(res.body.restaurants).toHaveLength(2);
    expect(res.body.customers).toHaveLength(4);

    for (const rider of res.body.riders) {
      expect(Object.keys(rider).sort()).toEqual(['capacity', 'id', 'token']);
      expect(typeof rider.id).toBe('string');
      expect(typeof rider.token).toBe('string');
      expect(rider.capacity).toBe(2);
    }
    for (const restaurant of res.body.restaurants) {
      expect(Object.keys(restaurant).sort()).toEqual(['id', 'token']);
    }
    for (const cust of res.body.customers) {
      expect(Object.keys(cust).sort()).toEqual(['id', 'token']);
    }
  });

  it('creates real database records', async () => {
    await request(app)
      .post('/api/eval/actors')
      .send({ riders: 2, restaurants: 1, customers: 3, near: NEAR, rider_capacity: 3 });

    const riderCount = await prisma.rider.count();
    const restaurantCount = await prisma.restaurant.count();
    const customerCount = await prisma.user.count({ where: { role: 'CUSTOMER' } });
    expect(riderCount).toBe(2);
    expect(restaurantCount).toBe(1);
    expect(customerCount).toBe(3);

    const riders = await prisma.rider.findMany();
    for (const rider of riders) {
      expect(rider.capacity).toBe(3);
    }
  });

  it('returns JWT tokens that authenticate as the right roles', async () => {
    const res = await request(app)
      .post('/api/eval/actors')
      .send({ riders: 1, restaurants: 1, customers: 1, near: NEAR, rider_capacity: 2 });

    const [rider, restaurant, customer] = [res.body.riders[0], res.body.restaurants[0], res.body.customers[0]];

    const riderPayload = jwt.decode(rider.token) as { sub: string; role: string };
    expect(riderPayload.role).toBe('RIDER');

    const restPayload = jwt.decode(restaurant.token) as { sub: string; role: string };
    expect(restPayload.role).toBe('RESTAURANT');

    const custPayload = jwt.decode(customer.token) as { sub: string; role: string };
    expect(custPayload.role).toBe('CUSTOMER');

    // Tokens work against protected endpoints
    const meRes = await request(app).get('/api/auth/me').set(authHeader(customer.token));
    expect(meRes.status).toBe(200);
    expect(meRes.body.data.user.id).toBe(customer.id);

    // Rider id in the contract is the Rider profile id, usable on rider endpoints
    const locRes = await request(app)
      .post(`/api/riders/${rider.id}/location`)
      .set(authHeader(rider.token))
      .send({ lat: 28.62, lng: 77.21 });
    expect(locRes.status).toBe(200);

    // Restaurant id is usable as restaurantId on orders
    const orderRes = await request(app)
      .post('/api/orders')
      .set(authHeader(customer.token))
      .set('Idempotency-Key', `eval-test-${Date.now()}-orders`)
      .send({
        restaurantId: restaurant.id,
        items: [{ name: 'Test Item', quantity: 1, unitPrice: 100 }],
        deliveryAddress: '1 Eval Street',
        deliveryLat: 28.62,
        deliveryLng: 77.21,
      });
    expect(orderRes.status).toBe(201);
  });

  it('seeds riders near the provided coordinates in Redis GEO', async () => {
    const res = await request(app)
      .post('/api/eval/actors')
      .send({ riders: 5, restaurants: 0, customers: 0, near: NEAR, rider_capacity: 2 });

    const riderIds = res.body.riders.map((r: { id: string }) => r.id);
    const positions = (await redis.call('GEOPOS', RIDER_GEO_KEY, ...riderIds)) as Array<[string, string] | null> | null;
    expect(positions).not.toBeNull();
    expect(positions!.filter((p) => p !== null)).toHaveLength(5);

    for (const rider of res.body.riders) {
      const pos = (await redis.call('GEOPOS', RIDER_GEO_KEY, rider.id)) as Array<[string, string]> | null;
      expect(pos).not.toBeNull();
      expect(pos).toHaveLength(1);
      const lng = Number(pos?.[0]?.[0]);
      const lat = Number(pos?.[0]?.[1]);
      // Within ~1km of the seed point
      expect(Math.abs(lat - NEAR.lat)).toBeLessThan(0.02);
      expect(Math.abs(lng - NEAR.lng)).toBeLessThan(0.02);

      const lastSeen = await redis.get(`${LAST_SEEN_PREFIX}${rider.id}`);
      expect(lastSeen).not.toBeNull();
    }
  });

  it('defaults rider_capacity to 2', async () => {
    const res = await request(app)
      .post('/api/eval/actors')
      .send({ riders: 1, restaurants: 0, customers: 0, near: NEAR });
    expect(res.body.riders[0].capacity).toBe(2);
  });

  it('handles zero counts', async () => {
    const res = await request(app)
      .post('/api/eval/actors')
      .send({ riders: 0, restaurants: 0, customers: 0, near: NEAR });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ riders: [], restaurants: [], customers: [] });
  });

  it('rejects invalid payloads', async () => {
    const res = await request(app)
      .post('/api/eval/actors')
      .send({ riders: -1, restaurants: 0, customers: 0 });
    expect(res.status).toBe(400);
  });
});