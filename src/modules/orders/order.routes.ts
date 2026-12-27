import { Router } from 'express';
import * as controller from './order.controller';
import { trackHandler } from '../tracking/tracking.controller';
import { authenticate, authorize } from '../../middleware/auth';
import { validateBody, validateParams } from '../../middleware/validate';
import { createOrderSchema, orderStatusSchema, listOrdersQuerySchema } from './order.validators';
import { orderCreateLimiter } from '../../middleware/rateLimit';
import { validateQuery } from '../../middleware/validate';
import { z } from 'zod';

export const orderRouter = Router();

const idParam = z.object({ id: z.string().uuid() });

orderRouter.post(
  '/',
  authenticate,
  authorize('CUSTOMER', 'ADMIN'),
  orderCreateLimiter,
  validateBody(createOrderSchema),
  controller.createOrderHandler,
);

orderRouter.get(
  '/',
  authenticate,
  authorize('CUSTOMER', 'RESTAURANT', 'RIDER'),
  validateQuery(listOrdersQuerySchema),
  controller.listOrdersHandler,
);

orderRouter.get(
  '/:id',
  authenticate,
  validateParams(idParam),
  controller.getOrderHandler,
);

orderRouter.post(
  '/:id/status',
  authenticate,
  validateParams(idParam),
  validateBody(orderStatusSchema),
  controller.transitionOrderHandler,
);

orderRouter.get(
  '/:id/track',
  authenticate,
  validateParams(idParam),
  trackHandler,
);