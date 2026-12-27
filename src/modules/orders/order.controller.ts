import { Request, Response, NextFunction } from 'express';
import { orderService } from './order.service';
import { sendSuccess } from '../../shared/response';
import { BadRequestError } from '../../shared/errors';
import type { ListOrdersQuery } from './order.validators';

export async function createOrderHandler(req: Request, res: Response, next: NextFunction) {
  try {
    const idempotencyKey = req.header('Idempotency-Key') ?? req.header('idempotency-key');
    if (!idempotencyKey || idempotencyKey.trim().length < 8) {
      throw new BadRequestError('Idempotency-Key header is required (minimum 8 characters)');
    }
    if (!req.user) {
      throw new BadRequestError('Authentication required');
    }
    const { order, replayed } = await orderService.createOrder(
      req.user.id,
      req.body,
      idempotencyKey.trim(),
    );
    sendSuccess(res, order, replayed ? 200 : 201, replayed ? 'Order returned (idempotent replay)' : 'Order created');
  } catch (err) {
    next(err);
  }
}

export async function transitionOrderHandler(req: Request, res: Response, next: NextFunction) {
  try {
    if (!req.user) {
      throw new BadRequestError('Authentication required');
    }
    const order = await orderService.transitionOrder(
      req.params.id as string,
      { id: req.user.id, role: req.user.role },
      req.body,
    );
    sendSuccess(res, order);
  } catch (err) {
    next(err);
  }
}

export async function getOrderHandler(req: Request, res: Response, next: NextFunction) {
  try {
    if (!req.user) {
      throw new BadRequestError('Authentication required');
    }
    const order = await orderService.getOrderForActor(
      req.params.id as string,
      { id: req.user.id, role: req.user.role },
    );
    sendSuccess(res, order);
  } catch (err) {
    next(err);
  }
}

export async function listOrdersHandler(req: Request, res: Response, next: NextFunction) {
  try {
    if (!req.user) {
      throw new BadRequestError('Authentication required');
    }
    const result = await orderService.listOrdersForActor(
      { id: req.user.id, role: req.user.role },
      req.query as unknown as ListOrdersQuery,
    );
    sendSuccess(res, result);
  } catch (err) {
    next(err);
  }
}