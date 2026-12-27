import { Router } from 'express';
import { webhookHandler } from './payment.controller';

export const paymentRouter = Router();

paymentRouter.post('/webhook', webhookHandler);