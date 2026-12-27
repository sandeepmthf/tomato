import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { api, apiErrorMessage } from '../../api/client';
import { ErrorState, Spinner, StatusBadge, formatMoney, formatTime } from '../../components/ui';
import { OrderMap } from '../../components/OrderMap';
import { useOrderTracking } from '../../hooks/useOrderTracking';
import type { OrderDto } from '../../api/types';

const STEP_ORDER = ['PENDING_PAYMENT', 'PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED'] as const;

export function TrackOrderPage() {
  const { id } = useParams<{ id: string }>();
  const [order, setOrder] = useState<OrderDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const tracking = useOrderTracking(id);

  async function load() {
    if (!id) return;
    try {
      const res = await api.get<{ success: boolean; data: OrderDto }>(`/api/orders/${id}`);
      setOrder(res.data.data);
      setError(null);
    } catch (err) {
      setError(apiErrorMessage(err));
    }
  }

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 15000);
    return () => clearInterval(timer);
  }, [id]);

  // Keep the page status in sync with realtime events.
  useEffect(() => {
    if (tracking.status && order && tracking.status !== order.status) {
      void load();
    }
  }, [tracking.status]);

  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!order) return <Spinner label="Loading order…" />;

  const status = tracking.status ?? order.status;
  const stepIndex = STEP_ORDER.indexOf(status as (typeof STEP_ORDER)[number]);
  const delivery =
    order.deliveryLat !== null && order.deliveryLng !== null
      ? { lat: order.deliveryLat, lng: order.deliveryLng }
      : null;
  const riderLocation = tracking.riderLocation;

  return (
    <div className="grid gap-5 lg:grid-cols-[1.2fr_1fr]">
      <div className="space-y-5">
        <div className="card">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h1 className="text-xl font-bold">{order.restaurant.name}</h1>
              <p className="text-xs text-stone-500">
                Order {order.id.slice(0, 8)}… · {formatTime(order.createdAt)}
              </p>
            </div>
            <StatusBadge status={status as OrderDto['status']} />
          </div>

          <div className="mt-4">
            <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wide text-stone-400">
              {STEP_ORDER.map((s, i) => (
                <span key={s} className={i <= stepIndex ? 'text-[#e23d28]' : undefined}>
                  {s.replace('_', ' ')}
                </span>
              ))}
            </div>
            <div className="mt-1 h-2 overflow-hidden rounded-full bg-stone-200">
              <div
                className="h-full rounded-full bg-[#e23d28] transition-all"
                style={{ width: `${((stepIndex + 1) / STEP_ORDER.length) * 100}%` }}
              />
            </div>
          </div>

          <dl className="mt-4 grid grid-cols-2 gap-3 text-sm">
            <div>
              <dt className="text-stone-500">Total</dt>
              <dd className="font-bold">{formatMoney(order.total, order.currency)}</dd>
            </div>
            <div>
              <dt className="text-stone-500">Payment</dt>
              <dd className="font-semibold">{order.paymentStatus}</dd>
            </div>
            <div>
              <dt className="text-stone-500">ETA</dt>
              <dd className="font-semibold">
                {tracking.etaMinutes !== null ? `${tracking.etaMinutes} min` : 'Awaiting rider location'}
              </dd>
            </div>
            <div>
              <dt className="text-stone-500">Rider</dt>
              <dd className="font-semibold">
                {order.assignment?.riderName ?? tracking.assignment?.name ?? 'Not assigned yet'}
              </dd>
            </div>
          </dl>

          {order.status === 'PENDING_PAYMENT' && (
            <p className="mt-4 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
              Awaiting payment confirmation. The kitchen starts once payment is verified.
            </p>
          )}
          {status === 'DELIVERED' && (
            <p className="mt-4 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
              Delivered 🎉 Thanks for using Tomato Live!
            </p>
          )}
          {status === 'CANCELLED' && (
            <p className="mt-4 rounded-lg bg-stone-100 px-3 py-2 text-sm text-stone-600">
              This order was cancelled.
            </p>
          )}
        </div>

        <div className="card">
          <h2 className="mb-2 font-semibold">Items</h2>
          <ul className="divide-y divide-stone-100 text-sm">
            {order.items.map((item) => (
              <li key={item.id} className="flex justify-between py-2">
                <span>
                  {item.name} <span className="text-stone-400">× {item.quantity}</span>
                </span>
                <span className="font-semibold">{formatMoney(item.lineTotal, order.currency)}</span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-stone-400">Deliver to: {order.deliveryAddress}</p>
        </div>
      </div>

      <div className="space-y-5">
        <div className="card">
          <div className="mb-2 flex items-center justify-between">
            <h2 className="font-semibold">Live map</h2>
            <span
              className={`badge ${tracking.connected ? 'bg-emerald-100 text-emerald-700' : 'bg-stone-200 text-stone-600'}`}
            >
              {tracking.connected ? (tracking.subscribed ? 'Live' : 'Connecting…') : 'Offline'}
            </span>
          </div>
          <OrderMap delivery={delivery} rider={riderLocation} />
          {tracking.error && (
            <p className="mt-2 text-xs text-amber-700">Realtime: {tracking.error}</p>
          )}
          {tracking.lastEventAt && (
            <p className="mt-2 text-xs text-stone-400">
              Last update {formatTime(tracking.lastEventAt)}
            </p>
          )}
        </div>

        <div className="card text-sm">
          <h2 className="mb-2 font-semibold">How tracking works</h2>
          <p className="text-stone-500">
            Positions stream over Socket.IO from the dispatch backend: riders ping GPS every 5s,
            the server ranks nearby riders when your order hits READY, and ETAs recompute from
            live coordinates. Nothing here is simulated — events stop when the backend stops.
          </p>
        </div>
      </div>
    </div>
  );
}