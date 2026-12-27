import { prisma } from '../../config/prisma';
import { ConflictError, ForbiddenError, NotFoundError } from '../../shared/errors';
import type {
  CreateRestaurantInput,
  UpdateRestaurantInput,
  CreateMenuItemInput,
  UpdateMenuItemInput,
} from './restaurant.validators';
import type { Actor } from '../orders/order.service';

const DEFAULT_MENU_TEMPLATE: Array<Omit<CreateMenuItemInput, 'restaurantId'>> = [
  { name: 'Butter Chicken', description: 'Tandoori chicken in silky tomato-butter gravy', price: 320, category: 'Mains' },
  { name: 'Paneer Tikka Masala', description: 'Graved cottage cheese in spiced masala', price: 280, category: 'Mains' },
  { name: 'Garlic Naan', description: 'Leavened bread with garlic butter', price: 60, category: 'Breads' },
  { name: 'Mango Lassi', description: 'Chilled mango yogurt drink', price: 90, category: 'Beverages' },
];

export const restaurantService = {
  /**
   * Creates the restaurant profile. A small editable starter menu is seeded so
   * the customer ordering flow works out of the box; owners manage it through
   * the menu endpoints / restaurant dashboard.
   */
  async create(input: CreateRestaurantInput) {
    const existing = await prisma.restaurant.findUnique({ where: { userId: input.userId } });
    if (existing) {
      throw new ConflictError('This user already has a restaurant profile');
    }
    return prisma.restaurant.create({
      data: {
        ...input,
        menuItems: {
          create: DEFAULT_MENU_TEMPLATE.map((item) => ({
            name: item.name,
            description: item.description ?? null,
            price: item.price,
            category: item.category ?? null,
          })),
        },
      },
      include: { menuItems: true },
    });
  },

  async getById(id: string) {
    const restaurant = await prisma.restaurant.findUnique({ where: { id } });
    if (!restaurant) {
      throw new NotFoundError('Restaurant');
    }
    return restaurant;
  },

  async getMyProfile(actor: Actor) {
    const restaurant = await prisma.restaurant.findUnique({
      where: { userId: actor.id },
      include: { menuItems: { orderBy: { createdAt: 'asc' } } },
    });
    if (!restaurant) {
      throw new NotFoundError('Restaurant profile');
    }
    return restaurant;
  },

  async list() {
    return prisma.restaurant.findMany({
      where: { isActive: true },
      orderBy: { createdAt: 'asc' },
      take: 200,
      include: { _count: { select: { menuItems: true } } },
    });
  },

  async update(id: string, input: UpdateRestaurantInput) {
    await this.getById(id);
    return prisma.restaurant.update({ where: { id }, data: input });
  },

  async listMenu(restaurantId: string) {
    await this.getById(restaurantId);
    return prisma.menuItem.findMany({
      where: { restaurantId, isAvailable: true },
      orderBy: [{ category: 'asc' }, { name: 'asc' }],
    });
  },

  async assertMenuItemOwnership(itemId: string, actor: Actor): Promise<string> {
    const item = await prisma.menuItem.findUnique({
      where: { id: itemId },
      include: { restaurant: { select: { userId: true } } },
    });
    if (!item) {
      throw new NotFoundError('Menu item');
    }
    if (actor.role !== 'ADMIN' && item.restaurant.userId !== actor.id) {
      throw new ForbiddenError('You can only manage menu items of your own restaurant');
    }
    return item.restaurantId;
  },

  async createMenuItem(restaurantId: string, actor: Actor, input: CreateMenuItemInput) {
    if (actor.role !== 'ADMIN') {
      const restaurant = await prisma.restaurant.findUnique({
        where: { id: restaurantId },
        select: { userId: true },
      });
      if (!restaurant) {
        throw new NotFoundError('Restaurant');
      }
      if (restaurant.userId !== actor.id) {
        throw new ForbiddenError('You can only add menu items to your own restaurant');
      }
    } else {
      await this.getById(restaurantId);
    }
    return prisma.menuItem.create({
      data: {
        restaurantId,
        name: input.name,
        description: input.description ?? null,
        price: input.price,
        category: input.category ?? null,
        isAvailable: input.isAvailable ?? true,
      },
    });
  },

  async updateMenuItem(itemId: string, actor: Actor, input: UpdateMenuItemInput) {
    await this.assertMenuItemOwnership(itemId, actor);
    return prisma.menuItem.update({ where: { id: itemId }, data: input });
  },

  async deleteMenuItem(itemId: string, actor: Actor) {
    await this.assertMenuItemOwnership(itemId, actor);
    await prisma.menuItem.delete({ where: { id: itemId } });
  },
};