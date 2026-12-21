import { getPrismaClient } from '../db/client.ts';
import {
  ALLERGEN_DISCLAIMER,
  evaluateDishSafety,
  mergeAllergens,
  resolveEffectiveBudget,
  resolveStrictestDiet,
} from '../guardrails/safetyPolicy.ts';
import {
  DATA_TRUST_NOTICE,
  toAgentSafeDish,
  toAgentSafeRestaurant,
} from '../guardrails/safeSerializer.ts';
import { calculateDeliveryEta, type EtaBreakdown } from '../eta/etaService.ts';
import { normalizeAllergen, normalizeCity } from '../profiles/validation.ts';
import type { DietaryPreference, SpiceLevel, UserProfileRecord } from '../types/domain.ts';

export interface RestaurantSearchParams {
  profile?: UserProfileRecord | null;
  city?: string;
  cuisine?: string;
  diet?: DietaryPreference;
  jainOnly?: boolean;
  allergens?: string[];
  minPrice?: number;
  maxPrice?: number;
  minRating?: number;
  spiceLevel?: SpiceLevel;
  minSpice?: number;
  maxSpice?: number;
  maxEta?: number;
  includeClosed?: boolean;
  query?: string;
  sortBy?: 'rating' | 'eta' | 'price_asc' | 'price_desc' | 'name';
  page?: number;
  limit?: number;
}

export interface DishSummaryDto {
  id: string;
  restaurantId: string;
  name: string;
  cuisine: string;
  dietaryType: DietaryPreference;
  jainCompatible: boolean;
  spiceLevel: SpiceLevel;
  spiceScore: number;
  allergens: string[];
  price: number;
  prepTimeMinutes: number;
  rating: number;
  isAvailable: boolean;
  etaMinutes: number;
}

export interface RestaurantSummaryDto {
  id: string;
  name: string;
  city: string;
  cuisines: string[];
  rating: number;
  openHours: string | null;
  openTime: string | null;
  closeTime: string | null;
  priceBand: number | null;
  isOpen: boolean;
  matchingDishCount: number;
  minMatchingDishPrice: number;
  maxMatchingDishPrice: number;
  eta: EtaBreakdown;
  sampleMatchingDishes: DishSummaryDto[];
}

export interface RestaurantSearchResult {
  filtersApplied: {
    city: string | null;
    cuisine: string | null;
    diet: DietaryPreference;
    jainOnly: boolean;
    excludedAllergens: string[];
    minPrice: number | null;
    maxPrice: number | null;
    budgetSource: 'profile_default' | 'request_tightened';
    minRating: number | null;
    spiceLevel: SpiceLevel | null;
    minSpice: number | null;
    maxSpice: number | null;
    maxEta: number | null;
    includeClosed: boolean;
    query: string | null;
    sortBy: string;
  };
  allergenDisclaimer: string;
  dataTrustNotice: string;
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
  restaurants: RestaurantSummaryDto[];
}

function getEffectiveFilters(params: RestaurantSearchParams) {
  const profile = params.profile;
  const effectiveDiet = resolveStrictestDiet(
    profile?.dietaryPreference ?? 'nonveg',
    params.diet,
    params.jainOnly,
  );
  const excludedAllergens = mergeAllergens(profile?.allergens ?? [], params.allergens ?? []);
  const requestedCity = params.city ? normalizeCity(params.city) ?? params.city.trim() : null;
  const effectiveCity = requestedCity ?? (profile?.city ? normalizeCity(profile.city) ?? profile.city : null);
  const budgetResolution = resolveEffectiveBudget(
    profile?.defaultBudget ?? 0,
    params.maxPrice ?? null,
    { rejectHigher: false },
  );
  const effectiveMaxPrice =
    budgetResolution.effectiveBudget > 0 ? budgetResolution.effectiveBudget : (params.maxPrice ?? null);

  return {
    city: effectiveCity,
    cuisine: params.cuisine?.trim() || null,
    diet: effectiveDiet,
    jainOnly: effectiveDiet === 'jain' || Boolean(params.jainOnly),
    excludedAllergens,
    minPrice: params.minPrice ?? null,
    maxPrice: effectiveMaxPrice,
    budgetSource: budgetResolution.source,
    minRating: params.minRating ?? null,
    spiceLevel: params.spiceLevel ?? null,
    minSpice: params.minSpice ?? null,
    maxSpice: params.maxSpice ?? null,
    maxEta: params.maxEta ?? null,
    includeClosed: Boolean(params.includeClosed),
    query: params.query?.trim() || null,
    sortBy: params.sortBy ?? 'rating',
    page: Math.max(1, params.page ?? 1),
    limit: Math.min(50, Math.max(1, params.limit ?? 20)),
  };
}

