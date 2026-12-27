import { Router } from 'express';
import { webhookHandler } from './payment.controller';
import { webhookLimiter } from '../../middleware/rateLimit';

export const paymentRouter = Router();

paymentRouter.post('/webhook', webhookLimiter, webhookHandler);