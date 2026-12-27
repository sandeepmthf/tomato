import { Router } from 'express';
import * as controller from './auth.controller';
import { loginLimiter, registerLimiter } from '../../middleware/rateLimit';

export const authRouter = Router();

/**
 * @openapi
 * /api/auth/register:
 *   post:
 *     tags: [Auth]
 *     summary: Register a new user
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [email, password, name]
 *             properties:
 *               email: { type: string, format: email }
 *               password: { type: string, minLength: 8 }
 *               name: { type: string }
 *               phone: { type: string }
 *               role: { type: string, enum: [CUSTOMER, RESTAURANT, RIDER] }
 *     responses:
 *       201: { description: Registration successful }
 *       409: { description: Email already exists }
 */
authRouter.post('/register', registerLimiter, controller.authValidation.register, controller.registerHandler);

/**
 * @openapi
 * /api/auth/login:
 *   post:
 *     tags: [Auth]
 *     summary: Login and receive a JWT
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [email, password]
 *             properties:
 *               email: { type: string, format: email }
 *               password: { type: string }
 *     responses:
 *       200: { description: Login successful }
 *       401: { description: Invalid credentials }
 */
authRouter.post('/login', loginLimiter, controller.authValidation.login, controller.loginHandler);

/**
 * @openapi
 * /api/auth/me:
 *   get:
 *     tags: [Auth]
 *     summary: Get the authenticated user
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200: { description: Current user }
 *       401: { description: Unauthorized }
 */
authRouter.get('/me', controller.authValidation.authenticate, controller.meHandler);