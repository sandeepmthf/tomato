import rateLimit, { ipKeyGenerator, type Options } from 'express-rate-limit';
import { env } from '../config';

const isProduction = env.NODE_ENV === 'production';

const standardOptions: Partial<Options> = {
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  // req.ip already honours app.set('trust proxy', TRUST_PROXY_HOPS), so the
  // limiter sees the real client IP behind Render/Vercel proxies.
  message: {
    success: false,
    error: { code: 'TOO_MANY_REQUESTS', message: 'Too many requests; please slow down' },
  },
};

/** Broad flood protection. Generous enough for rider GPS pings (12/min each). */
export const globalLimiter = rateLimit({
  ...standardOptions,
  windowMs: 60_000,
  limit: isProduction ? 600 : 10_000,
});

/** Brute-force protection on credential endpoints. */
export const loginLimiter = rateLimit({
  ...standardOptions,
  windowMs: 15 * 60_000,
  limit: isProduction ? 10 : 1000,
  skipSuccessfulRequests: true,
});

export const registerLimiter = rateLimit({
  ...standardOptions,
  windowMs: 60 * 60_000,
  limit: isProduction ? 10 : 1000,
});

/** Payment provider webhooks: bursty but bounded. */
export const webhookLimiter = rateLimit({
  ...standardOptions,
  windowMs: 15 * 60_000,
  limit: isProduction ? 600 : 10_000,
});

// Prefer the authenticated user id; fall back to the client IP via the
// library's ipKeyGenerator so IPv6 clients cannot bypass limits by rotating
// addresses inside their assigned subnet.
function userOrIpKey(req: { user?: { id?: string }; ip?: string }): string {
  return req.user?.id ?? ipKeyGenerator(req.ip ?? 'unknown');
}

/** Order creation per client. */
export const orderCreateLimiter = rateLimit({
  ...standardOptions,
  windowMs: 60_000,
  limit: isProduction ? 30 : 10_000,
  keyGenerator: (req) => userOrIpKey(req),
});

/** LLM-backed support: expensive; throttle per user. */
export const supportLimiter = rateLimit({
  ...standardOptions,
  windowMs: 60 * 60_000,
  limit: isProduction ? 30 : 10_000,
  keyGenerator: (req) => userOrIpKey(req),
});

/** Rider GPS pings: 5s cadence expected; allow generous headroom. */
export const locationLimiter = rateLimit({
  ...standardOptions,
  windowMs: 60_000,
  limit: isProduction ? 60 : 10_000,
  keyGenerator: (req) => userOrIpKey(req),
});

/** Eval seeding surface: tiny budgets, never bursty. */
export const evalLimiter = rateLimit({
  ...standardOptions,
  windowMs: 60 * 60_000,
  limit: isProduction ? 20 : 1000,
});

/** Admin read endpoints. */
export const adminLimiter = rateLimit({
  ...standardOptions,
  windowMs: 60_000,
  limit: isProduction ? 300 : 10_000,
});