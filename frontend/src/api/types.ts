export type UserRole = 'CUSTOMER' | 'RESTAURANT' | 'RIDER' | 'ADMIN';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
}

export interface AuthResponse {
  user: AuthUser;
  tokens: { accessToken: string; tokenType: 'Bearer'; expiresIn: string };
}

export interface RestaurantSummary {
  id: string;
  userId: string;
  name: string;
  address: string;
  latitude: number | string;
  longitude: number | string;
  isActive: boolean;
  _count?: { menuItems: number };
}

export interface MenuItem {
  id: string;
  restaurantId: string;
  name: string;
  description: string | null;
  price: number | string;
  category: string | null;
  isAvailable: boolean;
}

export type OrderStatus =
  | 'PENDING_PAYMENT'
  | 'PLACED'
  | 'ACCEPTED'
  | 'READY'
  | 'PICKED_UP'
  | 'DELIVERED'
  | 'CANCELLED'
  | 'PAYMENT_FAILED';

export interface OrderAssignment {
  riderId: string;
  riderName: string;
  status: string;
  assignedAt: string;
}

export interface OrderItemDto {
  id: string;
  name: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
}

export interface OrderDto {
  id: string;
  status: OrderStatus;
  paymentStatus: 'PENDING' | 'PAID' | 'FAILED' | 'REFUNDED';
  subtotal: number;
  deliveryFee: number;
  total: number;
  currency: string;
  restaurant: { id: string; name: string };
  items: OrderItemDto[];
  deliveryAddress: string;
  deliveryLat: number | null;
  deliveryLng: number | null;
  assignment: OrderAssignment | null;
  placedAt: string | null;
  readyAt: string | null;
  pickedUpAt: string | null;
  deliveredAt: string | null;
  cancelledAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OrderListResponse {
  orders: OrderDto[];
  total: number;
  limit: number;
  offset: number;
}

export interface RiderOffer {
  offer_id: string;
  order_id: string;
}

export interface RiderProfile {
  id: string;
  userId: string;
  name: string;
  status: 'ONLINE' | 'OFFLINE' | 'BUSY';
  capacity: number;
  reservedCapacity: number;
  vehicleType: string;
  isActive: boolean;
}

export interface AdminMetrics {
  orders: {
    total: number;
    today: number;
    byStatus: Record<string, number>;
    paidRevenue: number;
  };
  riders: {
    total: number;
    byStatus: Record<string, number>;
    freshOnline: number;
    avgCapacity: number;
    totalReservedCapacity: number;
  };
  restaurants: { total: number; active: number };
  dispatch: {
    pendingOffers: number;
    activeAssignments: number;
    offersToday: Record<string, number>;
    avgDispatchLatencySec: number | null;
  };
}

export interface AdminRider {
  id: string;
  name: string;
  email: string;
  userStatus: string;
  riderStatus: string;
  isActive: boolean;
  capacity: number;
  reservedCapacity: number;
  vehicleType: string;
  totalAssignments: number;
  totalOffers: number;
  createdAt: string;
}

export interface AdminRestaurant {
  id: string;
  name: string;
  email: string;
  address: string;
  latitude: number;
  longitude: number;
  isActive: boolean;
  totalOrders: number;
  menuItems: number;
  createdAt: string;
}

export interface AdminOffer {
  offer_id: string;
  order_id: string;
  order_status: OrderStatus;
  order_total: number;
  rider_id: string;
  rider_name: string;
  offer_status: 'PENDING' | 'ACCEPTED' | 'REJECTED' | 'EXPIRED' | 'CANCELLED';
  distance_meters: number | null;
  offered_at: string;
  expires_at: string;
  responded_at: string | null;
}

export interface SupportResponse {
  answer: string;
  provider: 'llm' | 'deterministic';
  grounded: boolean;
  sources: string[];
  data: {
    orderId: string | null;
    orderStatus: OrderStatus | null;
    etaMinutes: number | null;
    riderLocation: { lat: number; lng: number } | null;
    delayReason: string | null;
    timeline: Array<{ status: string; at: string | null }> | null;
  };
}

export interface TrackingLocationEvent {
  type: 'LOCATION_UPDATED';
  order_id: string;
  rider: { lat: number; lng: number };
  eta_minutes: number | null;
  timestamp: string;
}

export interface TrackingStatusEvent {
  type: 'ORDER_STATUS_CHANGED';
  order_id: string;
  status: string;
  timestamp: string;
}

export interface TrackingEtaEvent {
  type: 'ETA_UPDATED';
  order_id: string;
  eta_minutes: number | null;
  rider: { lat: number; lng: number } | null;
  timestamp: string;
}

export interface TrackingAssignmentEvent {
  type: 'ASSIGNMENT_CHANGED';
  order_id: string;
  rider: { id: string; name: string; lat: number | null; lng: number | null } | null;
  timestamp: string;
}

export type TrackingEvent =
  | TrackingLocationEvent
  | TrackingStatusEvent
  | TrackingEtaEvent
  | TrackingAssignmentEvent;