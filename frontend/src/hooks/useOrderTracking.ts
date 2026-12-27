import { useEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import { SOCKET_URL } from '../lib/config';
import { getStoredToken } from '../api/client';
import type {
  TrackingAssignmentEvent,
  TrackingEtaEvent,
  TrackingLocationEvent,
  TrackingStatusEvent,
} from '../api/types';

export interface TrackingState {
  connected: boolean;
  subscribed: boolean;
  error: string | null;
  riderLocation: { lat: number; lng: number } | null;
  etaMinutes: number | null;
  status: string | null;
  assignment: { id: string; name: string } | null;
  lastEventAt: string | null;
}

const INITIAL_STATE: TrackingState = {
  connected: false,
  subscribed: false,
  error: null,
  riderLocation: null,
  etaMinutes: null,
  status: null,
  assignment: null,
  lastEventAt: null,
};

/**
 * Live order tracking over Socket.IO.
 *
 * - Authenticates the handshake with the user's JWT (never any server secret).
 * - Subscribes to the order room through the backend's authorized
 *   `track_order` handshake; the server rejects unauthorized subscriptions.
 * - Re-subscribes automatically after reconnects.
 */
export function useOrderTracking(orderId: string | undefined): TrackingState & { socket: Socket | null } {
  const [state, setState] = useState<TrackingState>(INITIAL_STATE);
  const socketRef = useRef<Socket | null>(null);
  const orderIdRef = useRef(orderId);
  orderIdRef.current = orderId;

  useEffect(() => {
    if (!orderId) return;

    const token = getStoredToken();
    if (!token) {
      setState((s) => ({ ...s, error: 'Not authenticated' }));
      return;
    }

    const socket: Socket = io(SOCKET_URL, {
      auth: { token },
      transports: ['websocket', 'polling'],
      reconnectionAttempts: 10,
      reconnectionDelay: 1000,
    });
    socketRef.current = socket;

    const subscribe = () => {
      socket.emit('track_order', { orderId: orderIdRef.current }, (ack: { ok: boolean; error?: string }) => {
        if (ack?.ok) {
          setState((s) => ({ ...s, subscribed: true, error: null }));
        } else {
          setState((s) => ({ ...s, subscribed: false, error: ack?.error ?? 'Subscription rejected' }));
        }
      });
    };

    socket.on('connect', () => {
      setState((s) => ({ ...s, connected: true }));
      subscribe();
    });

    socket.on('disconnect', (reason: string) => {
      setState((s) => ({ ...s, connected: false, subscribed: false, error: `Disconnected: ${reason}` }));
    });

    socket.on('connect_error', (err: Error) => {
      setState((s) => ({ ...s, connected: false, error: err.message }));
    });

    socket.on('LOCATION_UPDATED', (event: TrackingLocationEvent) => {
      setState((s) => ({
        ...s,
        riderLocation: { lat: event.rider.lat, lng: event.rider.lng },
        etaMinutes: event.eta_minutes,
        lastEventAt: event.timestamp,
      }));
    });

    socket.on('ETA_UPDATED', (event: TrackingEtaEvent) => {
      setState((s) => ({
        ...s,
        etaMinutes: event.eta_minutes,
        riderLocation: event.rider
          ? { lat: event.rider.lat, lng: event.rider.lng }
          : s.riderLocation,
        lastEventAt: event.timestamp,
      }));
    });

    socket.on('ORDER_STATUS_CHANGED', (event: TrackingStatusEvent) => {
      setState((s) => ({ ...s, status: event.status, lastEventAt: event.timestamp }));
    });

    socket.on('ASSIGNMENT_CHANGED', (event: TrackingAssignmentEvent) => {
      setState((s) => ({
        ...s,
        assignment: event.rider ? { id: event.rider.id, name: event.rider.name } : null,
        riderLocation:
          event.rider && event.rider.lat !== null && event.rider.lng !== null
            ? { lat: event.rider.lat, lng: event.rider.lng }
            : s.riderLocation,
        lastEventAt: event.timestamp,
      }));
    });

    return () => {
      socket.removeAllListeners();
      socket.close();
      socketRef.current = null;
    };
  }, [orderId]);

  return { ...state, socket: socketRef.current };
}