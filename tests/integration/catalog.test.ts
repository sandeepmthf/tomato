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

const app = createApp();

let customer: TestUser;
let restaurantUser: TestUser;
let restaurant: TestRestaurant;

beforeEach(async () => {
  await resetState();
  customer = await createUser('CUSTOMER');
  restaurantUser = await createUser('RESTAURANT');
  restaurant = await createRestaurant({ lat: 28.6139, lng: 77.209 });
  // link the dedicated user to the restaurant profile for owner-flow tests
  await prisma.restaurant.update({ where: { id: restaurant.id }, data: { userId: restaurantUser.id } });
});

describe('restaurant menu (public read)', () => {
  it('serves the menu without authentication', async () => {
    const res = await request(app).get(`/api/restaurants/${restaurant.id}/menu`);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data.items)).toBe(true);
  });

  it('returns items with numeric prices', async () => {
    await prisma.menuItem.create({
      data: { restaurantId: restaurant.id, name: 'Test Dish', price: 199.5, category: 'Mains' },
    });
    const res = await request(app).get(`/api/restaurants/${restaurant.id}/menu`);
    const item = res.body.data.items.find((i: { name: string }) => i.name === 'Test Dish');
    expect(item).toBeDefined();
    expect(Number(item.price)).toBe(199.5);
  });

  it('excludes unavailable items', async () => {
    await prisma.menuItem.create({
      data: { restaurantId: restaurant.id, name: 'Sold Out Dish', price: 100, isAvailable: false },
    });
    const res = await request(app).get(`/api/restaurants/${restaurant.id}/menu`);
    const found = res.body.data.items.find((i: { name: string }) => i.name === 'Sold Out Dish');
    expect(found).toBeUndefined();
  });

  it('404s for unknown restaurant', async () => {
    const res = await request(app).get('/api/restaurants/00000000-0000-4000-8000-000000000000/menu');
    expect(res.status).toBe(404);
  });
});

describe('menu management (owner-only)', () => {
  it('owner creates, updates and deletes a menu item', async () => {
    const create = await request(app)
      .post(`/api/restaurants/${restaurant.id}/menu-items`)
      .set(authHeader(restaurantUser.token))
      .send({ name: 'New Dish', price: 149, category: 'Mains' });
    expect(create.status).toBe(201);
    const itemId = create.body.data.id;

    const update = await request(app)
      .patch(`/api/restaurants/menu-items/${itemId}`)
      .set(authHeader(restaurantUser.token))
      .send({ price: 159, isAvailable: false });
    expect(update.status).toBe(200);
    expect(Number(update.body.data.price)).toBe(159);
    expect(update.body.data.isAvailable).toBe(false);

    const del = await request(app)
      .delete(`/api/restaurants/menu-items/${itemId}`)
      .set(authHeader(restaurantUser.token));
    expect(del.status).toBe(200);
  });

  it('another restaurant cannot manage the menu (IDOR guard)', async () => {
    const otherRestaurantUser = await createUser('RESTAURANT');
    await prisma.restaurant.create({
      data: {
        userId: otherRestaurantUser.id,
        name: 'Other Kitchen',
        address: 'Elsewhere',
        latitude: 28.62,
        longitude: 77.22,
      },
    });

    const res = await request(app)
      .post(`/api/restaurants/${restaurant.id}/menu-items`)
      .set(authHeader(otherRestaurantUser.token))
      .send({ name: 'Intruder Dish', price: 1 });
    expect(res.status).toBe(403);
  });

  it('customers cannot manage menus', async () => {
    const res = await request(app)
      .post(`/api/restaurants/${restaurant.id}/menu-items`)
      .set(authHeader(customer.token))
      .send({ name: 'Nope', price: 1 });
    expect(res.status).toBe(403);
  });

  it('rejects invalid menu item payloads', async () => {
    const res = await request(app)
      .post(`/api/restaurants/${restaurant.id}/menu-items`)
      .set(authHeader(restaurantUser.token))
      .send({ name: '', price: -5 });
    expect(res.status).toBe(400);
  });
});

describe('restaurant self-service profile', () => {
  it('RESTAURANT user creates their own profile (userId forced)', async () => {
    const res = await request(app)
      .post('/api/restaurants')
      .set(authHeader(restaurantUser.token))
      .send({
        userId: '00000000-0000-4000-8000-000000000000', // attempt to spoof another user
        name: 'Spoof Target',
        address: 'Nowhere',
        latitude: 28.6,
        longitude: 77.2,
      });
    // The spoofed userId must be ignored/rejected: profile binds to actor.
    if (res.status === 201) {
      expect(res.body.data.userId).toBe(restaurantUser.id);
    } else {
      expect([400, 409]).toContain(res.status);
    }
  });

  it('GET /me returns the own profile', async () => {
    await prisma.restaurant.update({ where: { id: restaurant.id }, data: { userId: restaurantUser.id } });
    const res = await request(app).get('/api/restaurants/me').set(authHeader(restaurantUser.token));
    expect(res.status).toBe(200);
    expect(res.body.data.id).toBe(restaurant.id);
  });

  it('GET /me 404s without a profile', async () => {
    const lonely = await createUser('RESTAURANT');
    const res = await request(app).get('/api/restaurants/me').set(authHeader(lonely.token));
    expect(res.status).toBe(404);
  });

  it('restaurant creation seeds a starter menu', async () => {
    const newUser = await createUser('RESTAURANT');
    const res = await request(app)
      .post('/api/restaurants')
      .set(authHeader(newUser.token))
      .send({
        userId: newUser.id,
        name: 'Starter Kitchen',
        address: '1 Seed Street',
        latitude: 28.62,
        longitude: 77.21,
      });
    expect(res.status).toBe(201);
    expect(res.body.data.menuItems.length).toBeGreaterThanOrEqual(3);
  });
});

