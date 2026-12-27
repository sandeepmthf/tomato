import { Router } from 'express';
import { askHandler } from './support.controller';
import { authenticate } from '../../middleware/auth';
import { validateBody } from '../../middleware/validate';
import { askSchema } from './support.validators';
import { supportLimiter } from '../../middleware/rateLimit';

export const supportRouter = Router();

supportRouter.post(
  '/ask',
  authenticate,
  supportLimiter,
  validateBody(askSchema),
  askHandler,
);