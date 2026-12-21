import { Router } from 'express';
import { z } from 'zod';
import { extractBearerToken, type AuthenticatedRequest } from '../auth/middleware.ts';
import { verifyAccessToken } from '../auth/jwt.ts';
import { createRateLimiter } from '../auth/rateLimit.ts';
import { getPrismaClient } from '../db/client.ts';
import { MissingJwtSecretError } from '../config/env.ts';
import {
  getRestaurantById,
  getRestaurantMenu,
  searchRestaurants,
} from './service.ts';
import { ALLERGEN_DISCLAIMER } from '../guardrails/safetyPolicy.ts';
import { DATA_TRUST_NOTICE } from '../guardrails/safeSerializer.ts';
import type { UserProfileRecord } from '../types/domain.ts';

export const restaurantsRouter = Router();

const searchRateLimit = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 180,
  keyPrefix: 'restaurants',
  message: 'Too many catalog requests. Please slow down and try again.',
});

const resourceIdSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_-]{1,64}$/, 'Invalid restaurant identifier format.');

const listQuerySchema = z
  .object({
    city: z.string().trim().max(64).optional(),
    cuisine: z.string().trim().max(64).optional(),
    diet: z.enum(['veg', 'nonveg', 'jain', 'eggetarian']).optional(),
    jainOnly: z
      .enum(['true', 'false', '1', '0'])
      .optional()
      .transform((v) => v === 'true' || v === '1'),
    allergens: z
      .string()
      .max(300)
      .optional()
      .transform((v) =>
        v
          ? v
              .split(',')
              .map((item) => item.trim())
              .filter(Boolean)
              .slice(0, 25)
          : undefined,
      ),
    minPrice: z.coerce.number().int().min(0).max(100000).optional(),
    maxPrice: z.coerce.number().int().positive().max(100000).optional(),
    minRating: z.coerce.number().min(0).max(5).optional(),
    spiceLevel: z.enum(['mild', 'medium', 'spicy', 'extra_spicy']).optional(),
    minSpice: z.coerce.number().int().min(0).max(5).optional(),
    maxSpice: z.coerce.number().int().min(0).max(5).optional(),
    maxEta: z.coerce.number().int().positive().max(300).optional(),
    includeClosed: z
      .enum(['true', 'false', '1', '0'])
      .optional()
      .transform((v) => v === 'true' || v === '1'),
    q: z.string().trim().max(120).optional(),
    query: z.string().trim().max(120).optional(),
    sortBy: z.enum(['rating', 'eta', 'price_asc', 'price_desc', 'name']).optional(),
    page: z.coerce.number().int().min(1).max(100).optional(),
    limit: z.coerce.number().int().min(1).max(50).optional(),
  })
  .strict()
  .refine(
    (data) => data.minPrice === undefined || data.maxPrice === undefined || data.maxPrice >= data.minPrice,
    { message: 'maxPrice must be greater than or equal to minPrice.' },
  )
  .refine(
    (data) => data.minSpice === undefined || data.maxSpice === undefined || data.maxSpice >= data.minSpice,
    { message: 'maxSpice must be greater than or equal to minSpice.' },
  );

class InvalidAuthHeaderError extends Error {}

/**
 * Loads the authenticated user's safety profile when a Bearer token is supplied.
 * If an Authorization header IS present but invalid/expired/tampered, throws
 * InvalidAuthHeaderError so the caller is rejected (401) rather than silently
 * downgraded to an unrestricted anonymous context.
 */
async function loadOptionalUserProfile(
  req: AuthenticatedRequest,
): Promise<UserProfileRecord | null> {
  const rawHeader = req.headers.authorization;
  if (!rawHeader) return null;

  const token = extractBearerToken(req);
  if (!token) {
    throw new InvalidAuthHeaderError('Malformed Authorization header. Use Bearer <token>.');
  }

  let payload;
  try {
    payload = verifyAccessToken(token);
  } catch (err: unknown) {
    if (err instanceof MissingJwtSecretError) throw err;
    throw new InvalidAuthHeaderError('Invalid or expired access token.');
  }

  const prisma = getPrismaClient();
  const profile = await prisma.userProfile.findUnique({
    where: { userId: payload.sub },
  });
  if (!profile) {
    throw new InvalidAuthHeaderError('Authenticated profile not found.');
  }
  return {
    userId: profile.userId,
    city: profile.city,
    address: profile.address,
    latitude: profile.latitude != null ? Number(profile.latitude) : null,
    longitude: profile.longitude != null ? Number(profile.longitude) : null,
    dietaryPreference: profile.dietaryPreference,
    allergens: profile.allergens,
    defaultBudget: profile.defaultBudget,
  };
}

