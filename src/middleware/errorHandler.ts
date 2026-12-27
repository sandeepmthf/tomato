import { Request, Response, NextFunction } from 'express';
import { Prisma } from '@prisma/client';
import { AppError } from '../shared/errors';
import { sendError } from '../shared/response';
import { logger } from '../shared/logger';

export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction): void {
  if (err instanceof AppError) {
    sendError(res, err.statusCode, err.code, err.message, err.details);
    return;
  }

  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === 'P2002') {
      sendError(res, 409, 'CONFLICT', 'A record with the given unique value already exists');
      return;
    }
    if (err.code === 'P2025') {
      sendError(res, 404, 'NOT_FOUND', 'Record not found');
      return;
    }
    if (err.code === 'P2003') {
      sendError(res, 409, 'CONFLICT', 'Foreign key constraint failed');
      return;
    }
    logger.error({ err, code: err.code }, 'Prisma known request error');
    sendError(res, 500, 'DATABASE_ERROR', 'A database error occurred');
    return;
  }

  if (err instanceof Prisma.PrismaClientValidationError) {
    logger.error({ err }, 'Prisma validation error');
    sendError(res, 400, 'BAD_REQUEST', 'Invalid request data');
    return;
  }

  if (err instanceof SyntaxError && 'body' in err) {
    sendError(res, 400, 'BAD_REQUEST', 'Malformed JSON body');
    return;
  }

  logger.error({ err }, 'Unhandled error');
  sendError(res, 500, 'INTERNAL_ERROR', 'An unexpected error occurred');
}

export function notFoundHandler(req: Request, res: Response): void {
  sendError(res, 404, 'NOT_FOUND', `Route ${req.method} ${req.path} not found`);
}