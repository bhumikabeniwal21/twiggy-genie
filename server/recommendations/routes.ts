import { Router, type Response } from 'express';
import { getPrismaClient } from '../db/client.ts';
import { extractBearerToken, requireAuth, type AuthenticatedRequest } from '../auth/middleware.ts';
import { verifyAccessToken } from '../auth/jwt.ts';
import { calculateDeliveryEta } from '../eta/etaService.ts';
import { normalizeCity } from '../profiles/validation.ts';
import { searchRestaurants, type RestaurantSummaryDto } from '../restaurants/service.ts';
import { env } from '../config/env.ts';
import type {
  DietaryPreference,
  OrderStatus,
  SpiceLevel,
  UserProfileRecord,
} from '../types/domain.ts';
import {
  buildPersonalizedGreeting,
  resolveMealSlot,
  sanitizeTimezone,
} from './timeOfDay.ts';
import {
  deriveUserPreferences,
  type HistoricalOrderInput,
  type LiveCatalogDishSnapshot,
} from './preferenceEngine.ts';
import { getWeatherForCity } from '../weather/weatherService.ts';

export const recommendationsRouter = Router();

async function loadUserProfile(userId: string): Promise<{
  fullName: string;
  profile: UserProfileRecord;
} | null> {
  const prisma = getPrismaClient();
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      fullName: true,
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
  if (!user) return null;
  const p = user.profile;
  return {
    fullName: user.fullName,
    profile: {
      userId: user.id,
      city: p?.city ?? 'Bengaluru',
      address: p?.address ?? null,
      latitude: p?.latitude != null ? Number(p.latitude) : null,
      longitude: p?.longitude != null ? Number(p.longitude) : null,
      dietaryPreference: (p?.dietaryPreference ?? 'veg') as DietaryPreference,
      allergens: p?.allergens ?? [],
      defaultBudget: p?.defaultBudget ?? 600,
    },
  };
}

