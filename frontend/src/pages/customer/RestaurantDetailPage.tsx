import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, apiErrorMessage } from '../../api/client';
import { ErrorState, EmptyState, Spinner, formatMoney } from '../../components/ui';
import { useCart } from '../../cart/CartContext';
import type { MenuItem, RestaurantSummary } from '../../api/types';

interface RestaurantResponse {
  success: boolean;
  data: RestaurantSummary;
}

interface MenuResponse {
  success: boolean;
  data: { items: MenuItem[] };
}

export function RestaurantDetailPage() {
  const { id } = useParams<{ id: string }>();
  const [restaurant, setRestaurant] = useState<RestaurantSummary | null>(null);
  const [items, setItems] = useState<MenuItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { addToCart, lines, setQuantity } = useCart();

  async function load() {
    if (!id) return;
    setError(null);
    try {
      const [restRes, menuRes] = await Promise.all([
        api.get<RestaurantResponse>(`/api/restaurants/${id}`),
        api.get<MenuResponse>(`/api/restaurants/${id}/menu`),
      ]);
      setRestaurant(restRes.data.data);
      setItems(menuRes.data.data.items);
    } catch (err) {
      setError(apiErrorMessage(err));
    }
  }

  useEffect(() => {
    void load();
  }, [id]);

  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!restaurant || items === null) return <Spinner label="Loading menu…" />;

  const byCategory = new Map<string, MenuItem[]>();
  for (const item of items) {
    const key = item.category ?? 'Menu';
    const list = byCategory.get(key) ?? [];
    list.push(item);
    byCategory.set(key, list);
  }

  const qtyFor = (itemId: string) => lines.find((l) => l.itemId === itemId)?.quantity ?? 0;

  return (
    <div>
      <div className="mb-4">
        <Link to="/restaurants" className="text-sm text-stone-500 hover:text-[#e23d28]">
          ← All restaurants
        </Link>
        <h1 className="mt-1 text-2xl font-bold tracking-tight">{restaurant.name}</h1>
        <p className="text-sm text-stone-500">{restaurant.address}</p>
      </div>

      {items.length === 0 && (
        <EmptyState title="No menu published yet" hint="This restaurant hasn't added menu items." />
      )}

      {[...byCategory.entries()].map(([category, categoryItems]) => (
        <section key={category} className="mb-6">
          <h2 className="mb-2 text-sm font-bold uppercase tracking-wide text-stone-500">{category}</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            {categoryItems.map((item) => {
              const qty = qtyFor(item.id);
              return (
                <div key={item.id} className="card flex items-start justify-between gap-3">
                  <div>
                    <h3 className="font-semibold">{item.name}</h3>
                    {item.description && (
                      <p className="mt-0.5 text-sm text-stone-500">{item.description}</p>
                    )}
                    <p className="mt-1 text-sm font-bold text-[#e23d28]">
                      {formatMoney(Number(item.price))}
                    </p>
                  </div>
                  {qty === 0 ? (
                    <button
                      className="btn-secondary shrink-0"
                      onClick={() =>
                        addToCart(
                          { id: restaurant.id, name: restaurant.name },
                          { itemId: item.id, name: item.name, unitPrice: Number(item.price) },
                        )
                      }
                    >
                      Add +
                    </button>
                  ) : (
                    <div className="flex shrink-0 items-center gap-2">
                      <button className="btn-secondary px-2" onClick={() => setQuantity(item.id, qty - 1)} aria-label="Remove one">
                        −
                      </button>
                      <span className="w-6 text-center text-sm font-bold">{qty}</span>
                      <button className="btn-secondary px-2" onClick={() => setQuantity(item.id, qty + 1)} aria-label="Add one">
                        +
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      ))}

      {lines.length > 0 && (
        <div className="sticky bottom-4 z-30">
          <Link to="/checkout" className="btn-primary w-full shadow-lg">
            🛒 Checkout · {lines.reduce((n, l) => n + l.quantity, 0)} item(s)
          </Link>
        </div>
      )}
    </div>
  );
}