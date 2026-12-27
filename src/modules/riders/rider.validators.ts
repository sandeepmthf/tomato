import { z } from 'zod';

export const riderLocationSchema = z.object({
  lat: z.coerce.number().min(-90).max(90),
  lng: z.coerce.number().min(-180).max(180),
  timestamp: z.coerce.date().optional(),
});

export const createRiderProfileSchema = z.object({
  name: z.string().min(1).max(200),
  vehicleType: z.string().min(1).max(50).optional(),
  capacity: z.coerce.number().int().min(1).max(10).optional(),
});

export const riderAvailabilitySchema = z.object({
  status: z.enum(['ONLINE', 'OFFLINE']),
});

export type RiderLocationInput = z.infer<typeof riderLocationSchema>;
export type CreateRiderProfileInput = z.infer<typeof createRiderProfileSchema>;
export type RiderAvailabilityInput = z.infer<typeof riderAvailabilitySchema>;