import { Request, Response, NextFunction } from 'express';
import { evalService, evalActorsSchema } from './eval.service';
import { env } from '../../config';
import { ForbiddenError } from '../../shared/errors';

export async function createActorsHandler(req: Request, res: Response, next: NextFunction) {
  try {
    if (env.ENABLE_EVAL_ENDPOINTS !== 'true') {
      throw new ForbiddenError('Eval endpoints are disabled');
    }

    const parsed = evalActorsSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: {
          code: 'BAD_REQUEST',
          message: 'Validation failed',
          details: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        },
      });
      return;
    }

    const result = await evalService.createActors(parsed.data);
    // Exact contract per specification: no response envelope on this endpoint.
    res.status(201).json(result);
  } catch (err) {
    next(err);
  }
}