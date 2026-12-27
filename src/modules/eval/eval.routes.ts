import { Router } from 'express';
import { createActorsHandler } from './eval.controller';
import { evalLimiter } from '../../middleware/rateLimit';

export const evalRouter = Router();

evalRouter.post('/actors', evalLimiter, createActorsHandler);