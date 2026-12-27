import { Router } from 'express';
import * as controller from './rider.controller';
import { authenticate, authorize } from '../../middleware/auth';
import { validateBody, validateParams } from '../../middleware/validate';
import {
  riderLocationSchema,
  createRiderProfileSchema,
  riderAvailabilitySchema,
} from './rider.validators';
import { locationLimiter } from '../../middleware/rateLimit';
import { z } from 'zod';

export const riderRouter = Router();

const riderParam = z.object({ id: z.string().uuid() });
const offerParam = z.object({ id: z.string().uuid(), offerId: z.string().uuid() });

riderRouter.post(
  '/',
  authenticate,
  authorize('RIDER'),
  validateBody(createRiderProfileSchema),
  controller.createProfileHandler,
);

riderRouter.get(
  '/me',
  authenticate,
  authorize('RIDER'),
  controller.getMyProfileHandler,
);

riderRouter.post(
  '/:id/location',
  authenticate,
  locationLimiter,
  validateParams(riderParam),
  validateBody(riderLocationSchema),
  controller.updateLocationHandler,
);

riderRouter.post(
  '/:id/availability',
  authenticate,
  authorize('RIDER', 'ADMIN'),
  validateParams(riderParam),
  validateBody(riderAvailabilitySchema),
  controller.setAvailabilityHandler,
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