import type { NextFunction, Request, Response } from 'express';
import { MissingJwtSecretError } from '../config/env.ts';
import { verifyAccessToken, type TwiggyJwtPayload } from './jwt.ts';

export interface AuthenticatedRequest extends Request {
  auth?: TwiggyJwtPayload;
  userId?: string;
}

export function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return null;
  }
  const token = header.slice('Bearer '.length).trim();
  return token.length > 0 ? token : null;
}

/**
 * Verifies the Bearer JWT and attaches the authenticated user ID exclusively
 * from the verified token `sub` claim. Never reads userId from body or query.
 */
export function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const token = extractBearerToken(req);
  if (!token) {
    res.setHeader('WWW-Authenticate', 'Bearer realm="twiggy-genie"');
    res.status(401).json({
      error: {
        code: 'UNAUTHORIZED',
        message: 'Authentication required. Supply a valid Bearer token.',
      },
    });
    return;
  }

  try {
    const payload = verifyAccessToken(token);
    req.auth = payload;
    req.userId = payload.sub;
    next();
  } catch (err: unknown) {
    if (err instanceof MissingJwtSecretError) {
      res.status(503).json({
        error: {
          code: 'CONFIG_MISSING',
          message: err.message,
        },
      });
      return;
    }

    res.setHeader('WWW-Authenticate', 'Bearer realm="twiggy-genie", error="invalid_token"');
    res.status(401).json({
      error: {
        code: 'UNAUTHORIZED',
        message: 'Invalid or expired access token.',
      },
    });
  }
}