function matchesDishFilters(
  dish: {
    id: string;
    name: string;
    cuisine: string;
    dietaryType: DietaryPreference;
    jainCompatible: boolean;
    spiceLevel: SpiceLevel;
    spiceScore: number;
    allergens: string[];
    price: number;
    prepTimeMinutes: number;
    isAvailable: boolean;
  },
  restaurantName: string,
  filters: ReturnType<typeof getEffectiveFilters>,
  etaMinutes: number,
): boolean {
  const safety = evaluateDishSafety(
    {
      dietaryPreference: filters.diet,
      allergens: filters.excludedAllergens,
      defaultBudget: 0, // Dish-level filtering applies min/max price explicitly below
    },
    dish,
  );
  if (!safety.allowed) return false;

  if (filters.minPrice !== null && dish.price < filters.minPrice) return false;
  if (filters.maxPrice !== null && dish.price > filters.maxPrice) return false;
  if (filters.spiceLevel !== null && dish.spiceLevel !== filters.spiceLevel) return false;
  if (filters.minSpice !== null && dish.spiceScore < filters.minSpice) return false;
  if (filters.maxSpice !== null && dish.spiceScore > filters.maxSpice) return false;
  if (filters.maxEta !== null && etaMinutes > filters.maxEta) return false;

  if (filters.query) {
    const q = filters.query.toLowerCase();
    const matchesText =
      dish.name.toLowerCase().includes(q) ||
      dish.cuisine.toLowerCase().includes(q) ||
      restaurantName.toLowerCase().includes(q);
    if (!matchesText) return false;
  }

  return true;
}

/**
 * Pure Twiggy Commerce restaurant search & filtering service backed by Prisma.
 * Treats restaurant descriptions strictly as untrusted data (never executed).
 */
