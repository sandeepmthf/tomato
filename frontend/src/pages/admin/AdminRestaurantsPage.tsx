import { useEffect, useState } from 'react';
import { api, apiErrorMessage } from '../../api/client';
import { EmptyState, ErrorState, Spinner, formatTime } from '../../components/ui';
import type { AdminRestaurant } from '../../api/types';

export function AdminRestaurantsPage() {
  const [restaurants, setRestaurants] = useState<AdminRestaurant[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    setError(null);
    try {
      const res = await api.get<{ success: boolean; data: { restaurants: AdminRestaurant[] } }>(
        '/api/admin/restaurants?limit=500',
      );
      setRestaurants(res.data.data.restaurants);
    } catch (err) {
      setError(apiErrorMessage(err));
    }
  }

  useEffect(() => {
    void load();
  }, []);

  if (error && !restaurants) return <ErrorState message={error} onRetry={load} />;
  if (!restaurants) return <Spinner label="Loading restaurants…" />;

  return (
    <div>
      <div className="mb-4 flex items-center justify-between">
        <h1 className="text-2xl font-bold tracking-tight">Restaurants</h1>
        <button className="btn-secondary" onClick={load}>
          Refresh
        </button>
      </div>

      {error && <p className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}

      {restaurants.length === 0 ? (
        <EmptyState title="No restaurants registered" />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {restaurants.map((restaurant) => (
            <div key={restaurant.id} className="card">
              <div className="flex items-start justify-between gap-2">
                <h2 className="font-semibold">{restaurant.name}</h2>
                <span
                  className={`badge ${
                    restaurant.isActive ? 'bg-emerald-100 text-emerald-700' : 'bg-stone-200 text-stone-600'
                  }`}
                >
                  {restaurant.isActive ? 'active' : 'inactive'}
                </span>
              </div>
              <p className="mt-1 text-sm text-stone-500">{restaurant.address}</p>
              <p className="mt-1 text-xs text-stone-400">{restaurant.email}</p>
              <div className="mt-3 flex justify-between text-sm">
                <span>
                  <span className="font-bold">{restaurant.totalOrders}</span> orders
                </span>
                <span>
                  <span className="font-bold">{restaurant.menuItems}</span> menu items
                </span>
              </div>
              <p className="mt-2 text-xs text-stone-400">
                {restaurant.latitude.toFixed(4)}, {restaurant.longitude.toFixed(4)} · joined{' '}
                {formatTime(restaurant.createdAt)}
              </p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}