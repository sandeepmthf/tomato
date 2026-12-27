import { Request, Response, NextFunction } from 'express';
import { verifyToken } from '../auth/auth.service';
import { getTrackingSnapshot } from './tracking.service';
import { addSseClient } from '../../realtime/sse';
import { UnauthorizedError } from '../../shared/errors';
import { prisma } from '../../config/prisma';
import type { UserRole } from '@prisma/client';

const TERMINAL_STATUSES = new Set(['DELIVERED', 'CANCELLED']);

export async function trackHandler(req: Request, res: Response, next: NextFunction) {
  try {
    const header = req.headers.authorization;
    let token: string | undefined;
    if (header && header.startsWith('Bearer ')) {
      token = header.slice(7);
    } else if (typeof req.query.token === 'string') {
      token = req.query.token;
    }
    if (!token) {
      throw new UnauthorizedError('Missing token (Authorization header or ?token= query parameter)');
    }

    let payload;
    try {
      payload = verifyToken(token);
    } catch {
      throw new UnauthorizedError('Invalid or expired token');
    }

    const actor = { id: payload.sub, role: payload.role as UserRole };
    const snapshot = await getTrackingSnapshot(req.params.id as string, actor);

    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(`event: TRACKING_SNAPSHOT\ndata: ${JSON.stringify(snapshot)}\n\n`);

    const removeClient = addSseClient(snapshot.order_id, res);

    const heartbeat = setInterval(() => {
      try {
        res.write(': heartbeat\n\n');
      } catch {
        // client disconnected; close handler will clean up
      }
    }, 25000);
    heartbeat.unref();

    const checkTerminal = setInterval(async () => {
      try {
        const order = await prisma.order.findUnique({
          where: { id: snapshot.order_id },
          select: { status: true },
        });
        if (order && TERMINAL_STATUSES.has(order.status)) {
          res.write(
            `event: ORDER_TERMINAL\ndata: ${JSON.stringify({ order_id: snapshot.order_id, status: order.status, timestamp: new Date().toISOString() })}\n\n`,
          );
          cleanup();
        }
      } catch {
        // ignore transient DB errors; next tick retries
      }
    }, 5000);
    checkTerminal.unref();

    let closed = false;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      clearInterval(checkTerminal);
      removeClient();
      res.end();
    };

    req.on('close', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);
  } catch (err) {
    next(err);
  }
}