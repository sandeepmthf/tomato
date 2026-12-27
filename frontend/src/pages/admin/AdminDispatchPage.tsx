import { useEffect, useState } from 'react';
import { api, apiErrorMessage } from '../../api/client';
import { EmptyState, ErrorState, OfferBadge, Spinner, formatTime } from '../../components/ui';
import type { AdminOffer } from '../../api/types';

const FILTERS = ['', 'PENDING', 'ACCEPTED', 'REJECTED', 'EXPIRED', 'CANCELLED'] as const;

export function AdminDispatchPage() {
  const [filter, setFilter] = useState<string>('');
  const [offers, setOffers] = useState<AdminOffer[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    setError(null);
    try {
      const query = filter ? `?status=${filter}&limit=200` : '?limit=200';
      const res = await api.get<{ success: boolean; data: { offers: AdminOffer[] } }>(
        `/api/admin/offers${query}`,
      );
      setOffers(res.data.data.offers);
    } catch (err) {
      setError(apiErrorMessage(err));
    }
  }

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 5000);
    return () => clearInterval(timer);
  }, [filter]);

  if (error && !offers) return <ErrorState message={error} onRetry={load} />;
  if (!offers) return <Spinner label="Loading dispatch activity…" />;

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Dispatch monitor</h1>
          <p className="text-sm text-stone-500">
            Live offer lifecycle: PENDING → ACCEPTED / REJECTED / EXPIRED. Auto-refreshes every 5s.
          </p>
        </div>
        <select className="input w-auto" value={filter} onChange={(e) => setFilter(e.target.value)}>
          {FILTERS.map((f) => (
            <option key={f} value={f}>
              {f === '' ? 'All offers' : f}
            </option>
          ))}
        </select>
      </div>

      {error && <p className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}

      {offers.length === 0 ? (
        <EmptyState title="No offers yet" hint="Offers appear when READY orders are dispatched." />
      ) : (
        <div className="card overflow-x-auto p-0">
          <table className="w-full min-w-[760px] text-left text-sm">
            <thead className="border-b border-stone-200 text-xs uppercase tracking-wide text-stone-400">
              <tr>
                <th className="px-4 py-3">Offer</th>
                <th className="px-4 py-3">Order</th>
                <th className="px-4 py-3">Rider</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Distance</th>
                <th className="px-4 py-3">Offered</th>
                <th className="px-4 py-3">Expires</th>
                <th className="px-4 py-3">Responded</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {offers.map((offer) => (
                <tr key={offer.offer_id}>
                  <td className="px-4 py-3 font-mono text-xs">{offer.offer_id.slice(0, 8)}…</td>
                  <td className="px-4 py-3">
                    <span className="font-mono text-xs">{offer.order_id.slice(0, 8)}…</span>
                    <span className="ml-2 text-xs text-stone-400">{offer.order_status}</span>
                  </td>
                  <td className="px-4 py-3">{offer.rider_name}</td>
                  <td className="px-4 py-3">
                    <OfferBadge status={offer.offer_status} />
                  </td>
                  <td className="px-4 py-3">
                    {offer.distance_meters !== null ? `${Math.round(offer.distance_meters)} m` : '—'}
                  </td>
                  <td className="px-4 py-3 text-xs text-stone-500">{formatTime(offer.offered_at)}</td>
                  <td className="px-4 py-3 text-xs text-stone-500">{formatTime(offer.expires_at)}</td>
                  <td className="px-4 py-3 text-xs text-stone-500">{formatTime(offer.responded_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}