function flattenAndRankTimeOfDayDishes(
  restaurants: RestaurantSummaryDto[],
  preferredCuisines: string[],
  preferredSpiceLevels: SpiceLevel[],
  maxItems: number,
) {
  const cuisineSet = new Set(preferredCuisines.map((c) => c.toLowerCase()));
  const spiceSet = new Set(preferredSpiceLevels);

  type ScoredItem = {
    score: number;
    restaurantId: string;
    card: {
      dishId: string;
      dishName: string;
      restaurantId: string;
      restaurantName: string;
      cuisine: string;
      price: number;
      rating: number | null;
      dietaryType: DietaryPreference;
      jainCompatible: boolean;
      spiceLevel: SpiceLevel;
      etaMinutes: number | null;
      allergens: string[];
      isAvailable: boolean;
      isOpen: boolean;
    };
  };

  const candidates: ScoredItem[] = [];
  for (const r of restaurants) {
    if (!r.isOpen) continue;
    const restCuisineMatch = r.cuisines.some((c) => cuisineSet.has(c.toLowerCase()));
    for (const d of r.sampleMatchingDishes) {
      if (!d.isAvailable) continue;
      let score = d.rating * 2 + r.rating;
      if (cuisineSet.has(d.cuisine.toLowerCase()) || restCuisineMatch) score += 3;
      if (spiceSet.has(d.spiceLevel)) score += 1.5;
      score -= d.etaMinutes * 0.03;

      candidates.push({
        score,
        restaurantId: r.id,
        card: {
          dishId: d.id,
          dishName: d.name,
          restaurantId: r.id,
          restaurantName: r.name,
          cuisine: d.cuisine,
          price: d.price,
          rating: d.rating,
          dietaryType: d.dietaryType,
          jainCompatible: d.jainCompatible,
          spiceLevel: d.spiceLevel,
          etaMinutes: d.etaMinutes,
          allergens: d.allergens,
          isAvailable: d.isAvailable,
          isOpen: true,
        },
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score || a.card.dishId.localeCompare(b.card.dishId));

  const picked: ScoredItem['card'][] = [];
  const perRestaurant = new Map<string, number>();
  const seenDishIds = new Set<string>();

  for (const item of candidates) {
    if (seenDishIds.has(item.card.dishId)) continue;
    const count = perRestaurant.get(item.restaurantId) ?? 0;
    if (count >= 2) continue;
    seenDishIds.add(item.card.dishId);
    perRestaurant.set(item.restaurantId, count + 1);
    picked.push(item.card);
    if (picked.length >= maxItems) break;
  }

  return picked;
}

/**
 * GET /api/recommendations/time-of-day
 * Deterministic, zero-LLM meal-slot suggestions backed by real open restaurants
 * and dishes from PostgreSQL. Optional auth: when signed in, enforces the user's
 * real saved city, diet, allergens, and budget server-side.
 */
recommendationsRouter.get('/time-of-day', async (req: AuthenticatedRequest, res: Response) => {
  if (!env.isDatabaseConfigured) {
    res.status(503).json({
      error: {
        code: 'DATABASE_NOT_CONNECTED',
        message: 'Database is not connected.',
      },
    });
    return;
  }

  try {
    const timezone = sanitizeTimezone(
      typeof req.query.timezone === 'string' ? req.query.timezone : undefined,
    );
    const mealSlot = resolveMealSlot(new Date(), timezone);

    let fullName: string | null = null;
    let profile: UserProfileRecord | null = null;

    const bearer = extractBearerToken(req);
    if (bearer) {
      try {
        const claims = verifyAccessToken(bearer);
        const loaded = await loadUserProfile(claims.sub);
        if (loaded) {
          fullName = loaded.fullName;
          profile = loaded.profile;
        }
      } catch {
        // Invalid/expired optional token simply falls back to unauthenticated public suggestions.
      }
    }

    const requestedCity =
      typeof req.query.city === 'string' ? normalizeCity(req.query.city) : null;
    const effectiveCity = profile?.city ?? requestedCity ?? 'Bengaluru';

    // Account for delivery fee (₹30) + 5% tax so dish picks fit comfortably inside budget.
    const maxDishPrice = profile?.defaultBudget
      ? Math.max(80, Math.floor((profile.defaultBudget - 30) / 1.05))
      : 500;

    // Fetch real open restaurants matching city, diet, allergens, budget, and ETA (strictly no closed kitchens).
    let searchResult = await searchRestaurants({
      profile,
      city: effectiveCity,
      maxPrice: maxDishPrice,
      maxEta: mealSlot.maxEta,
      includeClosed: false,
      sortBy: 'rating',
      limit: 20,
    });

    // If strict ETA yields no open restaurants, widen ETA only (NEVER relax city/diet/allergens/budget/open status).
    if (searchResult.restaurants.length === 0) {
      searchResult = await searchRestaurants({
        profile,
        city: effectiveCity,
        maxPrice: maxDishPrice,
        includeClosed: false,
        sortBy: 'eta',
        limit: 12,
      });
    }

    const dishes = flattenAndRankTimeOfDayDishes(
      searchResult.restaurants,
      mealSlot.preferredCuisines,
      mealSlot.preferredSpiceLevels,
      6,
    );

    res.json({
      greeting: buildPersonalizedGreeting(mealSlot, fullName),
      city: effectiveCity,
      personalizedToProfile: Boolean(profile),
      mealSlot: {
        slot: mealSlot.slot,
        label: mealSlot.label,
        subtitle: mealSlot.subtitle,
        hour: mealSlot.hour,
        timezone: mealSlot.timezone,
        maxEta: mealSlot.maxEta,
        suggestedPrompts: mealSlot.suggestedPrompts,
      },
      totalOpenMatchingRestaurants: searchResult.pagination.total,
      dishes,
    });
  } catch (err: unknown) {
    console.error(
      '[recommendations/time-of-day] Error:',
      err instanceof Error ? err.message : 'unknown',
    );
    res.status(500).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Could not compute time-of-day suggestions right now.',
      },
    });
  }
});

/**
 * GET /api/recommendations/personalized
 * Strictly authenticated per-user preference memory derived exclusively from the
 * caller's own DELIVERED orders and revalidated against current safety profile &
 * live catalog availability. Never auto-places orders.
 */
