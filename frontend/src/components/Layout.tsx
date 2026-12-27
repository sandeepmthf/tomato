import { Link, NavLink, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import type { ReactNode } from 'react';

const linkClass = ({ isActive }: { isActive: boolean }) =>
  `rounded-md px-3 py-2 text-sm font-medium transition-colors ${
    isActive ? 'bg-[#e23d28]/10 text-[#e23d28]' : 'text-stone-600 hover:bg-stone-100'
  }`;

export function Layout({ children, title }: { children: ReactNode; title?: string }) {
  const { user, logout, homePathFor } = useAuth();
  const navigate = useNavigate();

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-40 border-b border-stone-200 bg-white/90 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-3">
          <div className="flex items-center gap-6">
            <Link to={user ? homePathFor(user.role) : '/'} className="flex items-center gap-2">
              <span className="flex h-8 w-8 items-center justify-center rounded-full bg-[#e23d28] text-lg">
                🍅
              </span>
              <span className="text-lg font-bold tracking-tight">
                Tomato <span className="text-[#e23d28]">Live</span>
              </span>
            </Link>
            {user && (
              <nav className="hidden items-center gap-1 sm:flex" aria-label="Main">
                {user.role === 'CUSTOMER' && (
                  <>
                    <NavLink to="/restaurants" className={linkClass}>
                      Restaurants
                    </NavLink>
                    <NavLink to="/orders" className={linkClass}>
                      My Orders
                    </NavLink>
                    <NavLink to="/support" className={linkClass}>
                      Support
                    </NavLink>
                  </>
                )}
                {user.role === 'RESTAURANT' && (
                  <>
                    <NavLink to="/restaurant" className={linkClass} end>
                      Orders
                    </NavLink>
                    <NavLink to="/restaurant/menu" className={linkClass}>
                      Menu
                    </NavLink>
                  </>
                )}
                {user.role === 'RIDER' && (
                  <NavLink to="/rider" className={linkClass}>
                    Rider Hub
                  </NavLink>
                )}
                {user.role === 'ADMIN' && (
                  <>
                    <NavLink to="/admin" className={linkClass} end>
                      Overview
                    </NavLink>
                    <NavLink to="/admin/orders" className={linkClass}>
                      Orders
                    </NavLink>
                    <NavLink to="/admin/dispatch" className={linkClass}>
                      Dispatch
                    </NavLink>
                    <NavLink to="/admin/riders" className={linkClass}>
                      Riders
                    </NavLink>
                    <NavLink to="/admin/restaurants" className={linkClass}>
                      Restaurants
                    </NavLink>
                  </>
                )}
              </nav>
            )}
          </div>
          <div className="flex items-center gap-3">
            {user ? (
              <>
                <div className="hidden text-right sm:block">
                  <p className="text-sm font-semibold leading-tight">{user.name}</p>
                  <p className="text-xs text-stone-500">{user.role}</p>
                </div>
                <button
                  className="btn-secondary"
                  onClick={() => {
                    logout();
                    navigate('/login');
                  }}
                >
                  Log out
                </button>
              </>
            ) : (
              <>
                <Link to="/login" className="btn-secondary">
                  Log in
                </Link>
                <Link to="/register" className="btn-primary">
                  Sign up
                </Link>
              </>
            )}
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-6">
        {title && <h1 className="mb-4 text-2xl font-bold tracking-tight">{title}</h1>}
        {children}
      </main>
      <footer className="mx-auto max-w-6xl px-4 pb-8 pt-4 text-center text-xs text-stone-400">
        Tomato Live — dispatch & tracking demo. Orders, offers and tracking data come from the
        live backend API.
      </footer>
    </div>
  );
}