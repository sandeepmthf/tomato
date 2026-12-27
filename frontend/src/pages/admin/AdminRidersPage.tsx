import { useEffect, useState } from 'react';
import { api, apiErrorMessage } from '../../api/client';
import { EmptyState, ErrorState, Spinner, formatTime } from '../../components/ui';
import type { AdminRider } from '../../api/types';

export function AdminRidersPage() {
  const [riders, setRiders] = useState<AdminRider[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    setError(null);
    try {
      const res = await api.get<{ success: boolean; data: { riders: AdminRider[] } }>(
        '/api/admin/riders?limit=500',
      );
      setRiders(res.data.data.riders);
    } catch (err) {
      setError(apiErrorMessage(err));
    }
  }

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 10000);
    return () => clearInterval(timer);
  }, []);

  if (error && !riders) return <ErrorState message={error} onRetry={load} />;
  if (!riders) return <Spinner label="Loading riders…" />;

  return (
    <div>
      <div className="mb-4 flex items-center justify-between">
        <h1 className="text-2xl font-bold tracking-tight">Riders</h1>
        <button className="btn-secondary" onClick={load}>
          Refresh
        </button>
      </div>

      {error && <p className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}

      {riders.length === 0 ? (
        <EmptyState title="No riders registered" />
      ) : (
        <div className="card overflow-x-auto p-0">
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead className="border-b border-stone-200 text-xs uppercase tracking-wide text-stone-400">
              <tr>
                <th className="px-4 py-3">Name</th>
                <th className="px-4 py-3">Email</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Capacity</th>
                <th className="px-4 py-3">Vehicle</th>
                <th className="px-4 py-3">Assignments</th>
                <th className="px-4 py-3">Offers</th>
                <th className="px-4 py-3">Joined</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {riders.map((rider) => (
                <tr key={rider.id}>
                  <td className="px-4 py-3 font-semibold">{rider.name}</td>
                  <td className="px-4 py-3 text-xs text-stone-500">{rider.email}</td>
                  <td className="px-4 py-3">
                    <span
                      className={`badge ${
                        rider.riderStatus === 'ONLINE'
                          ? 'bg-emerald-100 text-emerald-700'
                          : 'bg-stone-200 text-stone-600'
                      }`}
                    >
                      {rider.riderStatus}
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    {rider.reservedCapacity}/{rider.capacity}
                  </td>
                  <td className="px-4 py-3">{rider.vehicleType}</td>
                  <td className="px-4 py-3">{rider.totalAssignments}</td>
                  <td className="px-4 py-3">{rider.totalOffers}</td>
                  <td className="px-4 py-3 text-xs text-stone-500">{formatTime(rider.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}