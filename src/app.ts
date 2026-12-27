import express from 'express';
import { authRouter } from './modules/auth/auth.routes';
import { restaurantRouter } from './modules/restaurants/restaurant.routes';
import { orderRouter } from './modules/orders/order.routes';
import { riderRouter } from './modules/riders/rider.routes';
import { paymentRouter } from './modules/payments/payment.routes';
import { supportRouter } from './modules/support/support.routes';
import { evalRouter } from './modules/eval/eval.routes';
import { errorHandler, notFoundHandler } from './middleware/errorHandler';
import { env } from './config';
import { swaggerSpec } from './config/swagger';
import swaggerUi from 'swagger-ui-express';

export function createApp(): express.Express {
  const app = express();

  app.set('trust proxy', true);
  app.use(
    express.json({
      limit: '1mb',
      verify: (req, _res, buf) => {
        (req as { rawBody?: Buffer }).rawBody = Buffer.from(buf);
      },
    }),
  );

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', uptime: process.uptime() });
  });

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

  if (env.ENABLE_EVAL_ENDPOINTS === 'true') {
    app.use('/api/eval', evalRouter);
  }

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}