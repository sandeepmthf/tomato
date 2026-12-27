import { env } from './index';

/**
 * Shared CORS allowlist used by both the Express CORS middleware and the
 * Socket.IO server so browser and websocket origins stay consistent.
 *
 * FRONTEND_URL is a comma-separated list of allowed origins, e.g.
 *   FRONTEND_URL=https://tomato.vercel.app,http://localhost:5173
 *
 * When unset, no cross-origin browser caller is allowed (safe default);
 * same-origin requests and origin-less server-to-server calls (curl,
 * payment providers, workers) are unaffected because browsers only
 * enforce CORS for cross-origin page-initiated requests.
 */
export function allowedOrigins(): string[] {
  return env.FRONTEND_URL.split(',')
    .map((s) => s.trim().replace(/\/$/, ''))
    .filter(Boolean);
}

export function isAllowedOrigin(origin: string | undefined): boolean {
  // No Origin header: same-origin request or non-browser client. Allowed.
  if (!origin) {
    return true;
  }
  const normalized = origin.replace(/\/$/, '');
  return allowedOrigins().includes(normalized);
}