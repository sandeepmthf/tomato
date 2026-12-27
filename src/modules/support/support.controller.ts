import { Request, Response, NextFunction } from 'express';
import { supportService } from './support.service';
import { sendSuccess } from '../../shared/response';
import { BadRequestError } from '../../shared/errors';

export async function askHandler(req: Request, res: Response, next: NextFunction) {
  try {
    if (!req.user) {
      throw new BadRequestError('Authentication required');
    }
    const result = await supportService.ask(req.body, { id: req.user.id, role: req.user.role });
    sendSuccess(res, result);
  } catch (err) {
    next(err);
  }
}