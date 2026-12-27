import { Router } from 'express';
import { createActorsHandler } from './eval.controller';

export const evalRouter = Router();

evalRouter.post('/actors', createActorsHandler);