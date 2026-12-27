import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { prisma } from '../../src/config/prisma';
import { signToken } from '../../src/modules/auth/auth.service';
import { recordRiderLocation } from '../../src/modules/riders/rider.location.service';
import type { UserRole } from '@prisma/client';

const DEFAULT_PASSWORD = 'TestPassword123!';

export interface TestUser {
  id: string;
  email: string;
  password: string;
  token: string;
  role: UserRole;
}

export async function createUser(role: UserRole = 'CUSTOMER', overrides: Partial<{ email: string; name: string }> = {}): Promise<TestUser> {
  const email = overrides.email ?? `user.${crypto.randomUUID()}@test.local`;
  const password = DEFAULT_PASSWORD;
  const passwordHash = await bcrypt.hash(password, 4);
  const user = await prisma.user.create({
    data: {
      email,
      passwordHash,
      name: overrides.name ?? `Test ${role} ${crypto.randomUUID().slice(0, 8)}`,
      role,
    },
  });
  return { id: user.id, email, password, token: signToken(user.id, role, email), role };
}

export async function createAdmin(): Promise<TestUser> {
  return createUser('ADMIN', { email: `admin.${crypto.randomUUID()}@test.local`, name: 'Test Admin' });
}

export interface TestRestaurant {
  userId: string;
  id: string;
  token: string;
  lat: number;
  lng: number;
  name: string;
}

export async function createRestaurant(
  near: { lat: number; lng: number } = { lat: 28.6139, lng: 77.209 },
): Promise<TestRestaurant> {
  const user = await createUser('RESTAURANT');
  const lat = near.lat + (Math.random() * 2 - 1) * 0.002;
  const lng = near.lng + (Math.random() * 2 - 1) * 0.002;
  const restaurant = await prisma.restaurant.create({
    data: {
      userId: user.id,
      name: `Test Restaurant ${crypto.randomUUID().slice(0, 8)}`,
      address: '1 Test Street, Test City',
      latitude: lat,
      longitude: lng,
    },
  });
  return { userId: user.id, id: restaurant.id, token: user.token, lat, lng, name: restaurant.name };
}

export interface TestRider {
  userId: string;
  id: string;
  token: string;
  lat: number;
  lng: number;
  capacity: number;
}

export async function createRider(
  near: { lat: number; lng: number } = { lat: 28.6139, lng: 77.209 },
  capacity = 2,
  options: { seedLocation?: boolean; jitterMeters?: number } = {},
): Promise<TestRider> {
  const { seedLocation = true, jitterMeters = 300 } = options;
  const user = await createUser('RIDER');
  const rider = await prisma.rider.create({
    data: {
      userId: user.id,
      name: `Test Rider ${crypto.randomUUID().slice(0, 8)}`,
      capacity,
      status: 'OFFLINE',
    },
  });

  const degLat = jitterMeters / 111320;
  const degLng = jitterMeters / (111320 * Math.cos((near.lat * Math.PI) / 180) || 1);
  const lat = near.lat + (Math.random() * 2 - 1) * degLat;
  const lng = near.lng + (Math.random() * 2 - 1) * degLng;

  if (seedLocation) {
    await recordRiderLocation({ riderId: rider.id, lat, lng, timestamp: new Date() });
  }

  return { userId: user.id, id: rider.id, token: user.token, lat, lng, capacity };
}

export interface TestOrderSeed {
  customerId: string;
  customerToken: string;
  restaurantId: string;
  orderId: string;
  total: number;
  deliveryLat: number;
  deliveryLng: number;
}

export type OrderSeedStatus =
  | 'PENDING_PAYMENT'
  | 'PLACED'
  | 'ACCEPTED'
  | 'READY'
  | 'PICKED_UP'
  | 'DELIVERED'
  | 'CANCELLED';

const STATUS_ORDER: OrderSeedStatus[] = [
  'PENDING_PAYMENT',
  'PLACED',
  'ACCEPTED',
  'READY',
  'PICKED_UP',
  'DELIVERED',
];

function reachedStatus(status: OrderSeedStatus, target: OrderSeedStatus): boolean {
  if (status === 'CANCELLED') return false;
  return STATUS_ORDER.indexOf(status) >= STATUS_ORDER.indexOf(target);
}

export async function createOrderDirect(
  customer: TestUser,
  restaurant: TestRestaurant,
  options: {
    items?: Array<{ name: string; quantity: number; unitPrice: number }>;
    deliveryLat?: number;
    deliveryLng?: number;
    status?: OrderSeedStatus;
  } = {},
): Promise<TestOrderSeed> {
  const items = options.items ?? [
    { name: 'Margherita Pizza', quantity: 1, unitPrice: 250 },
    { name: 'Coke', quantity: 2, unitPrice: 40 },
  ];
  const subtotal = items.reduce((s, i) => s + i.unitPrice * i.quantity, 0);
  const deliveryFee = 30;
  const total = subtotal + deliveryFee;
  const deliveryLat = options.deliveryLat ?? restaurant.lat + 0.005;
  const deliveryLng = options.deliveryLng ?? restaurant.lng + 0.005;

  const status = options.status ?? 'PENDING_PAYMENT';
  const now = new Date();
  const order = await prisma.order.create({
    data: {
      customerId: customer.id,
      restaurantId: restaurant.id,
      status,
      paymentStatus: status !== 'PENDING_PAYMENT' ? 'PAID' : 'PENDING',
      subtotal,
      deliveryFee,
      total,
      deliveryAddress: '42 Fake Avenue, Test City',
      deliveryLat,
      deliveryLng,
      placedAt: reachedStatus(status, 'PLACED') ? now : null,
      readyAt: reachedStatus(status, 'READY') ? now : null,
      pickedUpAt: reachedStatus(status, 'PICKED_UP') ? now : null,
      deliveredAt: reachedStatus(status, 'DELIVERED') ? now : null,
      cancelledAt: status === 'CANCELLED' ? now : null,
      items: {
        create: items.map((i) => ({
          name: i.name,
          quantity: i.quantity,
          unitPrice: i.unitPrice,
          lineTotal: i.unitPrice * i.quantity,
        })),
      },
    },
  });

  if (options.status && options.status !== 'PENDING_PAYMENT') {
    await prisma.orderStatusHistory.create({
      data: { orderId: order.id, fromStatus: null, toStatus: 'PENDING_PAYMENT', changedBy: null },
    });
    if (options.status === 'READY') {
      await prisma.orderStatusHistory.create({
        data: { orderId: order.id, fromStatus: 'PLACED', toStatus: 'READY', changedBy: null },
      });
    }
  }

  return {
    customerId: customer.id,
    customerToken: customer.token,
    restaurantId: restaurant.id,
    orderId: order.id,
    total,
    deliveryLat,
    deliveryLng,
  };
}

export function authHeader(token: string): { Authorization: string } {
  return { Authorization: `Bearer ${token}` };
}

export function makeIdempotencyKey(): string {
  return `idem-${crypto.randomUUID()}`;
}