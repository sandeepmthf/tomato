import { EventEmitter } from 'events';
import { redis, redisSub } from '../config/redis';
import { logger } from '../shared/logger';

export const REALTIME_CHANNEL = 'tomato:realtime:events';

export interface LocationUpdatedEvent {
  type: 'LOCATION_UPDATED';
  order_id: string;
  rider: { lat: number; lng: number };
  eta_minutes: number | null;
  timestamp: string;
}

export interface OrderStatusChangedEvent {
  type: 'ORDER_STATUS_CHANGED';
  order_id: string;
  status: string;
  timestamp: string;
}

export interface EtaUpdatedEvent {
  type: 'ETA_UPDATED';
  order_id: string;
  eta_minutes: number | null;
  rider: { lat: number; lng: number } | null;
  timestamp: string;
}

export interface AssignmentChangedEvent {
  type: 'ASSIGNMENT_CHANGED';
  order_id: string;
  rider: { id: string; name: string; lat: number | null; lng: number | null } | null;
  timestamp: string;
}

export type TrackingEvent =
  | LocationUpdatedEvent
  | OrderStatusChangedEvent
  | EtaUpdatedEvent
  | AssignmentChangedEvent;

type EventHandler = (event: TrackingEvent) => void;

const localBus = new EventEmitter();
localBus.setMaxListeners(200);

let subscribed = false;

export function publishTrackingEvent(event: TrackingEvent): void {
  redis
    .publish(REALTIME_CHANNEL, JSON.stringify(event))
    .catch((err: Error) => logger.error({ err }, 'Failed to publish realtime event'));
}

export function onTrackingEvent(handler: EventHandler): void {
  localBus.on('event', handler);
}

export function removeTrackingListener(handler: EventHandler): void {
  localBus.off('event', handler);
}

export function startRealtimeBus(): void {
  if (subscribed) return;
  subscribed = true;

  redisSub.subscribe(REALTIME_CHANNEL).catch((err: Error) => {
    logger.error({ err }, 'Failed to subscribe to realtime channel');
  });

  redisSub.on('message', (channel: string, message: string) => {
    if (channel !== REALTIME_CHANNEL) return;
    try {
      const event = JSON.parse(message) as TrackingEvent;
      localBus.emit('event', event);
    } catch (err) {
      logger.error({ err }, 'Failed to parse realtime event');
    }
  });
}