import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, apiErrorMessage } from '../../api/client';
import { EmptyState, ErrorState, Field, Spinner, formatMoney } from '../../components/ui';
import type { MenuItem } from '../../api/types';

interface ProfileResponse {
  success: boolean;
  data: { id: string; name: string; menuItems: MenuItem[] };
}

export function MenuManagerPage() {
  const [profile, setProfile] = useState<ProfileResponse['data'] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({ name: '', description: '', price: '', category: '' });
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await api.get<ProfileResponse>('/api/restaurants/me');
      setProfile(res.data.data);
    } catch (err) {
      setError(apiErrorMessage(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function addItem(e: FormEvent) {
    e.preventDefault();
    if (!profile) return;
    setBusy(true);
    setError(null);
    try {
      await api.post(`/api/restaurants/${profile.id}/menu-items`, {
        name: form.name,
        ...(form.description ? { description: form.description } : {}),
        price: Number(form.price),
        ...(form.category ? { category: form.category } : {}),
      });
      setForm({ name: '', description: '', price: '', category: '' });
      await load();
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function toggleAvailable(item: MenuItem) {
    try {
      await api.patch(`/api/restaurants/menu-items/${item.id}`, { isAvailable: !item.isAvailable });
      await load();
    } catch (err) {
      setError(apiErrorMessage(err));
    }
  }

  async function removeItem(item: MenuItem) {
    if (!window.confirm(`Delete "${item.name}" from the menu?`)) return;
    try {
      await api.delete(`/api/restaurants/menu-items/${item.id}`);
      await load();
    } catch (err) {
      setError(apiErrorMessage(err));
    }
  }

  if (error && !profile) return <ErrorState message={error} onRetry={load} />;
  if (!profile) return <Spinner label="Loading menu…" />;

  return (
    <div className="grid gap-5 lg:grid-cols-[1.4fr_1fr]">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Menu — {profile.name}</h1>
        <p className="mt-1 text-sm text-stone-500">
          Customers order these items; prices are re-computed server-side at checkout.
        </p>
        {error && (
          <p className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>
        )}
        <div className="mt-4 space-y-2">
          {profile.menuItems.length === 0 && (
            <EmptyState title="Menu is empty" hint="Add your first dish using the form." />
          )}
          {profile.menuItems.map((item) => (
            <div key={item.id} className="card flex items-center justify-between gap-3 py-3">
              <div>
                <p className="font-semibold">
                  {item.name}{' '}
                  {!item.isAvailable && (
                    <span className="badge bg-stone-200 text-stone-500">unavailable</span>
                  )}
                </p>
                {item.description && <p className="text-sm text-stone-500">{item.description}</p>}
                <p className="mt-0.5 text-xs text-stone-400">
                  {item.category ?? 'Uncategorised'} · {formatMoney(Number(item.price))}
                </p>
              </div>
              <div className="flex shrink-0 gap-2">
                <button className="btn-secondary" onClick={() => void toggleAvailable(item)}>
                  {item.isAvailable ? 'Mark sold out' : 'Mark available'}
                </button>
                <button className="btn-danger" onClick={() => void removeItem(item)}>
                  Delete
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>

      <div>
        <div className="card lg:sticky lg:top-20">
          <h2 className="font-semibold">Add menu item</h2>
          <form onSubmit={addItem} className="mt-3 space-y-3">
            <Field label="Name">
              <input
                className="input"
                required
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="Butter Chicken"
              />
            </Field>
            <Field label="Description (optional)">
              <input
                className="input"
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
                placeholder="Tandoori chicken in tomato-butter gravy"
              />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Price">
                <input
                  className="input"
                  required
                  type="number"
                  min="0"
                  step="0.01"
                  value={form.price}
                  onChange={(e) => setForm({ ...form, price: e.target.value })}
                  placeholder="320"
                />
              </Field>
              <Field label="Category (optional)">
                <input
                  className="input"
                  value={form.category}
                  onChange={(e) => setForm({ ...form, category: e.target.value })}
                  placeholder="Mains"
                />
              </Field>
            </div>
            <button className="btn-primary w-full" disabled={busy} type="submit">
              {busy ? 'Adding…' : 'Add item'}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}