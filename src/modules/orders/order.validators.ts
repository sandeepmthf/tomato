import { z } from 'zod';

export const createOrderSchema = z.object({
  restaurantId: z.string().uuid(),
  items: z
    .array(
      z.object({
        name: z.string().min(1).max(200),
        quantity: z.coerce.number().int().min(1).max(100),
        unitPrice: z.coerce.number().min(0).max(1_000_000),
      }),
    )
    .min(1)
    .max(50),
  deliveryAddress: z.string().min(5).max(500),
  deliveryLat: z.coerce.number().min(-90).max(90).optional(),
  deliveryLng: z.coerce.number().min(-180).max(180).optional(),
});

export const orderStatusSchema = z.object({
  status: z.enum(['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED']),
  reason: z.string().max(500).optional(),
});

export const listOrdersQuerySchema = z.object({
  status: z
    .enum([
      'PENDING_PAYMENT',
      'PLACED',
      'ACCEPTED',
      'READY',
      'PICKED_UP',
      'DELIVERED',
      'CANCELLED',
      'PAYMENT_FAILED',
    ])
    .optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

export type CreateOrderInput = z.infer<typeof createOrderSchema>;
export type OrderStatusInput = z.infer<typeof orderStatusSchema>;
export type ListOrdersQuery = z.infer<typeof listOrdersQuerySchema>;