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
import { detectOfflineRiders, RIDER_GEO_KEY, LAST_SEEN_PREFIX } from '../../src/modules/riders/rider.location.service';
import { dispatchService } from '../../src/modules/dispatch/dispatch.service';
import { makeOfferExpired } from '../helpers/offer';

const app = createApp();

let customer: TestUser;
let restaurant: TestRestaurant;

beforeEach(async () => {
  await resetState();
  customer = await createUser('CUSTOMER');
  restaurant = await createRestaurant();
});

describe('POST /api/riders/:id/location', () => {
  it('requires authentication', async () => {
    const rider = await createRider();
    const res = await request(app)
      .post(`/api/riders/${rider.id}/location`)
      .send({ lat: 28.6, lng: 77.2 });
    expect(res.status).toBe(401);
  });

  it('records a valid GPS location into Redis GEO', async () => {
    const rider = await createRider({ lat: 28.6139, lng: 77.209 }, 2, { seedLocation: false });
    const lat = 28.62;
    const lng = 77.21;

    const res = await request(app)
      .post(`/api/riders/${rider.id}/location`)
      .set(authHeader(rider.token))
      .send({ lat, lng });
    expect(res.status).toBe(200);

    const geo = (await redis.call('GEOPOS', RIDER_GEO_KEY, rider.id)) as Array<[string, string]> | null;
    expect(geo).not.toBeNull();
    expect(Number(geo?.[0]?.[0])).toBeCloseTo(lng, 3);
    expect(Number(geo?.[0]?.[1])).toBeCloseTo(lat, 3);

    const lastSeen = await redis.get(`${LAST_SEEN_PREFIX}${rider.id}`);
    expect(lastSeen).not.toBeNull();

    const hash = await redis.hgetall(`rider:location:${rider.id}`);
    expect(Number(hash.lat)).toBeCloseTo(lat, 3);
    expect(Number(hash.lng)).toBeCloseTo(lng, 3);
  });

  it('marks rider ONLINE in the database on first ping', async () => {
    const rider = await createRider({ lat: 28.6139, lng: 77.209 }, 2, { seedLocation: false });
    await request(app)
      .post(`/api/riders/${rider.id}/location`)
      .set(authHeader(rider.token))
      .send({ lat: 28.62, lng: 77.21 });

    const dbRider = await prisma.rider.findUniqueOrThrow({ where: { id: rider.id } });
    expect(dbRider.status).toBe('ONLINE');
  });

  it('rejects invalid latitude', async () => {
    const rider = await createRider();
    const res = await request(app)
      .post(`/api/riders/${rider.id}/location`)
      .set(authHeader(rider.token))
      .send({ lat: 91, lng: 77.2 });
    expect(res.status).toBe(400);
  });

  it('rejects invalid longitude', async () => {
    const rider = await createRider();
    const res = await request(app)
      .post(`/api/riders/${rider.id}/location`)
      .set(authHeader(rider.token))
      .send({ lat: 28.6, lng: 181 });
    expect(res.status).toBe(400);
  });

  it('rejects future timestamp', async () => {
    const rider = await createRider();
    const future = new Date(Date.now() + 30 * 60 * 1000).toISOString();
    const res = await request(app)
      .post(`/api/riders/${rider.id}/location`)
      .set(authHeader(rider.token))
      .send({ lat: 28.6, lng: 77.2, timestamp: future });
    expect(res.status).toBe(400);
  });

  it('rider cannot update another rider\'s location', async () => {
    const riderA = await createRider();
    const riderB = await createRider();
    const res = await request(app)
      .post(`/api/riders/${riderB.id}/location`)
      .set(authHeader(riderA.token))
      .send({ lat: 28.6, lng: 77.2 });
    expect(res.status).toBe(403);
  });

  it('customer cannot update any rider location', async () => {
    const rider = await createRider();
    const res = await request(app)
      .post(`/api/riders/${rider.id}/location`)
      .set(authHeader(customer.token))
      .send({ lat: 28.6, lng: 77.2 });
    expect(res.status).toBe(403);
  });

  it('admin can update any rider location', async () => {
    const admin = await createUser('ADMIN');
    const rider = await createRider();
    const res = await request(app)
      .post(`/api/riders/${rider.id}/location`)
      .set(authHeader(admin.token))
      .send({ lat: 28.6, lng: 77.2 });
    expect(res.status).toBe(200);
  });
});