restaurantsRouter.get('/', searchRateLimit, async (req: AuthenticatedRequest, res) => {
  const parsed = listQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? 'Invalid restaurant search filters.',
        details: parsed.error.flatten(),
      },
    });
    return;
  }

  try {
    const profile = await loadOptionalUserProfile(req);
    const result = await searchRestaurants({
      profile,
      city: parsed.data.city,
      cuisine: parsed.data.cuisine,
      diet: parsed.data.diet,
      jainOnly: parsed.data.jainOnly,
      allergens: parsed.data.allergens,
      minPrice: parsed.data.minPrice,
      maxPrice: parsed.data.maxPrice,
      minRating: parsed.data.minRating,
      spiceLevel: parsed.data.spiceLevel,
      minSpice: parsed.data.minSpice,
      maxSpice: parsed.data.maxSpice,
      maxEta: parsed.data.maxEta,
      includeClosed: parsed.data.includeClosed,
      query: parsed.data.q ?? parsed.data.query,
      sortBy: parsed.data.sortBy,
      page: parsed.data.page,
      limit: parsed.data.limit,
    });
    res.status(200).json(result);
  } catch (err: unknown) {
    if (err instanceof InvalidAuthHeaderError) {
      res.status(401).json({ error: { code: 'UNAUTHORIZED', message: err.message } });
      return;
    }
    if (err instanceof MissingJwtSecretError) {
      res.status(503).json({ error: { code: 'CONFIG_MISSING', message: err.message } });
      return;
    }
    console.error('[restaurants] search error:', err instanceof Error ? err.message : 'unknown');
    res.status(500).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Could not search restaurants.',
      },
    });
  }
});

restaurantsRouter.get('/:id', searchRateLimit, async (req: AuthenticatedRequest, res) => {
  const idParsed = resourceIdSchema.safeParse(req.params.id);
  if (!idParsed.success) {
    res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: idParsed.error.issues[0]?.message ?? 'Invalid restaurant ID.',
      },
    });
    return;
  }

  try {
    const profile = await loadOptionalUserProfile(req);
    const restaurant = await getRestaurantById(idParsed.data, profile);
    if (!restaurant) {
      res.status(404).json({
        error: {
          code: 'NOT_FOUND',
          message: 'Restaurant not found.',
        },
      });
      return;
    }
    res.status(200).json({
      restaurant,
      allergenDisclaimer: ALLERGEN_DISCLAIMER,
      dataTrustNotice: DATA_TRUST_NOTICE,
    });
  } catch (err: unknown) {
    if (err instanceof InvalidAuthHeaderError) {
      res.status(401).json({ error: { code: 'UNAUTHORIZED', message: err.message } });
      return;
    }
    if (err instanceof MissingJwtSecretError) {
      res.status(503).json({ error: { code: 'CONFIG_MISSING', message: err.message } });
      return;
    }
    console.error('[restaurants] get error:', err instanceof Error ? err.message : 'unknown');
    res.status(500).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Could not retrieve restaurant details.',
      },
    });
  }
});

restaurantsRouter.get('/:id/menu', searchRateLimit, async (req: AuthenticatedRequest, res) => {
  const idParsed = resourceIdSchema.safeParse(req.params.id);
  if (!idParsed.success) {
    res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: idParsed.error.issues[0]?.message ?? 'Invalid restaurant ID.',
      },
    });
    return;
  }

  const parsed = listQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? 'Invalid menu filter parameters.',
      },
    });
    return;
  }

  try {
    const profile = await loadOptionalUserProfile(req);
    const menu = await getRestaurantMenu({
      restaurantId: idParsed.data,
      profile,
      diet: parsed.data.diet,
      jainOnly: parsed.data.jainOnly,
      allergens: parsed.data.allergens,
      spiceLevel: parsed.data.spiceLevel,
      minSpice: parsed.data.minSpice,
      maxSpice: parsed.data.maxSpice,
      minPrice: parsed.data.minPrice,
      maxPrice: parsed.data.maxPrice,
      maxEta: parsed.data.maxEta,
      query: parsed.data.q ?? parsed.data.query,
    });
    if (!menu) {
      res.status(404).json({
        error: {
          code: 'NOT_FOUND',
          message: 'Restaurant not found.',
        },
      });
      return;
    }
    res.status(200).json(menu);
  } catch (err: unknown) {
    if (err instanceof InvalidAuthHeaderError) {
      res.status(401).json({ error: { code: 'UNAUTHORIZED', message: err.message } });
      return;
    }
    if (err instanceof MissingJwtSecretError) {
      res.status(503).json({ error: { code: 'CONFIG_MISSING', message: err.message } });
      return;
    }
    console.error('[restaurants] menu error:', err instanceof Error ? err.message : 'unknown');
    res.status(500).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Could not retrieve restaurant menu.',
      },
    });
  }
});
