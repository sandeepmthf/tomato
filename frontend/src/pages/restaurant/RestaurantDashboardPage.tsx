import { useCallback, useEffect, useState } from 'react';
import { api, apiErrorMessage } from '../../api/client';
import { EmptyState, ErrorState, Spinner, StatusBadge, formatMoney, formatTime } from '../../components/ui';
import type { MenuItem, OrderDto, OrderListResponse } from '../../api/types';
import { RestaurantProfileSetup } from './RestaurantProfileSetup';

interface ProfileResponse {
  success: boolean;
  data: { id: string; name: string; menuItems: MenuItem[] };
}

const ACTIVE_STATUSES: OrderDto['status'][] = ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP'];

export function RestaurantDashboardPage() {
  const [hasProfile, setHasProfile] = useState<boolean | null>(null);
  const [orders, setOrders] = useState<OrderDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState<string | null>(null);

  const checkProfile = useCallback(async () => {
    try {
      await api.get<ProfileResponse>('/api/restaurants/me');
      setHasProfile(true);
    } catch (err) {
      if (err && typeof err === 'object' && 'response' in err && (err as { response?: { status?: number } }).response?.status === 404) {
        setHasProfile(false);
      } else {
        setError(apiErrorMessage(err));
      }
    }
  }, []);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await api.get<{ success: boolean; data: OrderListResponse }>('/api/orders?limit=50');
      setOrders(res.data.data.orders);
    } catch (err) {
      setError(apiErrorMessage(err));
    }
  }, []);

  useEffect(() => {
    void checkProfile();
  }, [checkProfile]);

  useEffect(() => {
    if (!hasProfile) return;
    void load();
    const timer = setInterval(() => void load(), 5000);
    return () => clearInterval(timer);
  }, [hasProfile, load]);

  if (hasProfile === null) return <Spinner label="Checking your restaurant profile…" />;
  if (hasProfile === false) {
    return <RestaurantProfileSetup onCreated={() => { setHasProfile(true); void load(); }} />;
  }

  async function advance(order: OrderDto, status: 'ACCEPTED' | 'READY') {
    setActionBusy(order.id);
    try {
      await api.post(`/api/orders/${order.id}/status`, { status });
      await load();
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setActionBusy(null);
    }
  }

  const active = (orders ?? []).filter((o) => ACTIVE_STATUSES.includes(o.status));
  const incoming = active.filter((o) => o.status === 'PLACED');
  const preparing = active.filter((o) => o.status === 'ACCEPTED');
  const readyForPickup = active.filter((o) => o.status === 'READY');
  const onTheWay = active.filter((o) => o.status === 'PICKED_UP');

  if (error && !orders) return <ErrorState message={error} onRetry={load} />;
  if (orders === null) return <Spinner label="Loading orders…" />;

  function OrderCard({ order }: { order: OrderDto }) {
    return (
      <div className="card">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <p className="font-mono text-xs text-stone-400">{order.id.slice(0, 8)}…</p>
            <p className="mt-1 font-semibold">
              {formatMoney(order.total, order.currency)} · {order.items.length} item(s)
            </p>
            <p className="text-sm text-stone-500">{order.deliveryAddress}</p>
            <p className="mt-1 text-xs text-stone-400">
              Placed {formatTime(order.placedAt ?? order.createdAt)}
              {order.assignment && <> · Rider {order.assignment.riderName}</>}
            </p>
          </div>
          <StatusBadge status={order.status} />
        </div>
        <ul className="mt-3 divide-y divide-stone-100 text-sm">
          {order.items.map((item) => (
            <li key={item.id} className="flex justify-between py-1">
              <span>
                {item.name} <span className="text-stone-400">× {item.quantity}</span>
              </span>
              <span>{formatMoney(item.lineTotal, order.currency)}</span>
            </li>
          ))}
        </ul>
        <div className="mt-3 flex gap-2">
          {order.status === 'PLACED' && (
            <button
              className="btn-success"
              disabled={actionBusy === order.id}
              onClick={() => void advance(order, 'ACCEPTED')}
            >
              Accept order
            </button>
          )}
          {order.status === 'ACCEPTED' && (
            <button
              className="btn-primary"
              disabled={actionBusy === order.id}
              onClick={() => void advance(order, 'READY')}
            >
              Mark ready (starts dispatch)
            </button>
          )}
          {order.status === 'READY' && (
            <p className="text-sm text-stone-500">
              {order.assignment
                ? `Assigned to ${order.assignment.riderName} — waiting for pickup.`
                : 'Waiting for dispatch to assign a rider…'}
            </p>
          )}
          {order.status === 'PICKED_UP' && (
            <p className="text-sm text-stone-500">Rider on the way 🛵</p>
          )}
        </div>
      </div>
    );
  }

  return (
    <div>
      <div className="mb-4 flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Kitchen dashboard</h1>
          <p className="text-sm text-stone-500">Auto-refreshes every 5s. Marking READY triggers rider dispatch.</p>
        </div>
        <button className="btn-secondary" onClick={load}>
          Refresh
        </button>
      </div>

      {error && orders && (
        <p className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>
      )}

      {active.length === 0 ? (
        <EmptyState title="No active orders" hint="New paid orders will appear here automatically." />
      ) : (
        <div className="space-y-6">
          {[
            { title: `New orders (${incoming.length})`, list: incoming },
            { title: `Preparing (${preparing.length})`, list: preparing },
            { title: `Ready for pickup (${readyForPickup.length})`, list: readyForPickup },
            { title: `Out for delivery (${onTheWay.length})`, list: onTheWay },
          ]
            .filter((section) => section.list.length > 0)
            .map((section) => (
              <section key={section.title}>
                <h2 className="mb-2 text-sm font-bold uppercase tracking-wide text-stone-500">
                  {section.title}
                </h2>
                <div className="grid gap-3 lg:grid-cols-2">
                  {section.list.map((order) => (
                    <OrderCard key={order.id} order={order} />
                  ))}
                </div>
              </section>
            ))}
        </div>
      )}
    </div>
  );
}