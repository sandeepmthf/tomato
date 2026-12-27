import { redis } from '../../config/redis';
import { env } from '../../config';
import { logger } from '../../shared/logger';
import { prisma } from '../../config/prisma';
import { publishTrackingEvent } from '../../realtime/bus';
import { estimateEta } from '../tracking/eta.service';
import type { GeoPoint } from '../tracking/eta.service';

export const RIDER_GEO_KEY = 'riders:locations';
export const LAST_SEEN_PREFIX = 'rider:lastseen:';
export const LOCATION_HASH_PREFIX = 'rider:location:';
export const ETA_CACHE_PREFIX = 'order:eta:';

const LOCATION_PERSIST_SAMPLE_MS = 60_000;

export interface RiderPing {
  riderId: string;
  lat: number;
  lng: number;
  timestamp: Date;
}

export async function recordRiderLocation(ping: RiderPing): Promise<void> {
  const { riderId, lat, lng, timestamp } = ping;
  const tsMs = timestamp.getTime();
  const lastSeenKey = `${LAST_SEEN_PREFIX}${riderId}`;
  const locationKey = `${LOCATION_HASH_PREFIX}${riderId}`;

  const wasPresent = await redis.exists(lastSeenKey);

  const pipeline = redis.pipeline();
  pipeline.geoadd(RIDER_GEO_KEY, lng, lat, riderId);
  pipeline.hset(locationKey, {
    lat: String(lat),
    lng: String(lng),
    ts: String(tsMs),
  });
  pipeline.expire(locationKey, env.RIDER_LOCATION_TTL_SECONDS);
  pipeline.set(lastSeenKey, String(tsMs), 'EX', env.RIDER_LOCATION_TTL_SECONDS);
  await pipeline.exec();

  if (!wasPresent) {
    await prisma.rider.updateMany({
      where: { id: riderId, status: { not: 'ONLINE' } },
      data: { status: 'ONLINE' },
    });
  }

  void samplePersistLocation(ping);
  void publishRiderEvents(ping);
}

async function samplePersistLocation(ping: RiderPing): Promise<void> {
  try {
    const locationKey = `${LOCATION_HASH_PREFIX}${ping.riderId}`;
    const lastPersisted = await redis.hget(locationKey, 'lastPersisted');
    const now = Date.now();
    if (lastPersisted && now - Number(lastPersisted) < LOCATION_PERSIST_SAMPLE_MS) {
      return;
    }
    await redis.hset(locationKey, 'lastPersisted', String(now));
    await prisma.riderLocation.create({
      data: {
        riderId: ping.riderId,
        latitude: ping.lat,
        longitude: ping.lng,
        recordedAt: ping.timestamp,
      },
    });
  } catch (err) {
    logger.warn({ err, riderId: ping.riderId }, 'Sampled location persist failed (non-fatal)');
  }
}

async function publishRiderEvents(ping: RiderPing): Promise<void> {
  try {
    const activeOrders = await prisma.order.findMany({
      where: {
        assignedRiderId: ping.riderId,
        status: { in: ['READY', 'PICKED_UP'] },
      },
      select: { id: true, deliveryLat: true, deliveryLng: true },
    });
    if (activeOrders.length === 0) return;

    const riderPoint: GeoPoint = { lat: ping.lat, lng: ping.lng };
    const timestamp = new Date().toISOString();

    for (const order of activeOrders) {
      let etaMinutes: number | null = null;
      if (order.deliveryLat !== null && order.deliveryLng !== null) {
        const eta = estimateEta({
          from: riderPoint,
          to: { lat: Number(order.deliveryLat), lng: Number(order.deliveryLng) },
        });
        etaMinutes = eta.totalMinutes;

        const etaKey = `${ETA_CACHE_PREFIX}${order.id}`;
        const previous = await redis.get(etaKey);
        if (previous === null || Number(previous) !== etaMinutes) {
          await redis.set(etaKey, String(etaMinutes), 'EX', 3600);
          publishTrackingEvent({
            type: 'ETA_UPDATED',
            order_id: order.id,
            eta_minutes: etaMinutes,
            rider: { lat: ping.lat, lng: ping.lng },
            timestamp,
          });
        }
      }

      publishTrackingEvent({
        type: 'LOCATION_UPDATED',
        order_id: order.id,
        rider: { lat: ping.lat, lng: ping.lng },
        eta_minutes: etaMinutes,
        timestamp,
      });
    }
  } catch (err) {
    logger.warn({ err, riderId: ping.riderId }, 'Failed to publish rider location events');
  }
}

