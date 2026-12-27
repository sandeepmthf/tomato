import request from 'supertest';
import { createApp } from '../../src/app';
import { resetState } from '../helpers/db';
import {
  createUser,
  createAdmin,
  createRestaurant,
  createRider,
  createOrderDirect,
  authHeader,
  type TestUser,
  type TestRestaurant,
  type TestRider,
} from '../helpers/factories';
import { prisma } from '../../src/config/prisma';
import { dispatchService } from '../../src/modules/dispatch/dispatch.service';

const app = createApp();

let admin: TestUser;
let customer: TestUser;
let restaurant: TestRestaurant;
let rider: TestRider;
let orderId: string;

beforeEach(async () => {
  await resetState();
  admin = await createAdmin();
  customer = await createUser('CUSTOMER');
  restaurant = await createRestaurant();
  rider = await createRider({ lat: restaurant.lat, lng: restaurant.lng }, 2);
  const order = await createOrderDirect(customer, restaurant, { status: 'PLACED' });
  orderId = order.orderId;
});

describe('admin authorization', () => {
  it('rejects unauthenticated access', async () => {
    const res = await request(app).get('/api/admin/metrics');
    expect(res.status).toBe(401);
  });

  it('rejects customers', async () => {
    const res = await request(app).get('/api/admin/metrics').set(authHeader(customer.token));
    expect(res.status).toBe(403);
  });

  it('rejects riders and restaurants', async () => {
    const r1 = await request(app).get('/api/admin/metrics').set(authHeader(rider.token));
    const r2 = await request(app).get('/api/admin/metrics').set(authHeader(restaurant.token));
    expect(r1.status).toBe(403);
    expect(r2.status).toBe(403);
  });
});

describe('GET /api/admin/metrics', () => {
  it('returns operational metrics for admins', async () => {
    const res = await request(app).get('/api/admin/metrics').set(authHeader(admin.token));
    expect(res.status).toBe(200);
    const m = res.body.data;
    expect(m.orders.total).toBe(1);
    expect(m.orders.byStatus.PLACED).toBe(1);
    expect(m.riders.total).toBe(1);
    expect(m.restaurants.total).toBe(1);
    expect(m.dispatch).toHaveProperty('pendingOffers');
    expect(m.dispatch).toHaveProperty('activeAssignments');
  });
});

describe('GET /api/admin/orders', () => {
  it('lists all orders for admins with status filter', async () => {
    const res = await request(app).get('/api/admin/orders').set(authHeader(admin.token));
    expect(res.status).toBe(200);
    expect(res.body.data.total).toBe(1);
    expect(res.body.data.orders[0].id).toBe(orderId);

    const filtered = await request(app)
      .get('/api/admin/orders?status=DELIVERED')
      .set(authHeader(admin.token));
    expect(filtered.body.data.total).toBe(0);

    const matching = await request(app)
      .get('/api/admin/orders?status=PLACED')
      .set(authHeader(admin.token));
    expect(matching.body.data.total).toBe(1);
  });
});

describe('GET /api/admin/riders and /restaurants', () => {
  it('lists riders with capacity info', async () => {
    const res = await request(app).get('/api/admin/riders').set(authHeader(admin.token));
    expect(res.status).toBe(200);
    expect(res.body.data.riders).toHaveLength(1);
    expect(res.body.data.riders[0]).toMatchObject({
      id: rider.id,
      capacity: 2,
      reservedCapacity: 0,
    });
    expect(res.body.data.riders[0].email).toBeDefined();
  });

  it('lists restaurants with order counts', async () => {
    const res = await request(app).get('/api/admin/restaurants').set(authHeader(admin.token));
    expect(res.status).toBe(200);
    expect(res.body.data.restaurants).toHaveLength(1);
    expect(res.body.data.restaurants[0].totalOrders).toBe(1);
  });
});

describe('GET /api/admin/offers and delay classification', () => {
  it('lists recent dispatch offers', async () => {
    const readyOrder = await createOrderDirect(customer, restaurant, { status: 'READY' });
    const result = await dispatchService.processDispatchOrder(readyOrder.orderId);
    expect(result.outcome).toBe('OFFER_CREATED');

    const res = await request(app).get('/api/admin/offers').set(authHeader(admin.token));
    expect(res.status).toBe(200);
    const offer = res.body.data.offers.find(
      (o: { order_id: string }) => o.order_id === readyOrder.orderId,
    );
    expect(offer).toBeDefined();
    expect(offer.offer_status).toBe('PENDING');
    expect(offer.rider_id).toBe(rider.id);
  });

  it('classifies delay reason for an order', async () => {
    const res = await request(app)
      .get(`/api/admin/orders/${orderId}/delay-classification`)
      .set(authHeader(admin.token));
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveProperty('reason');
    expect(res.body.data).toHaveProperty('detail');
  });

  it('404s for unknown order in delay classification', async () => {
    const res = await request(app)
      .get('/api/admin/orders/00000000-0000-4000-8000-000000000000/delay-classification')
      .set(authHeader(admin.token));
    expect(res.status).toBe(404);
  });
});