import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { adminService } from './admin.service';
import { authenticate, authorize } from '../../middleware/auth';
import { validateQuery, validateParams } from '../../middleware/validate';
import { adminLimiter } from '../../middleware/rateLimit';
import { sendSuccess } from '../../shared/response';

export const adminRouter = Router();

const ORDER_STATUSES = [
  'PENDING_PAYMENT',
  'PLACED',
  'ACCEPTED',
  'READY',
  'PICKED_UP',
  'DELIVERED',
  'CANCELLED',
  'PAYMENT_FAILED',
] as const;

const OFFER_STATUSES = ['PENDING', 'ACCEPTED', 'REJECTED', 'EXPIRED', 'CANCELLED'] as const;

const listOrdersQuery = z.object({
  status: z.enum(ORDER_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

const listOffersQuery = z.object({
  status: z.enum(OFFER_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

const listActorsQuery = z.object({
  limit: z.coerce.number().int().min(1).max(1000).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

const idParam = z.object({ id: z.string().uuid() });

adminRouter.use(authenticate, authorize('ADMIN'), adminLimiter);

adminRouter.get(
  '/metrics',
  async (_req: Request, res: Response, next: NextFunction) => {
    try {
      sendSuccess(res, await adminService.metrics());
    } catch (err) {
      next(err);
    }
  },
);

adminRouter.get(
  '/orders',
  validateQuery(listOrdersQuery),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      sendSuccess(res, await adminService.listOrders(req.query as z.infer<typeof listOrdersQuery>));
    } catch (err) {
      next(err);
    }
  },
);

adminRouter.get(
  '/orders/:id/delay-classification',
  validateParams(idParam),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      sendSuccess(res, await adminService.delayClassification(req.params.id as string));
    } catch (err) {
      next(err);
    }
  },
);

adminRouter.get(
  '/riders',
  validateQuery(listActorsQuery),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const q = req.query as z.infer<typeof listActorsQuery>;
      sendSuccess(res, { riders: await adminService.listRiders(q.limit, q.offset) });
    } catch (err) {
      next(err);
    }
  },
);

adminRouter.get(
  '/restaurants',
  validateQuery(listActorsQuery),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const q = req.query as z.infer<typeof listActorsQuery>;
      sendSuccess(res, { restaurants: await adminService.listRestaurants(q.limit, q.offset) });
    } catch (err) {
      next(err);
    }
  },
);

adminRouter.get(
  '/offers',
  validateQuery(listOffersQuery),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      sendSuccess(res, { offers: await adminService.listOffers(req.query as z.infer<typeof listOffersQuery>) });
    } catch (err) {
      next(err);
    }
  },
);