import { z } from 'zod';

export const webhookEventSchema = z.object({
  id: z.string().min(1).max(200),
  type: z.string().min(1).max(100),
  data: z.object({
    orderId: z.string().uuid(),
    amount: z.coerce.number().nonnegative(),
    currency: z.string().min(1).max(10),
    paymentId: z.string().max(200).optional(),
  }),
});

export type WebhookEventInput = z.infer<typeof webhookEventSchema>;