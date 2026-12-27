import jwt, { type SignOptions } from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { prisma } from '../../config/prisma';
import { env } from '../../config';
import { ConflictError, UnauthorizedError } from '../../shared/errors';
import type { JwtPayload } from './auth.types';
import type { RegisterInput, LoginInput } from './auth.validators';
import type { RegisterResult, LoginResult } from './auth.types';
import type { UserRole } from '@prisma/client';

const BCRYPT_ROUNDS = 10;

const JWT_ALGORITHM = 'HS256' as const;

export function signToken(userId: string, role: UserRole, email: string): string {
  const payload: JwtPayload = { sub: userId, role, email };
  const options: SignOptions = {
    algorithm: JWT_ALGORITHM,
    expiresIn: env.JWT_EXPIRES_IN as SignOptions['expiresIn'],
    issuer: env.JWT_ISSUER,
    audience: env.JWT_AUDIENCE,
  };
  return jwt.sign(payload, env.JWT_SECRET, options);
}

export function verifyToken(token: string): JwtPayload {
  // Algorithm is pinned: tokens signed with other algorithms (e.g. "none" or
  // asymmetric key-confusion variants) are rejected. Issuer and audience are
  // validated against configuration.
  return jwt.verify(token, env.JWT_SECRET, {
    algorithms: [JWT_ALGORITHM],
    issuer: env.JWT_ISSUER,
    audience: env.JWT_AUDIENCE,
  }) as JwtPayload;
}

export async function register(input: RegisterInput): Promise<RegisterResult> {
  const existing = await prisma.user.findUnique({ where: { email: input.email } });
  if (existing) {
    throw new ConflictError('A user with this email already exists');
  }

  const passwordHash = await bcrypt.hash(input.password, BCRYPT_ROUNDS);

  const user = await prisma.user.create({
    data: {
      email: input.email,
      passwordHash,
      name: input.name,
      phone: input.phone,
      role: input.role,
    },
  });

  const tokens = {
    accessToken: signToken(user.id, user.role, user.email),
    tokenType: 'Bearer' as const,
    expiresIn: env.JWT_EXPIRES_IN,
  };

  return {
    user: { id: user.id, email: user.email, name: user.name, role: user.role },
    tokens,
  };
}

export async function login(input: LoginInput): Promise<LoginResult> {
  const user = await prisma.user.findUnique({ where: { email: input.email } });
  if (!user) {
    throw new UnauthorizedError('Invalid email or password');
  }

  const passwordValid = await bcrypt.compare(input.password, user.passwordHash);
  if (!passwordValid) {
    throw new UnauthorizedError('Invalid email or password');
  }

  if (user.status !== 'ACTIVE') {
    throw new UnauthorizedError('Account is suspended');
  }

  const tokens = {
    accessToken: signToken(user.id, user.role, user.email),
    tokenType: 'Bearer' as const,
    expiresIn: env.JWT_EXPIRES_IN,
  };

  return {
    user: { id: user.id, email: user.email, name: user.name, role: user.role },
    tokens,
  };
}