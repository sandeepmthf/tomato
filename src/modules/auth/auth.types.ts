import type { UserRole } from '@prisma/client';

export interface JwtPayload {
  sub: string;
  role: UserRole;
  email: string;
}

export interface AuthenticatedUser {
  id: string;
  role: UserRole;
  email: string;
}

export interface AuthTokens {
  accessToken: string;
  tokenType: 'Bearer';
  expiresIn: string;
}

export interface RegisterResult {
  user: {
    id: string;
    email: string;
    name: string;
    role: UserRole;
  };
  tokens: AuthTokens;
}

export interface LoginResult extends RegisterResult {}