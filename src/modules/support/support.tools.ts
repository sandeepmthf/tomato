import { prisma } from '../../config/prisma';
import { getRiderLocationFromRedis, computeOrderEta } from '../tracking/tracking.service';
import { ForbiddenError, NotFoundError } from '../../shared/errors';
import type { OrderStatus } from '@prisma/client';

export interface ToolResult<T> {
  ok: boolean;
  data?: T;
  error?: string;
}

export interface OrderStatusToolData {
  orderId: string;
  status: OrderStatus;
  paymentStatus: string;
  total: number;
  currency: string;
  restaurantName: string;
  itemCount: number;
  placedAt: string | null;
  readyAt: string | null;
  pickedUpAt: string | null;
  deliveredAt: string | null;
  cancelledAt: string | null;
  createdAt: string;
}

export interface RiderLocationToolData {
  orderId: string;
  assigned: boolean;
  rider: { id: string; name: string } | null;
  location: { lat: number; lng: number; recordedAt: string } | null;
}

export interface EtaToolData {
  orderId: string;
  etaMinutes: number | null;
  reason: string;
}

export interface TimelineEntry {
  status: OrderStatus;
  at: string | null;
  reason: string | null;
}

export interface TimelineToolData {
  orderId: string;
  timeline: TimelineEntry[];
}

export type DelayReason =
  | 'RESTAURANT_PREPARATION'
  | 'RIDER_UNAVAILABLE'
  | 'RIDER_DELAY'
  | 'HIGH_DEMAND'
  | 'LOCATION_ISSUE'
  | 'UNKNOWN'
  | 'NOT_APPLICABLE';

export async function assertOrderOwnership(orderId: string, userId: string, role: string): Promise<void> {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: { customerId: true },
  });
  if (!order) {
    throw new NotFoundError('Order');
  }
  if (role !== 'ADMIN' && order.customerId !== userId) {
    throw new ForbiddenError('You do not own this order');
  }
}