recommendationsRouter.get(
  '/personalized',
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    if (!env.isDatabaseConfigured) {
      res.status(503).json({
        error: {
          code: 'DATABASE_NOT_CONNECTED',
          message: 'Database is not connected.',
        },
      });
      return;
    }

    const enabledParam =
      typeof req.query.enabled === 'string' ? req.query.enabled.trim().toLowerCase() : 'true';
    const enabled = enabledParam !== 'false' && enabledParam !== '0';

    if (!enabled) {
      res.json({
        enabled: false,
        deliveredOrderCount: 0,
        ignoredNonDeliveredCount: 0,
        topCuisines: [],
        preferredSpiceLevel: null,
        averageOrderTotal: null,
        favoriteRestaurantNames: [],
        reorderCandidates: [],
        excludedForSafety: [],
        notice:
          'Personalization from past orders is paused. You can re-enable it anytime in Profile settings.',
      });
      return;
    }

    try {
      const loaded = await loadUserProfile(req.userId!);
      if (!loaded) {
        res.status(404).json({
          error: {
            code: 'NOT_FOUND',
            message: 'User profile not found.',
          },
        });
        return;
      }

      const prisma = getPrismaClient();
      const rawOrders = await prisma.order.findMany({
        where: { userId: req.userId! },
        include: {
          restaurant: {
            select: {
              id: true,
              name: true,
              city: true,
              cuisines: true,
            },
          },
          items: {
            select: {
              dishId: true,
              dishNameSnapshot: true,
              quantity: true,
              unitPrice: true,
              lineTotal: true,
            },
          },
        },
        orderBy: { placedAt: 'desc' },
        take: 50,
      });

      const historicalOrders: HistoricalOrderInput[] = rawOrders.map((o) => ({
        id: o.id,
        orderNumber: o.orderNumber,
        userId: o.userId,
        status: o.status as OrderStatus,
        total: o.total,
        placedAt: o.placedAt,
        deliveredAt: o.deliveredAt,
        restaurantId: o.restaurant.id,
        restaurantName: o.restaurant.name,
        restaurantCity: o.restaurant.city,
        restaurantCuisines: o.restaurant.cuisines,
        items: o.items,
      }));

      const deliveredDishIds = Array.from(
        new Set(
          historicalOrders
            .filter((o) => o.status === 'DELIVERED')
            .flatMap((o) => o.items.map((i) => i.dishId)),
        ),
      );

      const liveCatalog = new Map<string, LiveCatalogDishSnapshot>();
      if (deliveredDishIds.length > 0) {
        const liveDishes = await prisma.dish.findMany({
          where: { id: { in: deliveredDishIds } },
          include: {
            restaurant: {
              select: {
                id: true,
                name: true,
                city: true,
                isOpen: true,
                rating: true,
                latitude: true,
                longitude: true,
              },
            },
          },
        });

        for (const d of liveDishes) {
          const eta = calculateDeliveryEta({
            restaurantLat: d.restaurant.latitude != null ? Number(d.restaurant.latitude) : null,
            restaurantLng: d.restaurant.longitude != null ? Number(d.restaurant.longitude) : null,
            userCity: loaded.profile.city,
            userLat: loaded.profile.latitude,
            userLng: loaded.profile.longitude,
            prepTimeMinutes: d.prepTimeMinutes,
          });
          liveCatalog.set(d.id, {
            id: d.id,
            restaurantId: d.restaurant.id,
            restaurantName: d.restaurant.name,
            restaurantCity: d.restaurant.city,
            restaurantIsOpen: d.restaurant.isOpen,
            restaurantRating: Number(d.restaurant.rating),
            name: d.name,
            cuisine: d.cuisine,
            dietaryType: d.dietaryType as DietaryPreference,
            jainCompatible: d.jainCompatible,
            spiceLevel: d.spiceLevel as SpiceLevel,
            allergens: d.allergens,
            price: d.price,
            rating: Number(d.rating),
            isAvailable: d.isAvailable,
            etaMinutes: eta.totalEtaMinutes,
          });
        }
      }

      const summary = deriveUserPreferences({
        ownerUserId: req.userId!,
        orders: historicalOrders,
        profile: loaded.profile,
        liveCatalog,
        maxCandidates: 6,
      });

      res.json({
        enabled: true,
        ...summary,
        notice:
          summary.deliveredOrderCount === 0
            ? 'No delivered orders yet—once an order is delivered, Genie will learn your preferences here.'
            : 'Revalidated against your current city, diet, allergens, budget, and open kitchens. Reorders always require cart preview and explicit confirmation.',
      });
    } catch (err: unknown) {
      console.error(
        '[recommendations/personalized] Error:',
        err instanceof Error ? err.message : 'unknown',
      );
      res.status(500).json({
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Could not load personalized preferences right now.',
        },
      });
    }
  },
);

