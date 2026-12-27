import { Router } from 'express';
import * as controller from './order.controller';
import { trackHandler } from '../tracking/tracking.controller';
import { authenticate, authorize } from '../../middleware/auth';
import { validateBody, validateParams } from '../../middleware/validate';
import { createOrderSchema, orderStatusSchema } from './order.validators';
import { z } from 'zod';

export const orderRouter = Router();

const idParam = z.object({ id: z.string().uuid() });

orderRouter.post(
  '/',
  authenticate,
  authorize('CUSTOMER', 'ADMIN'),
  validateBody(createOrderSchema),
  controller.createOrderHandler,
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