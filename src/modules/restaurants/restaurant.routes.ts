import { Router, Request, Response, NextFunction } from 'express';
import { restaurantService } from './restaurant.service';
import { createRestaurantSchema, updateRestaurantSchema } from './restaurant.validators';
import { authenticate, authorize } from '../../middleware/auth';
import { validateBody } from '../../middleware/validate';
import { sendSuccess } from '../../shared/response';

export const restaurantRouter = Router();

restaurantRouter.post(
  '/',
  authenticate,
  authorize('RESTAURANT', 'ADMIN'),
  validateBody(createRestaurantSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const restaurant = await restaurantService.create(req.body);
      sendSuccess(res, restaurant, 201, 'Restaurant created');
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

restaurantRouter.patch(
  '/:id',
  authenticate,
  authorize('RESTAURANT', 'ADMIN'),
  validateBody(updateRestaurantSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const restaurant = await restaurantService.update(req.params.id as string, req.body);
      sendSuccess(res, restaurant);
    } catch (err) {
      next(err);
    }
  },
);