import { Router, Request, Response, NextFunction } from 'express';
import { restaurantService } from './restaurant.service';
import {
  createRestaurantSchema,
  updateRestaurantSchema,
  createMenuItemSchema,
  updateMenuItemSchema,
} from './restaurant.validators';
import { authenticate, authorize } from '../../middleware/auth';
import { validateBody } from '../../middleware/validate';
import { sendSuccess } from '../../shared/response';
import { BadRequestError, ForbiddenError } from '../../shared/errors';

export const restaurantRouter = Router();

function actorOf(req: Request): { id: string; role: 'CUSTOMER' | 'RESTAURANT' | 'RIDER' | 'ADMIN' } {
  if (!req.user) {
    throw new BadRequestError('Authentication required');
  }
  return { id: req.user.id, role: req.user.role };
}

restaurantRouter.get(
  '/me',
  authenticate,
  authorize('RESTAURANT', 'ADMIN'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const restaurant = await restaurantService.getMyProfile(actorOf(req));
      sendSuccess(res, restaurant);
    } catch (err) {
      next(err);
    }
  },
);

restaurantRouter.get(
  '/',
  async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const restaurants = await restaurantService.list();
      sendSuccess(res, { restaurants });
    } catch (err) {
      next(err);
    }
  },
);

restaurantRouter.get(
  '/:id',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const restaurant = await restaurantService.getById(req.params.id as string);
      sendSuccess(res, restaurant);
    } catch (err) {
      next(err);
    }
  },
);

restaurantRouter.get(
  '/:id/menu',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const items = await restaurantService.listMenu(req.params.id as string);
      sendSuccess(res, { items });
    } catch (err) {
      next(err);
    }
  },
);

restaurantRouter.patch(
  '/:id',
  authenticate,
  authorize('RESTAURANT', 'ADMIN'),
  validateBody(updateRestaurantSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const actor = actorOf(req);
      if (actor.role !== 'ADMIN') {
        const restaurant = await restaurantService.getById(req.params.id as string);
        if (restaurant.userId !== actor.id) {
          throw new ForbiddenError('You can only update your own restaurant');
        }
      }
      const restaurant = await restaurantService.update(req.params.id as string, req.body);
      sendSuccess(res, restaurant);
    } catch (err) {
      next(err);
    }
  },
);

restaurantRouter.post(
  '/',
  authenticate,
  authorize('RESTAURANT', 'ADMIN'),
  validateBody(createRestaurantSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const actor = actorOf(req);
      // A RESTAURANT user may only create a profile for themselves; ADMIN may
      // create one on behalf of a user. Prevents profile hijacking via userId.
      const input =
        actor.role === 'RESTAURANT'
          ? { ...req.body, userId: actor.id }
          : req.body;
      const restaurant = await restaurantService.create(input);
      sendSuccess(res, restaurant, 201, 'Restaurant created');
    } catch (err) {
      next(err);
    }
  },
);

restaurantRouter.post(
  '/:id/menu-items',
  authenticate,
  authorize('RESTAURANT', 'ADMIN'),
  validateBody(createMenuItemSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const item = await restaurantService.createMenuItem(
        req.params.id as string,
        actorOf(req),
        req.body,
      );
      sendSuccess(res, item, 201, 'Menu item created');
    } catch (err) {
      next(err);
    }
  },
);

restaurantRouter.patch(
  '/menu-items/:itemId',
  authenticate,
  authorize('RESTAURANT', 'ADMIN'),
  validateBody(updateMenuItemSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const item = await restaurantService.updateMenuItem(
        req.params.itemId as string,
        actorOf(req),
        req.body,
      );
      sendSuccess(res, item);
    } catch (err) {
      next(err);
    }
  },
);

restaurantRouter.delete(
  '/menu-items/:itemId',
  authenticate,
  authorize('RESTAURANT', 'ADMIN'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      await restaurantService.deleteMenuItem(req.params.itemId as string, actorOf(req));
      sendSuccess(res, { deleted: true });
    } catch (err) {
      next(err);
    }
  },
);