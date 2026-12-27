import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, apiErrorMessage } from '../../api/client';
import { ErrorState, EmptyState, Spinner } from '../../components/ui';
import { useCart } from '../../cart/CartContext';
import type { RestaurantSummary } from '../../api/types';

interface RestaurantsResponse {
  success: boolean;
  data: { restaurants: RestaurantSummary[] };
}

export function RestaurantsPage() {
  const [restaurants, setRestaurants] = useState<RestaurantSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { lines, restaurantName } = useCart();

  async function load() {
    setError(null);
    setRestaurants(null);
    try {
      const res = await api.get<RestaurantsResponse>('/api/restaurants');
      setRestaurants(res.data.data.restaurants);
    } catch (err) {
      setError(apiErrorMessage(err));
    }
  }

  useEffect(() => {
    void load();
  }, []);

  return (
    <div>
      <div className="mb-4 flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Restaurants</h1>
          <p className="text-sm text-stone-500">Browse menus and place real orders on the live backend.</p>
        </div>
        {lines.length > 0 && (
          <Link to="/checkout" className="btn-primary">
            🛒 Cart ({lines.reduce((n, l) => n + l.quantity, 0)}) · {restaurantName}
          </Link>
        )}
      </div>

      {error && <ErrorState message={error} onRetry={load} />}
      {!error && restaurants === null && <Spinner label="Loading restaurants…" />}
      {!error && restaurants?.length === 0 && (
        <EmptyState
          title="No restaurants yet"
          hint="Register a restaurant account and create a profile to see it here."
        />
      )}

      {restaurants && restaurants.length > 0 && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {restaurants.map((r) => (
            <Link key={r.id} to={`/restaurants/${r.id}`} className="card transition-shadow hover:shadow-md">
              <div className="flex items-start justify-between gap-2">
                <h2 className="text-lg font-semibold">{r.name}</h2>
                <span className="badge bg-stone-100 text-stone-600">
                  {r._count?.menuItems ?? '—'} items
                </span>
              </div>
              <p className="mt-1 text-sm text-stone-500">{r.address}</p>
              <p className="mt-3 text-xs text-stone-400">
                {Number(r.latitude).toFixed(4)}, {Number(r.longitude).toFixed(4)}
              </p>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}