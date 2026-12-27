import { useState, type FormEvent } from 'react';
import { api, apiErrorMessage } from '../../api/client';
import { useAuth } from '../../auth/AuthContext';

interface ProfileForm {
  name: string;
  address: string;
  latitude: string;
  longitude: string;
}

export function RestaurantProfileSetup({ onCreated }: { onCreated: () => void }) {
  const { user } = useAuth();
  const [form, setForm] = useState<ProfileForm>({
    name: user?.name ? `${user.name}'s Kitchen` : '',
    address: '',
    latitude: '28.6139',
    longitude: '77.2090',
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await api.post('/api/restaurants', {
        userId: user?.id,
        name: form.name,
        address: form.address,
        latitude: Number(form.latitude),
        longitude: Number(form.longitude),
      });
      onCreated();
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-lg">
      <div className="card">
        <h1 className="text-xl font-bold">Set up your restaurant</h1>
        <p className="mt-1 text-sm text-stone-500">
          Your account exists — now create the restaurant profile customers will see. A starter
          menu is seeded; edit it under Menu.
        </p>
        <form onSubmit={onSubmit} className="mt-5 space-y-4">
          <div>
            <label className="label">Restaurant name</label>
            <input className="input" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </div>
          <div>
            <label className="label">Address</label>
            <input className="input" required value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label">Latitude</label>
              <input className="input" required value={form.latitude} onChange={(e) => setForm({ ...form, latitude: e.target.value })} />
            </div>
            <div>
              <label className="label">Longitude</label>
              <input className="input" required value={form.longitude} onChange={(e) => setForm({ ...form, longitude: e.target.value })} />
            </div>
          </div>
          {error && (
            <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">
              {error}
            </p>
          )}
          <button className="btn-primary w-full" disabled={busy} type="submit">
            {busy ? 'Creating…' : 'Create restaurant profile'}
          </button>
        </form>
      </div>
    </div>
  );
}