import type { Server as HttpServer } from 'http';
import { Server, type Socket } from 'socket.io';
import { verifyToken } from '../modules/auth/auth.service';
import { prisma } from '../config/prisma';
import { onTrackingEvent, removeTrackingListener, type TrackingEvent } from './bus';
import { logger } from '../shared/logger';
import { isAllowedOrigin } from '../config/cors';
import type { UserRole } from '@prisma/client';

const CONNECTION_WINDOW_MS = 10_000;
const MAX_CONNECTIONS_PER_WINDOW = 30;
const connectionTimestamps = new Map<string, number[]>();

function isConnectionRateLimited(ip: string): boolean {
  const now = Date.now();
  const recent = (connectionTimestamps.get(ip) ?? []).filter((t) => now - t < CONNECTION_WINDOW_MS);
  recent.push(now);
  connectionTimestamps.set(ip, recent);
  if (connectionTimestamps.size > 10_000) {
    // Defensive bound on the tracking map itself.
    for (const [key, timestamps] of connectionTimestamps) {
      if (timestamps.every((t) => now - t >= CONNECTION_WINDOW_MS)) {
        connectionTimestamps.delete(key);
      }
    }
  }
  return recent.length > MAX_CONNECTIONS_PER_WINDOW;
}

interface AuthedSocketData {
  userId: string;
  role: UserRole;
}

type AuthedSocket = Socket & { data: AuthedSocketData };

let io: Server | null = null;

export function getIo(): Server | null {
  return io;
}

async function canTrackOrder(userId: string, role: UserRole, orderId: string): Promise<boolean> {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: {
      restaurant: { select: { userId: true } },
      assignedRider: { select: { userId: true } },
    },
  });
  if (!order) return false;
  if (role === 'ADMIN') return true;
  if (role === 'CUSTOMER') return order.customerId === userId;
  if (role === 'RESTAURANT') return order.restaurant.userId === userId;
  if (role === 'RIDER') return order.assignedRider?.userId === userId;
  return false;
}

function handleTrackingEvent(event: TrackingEvent): void {
  if (!io) return;
  io.to(`order:${event.order_id}`).emit(event.type, event);
}

export function initRealtime(httpServer: HttpServer): { close: () => Promise<void> } {
  io = new Server(httpServer, {
    path: '/socket.io',
    cors: {
      origin: (
        requestOrigin: string | undefined,
        callback: (err: Error | null, value: boolean) => void,
      ) => {
        callback(null, isAllowedOrigin(requestOrigin));
      },
      methods: ['GET', 'POST'],
    },
  });

  io.use((socket, next) => {
    const ip = socket.handshake.address || 'unknown';
    if (isConnectionRateLimited(ip)) {
      next(new Error('Too many connection attempts'));
      return;
    }
    const token =
      (socket.handshake.auth?.token as string | undefined) ??
      (socket.handshake.query?.token as string | undefined);
    if (!token) {
      next(new Error('Authentication required'));
      return;
    }
    try {
      const payload = verifyToken(token);
      (socket as AuthedSocket).data = { userId: payload.sub, role: payload.role };
      next();
    } catch {
      next(new Error('Invalid or expired token'));
    }
  });

  io.on('connection', (socket) => {
    const authed = socket as AuthedSocket;

    socket.on('track_order', async (payload: { orderId?: string }, ack?: (res: unknown) => void) => {
      const orderId = payload?.orderId;
      if (!orderId || typeof orderId !== 'string') {
        socket.emit('error_event', { message: 'orderId is required' });
        ack?.({ ok: false, error: 'orderId is required' });
        return;
      }
      try {
        const allowed = await canTrackOrder(authed.data.userId, authed.data.role, orderId);
        if (!allowed) {
          socket.emit('error_event', { message: 'Not authorized to track this order' });
          ack?.({ ok: false, error: 'Not authorized to track this order' });
          return;
        }
        socket.join(`order:${orderId}`);
        ack?.({ ok: true });
      } catch (err) {
        logger.error({ err }, 'track_order failed');
        socket.emit('error_event', { message: 'Internal error' });
        ack?.({ ok: false, error: 'Internal error' });
      }
    });

    socket.on('untrack_order', (payload: { orderId?: string }) => {
      if (payload?.orderId) {
        socket.leave(`order:${payload.orderId}`);
      }
    });
  });

  onTrackingEvent(handleTrackingEvent);

  return {
    close: async () => {
      removeTrackingListener(handleTrackingEvent);
      if (io) {
        await io.close();
        io = null;
      }
    },
  };
}