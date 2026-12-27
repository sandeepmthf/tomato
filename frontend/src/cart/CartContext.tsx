import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';

export interface CartLine {
  itemId: string;
  name: string;
  unitPrice: number;
  quantity: number;
}

interface CartContextValue {
  restaurantId: string | null;
  restaurantName: string | null;
  lines: CartLine[];
  addToCart: (restaurant: { id: string; name: string }, line: Omit<CartLine, 'quantity'>) => void;
  setQuantity: (itemId: string, quantity: number) => void;
  clearCart: () => void;
  subtotal: number;
}

const CartContext = createContext<CartContextValue | null>(null);

const STORAGE_KEY = 'tomato.cart';

function loadCart(): { restaurantId: string | null; restaurantName: string | null; lines: CartLine[] } {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return { restaurantId: null, restaurantName: null, lines: [] };
    return JSON.parse(raw);
  } catch {
    return { restaurantId: null, restaurantName: null, lines: [] };
  }
}

export function CartProvider({ children }: { children: ReactNode }) {
  const [cart, setCart] = useState(loadCart);

  const persist = useCallback((next: typeof cart) => {
    setCart(next);
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // storage unavailable; cart stays in memory only
    }
  }, []);

  const addToCart = useCallback(
    (restaurant: { id: string; name: string }, line: Omit<CartLine, 'quantity'>) => {
      setCart((current) => {
        let next: typeof current;
        if (current.restaurantId && current.restaurantId !== restaurant.id && current.lines.length > 0) {
          // Starting a new restaurant's order replaces the cart.
          next = { restaurantId: restaurant.id, restaurantName: restaurant.name, lines: [{ ...line, quantity: 1 }] };
        } else if (current.restaurantId === restaurant.id) {
          const existing = current.lines.find((l) => l.itemId === line.itemId);
          next = existing
            ? {
                ...current,
                lines: current.lines.map((l) =>
                  l.itemId === line.itemId ? { ...l, quantity: Math.min(l.quantity + 1, 50) } : l,
                ),
              }
            : { ...current, lines: [...current.lines, { ...line, quantity: 1 }] };
        } else {
          next = { restaurantId: restaurant.id, restaurantName: restaurant.name, lines: [{ ...line, quantity: 1 }] };
        }
        try {
          sessionStorage.setItem(STORAGE_KEY, JSON.stringify(next));
        } catch {
          // ignore
        }
        return next;
      });
    },
    [],
  );

  const setQuantity = useCallback(
    (itemId: string, quantity: number) => {
      setCart((current) => {
        const next = {
          ...current,
          lines:
            quantity <= 0
              ? current.lines.filter((l) => l.itemId !== itemId)
              : current.lines.map((l) => (l.itemId === itemId ? { ...l, quantity: Math.min(quantity, 50) } : l)),
        };
        if (next.lines.length === 0) {
          next.restaurantId = null;
          next.restaurantName = null;
        }
        try {
          sessionStorage.setItem(STORAGE_KEY, JSON.stringify(next));
        } catch {
          // ignore
        }
        return next;
      });
    },
    [],
  );

  const clearCart = useCallback(() => {
    persist({ restaurantId: null, restaurantName: null, lines: [] });
  }, [persist]);

  const subtotal = useMemo(
    () => cart.lines.reduce((sum, l) => sum + l.unitPrice * l.quantity, 0),
    [cart.lines],
  );

  const value = useMemo<CartContextValue>(
    () => ({
      restaurantId: cart.restaurantId,
      restaurantName: cart.restaurantName,
      lines: cart.lines,
      addToCart,
      setQuantity,
      clearCart,
      subtotal: Math.round(subtotal * 100) / 100,
    }),
    [cart, addToCart, setQuantity, clearCart, subtotal],
  );

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

export function useCart(): CartContextValue {
  const ctx = useContext(CartContext);
  if (!ctx) {
    throw new Error('useCart must be used within CartProvider');
  }
  return ctx;
}