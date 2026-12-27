import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import { authRouter } from './modules/auth/auth.routes';
import { restaurantRouter } from './modules/restaurants/restaurant.routes';
import { orderRouter } from './modules/orders/order.routes';
import { riderRouter } from './modules/riders/rider.routes';
import { paymentRouter } from './modules/payments/payment.routes';
import { supportRouter } from './modules/support/support.routes';
import { adminRouter } from './modules/admin/admin.routes';
import { evalRouter } from './modules/eval/eval.routes';
import { errorHandler, notFoundHandler } from './middleware/errorHandler';
import { globalLimiter } from './middleware/rateLimit';
import { env } from './config';
import { swaggerSpec } from './config/swagger';
import swaggerUi from 'swagger-ui-express';
import { isAllowedOrigin } from './config/cors';

export function createApp(): express.Express {
  const app = express();

  // Behind Render/Vercel proxies: trust exactly TRUST_PROXY_HOPS hops so
  // rate limiting sees the real client IP instead of the load balancer's.
  app.set('trust proxy', env.TRUST_PROXY_HOPS);

  // Security headers (nosniff, no X-Powered-By, frame protection, HSTS in prod).
  // CSP is applied per-surface below: strict 'none' for the JSON API, and a
  // Swagger-UI-compatible policy is not needed because /docs sets its own.
  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginEmbedderPolicy: false,
      hsts: env.NODE_ENV === 'production' ? undefined : false,
    }),
  );

  // Cross-Origin Resource Policy: this API is not meant to be embedded.
  app.use((_req, res, next) => {
    res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
    next();
  });

  // CORS: Bearer-token auth (no cookies), so no credentials and a strict
  // allowlist. Unset FRONTEND_URL => cross-origin browsers blocked (safe default);
  // same-origin and origin-less server-to-server callers are unaffected.
  app.use(
    cors({
      origin: (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => {
        if (isAllowedOrigin(origin)) {
          callback(null, true);
          return;
        }
        callback(null, false);
      },
      credentials: false,
      methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key', 'X-Signature'],
      maxAge: 86400,
    }),
  );

  // Strict CSP for the JSON API: nothing under /api loads subresources.
  app.use('/api', (_req, res, next) => {
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
    );
    next();
  });

  app.use(
    express.json({
      limit: '256kb',
      // Capture the exact raw bytes for webhook HMAC verification. The
      // signature is computed over `${timestamp}.${rawBody}`, so any
      // re-serialization would break verification.
      verify: (req, _res, buf) => {
        (req as { rawBody?: Buffer }).rawBody = Buffer.from(buf);
      },
    }),
  );

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', uptime: process.uptime() });
  });

  app.use('/api', globalLimiter);

  app.use('/docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec));
  app.get('/docs.json', (_req, res) => {
    res.json(swaggerSpec);
  });

  app.use('/api/auth', authRouter);
  app.use('/api/restaurants', restaurantRouter);
  app.use('/api/orders', orderRouter);
  app.use('/api/riders', riderRouter);
  app.use('/api/payments', paymentRouter);
  app.use('/api/support', supportRouter);
  app.use('/api/admin', adminRouter);

  if (env.ENABLE_EVAL_ENDPOINTS === 'true') {
    app.use('/api/eval', evalRouter);
  }

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}