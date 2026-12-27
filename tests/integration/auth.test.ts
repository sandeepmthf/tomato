import request from 'supertest';
import { createApp } from '../../src/app';
import { resetState } from '../helpers/db';
import { createUser, createAdmin, authHeader } from '../helpers/factories';

const app = createApp();

beforeEach(async () => {
  await resetState();
});

describe('POST /api/auth/register', () => {
  it('registers a customer and returns a JWT', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({
        email: 'newcustomer@test.local',
        password: 'SuperSecret123',
        name: 'New Customer',
      });

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data.user.email).toBe('newcustomer@test.local');
    expect(res.body.data.user.role).toBe('CUSTOMER');
    expect(res.body.data.tokens.accessToken).toBeDefined();
    expect(res.body.data.user.passwordHash).toBeUndefined();
    expect(res.body.data.user.password).toBeUndefined();
  });

  it('rejects duplicate email', async () => {
    await createUser('CUSTOMER', { email: 'dup@test.local' });
    const res = await request(app)
      .post('/api/auth/register')
      .send({ email: 'dup@test.local', password: 'SuperSecret123', name: 'Dup' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CONFLICT');
  });

  it('rejects weak password', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({ email: 'weak@test.local', password: 'short', name: 'Weak' });
    expect(res.status).toBe(400);
  });

  it('does not allow registering as ADMIN', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({ email: 'evil@test.local', password: 'SuperSecret123', name: 'Evil', role: 'ADMIN' });
    expect(res.status).toBe(400);
  });
});

describe('POST /api/auth/login', () => {
  it('logs in with correct credentials', async () => {
    const user = await createUser('CUSTOMER', { email: 'login@test.local' });
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: 'login@test.local', password: user.password });
    expect(res.status).toBe(200);
    expect(res.body.data.tokens.accessToken).toBeDefined();
  });

  it('rejects wrong password with 401', async () => {
    await createUser('CUSTOMER', { email: 'wrongpw@test.local' });
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: 'wrongpw@test.local', password: 'WrongPassword999' });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });

  it('rejects unknown email with 401 (no user enumeration)', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: 'ghost@test.local', password: 'Whoever123!' });
    expect(res.status).toBe(401);
  });
});

describe('protected routes', () => {
  it('rejects missing JWT', async () => {
    const res = await request(app).get('/api/auth/me');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });

  it('rejects malformed Authorization header', async () => {
    const res = await request(app).get('/api/auth/me').set('Authorization', 'Token abc');
    expect(res.status).toBe(401);
  });

  it('rejects invalid JWT', async () => {
    const res = await request(app)
      .get('/api/auth/me')
      .set('Authorization', 'Bearer not.a.valid.token');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });

  it('rejects JWT signed with a different secret', async () => {
    const jwt = require('jsonwebtoken');
    const forged = jwt.sign({ sub: 'x', role: 'ADMIN', email: 'x@x.local' }, 'another-secret-at-least-32-chars!');
    const res = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${forged}`);
    expect(res.status).toBe(401);
  });

  it('returns the authenticated user on /me', async () => {
    const user = await createUser('CUSTOMER');
    const res = await request(app).get('/api/auth/me').set(authHeader(user.token));
    expect(res.status).toBe(200);
    expect(res.body.data.user.id).toBe(user.id);
  });

  it('enforces role authorization (customer hitting restaurant-only route)', async () => {
    const customer = await createUser('CUSTOMER');
    const res = await request(app)
      .post('/api/restaurants')
      .set(authHeader(customer.token))
      .send({
        userId: customer.id,
        name: 'Nope',
        address: 'Nowhere',
        latitude: 28.6,
        longitude: 77.2,
      });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });

  it('admin can access admin-only evaluation surface', async () => {
    const admin = await createAdmin();
    const res = await request(app)
      .post('/api/eval/actors')
      .set(authHeader(admin.token))
      .send({ riders: 0, restaurants: 0, customers: 1 });
    expect(res.status).toBe(201);
    expect(res.body.customers).toHaveLength(1);
  });
});

describe('404 handling', () => {
  it('returns structured error for unknown route', async () => {
    const res = await request(app).get('/api/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });
});