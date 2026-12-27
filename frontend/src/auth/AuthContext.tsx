import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { api, setStoredAuth, clearStoredAuth, getStoredToken, getStoredUser, setUnauthorizedHandler } from '../api/client';
import type { AuthResponse, AuthUser, UserRole } from '../api/types';

interface AuthContextValue {
  user: AuthUser | null;
  token: string | null;
  isAuthenticated: boolean;
  login: (email: string, password: string) => Promise<AuthUser>;
  register: (input: {
    email: string;
    password: string;
    name: string;
    role: UserRole;
  }) => Promise<AuthUser>;
  logout: () => void;
  homePathFor: (role: UserRole) => string;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(() => getStoredUser<AuthUser>());
  const [token, setToken] = useState<string | null>(() => getStoredToken());

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setUser(null);
      setToken(null);
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  const login = useCallback(async (email: string, password: string): Promise<AuthUser> => {
    const res = await api.post< { success: boolean; data: AuthResponse }>('/api/auth/login', {
      email,
      password,
    });
    const { user: u, tokens } = res.data.data;
    setStoredAuth(tokens.accessToken, u);
    setUser(u);
    setToken(tokens.accessToken);
    return u;
  }, []);

  const register = useCallback(
    async (input: { email: string; password: string; name: string; role: UserRole }): Promise<AuthUser> => {
      const res = await api.post<{ success: boolean; data: AuthResponse }>('/api/auth/register', input);
      const { user: u, tokens } = res.data.data;
      setStoredAuth(tokens.accessToken, u);
      setUser(u);
      setToken(tokens.accessToken);
      return u;
    },
    [],
  );

  const logout = useCallback(() => {
    clearStoredAuth();
    setUser(null);
    setToken(null);
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      token,
      isAuthenticated: !!token && !!user,
      login,
      register,
      logout,
      homePathFor: (role: UserRole) => {
        switch (role) {
          case 'RESTAURANT':
            return '/restaurant';
          case 'RIDER':
            return '/rider';
          case 'ADMIN':
            return '/admin';
          default:
            return '/restaurants';
        }
      },
    }),
    [user, token, login, register, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return ctx;
}