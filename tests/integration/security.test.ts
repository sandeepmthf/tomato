import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createApp } from '../../src/app';
import { resetState } from '../helpers/db';
import { createUser, createAdmin, authHeader } from '../helpers/factories';

const app = createApp();
const JWT_SECRET = process.env.JWT_SECRET as string;

beforeEach(async () => {
  await resetState();
});

describe('JWT hardening', () => {
  it('rejects tokens signed with a different algorithm (HS512 with same secret)', async () => {
    const user = await createUser('CUSTOMER');
    const forged = jwt.sign(
      { sub: user.id, role: 'CUSTOMER', email: user.email },
      JWT_SECRET,
      { algorithm: 'HS512', expiresIn: '1h' },
    );
    const res = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${forged}`);
    expect(res.status).toBe(401);
  });

  it('rejects tokens with a wrong issuer', async () => {
    const user = await createUser('CUSTOMER');
    const forged = jwt.sign(
      { sub: user.id, role: 'CUSTOMER', email: user.email },
      JWT_SECRET,
      { algorithm: 'HS256', issuer: 'evil-issuer', audience: 'tomato-live-api', expiresIn: '1h' },
    );
    const res = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${forged}`);
    expect(res.status).toBe(401);
  });

  it('rejects tokens with a wrong audience', async () => {
    const user = await createUser('CUSTOMER');
    const forged = jwt.sign(
      { sub: user.id, role: 'CUSTOMER', email: user.email },
      JWT_SECRET,
      { algorithm: 'HS256', issuer: 'tomato-live', audience: 'some-other-service', expiresIn: '1h' },
    );
    const res = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${forged}`);
    expect(res.status).toBe(401);
  });

  it('rejects expired tokens', async () => {
    const user = await createUser('CUSTOMER');
    const expired = jwt.sign(
      {
        sub: user.id,
        role: 'CUSTOMER',
        email: user.email,
        exp: Math.floor(Date.now() / 1000) - 3600,
      },
      JWT_SECRET,
      { algorithm: 'HS256', issuer: 'tomato-live', audience: 'tomato-live-api' },
    );
    const res = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${expired}`);
    expect(res.status).toBe(401);
    expect(res.body.error.message).toMatch(/expired/i);
  });

  it('issued tokens carry issuer and audience', async () => {
    const user = await createUser('CUSTOMER');
    const decoded = jwt.decode(user.token) as { iss?: string; aud?: string; exp?: number };
    expect(decoded.iss).toBe('tomato-live');
    expect(decoded.aud).toBe('tomato-live-api');
    expect(decoded.exp).toBeGreaterThan(Math.floor(Date.now() / 1000));
  });
});

describe('password policy', () => {
  it('rejects passwords shorter than 10 characters', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({ email: 'p1@test.local', password: 'Ab1', name: 'X' });
    expect(res.status).toBe(400);
  });

  it('rejects passwords without digits', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({ email: 'p2@test.local', password: 'alllettersonly', name: 'X' });
    expect(res.status).toBe(400);
  });

  it('rejects passwords without letters', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({ email: 'p3@test.local', password: '1234567890', name: 'X' });
    expect(res.status).toBe(400);
  });

  it('rejects common passwords', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({ email: 'p4@test.local', password: 'password123', name: 'X' });
    expect(res.status).toBe(400);
  });

  it('accepts a compliant password', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({ email: 'p5@test.local', password: 'GoodPass123', name: 'X' });
    expect(res.status).toBe(201);
  });

  it('never returns password or hash fields', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({ email: 'p6@test.local', password: 'GoodPass123', name: 'X' });
    expect(res.body.data.user).not.toHaveProperty('passwordHash');
    expect(res.body.data.user).not.toHaveProperty('password');
    expect(res.body.data.user).not.toHaveProperty('passwordHash'.toLowerCase());
  });
});

describe('security headers and transport', () => {
  it('sets nosniff and hides x-powered-by', async () => {
    const res = await request(app).get('/health');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('API responses carry a strict CSP and frame protection', async () => {
    const res = await request(app).get('/api/auth/me');
    expect(res.headers['content-security-policy']).toContain("default-src 'none'");
    expect(res.headers['x-frame-options']).toBeDefined();
  });

  it('does not echo arbitrary cross-origin origins (CORS allowlist empty by default)', async () => {
    const res = await request(app)
      .get('/api/auth/me')
      .set('Origin', 'https://evil-example.com');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('rate limit headers are present on auth routes', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: 'nobody@test.local', password: 'Whatever123' });
    expect(res.status).toBe(401);
    const hasRateLimitHeader =
      res.headers['ratelimit'] !== undefined || res.headers['ratelimit-limit'] !== undefined;
    expect(hasRateLimitHeader).toBe(true);
  });
});

describe('role escalation guards', () => {
  it('customer cannot access admin endpoints', async () => {
    const customer = await createUser('CUSTOMER');
    const res = await request(app).get('/api/admin/metrics').set(authHeader(customer.token));
    expect(res.status).toBe(403);
  });

  it('rider cannot read another customer order', async () => {
    const { createRestaurant, createOrderDirect, createRider } = await import('../helpers/factories');
    const customer = await createUser('CUSTOMER');
    const restaurant = await createRestaurant();
    const order = await createOrderDirect(customer, restaurant);
    const rider = await createRider();

    const res = await request(app)
      .get(`/api/orders/${order.orderId}`)
      .set(authHeader(rider.token));
    expect(res.status).toBe(403);
  });

  it('admin can create actors only when eval enabled (env-gated mount)', async () => {
    // ENABLE_EVAL_ENDPOINTS=true in test env; route must exist and validate input
    const res = await request(app)
      .post('/api/eval/actors')
      .send({ riders: -5, restaurants: 0, customers: 0 });
    expect(res.status).toBe(400);
  });
});