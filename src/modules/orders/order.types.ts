import type { OrderStatus, PaymentStatus } from '@prisma/client';

export interface OrderItemDto {
  id: string;
  name: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
}

export interface OrderAssignmentDto {
  riderId: string;
  riderName: string;
  status: string;
  assignedAt: string;
  riderLat?: number;
  riderLng?: number;
}

export interface OrderDto {
  id: string;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  subtotal: number;
  deliveryFee: number;
  total: number;
  currency: string;
  restaurant: { id: string; name: string };
  items: OrderItemDto[];
  deliveryAddress: string;
  deliveryLat: number | null;
  deliveryLng: number | null;
  assignment: OrderAssignmentDto | null;
  placedAt: string | null;
  readyAt: string | null;
  pickedUpAt: string | null;
  deliveredAt: string | null;
  cancelledAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export const LEGAL_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  PENDING_PAYMENT: ['PLACED', 'CANCELLED'],
  PLACED: ['ACCEPTED', 'CANCELLED'],
  ACCEPTED: ['READY', 'CANCELLED'],
  READY: ['PICKED_UP', 'CANCELLED'],
  PICKED_UP: ['DELIVERED'],
  DELIVERED: [],
  CANCELLED: [],
  PAYMENT_FAILED: ['PENDING_PAYMENT'],
};

export function canTransition(from: OrderStatus, to: OrderStatus): boolean {
  return (LEGAL_TRANSITIONS[from] ?? []).includes(to);
}