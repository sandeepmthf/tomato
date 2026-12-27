import { z } from 'zod';

export const askSchema = z.object({
  question: z.string().min(3).max(1000),
  orderId: z.string().uuid().optional(),
});

export type AskInput = z.infer<typeof askSchema>;