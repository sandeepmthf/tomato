import { Router } from 'express';
import * as controller from './rider.controller';
import { authenticate } from '../../middleware/auth';
import { validateBody, validateParams } from '../../middleware/validate';
import { riderLocationSchema } from './rider.validators';
import { z } from 'zod';

export const riderRouter = Router();

const riderParam = z.object({ id: z.string().uuid() });
const offerParam = z.object({ id: z.string().uuid(), offerId: z.string().uuid() });

riderRouter.post(
  '/:id/location',
  authenticate,
  validateParams(riderParam),
  validateBody(riderLocationSchema),
  controller.updateLocationHandler,
);

riderRouter.get(
  '/:id/offers',
  authenticate,
  validateParams(riderParam),
  controller.listOffersHandler,
);

riderRouter.post(
  '/:id/offers/:offerId/accept',
  authenticate,
  validateParams(offerParam),
  controller.acceptOfferHandler,
);

riderRouter.post(
  '/:id/offers/:offerId/reject',
  authenticate,
  validateParams(offerParam),
  controller.rejectOfferHandler,
);