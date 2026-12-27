import { Prisma, type OrderStatus, type UserRole } from '@prisma/client';
import { prisma } from '../../config/prisma';
import { env } from '../../config';
import { logger } from '../../shared/logger';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnprocessableError,
} from '../../shared/errors';
import { computeRequestHash, withIdempotency } from '../../shared/idempotency';
import { orderRepository, type OrderWithRelations } from './order.repository';
import { canTransition, type OrderDto } from './order.types';
import type { CreateOrderInput, OrderStatusInput } from './order.validators';

export interface Actor {
  id: string;
  role: UserRole;
}

const CANCELLABLE_BY_CUSTOMER: OrderStatus[] = ['PENDING_PAYMENT', 'PLACED'];
const CANCELLABLE_BY_RESTAURANT: OrderStatus[] = ['PLACED', 'ACCEPTED'];

export function toOrderDto(order: OrderWithRelations): OrderDto {
  return {
    id: order.id,
    status: order.status,
    paymentStatus: order.paymentStatus,
    subtotal: Number(order.subtotal),
    deliveryFee: Number(order.deliveryFee),
    total: Number(order.total),
    currency: order.currency,
    restaurant: { id: order.restaurant.id, name: order.restaurant.name },
    items: order.items.map((item) => ({
      id: item.id,
      name: item.name,
      quantity: item.quantity,
      unitPrice: Number(item.unitPrice),
      lineTotal: Number(item.lineTotal),
    })),
    deliveryAddress: order.deliveryAddress,
    deliveryLat: order.deliveryLat !== null ? Number(order.deliveryLat) : null,
    deliveryLng: order.deliveryLng !== null ? Number(order.deliveryLng) : null,
    assignment: order.assignedRider
      ? {
          riderId: order.assignedRider.id,
          riderName: order.assignedRider.name,
          status: order.assignedRider.status,
          assignedAt: order.assignedAt?.toISOString() ?? new Date().toISOString(),
        }
      : null,
    placedAt: order.placedAt?.toISOString() ?? null,
    readyAt: order.readyAt?.toISOString() ?? null,
    pickedUpAt: order.pickedUpAt?.toISOString() ?? null,
    deliveredAt: order.deliveredAt?.toISOString() ?? null,
    cancelledAt: order.cancelledAt?.toISOString() ?? null,
    createdAt: order.createdAt.toISOString(),
    updatedAt: order.updatedAt.toISOString(),
  };
}

