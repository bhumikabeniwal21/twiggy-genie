import jwt, { type SignOptions } from 'jsonwebtoken';
import { env, readJwtSecret } from '../config/env.ts';
import type { AuthUser } from '../types/domain.ts';

export interface TwiggyJwtPayload {
  sub: string;
  email: string;
  fullName: string;
  isEvalUser: boolean;
  role: 'user' | 'eval';
  scope: string[];
  iss?: string;
  aud?: string | string[];
  iat?: number;
  exp?: number;
}

export function signAccessToken(
  user: AuthUser,
  options?: {
    scopes?: string[];
    expiresIn?: SignOptions['expiresIn'];
  },
): string {
  const secret = readJwtSecret();
  const payload: Omit<TwiggyJwtPayload, 'iss' | 'aud' | 'iat' | 'exp'> = {
    sub: user.id,
    email: user.email,
    fullName: user.fullName,
    isEvalUser: user.isEvalUser,
    role: user.isEvalUser ? 'eval' : 'user',
    scope: options?.scopes ?? ['commerce:read', 'commerce:write', 'mcp:tools'],
  };

  return jwt.sign(payload, secret, {
    algorithm: 'HS256',
    issuer: env.JWT_ISSUER,
    audience: env.JWT_AUDIENCE,
    expiresIn: (options?.expiresIn ?? env.JWT_EXPIRES_IN) as SignOptions['expiresIn'],
  });
}

export function verifyAccessToken(token: string): TwiggyJwtPayload {
  const secret = readJwtSecret();
  const decoded = jwt.verify(token, secret, {
    algorithms: ['HS256'],
    issuer: env.JWT_ISSUER,
    audience: env.JWT_AUDIENCE,
  });

  if (typeof decoded === 'string' || !decoded.sub || typeof decoded.sub !== 'string') {
    throw new Error('Invalid JWT payload.');
  }

  return decoded as TwiggyJwtPayload;
}