describe('rider profiles and availability', () => {
  let riderUser: TestUser;

  beforeEach(async () => {
    riderUser = await createUser('RIDER');
  });

  it('rider creates their own profile', async () => {
    const res = await request(app)
      .post('/api/riders')
      .set(authHeader(riderUser.token))
      .send({ name: 'Speedy Rider', vehicleType: 'scooter', capacity: 3 });
    expect(res.status).toBe(201);
    expect(res.body.data.capacity).toBe(3);
    expect(res.body.data.status).toBe('OFFLINE');
  });

  it('duplicate profile rejected', async () => {
    await request(app)
      .post('/api/riders')
      .set(authHeader(riderUser.token))
      .send({ name: 'Speedy Rider' });
    const res = await request(app)
      .post('/api/riders')
      .set(authHeader(riderUser.token))
      .send({ name: 'Speedy Rider Again' });
    expect(res.status).toBe(409);
  });

  it('customers cannot create rider profiles', async () => {
    const res = await request(app)
      .post('/api/riders')
      .set(authHeader(customer.token))
      .send({ name: 'Fake Rider' });
    expect(res.status).toBe(403);
  });

  it('GET /riders/me returns profile or 404', async () => {
    const notFound = await request(app).get('/api/riders/me').set(authHeader(riderUser.token));
    expect(notFound.status).toBe(404);

    await request(app)
      .post('/api/riders')
      .set(authHeader(riderUser.token))
      .send({ name: 'Speedy Rider' });
    const found = await request(app).get('/api/riders/me').set(authHeader(riderUser.token));
    expect(found.status).toBe(200);
    expect(found.body.data.name).toBe('Speedy Rider');
  });

  it('availability toggle works for the own rider profile', async () => {
    const created = await request(app)
      .post('/api/riders')
      .set(authHeader(riderUser.token))
      .send({ name: 'Speedy Rider' });
    const riderId = created.body.data.id;

    const online = await request(app)
      .post(`/api/riders/${riderId}/availability`)
      .set(authHeader(riderUser.token))
      .send({ status: 'ONLINE' });
    expect(online.status).toBe(200);
    expect(online.body.data.status).toBe('ONLINE');
  });

  it('another rider cannot toggle availability', async () => {
    const created = await request(app)
      .post('/api/riders')
      .set(authHeader(riderUser.token))
      .send({ name: 'Speedy Rider' });
    const riderId = created.body.data.id;
    const intruder = await createUser('RIDER');

    const res = await request(app)
      .post(`/api/riders/${riderId}/availability`)
      .set(authHeader(intruder.token))
      .send({ status: 'OFFLINE' });
    expect(res.status).toBe(403);
  });
});

describe('GET /api/orders (role-scoped list)', () => {
  it('customer sees only their own orders', async () => {
    const mine = await createOrderDirect(customer, restaurant);
    const other = await createUser('CUSTOMER');
    const theirs = await createOrderDirect(other, restaurant);

    const res = await request(app).get('/api/orders').set(authHeader(customer.token));
    expect(res.status).toBe(200);
    const ids = res.body.data.orders.map((o: { id: string }) => o.id);
    expect(ids).toContain(mine.orderId);
    expect(ids).not.toContain(theirs.orderId);
  });

  it('restaurant sees its own orders', async () => {
    await prisma.restaurant.update({ where: { id: restaurant.id }, data: { userId: restaurantUser.id } });
    const order = await createOrderDirect(customer, restaurant);
    const otherRestaurant = await createRestaurant();

    const res = await request(app).get('/api/orders').set(authHeader(restaurantUser.token));
    expect(res.status).toBe(200);
    const ids = res.body.data.orders.map((o: { id: string }) => o.id);
    expect(ids).toContain(order.orderId);
    expect(ids).toHaveLength(1);
    void otherRestaurant;
  });

  it('rider sees assigned orders', async () => {
    const rider = await createRider({ lat: restaurant.lat, lng: restaurant.lng });
    const order = await createOrderDirect(customer, restaurant, { status: 'READY' });
    await prisma.order.update({
      where: { id: order.orderId },
      data: { assignedRiderId: rider.id },
    });

    const res = await request(app).get('/api/orders').set(authHeader(rider.token));
    expect(res.status).toBe(200);
    expect(res.body.data.orders.map((o: { id: string }) => o.id)).toContain(order.orderId);
  });

  it('admin is redirected to the admin surface', async () => {
    const admin = await createUser('ADMIN');
    const res = await request(app).get('/api/orders').set(authHeader(admin.token));
    expect(res.status).toBe(403);
    expect(res.body.error.message).toMatch(/admin/i);
  });

  it('requires authentication', async () => {
    const res = await request(app).get('/api/orders');
    expect(res.status).toBe(401);
  });

  it('supports status filter and pagination', async () => {
    await createOrderDirect(customer, restaurant, { status: 'PLACED' });
    await createOrderDirect(customer, restaurant, { status: 'PLACED' });
    await createOrderDirect(customer, restaurant, { status: 'DELIVERED' });

    const filtered = await request(app)
      .get('/api/orders?status=PLACED&limit=1')
      .set(authHeader(customer.token));
    expect(filtered.status).toBe(200);
    expect(filtered.body.data.total).toBe(2);
    expect(filtered.body.data.orders).toHaveLength(1);

    const paged = await request(app)
      .get('/api/orders?limit=2&offset=2')
      .set(authHeader(customer.token));
    expect(paged.body.data.orders).toHaveLength(1);
  });
});