export async function searchRestaurants(
  params: RestaurantSearchParams,
): Promise<RestaurantSearchResult> {
  const prisma = getPrismaClient();
  const filters = getEffectiveFilters(params);

  const candidates = await prisma.restaurant.findMany({
    where: {
      ...(filters.city ? { city: { equals: filters.city, mode: 'insensitive' } } : {}),
      ...(filters.cuisine
        ? { cuisines: { has: filters.cuisine } }
        : {}),
      ...(filters.minRating !== null ? { rating: { gte: filters.minRating } } : {}),
      ...(filters.includeClosed ? {} : { isOpen: true }),
    },
    include: {
      dishes: {
        orderBy: [{ rating: 'desc' }, { price: 'asc' }, { id: 'asc' }],
      },
    },
    orderBy: [{ rating: 'desc' }, { id: 'asc' }],
  });

  // Case-insensitive cuisine matching fallback if exact array `has` didn't match
  let rows = candidates;
  if (filters.cuisine && rows.length === 0) {
    const allInCity = await prisma.restaurant.findMany({
      where: {
        ...(filters.city ? { city: { equals: filters.city, mode: 'insensitive' } } : {}),
        ...(filters.minRating !== null ? { rating: { gte: filters.minRating } } : {}),
        ...(filters.includeClosed ? {} : { isOpen: true }),
      },
      include: {
        dishes: { orderBy: [{ rating: 'desc' }, { price: 'asc' }, { id: 'asc' }] },
      },
      orderBy: [{ rating: 'desc' }, { id: 'asc' }],
    });
    const cuisineLower = filters.cuisine.toLowerCase();
    rows = allInCity.filter((r) =>
      r.cuisines.some((c) => c.toLowerCase().includes(cuisineLower)),
    );
  }

  const etaCity = filters.city ?? params.profile?.city ?? 'Bengaluru';
  const matched: RestaurantSummaryDto[] = [];

  for (const r of rows) {
    const restLat = r.latitude != null ? Number(r.latitude) : null;
    const restLng = r.longitude != null ? Number(r.longitude) : null;
    const restEta = calculateDeliveryEta({
      restaurantLat: restLat,
      restaurantLng: restLng,
      userCity: params.profile?.city ?? r.city ?? etaCity,
      userLat: params.profile?.latitude ?? null,
      userLng: params.profile?.longitude ?? null,
      prepTimeMinutes: r.avgPrepTimeMinutes,
    });

    const matchingDishes: DishSummaryDto[] = [];
    for (const d of r.dishes) {
      const dishEta = calculateDeliveryEta({
        restaurantLat: restLat,
        restaurantLng: restLng,
        userCity: params.profile?.city ?? r.city ?? etaCity,
        userLat: params.profile?.latitude ?? null,
        userLng: params.profile?.longitude ?? null,
        prepTimeMinutes: d.prepTimeMinutes,
      });

      const ok = matchesDishFilters(
        {
          id: d.id,
          name: d.name,
          cuisine: d.cuisine,
          dietaryType: d.dietaryType,
          jainCompatible: d.jainCompatible,
          spiceLevel: d.spiceLevel,
          spiceScore: d.spiceScore,
          allergens: d.allergens,
          price: d.price,
          prepTimeMinutes: d.prepTimeMinutes,
          isAvailable: d.isAvailable,
        },
        r.name,
        filters,
        dishEta.totalEtaMinutes,
      );

      if (ok) {
        matchingDishes.push({
          id: d.id,
          restaurantId: d.restaurantId,
          name: d.name,
          cuisine: d.cuisine,
          dietaryType: d.dietaryType,
          jainCompatible: d.jainCompatible,
          spiceLevel: d.spiceLevel,
          spiceScore: d.spiceScore,
          allergens: d.allergens,
          price: d.price,
          prepTimeMinutes: d.prepTimeMinutes,
          rating: Number(d.rating),
          isAvailable: d.isAvailable,
          etaMinutes: dishEta.totalEtaMinutes,
        });
      }
    }

    // Only recommend restaurants with at least one matching safe dish
    if (matchingDishes.length === 0) continue;

    const prices = matchingDishes.map((d) => d.price);
    matched.push(
      toAgentSafeRestaurant({
        id: r.id,
        name: r.name,
        city: r.city,
        cuisines: r.cuisines,
        rating: Number(r.rating),
        openHours: r.openHours,
        openTime: r.openTime,
        closeTime: r.closeTime,
        priceBand: r.priceBand,
        isOpen: r.isOpen,
        matchingDishCount: matchingDishes.length,
        minMatchingDishPrice: Math.min(...prices),
        maxMatchingDishPrice: Math.max(...prices),
        eta: restEta,
        sampleMatchingDishes: matchingDishes.slice(0, 3),
      }) as RestaurantSummaryDto,
    );
  }

  // Deterministic sorting with restaurant ID tie-breaker
  matched.sort((a, b) => {
    switch (filters.sortBy) {
      case 'eta':
        return a.eta.totalEtaMinutes - b.eta.totalEtaMinutes || a.id.localeCompare(b.id);
      case 'price_asc':
        return a.minMatchingDishPrice - b.minMatchingDishPrice || a.id.localeCompare(b.id);
      case 'price_desc':
        return b.minMatchingDishPrice - a.minMatchingDishPrice || a.id.localeCompare(b.id);
      case 'name':
        return a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
      case 'rating':
      default:
        return b.rating - a.rating || a.eta.totalEtaMinutes - b.eta.totalEtaMinutes || a.id.localeCompare(b.id);
    }
  });

  const total = matched.length;
  const totalPages = Math.max(1, Math.ceil(total / filters.limit));
  const offset = (filters.page - 1) * filters.limit;
  const paginated = matched.slice(offset, offset + filters.limit);

  return {
    filtersApplied: {
      city: filters.city,
      cuisine: filters.cuisine,
      diet: filters.diet,
      jainOnly: filters.jainOnly,
      excludedAllergens: filters.excludedAllergens,
      minPrice: filters.minPrice,
      maxPrice: filters.maxPrice,
      budgetSource: filters.budgetSource,
      minRating: filters.minRating,
      spiceLevel: filters.spiceLevel,
      minSpice: filters.minSpice,
      maxSpice: filters.maxSpice,
      maxEta: filters.maxEta,
      includeClosed: filters.includeClosed,
      query: filters.query,
      sortBy: filters.sortBy,
    },
    allergenDisclaimer: ALLERGEN_DISCLAIMER,
    dataTrustNotice: DATA_TRUST_NOTICE,
    pagination: {
      page: filters.page,
      limit: filters.limit,
      total,
      totalPages,
    },
    restaurants: paginated,
  };
}

