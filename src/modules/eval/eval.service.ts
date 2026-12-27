import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { prisma } from '../../config/prisma';
import { signToken } from '../auth/auth.service';
import { recordRiderLocation } from '../riders/rider.location.service';
import { z } from 'zod';

export const evalActorsSchema = z.object({
  riders: z.coerce.number().int().min(0).max(500).default(0),
  restaurants: z.coerce.number().int().min(0).max(100).default(0),
  customers: z.coerce.number().int().min(0).max(500).default(0),
  near: z
    .object({
      lat: z.coerce.number().min(-90).max(90),
      lng: z.coerce.number().min(-180).max(180),
    })
    .default({ lat: 28.6139, lng: 77.209 }),
  rider_capacity: z.coerce.number().int().min(1).max(20).default(2),
});

export type EvalActorsInput = z.infer<typeof evalActorsSchema>;

export interface EvalActorsResponse {
  riders: Array<{ id: string; token: string; capacity: number }>;
  restaurants: Array<{ id: string; token: string }>;
  customers: Array<{ id: string; token: string }>;
}

const BCRYPT_ROUNDS = 10;

function randomPassword(): string {
  // Shape guarantees the registration strength policy (letters + digits, >= 10
  // chars) so seeded actors could also log in with a password if needed.
  return `Tm${crypto.randomBytes(18).toString('base64url')}9`;
}

function jitter(meters: number, near: { lat: number; lng: number }): { lat: number; lng: number } {
  const degLat = meters / 111_320;
  const degLng = meters / (111_320 * Math.cos((near.lat * Math.PI) / 180) || 1);
  return {
    lat: near.lat + (Math.random() * 2 - 1) * degLat,
    lng: near.lng + (Math.random() * 2 - 1) * degLng,
  };
}

export const evalService = {
  async createActors(input: EvalActorsInput): Promise<EvalActorsResponse> {
    const response: EvalActorsResponse = { riders: [], restaurants: [], customers: [] };

    for (let i = 0; i < input.riders; i++) {
      const password = randomPassword();
      const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
      const email = `eval.rider.${crypto.randomUUID()}@tomato.local`;

      const user = await prisma.user.create({
        data: { email, passwordHash, name: `Eval Rider ${i + 1}`, role: 'RIDER' },
      });
      const rider = await prisma.rider.create({
        data: {
          userId: user.id,
          name: `Eval Rider ${i + 1}`,
          capacity: input.rider_capacity,
          status: 'OFFLINE',
        },
      });

      const pos = jitter(400, input.near);
      await recordRiderLocation({
        riderId: rider.id,
        lat: pos.lat,
        lng: pos.lng,
        timestamp: new Date(),
      });

      response.riders.push({
        id: rider.id,
        token: signToken(user.id, user.role, user.email),
        capacity: input.rider_capacity,
      });
    }

    for (let i = 0; i < input.restaurants; i++) {
      const password = randomPassword();
      const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
      const email = `eval.restaurant.${crypto.randomUUID()}@tomato.local`;

      const user = await prisma.user.create({
        data: { email, passwordHash, name: `Eval Restaurant ${i + 1}`, role: 'RESTAURANT' },
      });
      const pos = jitter(200, input.near);
      const restaurant = await prisma.restaurant.create({
        data: {
          userId: user.id,
          name: `Eval Restaurant ${i + 1}`,
          address: `Eval address ${i + 1}, Eval City`,
          latitude: pos.lat,
          longitude: pos.lng,
          menuItems: {
            create: [
              { name: 'Butter Chicken', description: 'Tandoori chicken in tomato-butter gravy', price: 320, category: 'Mains' },
              { name: 'Paneer Tikka Masala', description: 'Cottage cheese in spiced masala', price: 280, category: 'Mains' },
              { name: 'Garlic Naan', description: 'Leavened bread with garlic butter', price: 60, category: 'Breads' },
              { name: 'Mango Lassi', description: 'Chilled mango yogurt drink', price: 90, category: 'Beverages' },
            ],
          },
        },
      });

      response.restaurants.push({
        id: restaurant.id,
        token: signToken(user.id, user.role, user.email),
      });
    }

    for (let i = 0; i < input.customers; i++) {
      const password = randomPassword();
      const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
      const email = `eval.customer.${crypto.randomUUID()}@tomato.local`;

      const user = await prisma.user.create({
        data: { email, passwordHash, name: `Eval Customer ${i + 1}`, role: 'CUSTOMER' },
      });

      response.customers.push({
        id: user.id,
        token: signToken(user.id, user.role, user.email),
      });
    }

    return response;
  },
};