export const orderService = {
  async createOrder(
    customerId: string,
    input: CreateOrderInput,
    idempotencyKey: string,
  ): Promise<{ order: OrderDto; replayed: boolean }> {
    const restaurant = await prisma.restaurant.findUnique({
      where: { id: input.restaurantId },
      select: { id: true, isActive: true },
    });
    if (!restaurant || !restaurant.isActive) {
      throw new NotFoundError('Restaurant');
    }

    const subtotal = round2(
      input.items.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0),
    );
    const deliveryFee = env.DELIVERY_FEE;
    const total = round2(subtotal + deliveryFee);

    const requestHash = computeRequestHash({
      restaurantId: input.restaurantId,
      items: input.items,
      deliveryAddress: input.deliveryAddress,
      deliveryLat: input.deliveryLat ?? null,
      deliveryLng: input.deliveryLng ?? null,
      customerId,
    });

    const outcome = await withIdempotency(prisma, env.ORDER_IDEMPOTENCY_SCOPE, idempotencyKey, requestHash, async (tx) => {
      const order = await orderRepository.createWithItems(tx, {
        customerId,
        input,
        subtotal,
        deliveryFee,
        total,
      });
      await orderRepository.appendStatusHistory(tx, {
        orderId: order.id,
        fromStatus: null,
        toStatus: 'PENDING_PAYMENT',
        changedBy: customerId,
        reason: 'Order created',
      });
      return { status: 201, body: toOrderDto(order) };
    });

    return { order: outcome.body, replayed: outcome.replayed };
  },

  async transitionOrder(
    orderId: string,
    actor: Actor,
    input: OrderStatusInput,
  ): Promise<OrderDto> {
    const toStatus = input.status;

    const result = await prisma.$transaction(async (tx) => {
      const order = await tx.order.findUnique({
        where: { id: orderId },
        include: { restaurant: { select: { userId: true } } },
      });
      if (!order) {
        throw new NotFoundError('Order');
      }

      const fromStatus = order.status;

      if (toStatus === 'CANCELLED') {
        await this.assertCanCancel(order, actor);
      } else {
        if (!canTransition(fromStatus, toStatus)) {
          throw new ConflictError(
            `Illegal status transition from ${fromStatus} to ${toStatus}`,
          );
        }
        await this.assertCanTransition(tx, order, actor, toStatus);
      }

      const extraData: Prisma.OrderUpdateInput = {};
      const now = new Date();
      switch (toStatus) {
        case 'PLACED':
          extraData.placedAt = now;
          break;
        case 'READY':
          extraData.readyAt = now;
          break;
        case 'PICKED_UP':
          extraData.pickedUpAt = now;
          break;
        case 'DELIVERED':
          extraData.deliveredAt = now;
          break;
        case 'CANCELLED':
          extraData.cancelledAt = now;
          extraData.cancellationReason = input.reason ?? null;
          break;
        default:
          break;
      }

      const additionalWhere: Prisma.OrderWhereInput = {};
      if (toStatus === 'ACCEPTED') {
        // Restaurant must not process an order before payment succeeded.
        additionalWhere.paymentStatus = 'PAID';
      }

      const updated = await orderRepository.transitionStatus(
        tx,
        orderId,
        fromStatus,
        toStatus,
        extraData,
        additionalWhere,
      );
      if (!updated) {
        if (toStatus === 'ACCEPTED' && order.paymentStatus !== 'PAID') {
          throw new UnprocessableError('Cannot accept order before payment is confirmed');
        }
        throw new ConflictError(
          `Order status changed concurrently; expected ${fromStatus}`,
        );
      }

      await orderRepository.appendStatusHistory(tx, {
        orderId,
        fromStatus,
        toStatus,
        changedBy: actor.id,
        reason: input.reason ?? null,
      });

      if (toStatus === 'READY') {
        await orderRepository.insertOutboxEvent(tx, {
          aggregateType: 'order',
          aggregateId: orderId,
          eventType: 'order.ready',
          payload: { orderId, trigger: 'ready' },
        });
      }

      if (toStatus === 'CANCELLED' || toStatus === 'DELIVERED') {
        await this.cancelDispatchSideEffects(tx, orderId);
      }

      const full = await orderRepository.findById(tx, orderId);
      if (!full) {
        throw new NotFoundError('Order');
      }
      return full;
    });

    return toOrderDto(result);
  },

  async assertCanCancel(order: { status: OrderStatus; restaurant: { userId: string }; customerId: string }, actor: Actor): Promise<void> {
    if (actor.role === 'ADMIN') {
      if (order.status === 'DELIVERED' || order.status === 'CANCELLED') {
        throw new UnprocessableError(`Cannot cancel an order in status ${order.status}`);
      }
      return;
    }
    if (actor.role === 'CUSTOMER') {
      if (order.customerId !== actor.id) {
        throw new ForbiddenError('Customers can only cancel their own orders');
      }
      if (!CANCELLABLE_BY_CUSTOMER.includes(order.status)) {
        throw new UnprocessableError(
          `Orders can only be cancelled by the customer before the restaurant accepts (current status: ${order.status})`,
        );
      }
      return;
    }
    if (actor.role === 'RESTAURANT') {
      if (order.restaurant.userId !== actor.id) {
        throw new ForbiddenError('Restaurants can only cancel their own orders');
      }
      if (!CANCELLABLE_BY_RESTAURANT.includes(order.status)) {
        throw new UnprocessableError(
          `Restaurants can only cancel before the order is ready (current status: ${order.status})`,
        );
      }
      return;
    }
    throw new ForbiddenError('Riders cannot cancel orders');
  },

  async assertCanTransition(
    tx: Prisma.TransactionClient,
    order: { status: OrderStatus; restaurant: { userId: string }; customerId: string; assignedRiderId: string | null },
    actor: Actor,
    toStatus: OrderStatus,
  ): Promise<void> {
    switch (toStatus) {
      case 'PLACED':
        if (actor.role !== 'ADMIN') {
          throw new ForbiddenError('Orders move to PLACED only via verified payment webhook');
        }
        return;
      case 'ACCEPTED':
      case 'READY':
        if (actor.role === 'ADMIN') return;
        if (actor.role !== 'RESTAURANT' || order.restaurant.userId !== actor.id) {
          throw new ForbiddenError('Only the restaurant or an admin can accept or mark an order ready');
        }
        return;
      case 'PICKED_UP':
      case 'DELIVERED':
        if (actor.role === 'ADMIN') return;
        if (actor.role !== 'RIDER') {
          throw new ForbiddenError('Only the assigned rider or an admin can pick up or deliver an order');
        }
        {
          const rider = await tx.rider.findUnique({ where: { userId: actor.id } });
          if (!rider || rider.id !== order.assignedRiderId) {
            throw new ForbiddenError('Only the assigned rider can pick up or deliver this order');
          }
        }
        return;
      default:
        throw new BadRequestError(`Unsupported target status ${toStatus}`);
    }
  },

  /**
   * Cancels pending offers, releases capacity reservations and releases any
   * active assignment when an order is cancelled. Runs inside the caller's tx.
   */
  async cancelDispatchSideEffects(tx: Prisma.TransactionClient, orderId: string): Promise<void> {
    const pendingOffers = await tx.dispatchOffer.findMany({
      where: { orderId, status: 'PENDING' },
    });
    for (const offer of pendingOffers) {
      const res = await tx.dispatchOffer.updateMany({
        where: { id: offer.id, status: 'PENDING' },
        data: { status: 'CANCELLED', respondedAt: new Date() },
      });
      if (res.count === 1) {
        await releaseRiderCapacity(tx, offer.riderId);
      }
    }

    const activeAssignment = await tx.riderAssignment.findFirst({
      where: { orderId, status: 'ACTIVE' },
    });
    if (activeAssignment) {
      const res = await tx.riderAssignment.updateMany({
        where: { id: activeAssignment.id, status: 'ACTIVE' },
        data: { status: 'RELEASED', releasedAt: new Date() },
      });
      if (res.count === 1) {
        await releaseRiderCapacity(tx, activeAssignment.riderId);
      }
    }
  },

  /**
   * Role-scoped order list. Customers see their own orders, restaurants see
   * orders for their profile, riders see orders assigned to their profile.
   * ADMIN uses the dedicated /api/admin/orders surface instead.
   */
  async listOrdersForActor(
    actor: Actor,
    query: { status?: OrderStatus; limit?: number; offset?: number },
  ): Promise<{ orders: OrderDto[]; total: number; limit: number; offset: number }> {
    if (actor.role === 'ADMIN') {
      throw new ForbiddenError('Admins should use /api/admin/orders for full order visibility');
    }

    const where: Prisma.OrderWhereInput = {};
    if (query.status) {
      where.status = query.status;
    }

    if (actor.role === 'CUSTOMER') {
      where.customerId = actor.id;
    } else if (actor.role === 'RESTAURANT') {
      const restaurant = await prisma.restaurant.findUnique({
        where: { userId: actor.id },
        select: { id: true },
      });
      if (!restaurant) {
        return { orders: [], total: 0, limit: query.limit ?? 20, offset: query.offset ?? 0 };
      }
      where.restaurantId = restaurant.id;
    } else if (actor.role === 'RIDER') {
      const rider = await prisma.rider.findUnique({
        where: { userId: actor.id },
        select: { id: true },
      });
      if (!rider) {
        return { orders: [], total: 0, limit: query.limit ?? 20, offset: query.offset ?? 0 };
      }
      where.assignedRiderId = rider.id;
    }

    const limit = Math.min(Math.max(query.limit ?? 20, 1), 100);
    const offset = Math.max(query.offset ?? 0, 0);

    const { orders, total } = await orderRepository.listScoped(prisma, where, { limit, offset });
    return { orders: orders.map(toOrderDto), total, limit, offset };
  },

  async getOrderForActor(orderId: string, actor: Actor): Promise<OrderDto> {
    const order = await orderRepository.findById(prisma, orderId);
    if (!order) {
      throw new NotFoundError('Order');
    }
    if (actor.role === 'ADMIN') {
      return toOrderDto(order);
    }
    if (actor.role === 'CUSTOMER' && order.customerId === actor.id) {
      return toOrderDto(order);
    }
    if (actor.role === 'RESTAURANT' && order.restaurant.userId === actor.id) {
      return toOrderDto(order);
    }
    if (actor.role === 'RIDER' && order.assignedRider?.userId === actor.id) {
      return toOrderDto(order);
    }
    throw new ForbiddenError('You are not authorized to view this order');
  },
};

export async function releaseRiderCapacity(tx: Prisma.TransactionClient, riderId: string): Promise<void> {
  const res = await tx.rider.updateMany({
    where: { id: riderId, reservedCapacity: { gt: 0 } },
    data: { reservedCapacity: { decrement: 1 } },
  });
  if (res.count !== 1) {
    logger.error({ riderId }, 'Failed to release rider capacity; reservation underflow prevented');
    throw new ConflictError('Rider capacity reservation is inconsistent');
  }
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}