export const supportTools = {
  async getOrderStatus(orderId: string, userId: string, role: string): Promise<ToolResult<OrderStatusToolData>> {
    await assertOrderOwnership(orderId, userId, role);
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      include: {
        restaurant: { select: { name: true } },
        _count: { select: { items: true } },
      },
    });
    if (!order) {
      return { ok: false, error: 'Order not found' };
    }
    return {
      ok: true,
      data: {
        orderId: order.id,
        status: order.status,
        paymentStatus: order.paymentStatus,
        total: Number(order.total),
        currency: order.currency,
        restaurantName: order.restaurant.name,
        itemCount: order._count.items,
        placedAt: order.placedAt?.toISOString() ?? null,
        readyAt: order.readyAt?.toISOString() ?? null,
        pickedUpAt: order.pickedUpAt?.toISOString() ?? null,
        deliveredAt: order.deliveredAt?.toISOString() ?? null,
        cancelledAt: order.cancelledAt?.toISOString() ?? null,
        createdAt: order.createdAt.toISOString(),
      },
    };
  },

  async getRiderLocation(orderId: string, userId: string, role: string): Promise<ToolResult<RiderLocationToolData>> {
    await assertOrderOwnership(orderId, userId, role);
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      include: { assignedRider: { select: { id: true, name: true } } },
    });
    if (!order) {
      return { ok: false, error: 'Order not found' };
    }
    if (!order.assignedRider) {
      return { ok: true, data: { orderId, assigned: false, rider: null, location: null } };
    }
    const location = await getRiderLocationFromRedis(order.assignedRider.id);
    return {
      ok: true,
      data: {
        orderId,
        assigned: true,
        rider: { id: order.assignedRider.id, name: order.assignedRider.name },
        location,
      },
    };
  },

  async getEstimatedDeliveryTime(orderId: string, userId: string, role: string): Promise<ToolResult<EtaToolData>> {
    await assertOrderOwnership(orderId, userId, role);
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      select: { id: true, status: true, assignedRiderId: true, deliveryLat: true, deliveryLng: true },
    });
    if (!order) {
      return { ok: false, error: 'Order not found' };
    }
    const etaMinutes = await computeOrderEta(order.id);
    let reason = 'ETA computed from rider location and delivery address';
    if (etaMinutes === null) {
      if (!order.assignedRiderId) {
        reason = 'No rider assigned yet';
      } else if (order.deliveryLat === null || order.deliveryLng === null) {
        reason = 'Delivery address coordinates unavailable';
      } else {
        reason = 'Rider location unavailable';
      }
    }
    return { ok: true, data: { orderId: order.id, etaMinutes, reason } };
  },

  async getOrderTimeline(orderId: string, userId: string, role: string): Promise<ToolResult<TimelineToolData>> {
    await assertOrderOwnership(orderId, userId, role);
    const history = await prisma.orderStatusHistory.findMany({
      where: { orderId },
      orderBy: { createdAt: 'asc' },
      select: { toStatus: true, createdAt: true, reason: true },
    });
    if (history.length === 0) {
      return { ok: false, error: 'Order not found or has no history' };
    }
    return {
      ok: true,
      data: {
        orderId,
        timeline: history.map((h) => ({
          status: h.toStatus,
          at: h.createdAt.toISOString(),
          reason: h.reason,
        })),
      },
    };
  },

  async classifyDelayReason(orderId: string): Promise<ToolResult<{ reason: DelayReason; detail: string }>> {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      include: {
        offers: { select: { status: true, expiresAt: true, offeredAt: true } },
      },
    });
    if (!order) {
      return { ok: false, error: 'Order not found' };
    }

    const now = Date.now();
    const minutesSince = (d: Date | null): number | null => (d ? (now - d.getTime()) / 60000 : null);

    if (order.status === 'DELIVERED') {
      return { ok: true, data: { reason: 'NOT_APPLICABLE', detail: 'Order already delivered' } };
    }
    if (order.status === 'CANCELLED') {
      return { ok: true, data: { reason: 'NOT_APPLICABLE', detail: 'Order cancelled' } };
    }

    if (order.deliveryLat === null || order.deliveryLng === null) {
      return { ok: true, data: { reason: 'LOCATION_ISSUE', detail: 'Delivery address has no coordinates; ETA cannot be computed' } };
    }

    if (['PENDING_PAYMENT', 'PLACED', 'ACCEPTED'].includes(order.status)) {
      const sincePlaced = minutesSince(order.placedAt) ?? minutesSince(order.createdAt);
      if (sincePlaced !== null && sincePlaced > 20) {
        return { ok: true, data: { reason: 'RESTAURANT_PREPARATION', detail: `Order has been in ${order.status} for ${Math.round(sincePlaced)} minutes without reaching READY` } };
      }
      return { ok: true, data: { reason: 'UNKNOWN', detail: `Order is still ${order.status}; no delay threshold exceeded yet` } };
    }

    if (order.status === 'READY') {
      if (order.assignedRiderId) {
        return { ok: true, data: { reason: 'RIDER_DELAY', detail: 'Rider assigned but order has not been picked up' } };
      }
      const expiredOffers = order.offers.filter((o) => o.status === 'EXPIRED').length;
      const readyAge = minutesSince(order.readyAt);
      if (expiredOffers >= 2) {
        return { ok: true, data: { reason: 'HIGH_DEMAND', detail: `${expiredOffers} rider offers expired without acceptance` } };
      }
      if (readyAge !== null && readyAge > 10 && order.offers.length === 0) {
        return { ok: true, data: { reason: 'RIDER_UNAVAILABLE', detail: 'No riders eligible or nearby for an extended period' } };
      }
      return { ok: true, data: { reason: 'RIDER_UNAVAILABLE', detail: 'Order is READY but not yet assigned to a rider' } };
    }

    if (order.status === 'PICKED_UP') {
      const eta = await computeOrderEta(order.id);
      const sincePickup = minutesSince(order.pickedUpAt);
      if (eta !== null && sincePickup !== null && sincePickup > eta * 1.5) {
        return { ok: true, data: { reason: 'RIDER_DELAY', detail: `Rider is taking ${Math.round(sincePickup)} minutes against an ETA of ${eta} minutes` } };
      }
      return { ok: true, data: { reason: 'UNKNOWN', detail: 'Order is in transit; no anomaly detected' } };
    }

    return { ok: true, data: { reason: 'UNKNOWN', detail: `Unclassified delay for status ${order.status}` } };
  },
};