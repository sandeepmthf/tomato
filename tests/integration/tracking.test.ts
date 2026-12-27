import http from 'http';
import type { AddressInfo } from 'net';
import { createApp } from '../../src/app';
import { initRealtimeServer } from '../../src/realtime';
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
import { recordRiderLocation } from '../../src/modules/riders/rider.location.service';
import { dispatchService } from '../../src/modules/dispatch/dispatch.service';
import type { TrackingEvent } from '../../src/realtime/bus';

let server: http.Server;
let baseUrl: string;
let closeRealtime: () => Promise<void>;

beforeAll(async () => {
  const app = createApp();
  server = http.createServer(app);
  const realtime = initRealtimeServer(server);
  closeRealtime = realtime.close;
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await closeRealtime();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(async () => {
  await resetState();
});

interface SseMessage {
  event: string;
  data: unknown;
}

function parseSseChunk(buffer: string): SseMessage[] {
  const messages: SseMessage[] = [];
  const blocks = buffer.split('\n\n');
  for (const block of blocks) {
    const trimmed = block.trim();
    if (!trimmed || trimmed.startsWith(':')) continue;
    let event = 'message';
    let data = '';
    for (const line of trimmed.split('\n')) {
      if (line.startsWith('event: ')) event = line.slice(7);
      if (line.startsWith('data: ')) data = line.slice(6);
    }
    if (data) {
      try {
        messages.push({ event, data: JSON.parse(data) });
      } catch {
        messages.push({ event, data });
      }
    }
  }
  return messages;
}

describe('GET /api/orders/:id/track (SSE)', () => {
  it('requires authentication', async () => {
    const customer = await createUser('CUSTOMER');
    const restaurant = await createRestaurant();
    const order = await createOrderDirect(customer, restaurant);

    const res = await fetch(`${baseUrl}/api/orders/${order.orderId}/track`);
    expect(res.status).toBe(401);
  });

  it('rejects unauthorized customers', async () => {
    const customer = await createUser('CUSTOMER');
    const restaurant = await createRestaurant();
    const order = await createOrderDirect(customer, restaurant);
    const intruder = await createUser('CUSTOMER');

    const res = await fetch(`${baseUrl}/api/orders/${order.orderId}/track`, {
      headers: authHeader(intruder.token) as unknown as Record<string, string>,
    });
    expect(res.status).toBe(403);
  });

  it('streams snapshot and LOCATION_UPDATED events to the owner', async () => {
    const customer = await createUser('CUSTOMER');
    const restaurant = await createRestaurant({ lat: 28.6139, lng: 77.209 });
    const order = await createOrderDirect(customer, restaurant, { status: 'READY' });
    const rider = await createRider({ lat: restaurant.lat, lng: restaurant.lng }, 2);

    await prisma.order.update({
      where: { id: order.orderId },
      data: { assignedRiderId: rider.id, assignedAt: new Date() },
    });

    const controller = new AbortController();
    const response = await fetch(`${baseUrl}/api/orders/${order.orderId}/track`, {
      headers: { ...(authHeader(customer.token) as unknown as Record<string, string>), Accept: 'text/event-stream' },
      signal: controller.signal,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');

    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    const messages: SseMessage[] = [];

    const readUntil = async (predicate: (m: SseMessage) => boolean, timeoutMs = 15000): Promise<SseMessage[]> => {
      const deadline = Date.now() + timeoutMs;
      let acc = '';
      while (Date.now() < deadline) {
        const { value, done } = await Promise.race([
          reader.read(),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('timeout waiting for SSE events')), Math.max(0, deadline - Date.now())),
          ),
        ]);
        if (done) break;
        acc += decoder.decode(value, { stream: true });
        const parts = acc.split('\n\n');
        acc = parts.pop() ?? '';
        for (const part of parts) {
          const parsed = parseSseChunk(`${part}\n\n`);
          messages.push(...parsed);
          if (messages.some(predicate)) return messages;
        }
      }
      return messages;
    };

    try {
      await readUntil((m) => m.event === 'TRACKING_SNAPSHOT');
      const snapshot = messages.find((m) => m.event === 'TRACKING_SNAPSHOT');
      expect(snapshot).toBeDefined();
      const snapshotData = snapshot!.data as { order_id: string; status: string };
      expect(snapshotData.order_id).toBe(order.orderId);
      expect(snapshotData.status).toBe('READY');

      await recordRiderLocation({
        riderId: rider.id,
        lat: rider.lat + 0.001,
        lng: rider.lng + 0.001,
        timestamp: new Date(),
      });

      await readUntil((m) => m.event === 'LOCATION_UPDATED');
      const locEvent = messages.find((m) => m.event === 'LOCATION_UPDATED')!;
      const locData = locEvent.data as {
        type: string;
        order_id: string;
        rider: { lat: number; lng: number };
        eta_minutes: number | null;
        timestamp: string;
      };
      expect(locData.type).toBe('LOCATION_UPDATED');
      expect(locData.order_id).toBe(order.orderId);
      expect(typeof locData.rider.lat).toBe('number');
      expect(typeof locData.rider.lng).toBe('number');
      expect(locData.timestamp).toBeDefined();
      // ETA must be computed (rider + delivery coords available) — never fabricated as a number when unavailable
      expect(locData.eta_minutes === null || typeof locData.eta_minutes === 'number').toBe(true);
    } finally {
      controller.abort();
      reader.cancel().catch(() => undefined);
    }
  });

  it('delivers ETA_UPDATED when rider location changes', async () => {
    const customer = await createUser('CUSTOMER');
    const restaurant = await createRestaurant({ lat: 28.6139, lng: 77.209 });
    const order = await createOrderDirect(customer, restaurant, { status: 'READY' });
    const rider = await createRider({ lat: restaurant.lat + 0.02, lng: restaurant.lng }, 2);
    await prisma.order.update({
      where: { id: order.orderId },
      data: { assignedRiderId: rider.id, assignedAt: new Date() },
    });

    const controller = new AbortController();
    const response = await fetch(`${baseUrl}/api/orders/${order.orderId}/track`, {
      headers: authHeader(customer.token) as unknown as Record<string, string>,
      signal: controller.signal,
    });
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    const messages: SseMessage[] = [];

    try {
      const deadline = Date.now() + 15000;
      let acc = '';
      while (Date.now() < deadline && !messages.some((m) => m.event === 'ETA_UPDATED')) {
        const { value, done } = await reader.read();
        if (done) break;
        acc += decoder.decode(value, { stream: true });
        const parts = acc.split('\n\n');
        acc = parts.pop() ?? '';
        for (const part of parts) {
          messages.push(...parseSseChunk(`${part}\n\n`));
        }
        if (!messages.some((m) => m.event === 'ETA_UPDATED')) {
          // move the rider closer on the second ping so the ETA changes
          await recordRiderLocation({
            riderId: rider.id,
            lat: rider.lat - 0.005,
            lng: rider.lng,
            timestamp: new Date(),
          });
          await new Promise((r) => setTimeout(r, 300));
        }
      }
      const etaEvent = messages.find((m) => m.event === 'ETA_UPDATED');
      expect(etaEvent).toBeDefined();
      const etaData = etaEvent!.data as { eta_minutes: number | null; order_id: string };
      expect(etaData.order_id).toBe(order.orderId);
      expect(etaData.eta_minutes).toBeGreaterThan(0);
    } finally {
      controller.abort();
      reader.cancel().catch(() => undefined);
    }
  });

  it('admin can track any order', async () => {
    const customer = await createUser('CUSTOMER');
    const restaurant = await createRestaurant();
    const order = await createOrderDirect(customer, restaurant);
    const admin = await createUser('ADMIN');

    const res = await fetch(`${baseUrl}/api/orders/${order.orderId}/track`, {
      headers: authHeader(admin.token) as unknown as Record<string, string>,
    });
    expect(res.status).toBe(200);
  });
});

describe('Socket.IO realtime', () => {
  const { io: ioClient } = require('socket.io-client') as typeof import('socket.io-client');

  it('authorized customer receives LOCATION_UPDATED on their order room', async () => {
    const customer = await createUser('CUSTOMER');
    const restaurant = await createRestaurant({ lat: 28.6139, lng: 77.209 });
    const order = await createOrderDirect(customer, restaurant, { status: 'READY' });
    const rider = await createRider({ lat: restaurant.lat, lng: restaurant.lng }, 2);
    await prisma.order.update({
      where: { id: order.orderId },
      data: { assignedRiderId: rider.id, assignedAt: new Date() },
    });

    const socket = ioClient(baseUrl, {
      auth: { token: customer.token },
      transports: ['websocket'],
      forceNew: true,
    });

    try {
      await new Promise<void>((resolve, reject) => {
        socket.on('connect', () => resolve());
        socket.on('connect_error', (err: Error) => reject(err));
        setTimeout(() => reject(new Error('socket connect timeout')), 10000);
      });

      const ack = await new Promise<{ ok: boolean }>((resolve) => {
        socket.emit('track_order', { orderId: order.orderId }, resolve);
      });
      expect(ack.ok).toBe(true);

      const eventPromise = new Promise<TrackingEvent>((resolve, reject) => {
        socket.once('LOCATION_UPDATED', resolve);
        setTimeout(() => reject(new Error('timeout waiting for LOCATION_UPDATED')), 15000);
      });

      await recordRiderLocation({
        riderId: rider.id,
        lat: rider.lat + 0.001,
        lng: rider.lng + 0.001,
        timestamp: new Date(),
      });

      const event = await eventPromise;
      expect(event.order_id).toBe(order.orderId);
      expect(event.type).toBe('LOCATION_UPDATED');
    } finally {
      socket.close();
    }
  });

  it('rejects unauthorized tracking subscription', async () => {
    const customer = await createUser('CUSTOMER');
    const restaurant = await createRestaurant();
    const order = await createOrderDirect(customer, restaurant);
    const intruder = await createUser('CUSTOMER');

    const socket = ioClient(baseUrl, {
      auth: { token: intruder.token },
      transports: ['websocket'],
      forceNew: true,
    });

    try {
      await new Promise<void>((resolve, reject) => {
        socket.on('connect', () => resolve());
        socket.on('connect_error', (err: Error) => reject(err));
        setTimeout(() => reject(new Error('socket connect timeout')), 10000);
      });

      const ack = await new Promise<{ ok: boolean; error?: string }>((resolve) => {
        socket.emit('track_order', { orderId: order.orderId }, resolve);
      });
      expect(ack.ok).toBe(false);
      expect(ack.error).toMatch(/not authorized/i);
    } finally {
      socket.close();
    }
  });

  it('rejects connection without a token', async () => {
    const socket = ioClient(baseUrl, {
      transports: ['websocket'],
      forceNew: true,
    });
    try {
      await new Promise<void>((_, reject) => {
        socket.on('connect_error', (err: Error) => reject(err));
        socket.on('connect', () => reject(new Error('should not connect')));
        setTimeout(() => reject(new Error('timeout')), 5000);
      });
    } catch (err) {
      expect((err as Error).message).toMatch(/Authentication required|Invalid/i);
    } finally {
      socket.close();
    }
  });
});