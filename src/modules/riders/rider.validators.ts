import { z } from 'zod';

export const riderLocationSchema = z.object({
  lat: z.coerce.number().min(-90).max(90),
  lng: z.coerce.number().min(-180).max(180),
  timestamp: z.coerce.date().optional(),
});

export type RiderLocationInput = z.infer<typeof riderLocationSchema>;