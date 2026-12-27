import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, apiErrorMessage } from '../../api/client';
import { Field, formatMoney } from '../../components/ui';
import { useCart } from '../../cart/CartContext';

interface CreatedOrder {
  success: boolean;
  data: { id: string; status: string; total: number; currency: string };
}

export function CheckoutPage() {
  const { lines, restaurantId, restaurantName, subtotal, clearCart } = useCart();
  const navigate = useNavigate();
  const [address, setAddress] = useState('');
  const [lat, setLat] = useState<string>('');
  const [lng, setLng] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [locating, setLocating] = useState(false);

  if (!restaurantId || lines.length === 0) {
    return (
      <div className="card text-center">
        <p className="font-semibold">Your cart is empty</p>
        <Link to="/restaurants" className="btn-primary mt-3">
          Browse restaurants
        </Link>
      </div>
    );
  }

  function useDeviceLocation() {
    if (!navigator.geolocation) {
      setError('Geolocation is not available in this browser. Enter coordinates manually.');
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLat(pos.coords.latitude.toFixed(6));
        setLng(pos.coords.longitude.toFixed(6));
        setLocating(false);
      },
      () => {
        setLocating(false);
        setError('Could not read device location. Enter coordinates manually.');
      },
      { timeout: 8000 },
    );
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await api.post<CreatedOrder>(
        '/api/orders',
        {
          restaurantId,
          items: lines.map((l) => ({ name: l.name, quantity: l.quantity, unitPrice: l.unitPrice })),
          deliveryAddress: address,
          ...(lat && lng ? { deliveryLat: Number(lat), deliveryLng: Number(lng) } : {}),
        },
        {
          headers: { 'Idempotency-Key': crypto.randomUUID() },
        },
      );
      clearCart();
      navigate(`/orders/${res.data.data.id}/track`, { replace: true });
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-2xl">
      <h1 className="text-2xl font-bold tracking-tight">Checkout</h1>
      <p className="mt-1 text-sm text-stone-500">Ordering from {restaurantName}</p>

      <form onSubmit={onSubmit} className="mt-5 space-y-5">
        <div className="card">
          <h2 className="mb-3 font-semibold">Your items</h2>
          <ul className="divide-y divide-stone-100">
            {lines.map((l) => (
              <li key={l.itemId} className="flex items-center justify-between py-2 text-sm">
                <span>
                  {l.name} <span className="text-stone-400">× {l.quantity}</span>
                </span>
                <span className="font-semibold">{formatMoney(l.unitPrice * l.quantity)}</span>
              </li>
            ))}
          </ul>
          <div className="mt-3 space-y-1 border-t border-stone-200 pt-3 text-sm">
            <div className="flex justify-between text-stone-500">
              <span>Subtotal</span>
              <span>{formatMoney(subtotal)}</span>
            </div>
            <div className="flex justify-between text-stone-500">
              <span>Delivery fee</span>
              <span>computed by server</span>
            </div>
            <div className="flex justify-between text-base font-bold">
              <span>Total</span>
              <span>{formatMoney(subtotal)} + fee</span>
            </div>
          </div>
        </div>

        <div className="card space-y-4">
          <Field label="Delivery address">
            <input
              className="input"
              required
              minLength={5}
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="Flat 12, 2nd Cross, Indiranagar…"
            />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Latitude (for accurate ETA & dispatch)">
              <input
                className="input"
                inputMode="decimal"
                value={lat}
                onChange={(e) => setLat(e.target.value)}
                placeholder="28.6139"
              />
            </Field>
            <Field label="Longitude">
              <input
                className="input"
                inputMode="decimal"
                value={lng}
                onChange={(e) => setLng(e.target.value)}
                placeholder="77.2090"
              />
            </Field>
          </div>
          <button type="button" className="btn-secondary" onClick={useDeviceLocation} disabled={locating}>
            {locating ? 'Locating…' : '📍 Use my device location'}
          </button>
          <p className="text-xs text-stone-500">
            Coordinates power rider dispatch ranking and live ETA. Without them the order still
            works, but ETA will be unavailable.
          </p>
        </div>

        {error && (
          <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">
            {error}
          </p>
        )}

        <div className="flex gap-3">
          <button className="btn-primary flex-1" disabled={busy} type="submit">
            {busy ? 'Placing order…' : 'Place order'}
          </button>
          <Link to="/restaurants" className="btn-secondary">
            Keep browsing
          </Link>
        </div>
      </form>

      <div className="card mt-5 border-amber-200 bg-amber-50">
        <p className="text-sm font-semibold text-amber-800">Payment</p>
        <p className="mt-1 text-sm text-amber-700">
          Orders are created as <strong>Awaiting payment</strong>. In production the payment
          provider confirms via a signed webhook. For local demos, confirm payment with:
        </p>
        <pre className="mt-2 overflow-x-auto rounded bg-white/70 p-2 text-xs text-stone-700">
          bash scripts/simulate-payment.sh &lt;orderId&gt; &lt;amount&gt;
        </pre>
      </div>
    </div>
  );
}