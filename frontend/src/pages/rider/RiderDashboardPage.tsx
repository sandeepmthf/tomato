import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { api, apiErrorMessage } from '../../api/client';
import { useAuth } from '../../auth/AuthContext';
import {
  EmptyState,
  ErrorState,
  Field,
  Spinner,
  formatMoney,
  formatTime,
} from '../../components/ui';
import type { OrderDto, OrderListResponse, RiderOffer, RiderProfile } from '../../api/types';

const PING_INTERVAL_MS = 5000;
const OFFER_POLL_MS = 3000;

export function RiderDashboardPage() {
  const [profile, setProfile] = useState<RiderProfile | null>(null);
  const [profileChecked, setProfileChecked] = useState(false);
  const [offers, setOffers] = useState<RiderOffer[]>([]);
  const [offerDetails, setOfferDetails] = useState<Map<string, OrderDto>>(new Map());
  const [orders, setOrders] = useState<OrderDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyOffer, setBusyOffer] = useState<string | null>(null);

  // Location sharing state
  const [sharing, setSharing] = useState(false);
  const [useGps, setUseGps] = useState(false);
  const [manual, setManual] = useState({ lat: '28.6139', lng: '77.2090' });
  const [lastPing, setLastPing] = useState<string | null>(null);
  const [pingError, setPingError] = useState<string | null>(null);
  const watchIdRef = useRef<number | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const latestFixRef = useRef<{ lat: number; lng: number } | null>(null);

  const loadProfile = useCallback(async () => {
    try {
      const res = await api.get<{ success: boolean; data: RiderProfile }>('/api/riders/me');
      setProfile(res.data.data);
    } catch (err) {
      const status = (err as { response?: { status?: number } })?.response?.status;
      if (status !== 404) {
        setError(apiErrorMessage(err));
      }
      setProfile(null);
    } finally {
      setProfileChecked(true);
    }
  }, []);

  useEffect(() => {
    void loadProfile();
  }, [loadProfile]);

  // ---- Location sharing ----
  const sendPing = useCallback(
    async (lat: number, lng: number) => {
      if (!profile) return;
      try {
        await api.post(`/api/riders/${profile.id}/location`, {
          lat,
          lng,
          timestamp: new Date().toISOString(),
        });
        setLastPing(new Date().toISOString());
        setPingError(null);
      } catch (err) {
        setPingError(apiErrorMessage(err));
      }
    },
    [profile],
  );

  useEffect(() => {
    if (!sharing || !profile) return;

    if (useGps && navigator.geolocation) {
      watchIdRef.current = navigator.geolocation.watchPosition(
        (pos) => {
          latestFixRef.current = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        },
        () => setPingError('GPS permission denied or unavailable — using last known/manual position.'),
        { enableHighAccuracy: true, timeout: 10000 },
      );
    }

    timerRef.current = setInterval(() => {
      const fix = useGps ? latestFixRef.current : { lat: Number(manual.lat), lng: Number(manual.lng) };
      if (fix && Number.isFinite(fix.lat) && Number.isFinite(fix.lng)) {
        void sendPing(fix.lat, fix.lng);
      }
    }, PING_INTERVAL_MS);

    return () => {
      if (watchIdRef.current !== null) {
        navigator.geolocation.clearWatch(watchIdRef.current);
        watchIdRef.current = null;
      }
      if (timerRef.current) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [sharing, useGps, manual, profile, sendPing]);

  async function toggleSharing() {
    if (!profile) return;
    const next = !sharing;
    setSharing(next);
    if (next) {
      // Going live: mark ONLINE and send an immediate ping.
      try {
        await api.post(`/api/riders/${profile.id}/availability`, { status: 'ONLINE' });
        setProfile({ ...profile, status: 'ONLINE' });
        const fix = useGps && latestFixRef.current ? latestFixRef.current : { lat: Number(manual.lat), lng: Number(manual.lng) };
        if (Number.isFinite(fix.lat) && Number.isFinite(fix.lng)) {
          await sendPing(fix.lat, fix.lng);
        }
      } catch (err) {
        setPingError(apiErrorMessage(err));
      }
    } else {
      try {
        await api.post(`/api/riders/${profile.id}/availability`, { status: 'OFFLINE' });
        setProfile({ ...profile, status: 'OFFLINE' });
      } catch (err) {
        setPingError(apiErrorMessage(err));
      }
    }
  }

  // ---- Offers + active deliveries polling ----
  useEffect(() => {
    if (!profile) return;

    async function poll() {
      try {
        const [offersRes, ordersRes] = await Promise.all([
          api.get<{ success: boolean; data: { offers: RiderOffer[] } }>(`/api/riders/${profile!.id}/offers`),
          api.get<{ success: boolean; data: OrderListResponse }>('/api/orders?limit=50'),
        ]);
        setOffers(offersRes.data.data.offers);
        setOrders(ordersRes.data.data.orders);

        const detailEntries = await Promise.all(
          offersRes.data.data.offers.map(async (offer) => {
            try {
              const res = await api.get<{ success: boolean; data: OrderDto }>(`/api/orders/${offer.order_id}`);
              return [offer.offer_id, res.data.data] as const;
            } catch {
              return null;
            }
          }),
        );
        setOfferDetails(
          new Map(detailEntries.filter((x): x is NonNullable<typeof x> => x !== null)),
        );
        setError(null);
      } catch (err) {
        setError(apiErrorMessage(err));
      }
    }

    void poll();
    const timer = setInterval(() => void poll(), OFFER_POLL_MS);
    return () => clearInterval(timer);
  }, [profile]);

  async function respond(offer: RiderOffer, accept: boolean) {
    if (!profile) return;
    setBusyOffer(offer.offer_id);
    try {
      await api.post(`/api/riders/${profile.id}/offers/${offer.offer_id}/${accept ? 'accept' : 'reject'}`);
      setOffers((current) => current.filter((o) => o.offer_id !== offer.offer_id));
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setBusyOffer(null);
    }
  }

  async function advanceDelivery(order: OrderDto, status: 'PICKED_UP' | 'DELIVERED') {
    setBusyOffer(order.id);
    try {
      await api.post(`/api/orders/${order.id}/status`, { status });
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setBusyOffer(null);
    }
  }

  // ---- Profile setup gate ----
  if (!profileChecked) return <Spinner label="Loading rider profile…" />;

  if (!profile) {
    return <RiderProfileSetup onCreated={() => void loadProfile()} />;
  }

  const activeDeliveries = (orders ?? []).filter((o) =>
    ['READY', 'PICKED_UP'].includes(o.status) && o.assignment?.riderId === profile.id,
  );

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Rider hub</h1>
          <p className="text-sm text-stone-500">
            {profile.name} · capacity {profile.reservedCapacity}/{profile.capacity} reserved ·{' '}
            <span className={profile.status === 'ONLINE' ? 'font-semibold text-emerald-600' : 'text-stone-500'}>
              {profile.status}
            </span>
          </p>
        </div>
        <button
          className={profile.status === 'ONLINE' ? 'btn-danger' : 'btn-success'}
          onClick={() => void toggleSharing()}
        >
          {profile.status === 'ONLINE' ? 'Go offline' : 'Go online'}
        </button>
      </div>

      {error && <div className="mb-4"><ErrorState message={error} /></div>}

      <div className="grid gap-5 lg:grid-cols-2">
        {/* ---- Location sharing ---- */}
        <section className="card">
          <h2 className="font-semibold">Location sharing</h2>
          <p className="mt-1 text-sm text-stone-500">
            Pings every {PING_INTERVAL_MS / 1000}s while online. Riders go offline automatically
            after 60s without a ping.
          </p>
          <div className="mt-3 space-y-3">
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={useGps}
                onChange={(e) => setUseGps(e.target.checked)}
                className="h-4 w-4 accent-[#e23d28]"
              />
              Use device GPS (asks for permission)
            </label>
            {!useGps && (
              <div className="grid grid-cols-2 gap-3">
                <Field label="Latitude">
                  <input className="input" value={manual.lat} onChange={(e) => setManual({ ...manual, lat: e.target.value })} />
                </Field>
                <Field label="Longitude">
                  <input className="input" value={manual.lng} onChange={(e) => setManual({ ...manual, lng: e.target.value })} />
                </Field>
              </div>
            )}
            <button
              className={sharing ? 'btn-secondary' : 'btn-primary'}
              onClick={() => setSharing((s) => !s)}
              disabled={profile.status !== 'ONLINE' && !sharing}
            >
              {sharing ? 'Stop sharing' : 'Start sharing pings'}
            </button>
            <p className="text-xs text-stone-400">
              {lastPing ? `Last ping sent ${formatTime(lastPing)}` : 'No pings sent yet'}
              {pingError && <span className="ml-2 text-red-600">· {pingError}</span>}
            </p>
          </div>
        </section>

        {/* ---- Incoming offers ---- */}
        <section className="card">
          <h2 className="font-semibold">Delivery offers</h2>
          <p className="mt-1 text-sm text-stone-500">
            Offers expire 30 seconds after creation; expired offers go to the next rider.
          </p>
          <div className="mt-3 space-y-3">
            {offers.length === 0 && (
              <p className="rounded-lg bg-stone-50 px-3 py-4 text-center text-sm text-stone-500">
                No active offers. Stay online near restaurants to receive them.
              </p>
            )}
            {offers.map((offer) => {
              const order = offerDetails.get(offer.offer_id);
              return (
                <div key={offer.offer_id} className="rounded-lg border border-stone-200 p-3">
                  {order ? (
                    <>
                      <p className="font-semibold">{order.restaurant.name}</p>
                      <p className="text-sm text-stone-500">
                        {formatMoney(order.total, order.currency)} · {order.items.length} item(s)
                      </p>
                      <p className="text-xs text-stone-400">Deliver to: {order.deliveryAddress}</p>
                    </>
                  ) : (
                    <p className="text-sm text-stone-500">Order {offer.order_id.slice(0, 8)}…</p>
                  )}
                  <div className="mt-2 flex gap-2">
                    <button
                      className="btn-success"
                      disabled={busyOffer === offer.offer_id}
                      onClick={() => void respond(offer, true)}
                    >
                      Accept
                    </button>
                    <button
                      className="btn-secondary"
                      disabled={busyOffer === offer.offer_id}
                      onClick={() => void respond(offer, false)}
                    >
                      Reject
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </div>

      {/* ---- Active deliveries ---- */}
      <section className="mt-5">
        <h2 className="mb-2 text-sm font-bold uppercase tracking-wide text-stone-500">
          Active deliveries ({activeDeliveries.length})
        </h2>
        {activeDeliveries.length === 0 ? (
          <EmptyState title="No active deliveries" hint="Accept an offer to start one." />
        ) : (
          <div className="grid gap-3 lg:grid-cols-2">
            {activeDeliveries.map((order) => (
              <div key={order.id} className="card">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="font-semibold">{order.restaurant.name}</p>
                    <p className="text-sm text-stone-500">
                      {formatMoney(order.total, order.currency)} · placed {formatTime(order.placedAt)}
                    </p>
                    <p className="text-xs text-stone-400">Deliver to: {order.deliveryAddress}</p>
                    {order.deliveryLat !== null && order.deliveryLng !== null && (
                      <p className="text-xs text-stone-400">
                        Destination: {order.deliveryLat.toFixed(4)}, {order.deliveryLng.toFixed(4)}
                      </p>
                    )}
                  </div>
                  <span className="badge bg-cyan-100 text-cyan-800">{order.status.replace('_', ' ')}</span>
                </div>
                <div className="mt-3">
                  {order.status === 'READY' && (
                    <button
                      className="btn-primary"
                      disabled={busyOffer === order.id}
                      onClick={() => void advanceDelivery(order, 'PICKED_UP')}
                    >
                      Mark picked up
                    </button>
                  )}
                  {order.status === 'PICKED_UP' && (
                    <button
                      className="btn-success"
                      disabled={busyOffer === order.id}
                      onClick={() => void advanceDelivery(order, 'DELIVERED')}
                    >
                      Mark delivered
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

function RiderProfileSetup({ onCreated }: { onCreated: () => void }) {
  const { user } = useAuth();
  const [form, setForm] = useState({ name: user?.name ?? '', vehicleType: 'bike', capacity: '2' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.post('/api/riders', {
        name: form.name,
        vehicleType: form.vehicleType,
        capacity: Number(form.capacity),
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
        <h1 className="text-xl font-bold">Create your rider profile</h1>
        <p className="mt-1 text-sm text-stone-500">
          Your account exists — add the rider profile the dispatch engine assigns orders to.
        </p>
        <form onSubmit={onSubmit} className="mt-5 space-y-4">
          <Field label="Display name">
            <input className="input" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Vehicle">
              <select className="input" value={form.vehicleType} onChange={(e) => setForm({ ...form, vehicleType: e.target.value })}>
                <option value="bike">Bike</option>
                <option value="scooter">Scooter</option>
                <option value="bicycle">Bicycle</option>
                <option value="car">Car</option>
              </select>
            </Field>
            <Field label="Capacity (concurrent orders)">
              <input
                className="input"
                type="number"
                min={1}
                max={10}
                required
                value={form.capacity}
                onChange={(e) => setForm({ ...form, capacity: e.target.value })}
              />
            </Field>
          </div>
          {error && (
            <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">
              {error}
            </p>
          )}
          <button className="btn-primary w-full" disabled={busy} type="submit">
            {busy ? 'Creating…' : 'Create rider profile'}
          </button>
        </form>
      </div>
    </div>
  );
}