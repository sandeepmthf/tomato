import { prisma } from '../../config/prisma';
import { redis } from '../../config/redis';
import { NotFoundError } from '../../shared/errors';
import { supportTools } from '../support/support.tools';
import { orderRepository } from '../orders/order.repository';
import { toOrderDto } from '../orders/order.service';
import type { OrderStatus } from '@prisma/client';
import type { Prisma } from '@prisma/client';

function startOfToday(): Date {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

export const adminService = {
  async metrics() {
    const today = startOfToday();

    const [
      totalOrders,
      ordersByStatusRows,
      todayOrdersCount,
      paidAggregate,
      riderByStatusRows,
      riderAggregate,
      restaurantTotal,
      restaurantActive,
      pendingOffers,
      activeAssignments,
      offersTodayRows,
      latencyRows,
      onlineRiderIds,
    ] = await Promise.all([
      prisma.order.count(),
      prisma.order.groupBy({ by: ['status'], _count: { _all: true } }),
      prisma.order.count({ where: { createdAt: { gte: today } } }),
      prisma.order.aggregate({
        where: { paymentStatus: 'PAID' },
        _sum: { total: true },
      }),
      prisma.rider.groupBy({ by: ['status'], _count: { _all: true } }),
      prisma.rider.aggregate({ _avg: { capacity: true }, _sum: { reservedCapacity: true } }),
      prisma.restaurant.count(),
      prisma.restaurant.count({ where: { isActive: true } }),
      prisma.dispatchOffer.count({ where: { status: 'PENDING' } }),
      prisma.riderAssignment.count({ where: { status: 'ACTIVE' } }),
      prisma.dispatchOffer.groupBy({
        by: ['status'],
        where: { createdAt: { gte: today } },
        _count: { _all: true },
      }),
      prisma.order.findMany({
        where: { readyAt: { not: null }, assignedAt: { not: null } },
        select: { readyAt: true, assignedAt: true },
        orderBy: { createdAt: 'desc' },
        take: 1000,
      }),
      // Freshly-online riders per Redis lastseen (authoritative freshness signal)
      prisma.rider.findMany({
        where: { status: 'ONLINE' },
        select: { id: true },
        take: 5000,
      }),
    ]);

    const latencies = latencyRows
      .filter((r) => r.readyAt && r.assignedAt)
      .map((r) => (r.assignedAt!.getTime() - r.readyAt!.getTime()) / 1000)
      .filter((s) => Number.isFinite(s) && s >= 0);
    const avgDispatchLatencySec =
      latencies.length > 0
        ? Math.round((latencies.reduce((a, b) => a + b, 0) / latencies.length) * 100) / 100
        : null;

    // Verify DB-ONLINE riders still have a fresh Redis lastseen ping.
    let ridersFreshOnline = 0;
    if (onlineRiderIds.length > 0) {
      const pipeline = redis.pipeline();
      for (const r of onlineRiderIds) {
        pipeline.get(`rider:lastseen:${r.id}`);
      }
      const entries = (await pipeline.exec()) as Array<[Error | null, string | null]>;
      const cutoff = Date.now() - 60_000;
      ridersFreshOnline = entries.filter((e) => !e?.[0] && e?.[1] && Number(e[1]) >= cutoff).length;
    }

    const countBy = (rows: Array<{ _count: { _all: number } } & Record<string, unknown>>, key: string): Record<string, number> => {
      const out: Record<string, number> = {};
      for (const row of rows) {
        out[String(row[key])] = row._count._all;
      }
      return out;
    };

    return {
      orders: {
        total: totalOrders,
        today: todayOrdersCount,
        byStatus: countBy(ordersByStatusRows, 'status'),
        paidRevenue: paidAggregate._sum.total ? Number(paidAggregate._sum.total) : 0,
      },
      riders: {
        total: riderByStatusRows.reduce((acc, r) => acc + r._count._all, 0),
        byStatus: countBy(riderByStatusRows, 'status'),
        freshOnline: ridersFreshOnline,
        avgCapacity: riderAggregate._avg.capacity ?? 0,
        totalReservedCapacity: riderAggregate._sum.reservedCapacity ?? 0,
      },
      restaurants: { total: restaurantTotal, active: restaurantActive },
      dispatch: {
        pendingOffers,
        activeAssignments,
        offersToday: countBy(offersTodayRows, 'status'),
        avgDispatchLatencySec,
      },
    };
  },

  async listOrders(query: { status?: OrderStatus; limit?: number; offset?: number }) {
    const where: Prisma.OrderWhereInput = {};
    if (query.status) {
      where.status = query.status;
    }
    const limit = Math.min(Math.max(query.limit ?? 50, 1), 200);
    const offset = Math.max(query.offset ?? 0, 0);
    const { orders, total } = await orderRepository.listScoped(prisma, where, { limit, offset });
    return { orders: orders.map(toOrderDto), total, limit, offset };
  },

  async listRiders(limit = 500, offset = 0) {
    const riders = await prisma.rider.findMany({
      orderBy: { createdAt: 'desc' },
      take: Math.min(limit, 1000),
      skip: Math.max(offset, 0),
      include: {
        user: { select: { email: true, name: true, status: true } },
        _count: { select: { assignments: true, offers: true } },
      },
    });
    return riders.map((r) => ({
      id: r.id,
      name: r.name,
      email: r.user.email,
      userStatus: r.user.status,
      riderStatus: r.status,
      isActive: r.isActive,
      capacity: r.capacity,
      reservedCapacity: r.reservedCapacity,
      vehicleType: r.vehicleType,
      totalAssignments: r._count.assignments,
      totalOffers: r._count.offers,
      createdAt: r.createdAt.toISOString(),
    }));
  },

  async listRestaurants(limit = 500, offset = 0) {
    const restaurants = await prisma.restaurant.findMany({
      orderBy: { createdAt: 'desc' },
      take: Math.min(limit, 1000),
      skip: Math.max(offset, 0),
      include: {
        user: { select: { email: true, name: true } },
        _count: { select: { orders: true, menuItems: true } },
      },
    });
    return restaurants.map((r) => ({
      id: r.id,
      name: r.name,
      email: r.user.email,
      address: r.address,
      latitude: Number(r.latitude),
      longitude: Number(r.longitude),
      isActive: r.isActive,
      totalOrders: r._count.orders,
      menuItems: r._count.menuItems,
      createdAt: r.createdAt.toISOString(),
    }));
  },

  async listOffers(query: { status?: string; limit?: number }) {
    const where: Prisma.DispatchOfferWhereInput = {};
    if (query.status) {
      where.status = query.status as Prisma.EnumOfferStatusFilter['equals'];
    }
    const offers = await prisma.dispatchOffer.findMany({
      where,
      orderBy: { offeredAt: 'desc' },
      take: Math.min(query.limit ?? 100, 500),
      include: {
        order: { select: { id: true, status: true, total: true } },
        rider: { select: { id: true, name: true } },
      },
    });
    return offers.map((o) => ({
      offer_id: o.id,
      order_id: o.orderId,
      order_status: o.order.status,
      order_total: Number(o.order.total),
      rider_id: o.riderId,
      rider_name: o.rider.name,
      offer_status: o.status,
      distance_meters: o.distanceMeters,
      offered_at: o.offeredAt.toISOString(),
      expires_at: o.expiresAt.toISOString(),
      responded_at: o.respondedAt?.toISOString() ?? null,
    }));
  },

  async delayClassification(orderId: string) {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      select: { id: true },
    });
    if (!order) {
      throw new NotFoundError('Order');
    }
    const result = await supportTools.classifyDelayReason(orderId);
    if (!result.ok) {
      throw new NotFoundError('Order delay classification');
    }
    return result.data;
  },
};