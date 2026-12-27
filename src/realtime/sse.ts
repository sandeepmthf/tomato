import type { Response } from 'express';
import { onTrackingEvent, removeTrackingListener, type TrackingEvent } from './bus';
import { logger } from '../shared/logger';

interface SseClient {
  orderId: string;
  res: Response;
}

const clients = new Map<string, Set<SseClient>>();

function handler(event: TrackingEvent): void {
  const set = clients.get(event.order_id);
  if (!set || set.size === 0) return;
  const payload = `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
  for (const client of set) {
    try {
      client.res.write(payload);
    } catch (err) {
      logger.warn({ err, orderId: event.order_id }, 'Failed to write SSE event');
    }
  }
}

let started = false;

export function addSseClient(orderId: string, res: Response): () => void {
  if (!started) {
    started = true;
    onTrackingEvent(handler);
  }
  let set = clients.get(orderId);
  if (!set) {
    set = new Set();
    clients.set(orderId, set);
  }
  const client: SseClient = { orderId, res };
  set.add(client);

  return () => {
    const current = clients.get(orderId);
    if (current) {
      current.delete(client);
      if (current.size === 0) {
        clients.delete(orderId);
      }
    }
  };
}

export function activeSseClientCount(): number {
  let total = 0;
  for (const set of clients.values()) total += set.size;
  return total;
}