export interface NearbyRider {
  riderId: string;
  distanceMeters: number;
}

export async function findNearbyRiders(
  lat: number,
  lng: number,
  radiusMeters = env.RIDER_RADIUS_METERS,
  count = env.MAX_DISPATCH_CANDIDATES,
): Promise<NearbyRider[]> {
  const raw = (await redis.call(
    'GEOSEARCH',
    RIDER_GEO_KEY,
    'FROMLONLAT',
    String(lng),
    String(lat),
    'BYRADIUS',
    String(radiusMeters),
    'm',
    'ASC',
    'COUNT',
    String(count),
    'WITHDIST',
  )) as Array<string | number | Array<string | number>> | null;

  if (!raw || raw.length === 0) {
    return [];
  }

  const riders: NearbyRider[] = [];
  // ioredis may deliver WITHDIST results as nested [member, distance] pairs
  // or as a flat [member, distance, member, distance, ...] array; handle both.
  for (const entry of raw) {
    if (Array.isArray(entry) && entry.length >= 2) {
      riders.push({ riderId: String(entry[0]), distanceMeters: Number(entry[1]) });
    }
  }
  if (riders.length === 0) {
    for (let i = 0; i + 1 < raw.length; i += 2) {
      const memberId = raw[i];
      const distance = raw[i + 1];
      if (typeof memberId === 'string') {
        riders.push({ riderId: memberId, distanceMeters: Number(distance) });
      }
    }
  }
  return riders;
}

export async function isRiderFresh(riderId: string): Promise<boolean> {
  const ts = await redis.get(`${LAST_SEEN_PREFIX}${riderId}`);
  if (!ts) return false;
  const ageMs = Date.now() - Number(ts);
  return Number.isFinite(ageMs) && ageMs <= env.RIDER_OFFLINE_SECONDS * 1000;
}

/**
 * Batched freshness check: one Redis round-trip for all candidates.
 */
export async function areRidersFresh(riderIds: string[]): Promise<Map<string, boolean>> {
  const result = new Map<string, boolean>();
  if (riderIds.length === 0) return result;

  const pipeline = redis.pipeline();
  for (const riderId of riderIds) {
    pipeline.get(`${LAST_SEEN_PREFIX}${riderId}`);
  }
  const entries = (await pipeline.exec()) as Array<[Error | null, string | null]>;

  const cutoff = Date.now() - env.RIDER_OFFLINE_SECONDS * 1000;
  riderIds.forEach((riderId, index) => {
    const entry = entries[index];
    const ts = entry?.[1];
    const fresh = !entry?.[0] && ts !== null && ts !== undefined && Number(ts) >= cutoff;
    result.set(riderId, fresh);
  });
  return result;
}

export async function detectOfflineRiders(): Promise<number> {
  const onlineRiders = await prisma.rider.findMany({
    where: { status: 'ONLINE', isActive: true },
    select: { id: true },
  });
  if (onlineRiders.length === 0) return 0;

  const pipeline = redis.pipeline();
  for (const rider of onlineRiders) {
    pipeline.get(`${LAST_SEEN_PREFIX}${rider.id}`);
  }
  const results = (await pipeline.exec()) as Array<[Error | null, string | null]>;

  const staleIds: string[] = [];
  const cutoff = Date.now() - env.RIDER_OFFLINE_SECONDS * 1000;
  onlineRiders.forEach((rider, index) => {
    const entry = results[index];
    const ts = entry?.[1];
    if (!ts || !entry || entry[0] || Number(ts) < cutoff) {
      staleIds.push(rider.id);
    }
  });

  if (staleIds.length === 0) return 0;

  const result = await prisma.rider.updateMany({
    where: { id: { in: staleIds }, status: 'ONLINE' },
    data: { status: 'OFFLINE' },
  });
  if (result.count > 0) {
    logger.info({ count: result.count }, 'Marked stale riders offline');
  }
  return result.count;
}