import { prisma } from '../../config/prisma';
import { NotFoundError } from '../../shared/errors';
import type { CreateRestaurantInput, UpdateRestaurantInput } from './restaurant.validators';

export const restaurantService = {
  async create(input: CreateRestaurantInput) {
    return prisma.restaurant.create({ data: input });
  },

  async getById(id: string) {
    const restaurant = await prisma.restaurant.findUnique({ where: { id } });
    if (!restaurant) {
      throw new NotFoundError('Restaurant');
    }
    return restaurant;
  },

  async list() {
    return prisma.restaurant.findMany({ where: { isActive: true }, take: 200 });
  },

  async update(id: string, input: UpdateRestaurantInput) {
    await this.getById(id);
    return prisma.restaurant.update({ where: { id }, data: input });
  },
};