/**
 * GET /api/recommendations/weather
 * Uses free Open-Meteo API with server-side city coordinates (no browser geolocation).
 * Applies 15-minute per-city caching and strict Zod validation.
 * Queries real open restaurants/dishes honoring diet, allergens, city, and budget.
 * When live weather is unavailable, NEVER fabricates weather — falls back cleanly
 * to standard time-of-day picks with `weatherAvailable: false`.
 */
recommendationsRouter.get('/weather', async (req: AuthenticatedRequest, res: Response) => {
  if (!env.isDatabaseConfigured) {
    res.status(503).json({
      error: {
        code: 'DATABASE_NOT_CONNECTED',
        message: 'Database is not connected.',
      },
    });
    return;
  }

  try {
    const timezone = sanitizeTimezone(
      typeof req.query.timezone === 'string' ? req.query.timezone : undefined,
    );
    const mealSlot = resolveMealSlot(new Date(), timezone);

    let profile: UserProfileRecord | null = null;
    const bearer = extractBearerToken(req);
    if (bearer) {
      try {
        const claims = verifyAccessToken(bearer);
        const loaded = await loadUserProfile(claims.sub);
        if (loaded) {
          profile = loaded.profile;
        }
      } catch {
        // Optional auth falls back cleanly to public safe suggestions.
      }
    }

    const requestedCity =
      typeof req.query.city === 'string' ? normalizeCity(req.query.city) : null;
    const effectiveCity = profile?.city ?? requestedCity ?? 'Bengaluru';

    const maxDishPrice = profile?.defaultBudget
      ? Math.max(80, Math.floor((profile.defaultBudget - 30) / 1.05))
      : 500;

    const weatherResult = await getWeatherForCity(effectiveCity);

    let searchResult = await searchRestaurants({
      profile,
      city: effectiveCity,
      maxPrice: maxDishPrice,
      includeClosed: false,
      sortBy: 'rating',
      limit: 24,
    });

    if (searchResult.restaurants.length === 0) {
      searchResult = await searchRestaurants({
        profile,
        city: effectiveCity,
        includeClosed: false,
        sortBy: 'eta',
        limit: 12,
      });
    }

    const preferredCuisines = weatherResult.available
      ? weatherResult.guidance.preferredCuisines
      : mealSlot.preferredCuisines;
    const preferredSpiceLevels = weatherResult.available
      ? weatherResult.guidance.preferredSpiceLevels
      : mealSlot.preferredSpiceLevels;

    const dishes = flattenAndRankTimeOfDayDishes(
      searchResult.restaurants,
      preferredCuisines,
      preferredSpiceLevels,
      4,
    );

    if (!weatherResult.available) {
      res.json({
        city: effectiveCity,
        weatherAvailable: false,
        fallbackReason: weatherResult.reason,
        weather: null,
        headline: `${mealSlot.label} picks in ${effectiveCity}`,
        rationale:
          'Showing popular open options tailored to your saved preferences and the time of day.',
        personalizedToProfile: Boolean(profile),
        dishes,
      });
      return;
    }

    res.json({
      city: effectiveCity,
      weatherAvailable: true,
      fallbackReason: null,
      weather: weatherResult.weather,
      headline: weatherResult.guidance.headline,
      rationale: weatherResult.guidance.rationale,
      personalizedToProfile: Boolean(profile),
      dishes,
    });
  } catch (err: unknown) {
    console.error(
      '[recommendations/weather] Error:',
      err instanceof Error ? err.message : 'unknown',
    );
    res.status(500).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Could not compute weather-aware recommendations right now.',
      },
    });
  }
});
