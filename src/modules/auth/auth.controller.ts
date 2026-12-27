import { Request, Response, NextFunction } from 'express';
import * as authService from './auth.service';
import { registerSchema, loginSchema } from './auth.validators';
import { sendSuccess } from '../../shared/response';
import { validateBody } from '../../middleware/validate';
import { authenticate } from '../../middleware/auth';

export async function registerHandler(req: Request, res: Response, next: NextFunction) {
  try {
    const result = await authService.register(req.body);
    sendSuccess(res, result, 201, 'Registration successful');
  } catch (err) {
    next(err);
  }
}

export async function loginHandler(req: Request, res: Response, next: NextFunction) {
  try {
    const result = await authService.login(req.body);
    sendSuccess(res, result, 200, 'Login successful');
  } catch (err) {
    next(err);
  }
}

export async function meHandler(req: Request, res: Response) {
  sendSuccess(res, { user: req.user });
}

export const authValidation = {
  register: validateBody(registerSchema),
  login: validateBody(loginSchema),
  authenticate,
};