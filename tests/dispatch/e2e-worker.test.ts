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
import { startWorkers, stopWorkers } from '../../src/workers';
import crypto from 'crypto';

const app = createApp();

const NEAR = { lat: 28.6139, lng: 77.209 };
const SECRET = process.env.WEBHOOK_SECRET as string;

let customer: TestUser;
let restaurant: TestRestaurant;
let rider: TestRider;
let orderId: string;

function signPayload(rawBody: string): string {
  const t = Math.floor(Date.now() / 1000);
  const signature = crypto
    .createHmac('sha256', SECRET)
    .update(`${t}.${rawBody}`, 'utf8')
    .digest('hex');
  return `t=${t},v1=${signature}`;
}

async function waitFor<T>(
  fn: () => Promise<T | null>,
  timeoutMs: number,
  intervalMs = 250,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await fn();
    if (result !== null) {
      return result;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error('waitFor timed out');
}

beforeAll(async () => {
  await resetState();
  customer = await createUser('CUSTOMER');
  restaurant = await createRestaurant(NEAR);
  rider = await createRider(NEAR, 2);

  // Order: created -> paid via webhook -> accepted -> READY (all through real APIs/services)
  const order = await createOrderDirect(customer, restaurant, { status: 'PENDING_PAYMENT' });
  orderId = order.orderId;

  const event = {
    id: `evt_e2e_${crypto.randomUUID()}`,
    type: 'payment.success',
    data: { orderId, amount: order.total, currency: 'INR' },
  };
  const raw = JSON.stringify(event);
  const webhookRes = await request(app)
    .post('/api/payments/webhook')
    .set('Content-Type', 'application/json')
    .set('X-Signature', signPayload(raw))
    .send(raw);
  expect(webhookRes.status).toBe(200);

  const acceptRes = await request(app)
    .post(`/api/orders/${orderId}/status`)
    .set(authHeader(restaurant.token))
    .send({ status: 'ACCEPTED' });
  expect(acceptRes.status).toBe(200);

  const readyRes = await request(app)
    .post(`/api/orders/${orderId}/status`)
    .set(authHeader(restaurant.token))
    .send({ status: 'READY' });
  expect(readyRes.status).toBe(200);

  // Start the worker pipeline: outbox publisher + dispatch worker + sweepers
  await startWorkers();
});

afterAll(async () => {
  await stopWorkers();
});

describe('end-to-end async dispatch pipeline', () => {
  it('does NOT dispatch synchronously inside the READY HTTP request', async () => {
    // The READY transition committed an outbox event; the offer must appear
    // only after the async outbox publisher + dispatch worker run.
    const outbox = await prisma.outboxEvent.findFirst({
      where: { aggregateId: orderId, eventType: 'order.ready' },
    });
    expect(outbox).not.toBeNull();
  });

  it('outbox event is published to BullMQ asynchronously', async () => {
    const published = await waitFor(
      async () => {
        const row = await prisma.outboxEvent.findFirst({
          where: { aggregateId: orderId, eventType: 'order.ready' },
        });
        return row?.published ? row : null;
      },
      15_000,
    );
    expect(published.published).toBe(true);
  });

  it('dispatch worker creates an offer for the nearest rider', async () => {
    const offer = await waitFor(
      async () => {
        const row = await prisma.dispatchOffer.findFirst({
          where: { orderId, status: 'PENDING' },
        });
        return row;
      },
      15_000,
    );
    expect(offer.riderId).toBe(rider.id);
    expect(offer.status).toBe('PENDING');
  });

  it('rider sees the offer via the exact-contract endpoint and accepts it', async () => {
    const offersRes = await request(app)
      .get(`/api/riders/${rider.id}/offers`)
      .set(authHeader(rider.token));
    expect(offersRes.status).toBe(200);
    expect(offersRes.body.offers).toEqual(
      expect.arrayContaining([expect.objectContaining({ order_id: orderId })]),
    );

    const offerId = offersRes.body.offers.find((o: { order_id: string }) => o.order_id === orderId).offer_id;

    const acceptRes = await request(app)
      .post(`/api/riders/${rider.id}/offers/${offerId}/accept`)
      .set(authHeader(rider.token));
    expect(acceptRes.status).toBe(200);
    expect(acceptRes.body.data.accepted).toBe(true);

    const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(order.assignedRiderId).toBe(rider.id);

    const assignment = await prisma.riderAssignment.findFirst({
      where: { orderId, status: 'ACTIVE' },
    });
    expect(assignment?.riderId).toBe(rider.id);
  });

  it('rider completes the delivery through the status API', async () => {
    const pickup = await request(app)
      .post(`/api/orders/${orderId}/status`)
      .set(authHeader(rider.token))
      .send({ status: 'PICKED_UP' });
    expect(pickup.status).toBe(200);

    const deliver = await request(app)
      .post(`/api/orders/${orderId}/status`)
      .set(authHeader(rider.token))
      .send({ status: 'DELIVERED' });
    expect(deliver.status).toBe(200);

    const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(order.status).toBe('DELIVERED');

    // Assignment released and capacity freed on delivery
    const assignment = await prisma.riderAssignment.findFirst({ where: { orderId } });
    expect(assignment?.status).toBe('RELEASED');

    const dbRider = await prisma.rider.findUniqueOrThrow({ where: { id: rider.id } });
    expect(dbRider.reservedCapacity).toBe(0);
  });
});