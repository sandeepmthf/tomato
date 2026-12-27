import { Request, Response, NextFunction } from 'express';
import { verifyWebhookSignature } from './webhook.signature';
import { paymentWebhookService } from './payment.webhook.service';
import { webhookEventSchema } from './webhook.validators';
import { sendSuccess } from '../../shared/response';
import { BadRequestError, UnauthorizedError } from '../../shared/errors';
import { logger } from '../../shared/logger';

declare global {
  namespace Express {
    interface Request {
      rawBody?: Buffer;
    }
  }
}

export async function webhookHandler(req: Request, res: Response, next: NextFunction) {
  try {
    const rawBody = req.rawBody;
    if (!rawBody) {
      throw new BadRequestError('Raw body unavailable for signature verification');
    }

    verifyWebhookSignature(req.header('X-Signature'), rawBody);

    const parsed = webhookEventSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new BadRequestError(
        'Invalid webhook payload',
        parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      );
    }

    const result = await paymentWebhookService.handleEvent(parsed.data);

    logger.info(
      { eventType: parsed.data.type, eventId: parsed.data.id, duplicate: result.duplicate },
      'Webhook processed',
    );

    sendSuccess(res, result, 200, result.duplicate ? 'Duplicate event acknowledged' : 'Webhook processed');
  } catch (err) {
    next(err);
  }
}