describe('rider offline detection', () => {
  it('marks a rider OFFLINE after 60s without a ping', async () => {
    const rider = await createRider();
    // Simulate a ping from 90 seconds ago
    await redis.set(`${LAST_SEEN_PREFIX}${rider.id}`, String(Date.now() - 90_000), 'EX', 120);
    await prisma.rider.update({ where: { id: rider.id }, data: { status: 'ONLINE' } });

    const marked = await detectOfflineRiders();
    expect(marked).toBeGreaterThanOrEqual(1);

    const dbRider = await prisma.rider.findUniqueOrThrow({ where: { id: rider.id } });
    expect(dbRider.status).toBe('OFFLINE');
  });

  it('keeps a freshly-pinging rider ONLINE', async () => {
    const rider = await createRider();
    await prisma.rider.update({ where: { id: rider.id }, data: { status: 'ONLINE' } });
    await detectOfflineRiders();
    const dbRider = await prisma.rider.findUniqueOrThrow({ where: { id: rider.id } });
    expect(dbRider.status).toBe('ONLINE');
  });

  it('a rider with no lastseen key at all is marked offline', async () => {
    const rider = await createRider({ lat: 28.6139, lng: 77.209 }, 2, { seedLocation: false });
    await prisma.rider.update({ where: { id: rider.id }, data: { status: 'ONLINE' } });
    await detectOfflineRiders();
    const dbRider = await prisma.rider.findUniqueOrThrow({ where: { id: rider.id } });
    expect(dbRider.status).toBe('OFFLINE');
  });
});

describe('GET /api/riders/:id/offers', () => {
  async function createReadyOrderWithOffer(): Promise<{ rider: TestRider; offerId: string; orderId: string }> {
    const order = await createOrderDirect(customer, restaurant, { status: 'READY' });
    const rider = await createRider({ lat: restaurant.lat, lng: restaurant.lng }, 2);
    const result = await dispatchService.processDispatchOrder(order.orderId);
    if (result.outcome !== 'OFFER_CREATED') {
      throw new Error(`Expected OFFER_CREATED, got ${result.outcome}`);
    }
    return { rider, offerId: result.offerId, orderId: order.orderId };
  }

  it('returns active unexpired offers in the exact contract shape', async () => {
    const { rider, orderId } = await createReadyOrderWithOffer();
    const res = await request(app)
      .get(`/api/riders/${rider.id}/offers`)
      .set(authHeader(rider.token));

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      offers: expect.arrayContaining([
        expect.objectContaining({ order_id: orderId }),
      ]),
    });
    for (const offer of res.body.offers) {
      expect(Object.keys(offer).sort()).toEqual(['offer_id', 'order_id']);
    }
  });

  it('does not include expired offers', async () => {
    const { rider, offerId } = await createReadyOrderWithOffer();
    await makeOfferExpired(offerId);
    const res = await request(app)
      .get(`/api/riders/${rider.id}/offers`)
      .set(authHeader(rider.token));
    expect(res.body.offers).toHaveLength(0);
  });

  it('rider cannot list another rider\'s offers', async () => {
    const { rider } = await createReadyOrderWithOffer();
    const attacker = await createRider();
    const res = await request(app)
      .get(`/api/riders/${rider.id}/offers`)
      .set(authHeader(attacker.token));
    expect(res.status).toBe(403);
  });

  it('admin can list any rider\'s offers', async () => {
    const { rider } = await createReadyOrderWithOffer();
    const admin = await createUser('ADMIN');
    const res = await request(app)
      .get(`/api/riders/${rider.id}/offers`)
      .set(authHeader(admin.token));
    expect(res.status).toBe(200);
    expect(res.body.offers.length).toBeGreaterThanOrEqual(1);
  });
});