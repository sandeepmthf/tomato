import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../../auth/AuthContext';
import { apiErrorMessage } from '../../api/client';
import { Field } from '../../components/ui';
import type { UserRole } from '../../api/types';

const ROLE_INFO: Record<Exclude<UserRole, 'ADMIN'>, { label: string; hint: string }> = {
  CUSTOMER: { label: 'Customer', hint: 'Order food and track deliveries live' },
  RESTAURANT: { label: 'Restaurant', hint: 'Receive orders and manage your menu' },
  RIDER: { label: 'Rider', hint: 'Get delivery offers and share your location' },
};

export function RegisterPage() {
  const { register, homePathFor } = useAuth();
  const navigate = useNavigate();
  const [form, setForm] = useState({
    name: '',
    email: '',
    password: '',
    role: 'CUSTOMER' as Exclude<UserRole, 'ADMIN'>,
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function set<K extends keyof typeof form>(key: K, value: (typeof form)[K]) {
    setForm((f) => ({ ...f, [key]: value }));
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const user = await register({ ...form, role: form.role as UserRole });
      navigate(homePathFor(user.role), { replace: true });
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-md">
      <div className="card">
        <h1 className="text-xl font-bold">Create your account</h1>
        <form onSubmit={onSubmit} className="mt-5 space-y-4">
          <Field label="I am a…">
            <div className="grid grid-cols-3 gap-2">
              {(Object.keys(ROLE_INFO) as Array<Exclude<UserRole, 'ADMIN'>>).map((role) => (
                <button
                  key={role}
                  type="button"
                  onClick={() => set('role', role)}
                  className={`rounded-lg border px-2 py-2 text-sm font-semibold transition-colors ${
                    form.role === role
                      ? 'border-[#e23d28] bg-[#e23d28]/10 text-[#e23d28]'
                      : 'border-stone-300 bg-white text-stone-600 hover:bg-stone-50'
                  }`}
                >
                  {ROLE_INFO[role].label}
                </button>
              ))}
            </div>
            <p className="mt-1 text-xs text-stone-500">{ROLE_INFO[form.role].hint}</p>
          </Field>
          <Field label="Full name">
            <input
              className="input"
              required
              value={form.name}
              onChange={(e) => set('name', e.target.value)}
              placeholder="Ada Tomato"
            />
          </Field>
          <Field label="Email">
            <input
              className="input"
              type="email"
              required
              autoComplete="email"
              value={form.email}
              onChange={(e) => set('email', e.target.value)}
              placeholder="you@example.com"
            />
          </Field>
          <Field
            label="Password"
            error={
              form.password && form.password.length < 10
                ? 'At least 10 characters, including letters and numbers'
                : undefined
            }
          >
            <input
              className="input"
              type="password"
              required
              minLength={10}
              autoComplete="new-password"
              value={form.password}
              onChange={(e) => set('password', e.target.value)}
              placeholder="At least 10 chars, letters + numbers"
            />
          </Field>
          {error && (
            <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">
              {error}
            </p>
          )}
          <button className="btn-primary w-full" disabled={busy} type="submit">
            {busy ? 'Creating account…' : 'Sign up'}
          </button>
        </form>
        <p className="mt-4 text-center text-sm text-stone-500">
          Already registered?{' '}
          <Link to="/login" className="font-semibold text-[#e23d28] hover:underline">
            Log in
          </Link>
        </p>
      </div>
    </div>
  );
}