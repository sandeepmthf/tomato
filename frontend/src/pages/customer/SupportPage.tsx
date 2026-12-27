import { useEffect, useState, type FormEvent } from 'react';
import { api, apiErrorMessage } from '../../api/client';
import { Field, Spinner, formatTime } from '../../components/ui';
import type { OrderListResponse, SupportResponse } from '../../api/types';

const SUGGESTIONS = [
  'Where is my order?',
  'Why is my order late?',
  'What is the ETA for my order?',
];

export function SupportPage() {
  const [orders, setOrders] = useState<OrderListResponse['orders'] | null>(null);
  const [orderId, setOrderId] = useState<string>('');
  const [question, setQuestion] = useState('Where is my order?');
  const [answer, setAnswer] = useState<SupportResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .get<{ success: boolean; data: OrderListResponse }>('/api/orders?limit=20')
      .then((res) => {
        setOrders(res.data.data.orders);
        if (res.data.data.orders.length > 0) {
          setOrderId((current) => current || res.data.data.orders[0]!.id);
        }
      })
      .catch(() => setOrders([]));
  }, []);

  async function ask(q: string) {
    if (!orderId) {
      setError('Select an order first — the assistant only answers about your own orders.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.post<{ success: boolean; data: SupportResponse }>('/api/support/ask', {
        question: q,
        orderId,
      });
      setAnswer(res.data.data);
    } catch (err) {
      setError(apiErrorMessage(err));
      setAnswer(null);
    } finally {
      setBusy(false);
    }
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    void ask(question);
  }

  return (
    <div className="mx-auto max-w-2xl">
      <h1 className="text-2xl font-bold tracking-tight">Customer support</h1>
      <p className="mt-1 text-sm text-stone-500">
        Answers are grounded in real order, rider and ETA data from the backend. The assistant
        cannot invent statuses or locations.
      </p>

      <form onSubmit={onSubmit} className="card mt-5 space-y-4">
        <Field label="Order">
          <select className="input" value={orderId} onChange={(e) => setOrderId(e.target.value)} required>
            <option value="">Select one of your orders…</option>
            {(orders ?? []).map((o) => (
              <option key={o.id} value={o.id}>
                {o.restaurant.name} · {o.status.replace('_', ' ')} · {formatTime(o.createdAt)}
              </option>
            ))}
          </select>
        </Field>
        {orders?.length === 0 && (
          <p className="text-sm text-stone-500">You have no orders yet — place one first.</p>
        )}
        <Field label="Question">
          <textarea
            className="input min-h-20"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            maxLength={1000}
            required
          />
        </Field>
        <div className="flex flex-wrap gap-2">
          {SUGGESTIONS.map((s) => (
            <button key={s} type="button" className="btn-secondary" onClick={() => { setQuestion(s); void ask(s); }}>
              {s}
            </button>
          ))}
        </div>
        {error && (
          <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">
            {error}
          </p>
        )}
        <button className="btn-primary w-full" disabled={busy || !orderId} type="submit">
          {busy ? 'Asking…' : 'Ask'}
        </button>
      </form>

      {busy && !answer && <Spinner label="Consulting order data…" />}

      {answer && (
        <div className="card mt-5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-semibold">Answer</h2>
            <span className="badge bg-stone-100 text-stone-600">
              {answer.provider === 'llm' ? 'LLM (grounded)' : 'Deterministic (grounded)'}
            </span>
          </div>
          <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed">{answer.answer}</p>

          <div className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
            <div className="rounded-lg bg-stone-50 p-3">
              <p className="text-xs font-semibold uppercase text-stone-400">Order status</p>
              <p className="mt-1 font-semibold">{answer.data.orderStatus ?? 'unavailable'}</p>
            </div>
            <div className="rounded-lg bg-stone-50 p-3">
              <p className="text-xs font-semibold uppercase text-stone-400">ETA</p>
              <p className="mt-1 font-semibold">
                {answer.data.etaMinutes !== null ? `${answer.data.etaMinutes} min` : 'unavailable'}
              </p>
            </div>
            {answer.data.riderLocation && (
              <div className="rounded-lg bg-stone-50 p-3">
                <p className="text-xs font-semibold uppercase text-stone-400">Rider position</p>
                <p className="mt-1 font-semibold">
                  {answer.data.riderLocation.lat.toFixed(4)}, {answer.data.riderLocation.lng.toFixed(4)}
                </p>
              </div>
            )}
            {answer.data.delayReason && (
              <div className="rounded-lg bg-stone-50 p-3">
                <p className="text-xs font-semibold uppercase text-stone-400">Delay classification</p>
                <p className="mt-1 font-semibold">{answer.data.delayReason.replace(/_/g, ' ')}</p>
              </div>
            )}
          </div>

          <p className="mt-4 text-xs text-stone-400">
            Sources: {answer.sources.join(', ') || 'none'} · grounded:{' '}
            {answer.grounded ? 'yes (tool results only)' : 'no'}
          </p>

          {answer.data.timeline && answer.data.timeline.length > 0 && (
            <div className="mt-4">
              <p className="text-xs font-semibold uppercase text-stone-400">Timeline</p>
              <ol className="mt-2 space-y-1 text-sm">
                {answer.data.timeline.map((t, i) => (
                  <li key={i} className="flex justify-between">
                    <span>{t.status.replace(/_/g, ' ')}</span>
                    <span className="text-stone-400">{formatTime(t.at)}</span>
                  </li>
                ))}
              </ol>
            </div>
          )}
        </div>
      )}
    </div>
  );
}