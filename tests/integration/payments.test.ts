import request from 'supertest';
import crypto from 'crypto';
import { createApp } from '../../src/app';
import { resetState } from '../helpers/db';
import {
  createUser,
  createRestaurant,
  createOrderDirect,
  authHeader,
  type TestUser,
  type TestRestaurant,
} from '../helpers/factories';
import { prisma } from '../../src/config/prisma';

const app = createApp();
const SECRET = process.env.WEBHOOK_SECRET as string;

let customer: TestUser;
let restaurant: TestRestaurant;

beforeEach(async () => {
  await resetState();
  customer = await createUser('CUSTOMER');
  restaurant = await createRestaurant();
});

function signPayload(rawBody: string, timestamp?: number): string {
  const t = timestamp ?? Math.floor(Date.now() / 1000);
  const signature = crypto
    .createHmac('sha256', SECRET)
    .update(`${t}.${rawBody}`, 'utf8')
    .digest('hex');
  return `t=${t},v1=${signature}`;
}

function paymentSuccessEvent(orderId: string, amount: number, currency = 'INR', eventId?: string) {
  return {
    id: eventId ?? `evt_${crypto.randomUUID()}`,
    type: 'payment.success',
    data: { orderId, amount, currency },
  };
}

describe('POST /api/payments/webhook', () => {
  it('rejects missing signature', async () => {
    const order = await createOrderDirect(customer, restaurant);
    const event = paymentSuccessEvent(order.orderId, order.total);
    const res = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify(event));
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });

  it('rejects invalid signature', async () => {
    const order = await createOrderDirect(customer, restaurant);
    const event = paymentSuccessEvent(order.orderId, order.total);
    const raw = JSON.stringify(event);
    const res = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', `t=${Math.floor(Date.now() / 1000)},v1=${'0'.repeat(64)}`)
      .send(raw);
    expect(res.status).toBe(401);
  });

  it('rejects signature over tampered body (raw body fidelity)', async () => {
    const order = await createOrderDirect(customer, restaurant);
    const event = paymentSuccessEvent(order.orderId, order.total);
    const raw = JSON.stringify(event);
    const sig = signPayload(raw);
    const tampered = raw.replace('"INR"', '"USD"');
    const res = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', sig)
      .send(tampered);
    expect(res.status).toBe(401);
  });

  it('rejects stale timestamp', async () => {
    const order = await createOrderDirect(customer, restaurant);
    const event = paymentSuccessEvent(order.orderId, order.total);
    const raw = JSON.stringify(event);
    const oldTimestamp = Math.floor(Date.now() / 1000) - 3600;
    const res = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', signPayload(raw, oldTimestamp))
      .send(raw);
    expect(res.status).toBe(401);
    expect(res.body.error.message).toMatch(/tolerance/i);
  });

  it('transitions order to PLACED on valid payment.success', async () => {
    const order = await createOrderDirect(customer, restaurant);
    const event = paymentSuccessEvent(order.orderId, order.total);
    const raw = JSON.stringify(event);

    const res = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', signPayload(raw))
      .send(raw);

    expect(res.status).toBe(200);
    expect(res.body.data.processed).toBe(true);

    const dbOrder = await prisma.order.findUniqueOrThrow({ where: { id: order.orderId } });
    expect(dbOrder.status).toBe('PLACED');
    expect(dbOrder.paymentStatus).toBe('PAID');
    expect(dbOrder.placedAt).not.toBeNull();

    const payment = await prisma.payment.findUnique({ where: { orderId: order.orderId } });
    expect(payment).not.toBeNull();
    expect(payment?.status).toBe('PAID');
    expect(Number(payment?.amount)).toBe(order.total);
  });

  it('rejects duplicate event id (replay) and does not double-process', async () => {
    const order = await createOrderDirect(customer, restaurant);
    const event = paymentSuccessEvent(order.orderId, order.total, 'INR', 'evt_fixed_replay_1');
    const raw = JSON.stringify(event);

    const first = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', signPayload(raw))
      .send(raw);
    expect(first.status).toBe(200);
    expect(first.body.data.duplicate).toBe(false);

    const second = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', signPayload(raw))
      .send(raw);
    expect(second.status).toBe(200);
    expect(second.body.data.duplicate).toBe(true);

    const paymentCount = await prisma.payment.count({ where: { orderId: order.orderId } });
    expect(paymentCount).toBe(1);

    const eventRows = await prisma.webhookEvent.findMany({ where: { id: 'evt_fixed_replay_1' } });
    expect(eventRows).toHaveLength(1);
    expect(eventRows[0]?.status).toBe('PROCESSED');
  });

  it('rejects amount mismatch and keeps order PENDING_PAYMENT', async () => {
    const order = await createOrderDirect(customer, restaurant);
    const event = paymentSuccessEvent(order.orderId, order.total - 100);
    const raw = JSON.stringify(event);

    const res = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', signPayload(raw))
      .send(raw);

    expect(res.status).toBe(409);
    const dbOrder = await prisma.order.findUniqueOrThrow({ where: { id: order.orderId } });
    expect(dbOrder.status).toBe('PENDING_PAYMENT');
    expect(dbOrder.paymentStatus).toBe('PENDING');
    const payment = await prisma.payment.findUnique({ where: { orderId: order.orderId } });
    expect(payment).toBeNull();
  });

  it('rejects currency mismatch', async () => {
    const order = await createOrderDirect(customer, restaurant);
    const event = paymentSuccessEvent(order.orderId, order.total, 'USD');
    const raw = JSON.stringify(event);

    const res = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', signPayload(raw))
      .send(raw);

    expect(res.status).toBe(422);
    const dbOrder = await prisma.order.findUniqueOrThrow({ where: { id: order.orderId } });
    expect(dbOrder.status).toBe('PENDING_PAYMENT');
  });

  it('returns 404 for unknown order', async () => {
    const event = paymentSuccessEvent('00000000-0000-4000-8000-000000000009', 100);
    const raw = JSON.stringify(event);
    const res = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', signPayload(raw))
      .send(raw);
    expect(res.status).toBe(404);
  });

  it('rejects payment.success for an already-cancelled order', async () => {
    const order = await createOrderDirect(customer, restaurant);
    await prisma.order.update({
      where: { id: order.orderId },
      data: { status: 'CANCELLED', cancelledAt: new Date() },
    });
    const event = paymentSuccessEvent(order.orderId, order.total);
    const raw = JSON.stringify(event);
    const res = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', signPayload(raw))
      .send(raw);
    expect(res.status).toBe(409);
  });

  it('processes payment.failed without placing the order', async () => {
    const order = await createOrderDirect(customer, restaurant);
    const event = {
      id: `evt_${crypto.randomUUID()}`,
      type: 'payment.failed',
      data: { orderId: order.orderId, amount: order.total, currency: 'INR' },
    };
    const raw = JSON.stringify(event);
    const res = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', signPayload(raw))
      .send(raw);
    expect(res.status).toBe(200);

    const dbOrder = await prisma.order.findUniqueOrThrow({ where: { id: order.orderId } });
    expect(dbOrder.status).toBe('PENDING_PAYMENT');
    const payment = await prisma.payment.findUnique({ where: { orderId: order.orderId } });
    expect(payment?.status).toBe('FAILED');
  });

  it('is idempotent when the same success event is delivered concurrently', async () => {
    const order = await createOrderDirect(customer, restaurant);
    const event = paymentSuccessEvent(order.orderId, order.total, 'INR', 'evt_concurrent_1');
    const raw = JSON.stringify(event);

    const results = await Promise.all(
      Array.from({ length: 4 }, () =>
        request(app)
          .post('/api/payments/webhook')
          .set('Content-Type', 'application/json')
          .set('X-Signature', signPayload(raw))
          .send(raw),
      ),
    );

    const ok = results.filter((r) => r.status === 200);
    expect(ok.length).toBe(4);
    const payments = await prisma.payment.findMany({ where: { orderId: order.orderId } });
    expect(payments).toHaveLength(1);
    const dbOrder = await prisma.order.findUniqueOrThrow({ where: { id: order.orderId } });
    expect(dbOrder.status).toBe('PLACED');
  });
});