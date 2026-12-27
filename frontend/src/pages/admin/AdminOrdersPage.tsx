import { useCallback, useEffect, useState } from 'react';
import { api, apiErrorMessage } from '../../api/client';
import { EmptyState, ErrorState, Spinner, StatusBadge, formatMoney, formatTime } from '../../components/ui';
import type { OrderDto, OrderListResponse } from '../../api/types';

const STATUS_FILTERS = [
  '',
  'PENDING_PAYMENT',
  'PLACED',
  'ACCEPTED',
  'READY',
  'PICKED_UP',
  'DELIVERED',
  'CANCELLED',
] as const;

interface DelayClassification {
  reason: string;
  detail: string;
}

export function AdminOrdersPage() {
  const [status, setStatus] = useState<string>('');
  const [data, setData] = useState<OrderListResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [classifications, setClassifications] = useState<Map<string, DelayClassification>>(new Map());

  const load = useCallback(async () => {
    setError(null);
    try {
      const query = status ? `?status=${status}&limit=100` : '?limit=100';
      const res = await api.get<{ success: boolean; data: OrderListResponse }>(`/api/admin/orders${query}`);
      setData(res.data.data);
    } catch (err) {
      setError(apiErrorMessage(err));
    }
  }, [status]);

  useEffect(() => {
    void load();
  }, [load]);

  async function classify(order: OrderDto) {
    try {
      const res = await api.get<{ success: boolean; data: DelayClassification }>(
        `/api/admin/orders/${order.id}/delay-classification`,
      );
      setClassifications((current) => new Map(current).set(order.id, res.data.data));
    } catch (err) {
      setError(apiErrorMessage(err));
    }
  }

  if (error && !data) return <ErrorState message={error} onRetry={load} />;
  if (!data) return <Spinner label="Loading orders…" />;

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold tracking-tight">All orders</h1>
        <div className="flex items-center gap-2">
          <select className="input w-auto" value={status} onChange={(e) => setStatus(e.target.value)}>
            {STATUS_FILTERS.map((s) => (
              <option key={s} value={s}>
                {s === '' ? 'All statuses' : s.replace(/_/g, ' ')}
              </option>
            ))}
          </select>
          <button className="btn-secondary" onClick={load}>
            Refresh
          </button>
        </div>
      </div>

      {error && <p className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}

      {data.orders.length === 0 ? (
        <EmptyState title="No orders match this filter" />
      ) : (
        <div className="card overflow-x-auto p-0">
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead className="border-b border-stone-200 text-xs uppercase tracking-wide text-stone-400">
              <tr>
                <th className="px-4 py-3">Order</th>
                <th className="px-4 py-3">Restaurant</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Payment</th>
                <th className="px-4 py-3">Total</th>
                <th className="px-4 py-3">Rider</th>
                <th className="px-4 py-3">Created</th>
                <th className="px-4 py-3">Delay</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {data.orders.map((order) => {
                const cls = classifications.get(order.id);
                return (
                  <tr key={order.id} className="align-top">
                    <td className="px-4 py-3 font-mono text-xs">{order.id.slice(0, 8)}…</td>
                    <td className="px-4 py-3">{order.restaurant.name}</td>
                    <td className="px-4 py-3">
                      <StatusBadge status={order.status} />
                    </td>
                    <td className="px-4 py-3 text-xs">{order.paymentStatus}</td>
                    <td className="px-4 py-3 font-semibold">{formatMoney(order.total, order.currency)}</td>
                    <td className="px-4 py-3">{order.assignment?.riderName ?? '—'}</td>
                    <td className="px-4 py-3 text-xs text-stone-500">{formatTime(order.createdAt)}</td>
                    <td className="px-4 py-3">
                      {cls ? (
                        <span className="text-xs" title={cls.detail}>
                          <span className="badge bg-violet-100 text-violet-800">
                            {cls.reason.replace(/_/g, ' ')}
                          </span>
                        </span>
                      ) : (
                        <button className="btn-secondary px-2 py-1 text-xs" onClick={() => void classify(order)}>
                          Classify
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-2 text-xs text-stone-400">Showing {data.orders.length} of {data.total} orders.</p>
    </div>
  );
}