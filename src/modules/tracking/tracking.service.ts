import { prisma } from '../../config/prisma';
import { redis } from '../../config/redis';
import { ForbiddenError, NotFoundError } from '../../shared/errors';
import { estimateEta } from './eta.service';
import type { Actor } from '../orders/order.service';
import type { GeoPoint } from './eta.service';

export interface RiderLocationSnapshot {
  lat: number;
  lng: number;
  recordedAt: string;
}

export interface TrackingSnapshot {
  order_id: string;
  status: string;
  payment_status: string;
  rider: {
    id: string;
    name: string;
    location: RiderLocationSnapshot | null;
  } | null;
  eta_minutes: number | null;
  timestamp: string;
}

export async function getRiderLocationFromRedis(riderId: string): Promise<RiderLocationSnapshot | null> {
  const key = `rider:location:${riderId}`;
  const hash = await redis.hgetall(key);
  if (!hash || !hash.lat || !hash.lng) {
    return null;
  }
  const lat = Number(hash.lat);
  const lng = Number(hash.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return null;
  }
  const ts = hash.ts ? Number(hash.ts) : Date.now();
  return { lat, lng, recordedAt: new Date(ts).toISOString() };
}

export async function computeOrderEta(orderId: string): Promise<number | null> {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      assignedRiderId: true,
      status: true,
      deliveryLat: true,
      deliveryLng: true,
    },
  });
  if (!order || !order.assignedRiderId) {
    return null;
  }
  if (order.deliveryLat === null || order.deliveryLng === null) {
    return null;
  }
  if (!['READY', 'PICKED_UP'].includes(order.status)) {
    return null;
  }

  const riderLocation = await getRiderLocationFromRedis(order.assignedRiderId);
  if (!riderLocation) {
    return null;
  }

  const destination: GeoPoint = {
    lat: Number(order.deliveryLat),
    lng: Number(order.deliveryLng),
  };

  const eta = estimateEta({ from: riderLocation, to: destination });
  return eta.totalMinutes;
}

export async function getTrackingSnapshot(orderId: string, actor: Actor): Promise<TrackingSnapshot> {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: {
      restaurant: { select: { userId: true } },
      assignedRider: { select: { id: true, name: true, userId: true } },
    },
  });
  if (!order) {
    throw new NotFoundError('Order');
  }

  if (actor.role !== 'ADMIN') {
    const allowed =
      (actor.role === 'CUSTOMER' && order.customerId === actor.id) ||
      (actor.role === 'RESTAURANT' && order.restaurant.userId === actor.id) ||
      (actor.role === 'RIDER' && order.assignedRider?.userId === actor.id);
    if (!allowed) {
      throw new ForbiddenError('You are not authorized to track this order');
    }
  }

  let riderLocation: RiderLocationSnapshot | null = null;
  if (order.assignedRider) {
    riderLocation = await getRiderLocationFromRedis(order.assignedRider.id);
  }

  let etaMinutes: number | null = null;
  if (riderLocation && order.deliveryLat !== null && order.deliveryLng !== null) {
    const eta = estimateEta({
      from: riderLocation,
      to: { lat: Number(order.deliveryLat), lng: Number(order.deliveryLng) },
    });
    etaMinutes = eta.totalMinutes;
  }

  return {
    order_id: order.id,
    status: order.status,
    payment_status: order.paymentStatus,
    rider: order.assignedRider
      ? {
          id: order.assignedRider.id,
          name: order.assignedRider.name,
          location: riderLocation,
        }
      : null,
    eta_minutes: etaMinutes,
    timestamp: new Date().toISOString(),
  };
}