import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, apiErrorMessage } from '../../api/client';
import { ErrorState, Spinner, formatMoney } from '../../components/ui';
import type { AdminMetrics } from '../../api/types';

function MetricCard({ label, value, sub }: { label: string; value: string | number; sub?: string }) {
  return (
    <div className="card">
      <p className="text-xs font-semibold uppercase tracking-wide text-stone-400">{label}</p>
      <p className="mt-1 text-2xl font-bold tracking-tight">{value}</p>
      {sub && <p className="mt-0.5 text-xs text-stone-500">{sub}</p>}
    </div>
  );
}

export function AdminDashboardPage() {
  const [metrics, setMetrics] = useState<AdminMetrics | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    setError(null);
    try {
      const res = await api.get<{ success: boolean; data: AdminMetrics }>('/api/admin/metrics');
      setMetrics(res.data.data);
    } catch (err) {
      setError(apiErrorMessage(err));
    }
  }

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 10000);
    return () => clearInterval(timer);
  }, []);

  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!metrics) return <Spinner label="Loading metrics…" />;

  return (
    <div>
      <div className="mb-4 flex items-center justify-between">
        <h1 className="text-2xl font-bold tracking-tight">Operations overview</h1>
        <button className="btn-secondary" onClick={load}>
          Refresh
        </button>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <MetricCard label="Orders (total)" value={metrics.orders.total} sub={`${metrics.orders.today} today`} />
        <MetricCard
          label="Revenue (paid orders)"
          value={formatMoney(metrics.orders.paidRevenue)}
        />
        <MetricCard
          label="Riders online (fresh)"
          value={metrics.riders.freshOnline}
          sub={`${metrics.riders.total} registered · avg capacity ${Number(metrics.riders.avgCapacity).toFixed(1)}`}
        />
        <MetricCard
          label="Avg dispatch latency"
          value={metrics.dispatch.avgDispatchLatencySec !== null ? `${metrics.dispatch.avgDispatchLatencySec}s` : '—'}
          sub="READY → assigned (last 1000 orders)"
        />
      </div>

      <div className="mt-5 grid gap-4 lg:grid-cols-3">
        <div className="card">
          <h2 className="mb-3 font-semibold">Orders by status</h2>
          <ul className="space-y-2 text-sm">
            {Object.entries(metrics.orders.byStatus)
              .sort((a, b) => b[1] - a[1])
              .map(([status, count]) => (
                <li key={status} className="flex items-center justify-between">
                  <span className="text-stone-600">{status.replace(/_/g, ' ')}</span>
                  <span className="font-bold">{count}</span>
                </li>
              ))}
            {Object.keys(metrics.orders.byStatus).length === 0 && (
              <li className="text-stone-400">No orders yet</li>
            )}
          </ul>
          <Link to="/admin/orders" className="btn-secondary mt-4 w-full">
            All orders
          </Link>
        </div>

        <div className="card">
          <h2 className="mb-3 font-semibold">Dispatch health</h2>
          <ul className="space-y-2 text-sm">
            <li className="flex justify-between">
              <span className="text-stone-600">Pending offers</span>
              <span className="font-bold">{metrics.dispatch.pendingOffers}</span>
            </li>
            <li className="flex justify-between">
              <span className="text-stone-600">Active assignments</span>
              <span className="font-bold">{metrics.dispatch.activeAssignments}</span>
            </li>
            {Object.entries(metrics.dispatch.offersToday).map(([status, count]) => (
              <li key={status} className="flex justify-between">
                <span className="text-stone-600">Offers today · {status.toLowerCase()}</span>
                <span className="font-bold">{count}</span>
              </li>
            ))}
          </ul>
          <Link to="/admin/dispatch" className="btn-secondary mt-4 w-full">
            Dispatch monitor
          </Link>
        </div>

        <div className="card">
          <h2 className="mb-3 font-semibold">Fleet & partners</h2>
          <ul className="space-y-2 text-sm">
            {Object.entries(metrics.riders.byStatus).map(([status, count]) => (
              <li key={status} className="flex justify-between">
                <span className="text-stone-600">Riders · {status.toLowerCase()}</span>
                <span className="font-bold">{count}</span>
              </li>
            ))}
            <li className="flex justify-between">
              <span className="text-stone-600">Capacity reserved fleet-wide</span>
              <span className="font-bold">{metrics.riders.totalReservedCapacity}</span>
            </li>
            <li className="flex justify-between">
              <span className="text-stone-600">Restaurants (active/total)</span>
              <span className="font-bold">
                {metrics.restaurants.active}/{metrics.restaurants.total}
              </span>
            </li>
          </ul>
          <div className="mt-4 flex gap-2">
            <Link to="/admin/riders" className="btn-secondary flex-1">
              Riders
            </Link>
            <Link to="/admin/restaurants" className="btn-secondary flex-1">
              Restaurants
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}