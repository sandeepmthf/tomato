import type { Response } from 'express';

export function sendSuccess<T>(res: Response, data: T, statusCode = 200, message = 'Success'): void {
  res.status(statusCode).json({ success: true, data, message });
}

export function sendError(
  res: Response,
  statusCode: number,
  code: string,
  message: string,
  details?: unknown,
): void {
  const error: Record<string, unknown> = { code, message };
  if (details !== undefined) {
    error.details = details;
  }
  res.status(statusCode).json({ success: false, error });
}