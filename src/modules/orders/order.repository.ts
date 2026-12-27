import { Prisma, type PrismaClient, type Order, type OrderStatus } from '@prisma/client';
import type { CreateOrderInput } from './order.validators';

type DbClient = PrismaClient | Prisma.TransactionClient;

export const ORDER_DETAIL_INCLUDE = {
  items: true,
  restaurant: { select: { id: true, name: true, userId: true } },
  assignedRider: { select: { id: true, name: true, status: true, userId: true } },
} satisfies Prisma.OrderInclude;

export type OrderWithRelations = Prisma.OrderGetPayload<{ include: typeof ORDER_DETAIL_INCLUDE }>;

export interface CreateOrderData {
  customerId: string;
  input: CreateOrderInput;
  subtotal: number;
  deliveryFee: number;
  total: number;
}

export const orderRepository = {
  async createWithItems(
    tx: Prisma.TransactionClient,
    data: CreateOrderData,
  ): Promise<OrderWithRelations> {
    return tx.order.create({
      data: {
        customerId: data.customerId,
        restaurantId: data.input.restaurantId,
        status: 'PENDING_PAYMENT',
        paymentStatus: 'PENDING',
        subtotal: new Prisma.Decimal(data.subtotal),
        deliveryFee: new Prisma.Decimal(data.deliveryFee),
        total: new Prisma.Decimal(data.total),
        deliveryAddress: data.input.deliveryAddress,
        deliveryLat:
          data.input.deliveryLat !== undefined ? new Prisma.Decimal(data.input.deliveryLat) : null,
        deliveryLng:
          data.input.deliveryLng !== undefined ? new Prisma.Decimal(data.input.deliveryLng) : null,
        items: {
          create: data.input.items.map((item) => ({
            name: item.name,
            quantity: item.quantity,
            unitPrice: new Prisma.Decimal(item.unitPrice),
            lineTotal: new Prisma.Decimal(
              Math.round(item.unitPrice * item.quantity * 100) / 100,
            ),
          })),
        },
      },
      include: ORDER_DETAIL_INCLUDE,
    });
  },

  async findById(db: DbClient, id: string): Promise<OrderWithRelations | null> {
    return db.order.findUnique({ where: { id }, include: ORDER_DETAIL_INCLUDE });
  },

  async listScoped(
    db: DbClient,
    where: Prisma.OrderWhereInput,
    options: { limit: number; offset: number },
  ): Promise<{ orders: OrderWithRelations[]; total: number }> {
    const [orders, total] = await Promise.all([
      db.order.findMany({
        where,
        include: ORDER_DETAIL_INCLUDE,
        orderBy: { createdAt: 'desc' },
        take: options.limit,
        skip: options.offset,
      }),
      db.order.count({ where }),
    ]);
    return { orders, total };
  },

  async findByIdSimple(db: DbClient, id: string): Promise<Order | null> {
    return db.order.findUnique({ where: { id } });
  },

  /**
   * Atomic conditional status transition.
   * Returns the updated order when exactly one row matched the expected `fromStatus`,
   * otherwise null (concurrent transition or illegal state).
   */
  async transitionStatus(
    tx: Prisma.TransactionClient,
    orderId: string,
    fromStatus: OrderStatus,
    toStatus: OrderStatus,
    extraData: Prisma.OrderUpdateInput = {},
    additionalWhere: Prisma.OrderWhereInput = {},
  ): Promise<Order | null> {
    const result = await tx.order.updateMany({
      where: { id: orderId, status: fromStatus, ...additionalWhere },
      data: { status: toStatus, ...extraData },
    });
    if (result.count !== 1) {
      return null;
    }
    return tx.order.findUniqueOrThrow({ where: { id: orderId } });
  },

  async appendStatusHistory(
    tx: Prisma.TransactionClient,
    data: {
      orderId: string;
      fromStatus: OrderStatus | null;
      toStatus: OrderStatus;
      changedBy: string | null;
      reason?: string | null;
    },
  ): Promise<void> {
    await tx.orderStatusHistory.create({
      data: {
        orderId: data.orderId,
        fromStatus: data.fromStatus,
        toStatus: data.toStatus,
        changedBy: data.changedBy,
        reason: data.reason ?? null,
      },
    });
  },

  async insertOutboxEvent(
    tx: Prisma.TransactionClient,
    data: { aggregateType: string; aggregateId: string; eventType: string; payload: Prisma.InputJsonValue },
  ): Promise<void> {
    await tx.outboxEvent.create({ data });
  },
};