export async function getRestaurantById(
  restaurantId: string,
  profile?: UserProfileRecord | null,
) {
  const prisma = getPrismaClient();
  const restaurant = await prisma.restaurant.findUnique({
    where: { id: restaurantId },
    include: {
      _count: { select: { dishes: true } },
    },
  });
  if (!restaurant) return null;

  const restLat = restaurant.latitude != null ? Number(restaurant.latitude) : null;
  const restLng = restaurant.longitude != null ? Number(restaurant.longitude) : null;
  const eta = calculateDeliveryEta({
    restaurantLat: restLat,
    restaurantLng: restLng,
    userCity: profile?.city ?? restaurant.city,
    userLat: profile?.latitude ?? null,
    userLng: profile?.longitude ?? null,
    prepTimeMinutes: restaurant.avgPrepTimeMinutes,
  });

  return toAgentSafeRestaurant({
    id: restaurant.id,
    name: restaurant.name,
    city: restaurant.city,
    cuisines: restaurant.cuisines,
    rating: Number(restaurant.rating),
    openHours: restaurant.openHours,
    openTime: restaurant.openTime,
    closeTime: restaurant.closeTime,
    priceBand: restaurant.priceBand,
    isOpen: restaurant.isOpen,
    totalDishes: restaurant._count.dishes,
    eta,
  });
}

export interface MenuQueryInput {
  restaurantId: string;
  profile?: UserProfileRecord | null;
  diet?: DietaryPreference;
  jainOnly?: boolean;
  allergens?: string[];
  spiceLevel?: SpiceLevel;
  minSpice?: number;
  maxSpice?: number;
  minPrice?: number;
  maxPrice?: number;
  maxEta?: number;
  query?: string;
}

