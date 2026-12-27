import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, apiErrorMessage } from '../../api/client';
import { EmptyState, ErrorState, Spinner, StatusBadge, formatMoney, formatTime } from '../../components/ui';
import type { OrderListResponse } from '../../api/types';

export function MyOrdersPage() {
  const [data, setData] = useState<OrderListResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await api.get<{ success: boolean; data: OrderListResponse }>('/api/orders?limit=50');
      setData(res.data.data);
    } catch (err) {
      setError(apiErrorMessage(err));
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 10000);
    return () => clearInterval(timer);
  }, [load]);

  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!data) return <Spinner label="Loading your orders…" />;

  if (data.orders.length === 0) {
    return (
      <div>
        <h1 className="mb-4 text-2xl font-bold tracking-tight">My orders</h1>
        <EmptyState title="No orders yet" hint="Place your first order from a restaurant page." />
        <div className="mt-4 text-center">
          <Link to="/restaurants" className="btn-primary">
            Browse restaurants
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div>
      <div className="mb-4 flex items-center justify-between">
        <h1 className="text-2xl font-bold tracking-tight">My orders</h1>
        <button className="btn-secondary" onClick={load}>
          Refresh
        </button>
      </div>
      <div className="space-y-3">
        {data.orders.map((order) => (
          <div key={order.id} className="card">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="font-semibold">{order.restaurant.name}</p>
                <p className="text-xs text-stone-500">
                  {formatTime(order.createdAt)} · {order.items.length} item(s) ·{' '}
                  {formatMoney(order.total, order.currency)}
                </p>
              </div>
              <div className="flex items-center gap-3">
                <StatusBadge status={order.status} />
                <Link to={`/orders/${order.id}/track`} className="btn-secondary">
                  {order.status === 'DELIVERED' || order.status === 'CANCELLED' ? 'View' : 'Track'}
                </Link>
              </div>
            </div>
            {order.assignment && (
              <p className="mt-2 text-xs text-stone-500">
                Rider: <span className="font-semibold text-stone-700">{order.assignment.riderName}</span>
              </p>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}