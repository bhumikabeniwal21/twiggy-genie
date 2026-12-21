import { Router } from 'express';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { getPrismaClient } from '../db/client.ts';
import { isJwtSecretConfigured, MissingJwtSecretError } from '../config/env.ts';
import { hashPassword, verifyPassword } from './password.ts';
import { signAccessToken } from './jwt.ts';
import { requireAuth, type AuthenticatedRequest } from './middleware.ts';
import { createRateLimiter } from './rateLimit.ts';
import {
  normalizeEmail,
  serializeUserProfile,
} from '../profiles/validation.ts';

export const authRouter = Router();

const authRateLimit = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  maxRequests: 25,
  keyPrefix: 'auth',
  message: 'Too many authentication attempts. Please try again in a few minutes.',
});

const signupSchema = z
  .object({
    fullName: z.string().trim().min(2, 'Enter your full name (at least 2 characters).').max(120),
    email: z.string().trim().email('Enter a valid email address.').max(160),
    password: z
      .string()
      .min(8, 'Password must be at least 8 characters.')
      .max(128, 'Password must be 128 characters or fewer.'),
  })
  .strict();

const loginSchema = z
  .object({
    email: z.string().trim().email('Enter a valid email address.').max(160),
    password: z.string().min(1, 'Enter your password.').max(128),
  })
  .strict();

function handleConfigOrServerError(err: unknown, res: Parameters<typeof authRouter.post>[1] extends (...args: infer A) => unknown ? A[1] : never): void {
  if (err instanceof MissingJwtSecretError) {
    res.status(503).json({
      error: {
        code: 'CONFIG_MISSING',
        message: err.message,
      },
    });
    return;
  }

  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
    res.status(409).json({
      error: {
        code: 'DUPLICATE_EMAIL',
        message: 'An account with this email already exists.',
      },
    });
    return;
  }

  console.error('[auth] Unexpected error:', err instanceof Error ? err.message : 'unknown');
  res.status(500).json({
    error: {
      code: 'INTERNAL_ERROR',
      message: 'Authentication request failed. Please try again.',
    },
  });
}

authRouter.post('/signup', authRateLimit, async (req, res) => {
  const parsed = signupSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? 'Invalid signup request.',
        details: parsed.error.flatten(),
      },
    });
    return;
  }

  if (!isJwtSecretConfigured()) {
    res.status(503).json({
      error: {
        code: 'CONFIG_MISSING',
        message: new MissingJwtSecretError().message,
      },
    });
    return;
  }

  const email = normalizeEmail(parsed.data.email);
  const fullName = parsed.data.fullName;

  try {
    const prisma = getPrismaClient();
    const existing = await prisma.user.findUnique({
      where: { email },
      select: { id: true },
    });
    if (existing) {
      res.status(409).json({
        error: {
          code: 'DUPLICATE_EMAIL',
          message: 'An account with this email already exists.',
        },
      });
      return;
    }

    const passwordHash = hashPassword(parsed.data.password);

    const created = await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          email,
          fullName,
          passwordHash,
          isEvalUser: false,
          profile: {
            create: {
              city: 'Bengaluru',
              address: null,
              dietaryPreference: 'veg',
              allergens: [],
              defaultBudget: 600,
            },
          },
          carts: {
            create: {},
          },
        },
        select: {
          id: true,
          email: true,
          fullName: true,
          isEvalUser: true,
          profile: {
            select: {
              city: true,
              address: true,
              latitude: true,
              longitude: true,
              dietaryPreference: true,
              allergens: true,
              defaultBudget: true,
            },
          },
        },
      });
      return user;
    });

    const token = signAccessToken({
      id: created.id,
      email: created.email,
      fullName: created.fullName,
      isEvalUser: created.isEvalUser,
    });

    res.status(201).json({
      token,
      user: {
        id: created.id,
        email: created.email,
        fullName: created.fullName,
        isEvalUser: created.isEvalUser,
      },
      profile: serializeUserProfile(created),
      needsOnboarding: created.profile?.address == null,
    });
  } catch (err: unknown) {
    handleConfigOrServerError(err, res);
  }
});

authRouter.post('/login', authRateLimit, async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? 'Invalid login request.',
        details: parsed.error.flatten(),
      },
    });
    return;
  }

  if (!isJwtSecretConfigured()) {
    res.status(503).json({
      error: {
        code: 'CONFIG_MISSING',
        message: new MissingJwtSecretError().message,
      },
    });
    return;
  }

  const email = normalizeEmail(parsed.data.email);

  try {
    const prisma = getPrismaClient();
    const user = await prisma.user.findUnique({
      where: { email },
      select: {
        id: true,
        email: true,
        fullName: true,
        passwordHash: true,
        isEvalUser: true,
        profile: {
          select: {
            city: true,
            address: true,
            latitude: true,
            longitude: true,
            dietaryPreference: true,
            allergens: true,
            defaultBudget: true,
          },
        },
      },
    });

    if (!user || !verifyPassword(parsed.data.password, user.passwordHash)) {
      res.status(401).json({
        error: {
          code: 'UNAUTHORIZED',
          message: 'Invalid email or password.',
        },
      });
      return;
    }

    const token = signAccessToken({
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      isEvalUser: user.isEvalUser,
    });

    res.status(200).json({
      token,
      user: {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        isEvalUser: user.isEvalUser,
      },
      profile: serializeUserProfile(user),
      needsOnboarding: user.profile?.address == null,
    });
  } catch (err: unknown) {
    handleConfigOrServerError(err, res);
  }
});

authRouter.post('/logout', (_req, res) => {
  res.status(200).json({ ok: true });
});

authRouter.get('/me', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const prisma = getPrismaClient();
    const user = await prisma.user.findUnique({
      where: { id: req.userId! },
      select: {
        id: true,
        email: true,
        fullName: true,
        isEvalUser: true,
        createdAt: true,
        profile: {
          select: {
            city: true,
            address: true,
            latitude: true,
            longitude: true,
            dietaryPreference: true,
            allergens: true,
            defaultBudget: true,
          },
        },
      },
    });

    if (!user) {
      res.status(401).json({
        error: {
          code: 'UNAUTHORIZED',
          message: 'Authenticated account no longer exists.',
        },
      });
      return;
    }

    res.status(200).json({
      user: {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        isEvalUser: user.isEvalUser,
      },
      profile: serializeUserProfile(user),
      needsOnboarding: user.profile?.address == null,
    });
  } catch (err: unknown) {
    handleConfigOrServerError(err, res);
  }
});