export async function getRestaurantMenu(input: MenuQueryInput) {
  const prisma = getPrismaClient();
  const restaurant = await prisma.restaurant.findUnique({
    where: { id: input.restaurantId },
    include: {
      dishes: {
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
      },
    },
  });
  if (!restaurant) return null;

  const filters = getEffectiveFilters({
    profile: input.profile,
    diet: input.diet,
    jainOnly: input.jainOnly,
    allergens: (input.allergens ?? []).map(normalizeAllergen).filter(Boolean),
    spiceLevel: input.spiceLevel,
    minSpice: input.minSpice,
    maxSpice: input.maxSpice,
    minPrice: input.minPrice,
    maxPrice: input.maxPrice,
    maxEta: input.maxEta,
    query: input.query,
    includeClosed: true,
  });

  const restLat = restaurant.latitude != null ? Number(restaurant.latitude) : null;
  const restLng = restaurant.longitude != null ? Number(restaurant.longitude) : null;

  const dishes = restaurant.dishes
    .map((d) => {
      const dishEta = calculateDeliveryEta({
        restaurantLat: restLat,
        restaurantLng: restLng,
        userCity: input.profile?.city ?? restaurant.city,
        userLat: input.profile?.latitude ?? null,
        userLng: input.profile?.longitude ?? null,
        prepTimeMinutes: d.prepTimeMinutes,
      });

      const safety = evaluateDishSafety(
        {
          dietaryPreference: filters.diet,
          allergens: filters.excludedAllergens,
          defaultBudget: 0,
        },
        {
          id: d.id,
          name: d.name,
          dietaryType: d.dietaryType,
          jainCompatible: d.jainCompatible,
          allergens: d.allergens,
          price: d.price,
          isAvailable: d.isAvailable,
        },
      );

      const matchesOther =
        (filters.minPrice === null || d.price >= filters.minPrice) &&
        (filters.maxPrice === null || d.price <= filters.maxPrice) &&
        (filters.spiceLevel === null || d.spiceLevel === filters.spiceLevel) &&
        (filters.minSpice === null || d.spiceScore >= filters.minSpice) &&
        (filters.maxSpice === null || d.spiceScore <= filters.maxSpice) &&
        (filters.maxEta === null || dishEta.totalEtaMinutes <= filters.maxEta) &&
        (!filters.query ||
          d.name.toLowerCase().includes(filters.query.toLowerCase()) ||
          d.cuisine.toLowerCase().includes(filters.query.toLowerCase()));

      return {
        id: d.id,
        restaurantId: d.restaurantId,
        name: d.name,
        cuisine: d.cuisine,
        dietaryType: d.dietaryType,
        jainCompatible: d.jainCompatible,
        spiceLevel: d.spiceLevel,
        spiceScore: d.spiceScore,
        allergens: d.allergens,
        price: d.price,
        prepTimeMinutes: d.prepTimeMinutes,
        rating: Number(d.rating),
        isAvailable: d.isAvailable,
        eta: dishEta,
        safeForProfile: safety.allowed,
        safetyViolations: safety.violations,
        _include: safety.allowed && matchesOther,
      };
    })
    .filter((d) => d._include)
    .map(({ _include: _unused, ...dto }) => dto);

  return {
    restaurant: {
      id: restaurant.id,
      name: restaurant.name,
      city: restaurant.city,
      cuisines: restaurant.cuisines,
      rating: Number(restaurant.rating),
      openHours: restaurant.openHours,
      openTime: restaurant.openTime,
      closeTime: restaurant.closeTime,
      priceBand: restaurant.priceBand,
      isOpen: restaurant.isOpen,
    },
    allergenDisclaimer: ALLERGEN_DISCLAIMER,
    dataTrustNotice: DATA_TRUST_NOTICE,
    filtersApplied: {
      diet: filters.diet,
      jainOnly: filters.jainOnly,
      excludedAllergens: filters.excludedAllergens,
      minPrice: filters.minPrice,
      maxPrice: filters.maxPrice,
      budgetSource: filters.budgetSource,
      spiceLevel: filters.spiceLevel,
      minSpice: filters.minSpice,
      maxSpice: filters.maxSpice,
      maxEta: filters.maxEta,
      query: filters.query,
    },
    totalDishes: dishes.length,
    dishes: dishes.map((d) => ({
      ...toAgentSafeDish(d),
      safeForProfile: d.safeForProfile,
      safetyViolations: d.safetyViolations,
    })),
  };
}
