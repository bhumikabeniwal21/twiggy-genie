import { evaluateDishSafety } from '../guardrails/safetyPolicy.ts';
import { normalizeCity } from '../profiles/validation.ts';
import type {
  DietaryPreference,
  OrderStatus,
  SpiceLevel,
  UserProfileRecord,
} from '../types/domain.ts';

export const DELIVERY_FEE_RUPEES = 30;
export const TAX_RATE = 0.05;

export interface HistoricalOrderItemInput {
  dishId: string;
  dishNameSnapshot: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
}

export interface HistoricalOrderInput {
  id: string;
  orderNumber: string;
  userId: string;
  status: OrderStatus;
  total: number;
  placedAt: Date | string;
  deliveredAt: Date | string | null;
  restaurantId: string;
  restaurantName: string;
  restaurantCity: string;
  restaurantCuisines: string[];
  items: HistoricalOrderItemInput[];
}

export interface LiveCatalogDishSnapshot {
  id: string;
  restaurantId: string;
  restaurantName: string;
  restaurantCity: string;
  restaurantIsOpen: boolean;
  restaurantRating: number;
  name: string;
  cuisine: string;
  dietaryType: DietaryPreference;
  jainCompatible: boolean;
  spiceLevel: SpiceLevel;
  allergens: string[];
  price: number;
  rating: number;
  isAvailable: boolean;
  etaMinutes: number | null;
}

export interface PreferenceExclusionReason {
  dishId: string;
  dishName: string;
  restaurantName: string;
  reasonCodes: string[];
  message: string;
}

export interface ReorderCandidateDto {
  dishId: string;
  dishName: string;
  restaurantId: string;
  restaurantName: string;
  cuisine: string;
  price: number;
  estimatedSingleOrderTotal: number;
  rating: number | null;
  dietaryType: DietaryPreference;
  jainCompatible: boolean;
  spiceLevel: SpiceLevel;
  etaMinutes: number | null;
  allergens: string[];
  isAvailable: boolean;
  orderCount: number;
  lastOrderedAt: string;
  requiresConfirmation: true;
}

export interface DerivedUserPreferences {
  deliveredOrderCount: number;
  ignoredNonDeliveredCount: number;
  topCuisines: string[];
  preferredSpiceLevel: SpiceLevel | null;
  averageOrderTotal: number | null;
  favoriteRestaurantNames: string[];
  reorderCandidates: ReorderCandidateDto[];
  excludedForSafety: PreferenceExclusionReason[];
}

function estimateSingleOrderPayable(subtotal: number): number {
  const taxes = Math.round(subtotal * TAX_RATE);
  return subtotal + DELIVERY_FEE_RUPEES + taxes;
}

/**
 * Derives personalized food preferences strictly from a single authenticated
 * user's own DELIVERED orders and revalidates every candidate dish against the
 * user's CURRENT city, diet, Jain flag, allergens, budget, and restaurant status.
 *
 * INVARIANTS:
 * - Never includes orders belonging to another `userId` (defense-in-depth).
 * - Never treats cancelled or incomplete orders as preference signals.
 * - Never bypasses current safety rules even if a dish was ordered previously.
 * - Always marks reorder candidates `requiresConfirmation: true`.
 */
export function deriveUserPreferences(input: {
  ownerUserId: string;
  orders: HistoricalOrderInput[];
  profile: UserProfileRecord;
  liveCatalog: Map<string, LiveCatalogDishSnapshot>;
  maxCandidates?: number;
}): DerivedUserPreferences {
  const maxCandidates = Math.max(1, Math.min(12, input.maxCandidates ?? 6));
  const ownDelivered: HistoricalOrderInput[] = [];
  let ignoredNonDeliveredCount = 0;

  for (const order of input.orders) {
    // Defense-in-depth cross-user guard in addition to Prisma `where: { userId }`.
    if (order.userId !== input.ownerUserId) {
      continue;
    }
    if (order.status !== 'DELIVERED') {
      ignoredNonDeliveredCount += 1;
      continue;
    }
    ownDelivered.push(order);
  }

  if (ownDelivered.length === 0) {
    return {
      deliveredOrderCount: 0,
      ignoredNonDeliveredCount,
      topCuisines: [],
      preferredSpiceLevel: null,
      averageOrderTotal: null,
      favoriteRestaurantNames: [],
      reorderCandidates: [],
      excludedForSafety: [],
    };
  }

  const cuisineCounts = new Map<string, number>();
  const spiceCounts = new Map<SpiceLevel, number>();
  const restaurantCounts = new Map<string, number>();
  const dishStats = new Map<
    string,
    {
      dishId: string;
      dishNameFallback: string;
      restaurantNameFallback: string;
      orderCount: number;
      lastOrderedMs: number;
    }
  >();

  let totalSum = 0;

  for (const order of ownDelivered) {
    totalSum += order.total;
    restaurantCounts.set(
      order.restaurantName,
      (restaurantCounts.get(order.restaurantName) ?? 0) + 1,
    );
    const placedMs =
      order.placedAt instanceof Date
        ? order.placedAt.getTime()
        : Date.parse(String(order.placedAt));

    for (const item of order.items) {
      const live = input.liveCatalog.get(item.dishId);
      if (live) {
        cuisineCounts.set(live.cuisine, (cuisineCounts.get(live.cuisine) ?? 0) + item.quantity);
        spiceCounts.set(live.spiceLevel, (spiceCounts.get(live.spiceLevel) ?? 0) + item.quantity);
      } else {
        for (const c of order.restaurantCuisines) {
          cuisineCounts.set(c, (cuisineCounts.get(c) ?? 0) + item.quantity);
        }
      }

      const prev = dishStats.get(item.dishId);
      if (prev) {
        prev.orderCount += item.quantity;
        if (Number.isFinite(placedMs) && placedMs > prev.lastOrderedMs) {
          prev.lastOrderedMs = placedMs;
        }
      } else {
        dishStats.set(item.dishId, {
          dishId: item.dishId,
          dishNameFallback: item.dishNameSnapshot,
          restaurantNameFallback: order.restaurantName,
          orderCount: item.quantity,
          lastOrderedMs: Number.isFinite(placedMs) ? placedMs : 0,
        });
      }
    }
  }

  const profileCity = normalizeCity(input.profile.city) ?? input.profile.city.trim();
  const reorderCandidates: ReorderCandidateDto[] = [];
  const excludedForSafety: PreferenceExclusionReason[] = [];

  const sortedStats = Array.from(dishStats.values()).sort(
    (a, b) => b.orderCount - a.orderCount || b.lastOrderedMs - a.lastOrderedMs,
  );

  for (const stat of sortedStats) {
    const live = input.liveCatalog.get(stat.dishId);
    if (!live) {
      excludedForSafety.push({
        dishId: stat.dishId,
        dishName: stat.dishNameFallback,
        restaurantName: stat.restaurantNameFallback,
        reasonCodes: ['CATALOG_MISSING'],
        message: `${stat.dishNameFallback} is no longer on the active catalog.`,
      });
      continue;
    }

    const reasons: string[] = [];
    const messages: string[] = [];

    const dishCity = normalizeCity(live.restaurantCity) ?? live.restaurantCity.trim();
    if (dishCity.toLowerCase() !== profileCity.toLowerCase()) {
      reasons.push('CITY_MISMATCH');
      messages.push(`Restaurant is in ${live.restaurantCity}, not your delivery city ${input.profile.city}.`);
    }

    if (!live.restaurantIsOpen) {
      reasons.push('RESTAURANT_CLOSED');
      messages.push(`${live.restaurantName} is currently closed.`);
    }

    const safety = evaluateDishSafety(
      {
        dietaryPreference: input.profile.dietaryPreference,
        allergens: input.profile.allergens,
        defaultBudget: input.profile.defaultBudget,
      },
      {
        id: live.id,
        name: live.name,
        dietaryType: live.dietaryType,
        jainCompatible: live.jainCompatible,
        allergens: live.allergens,
        price: live.price,
        isAvailable: live.isAvailable,
      },
    );
    if (!safety.allowed) {
      for (const v of safety.violations) {
        reasons.push(v.code);
        messages.push(v.message);
      }
    }

    const estimatedSingleOrderTotal = estimateSingleOrderPayable(live.price);
    if (
      input.profile.defaultBudget > 0 &&
      estimatedSingleOrderTotal > input.profile.defaultBudget
    ) {
      reasons.push('BUDGET_EXCEEDED');
      messages.push(
        `Estimated payable total (₹${estimatedSingleOrderTotal} incl. fee & tax) exceeds your saved budget (₹${input.profile.defaultBudget}).`,
      );
    }

    if (reasons.length > 0) {
      excludedForSafety.push({
        dishId: live.id,
        dishName: live.name,
        restaurantName: live.restaurantName,
        reasonCodes: Array.from(new Set(reasons)),
        message: messages[0] ?? 'Blocked by current safety profile.',
      });
      continue;
    }

    if (reorderCandidates.length < maxCandidates) {
      reorderCandidates.push({
        dishId: live.id,
        dishName: live.name,
        restaurantId: live.restaurantId,
        restaurantName: live.restaurantName,
        cuisine: live.cuisine,
        price: live.price,
        estimatedSingleOrderTotal,
        rating: live.rating,
        dietaryType: live.dietaryType,
        jainCompatible: live.jainCompatible,
        spiceLevel: live.spiceLevel,
        etaMinutes: live.etaMinutes,
        allergens: live.allergens,
        isAvailable: live.isAvailable,
        orderCount: stat.orderCount,
        lastOrderedAt:
          stat.lastOrderedMs > 0
            ? new Date(stat.lastOrderedMs).toISOString()
            : new Date().toISOString(),
        requiresConfirmation: true,
      });
    }
  }

  const topCuisines = Array.from(cuisineCounts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 3)
    .map(([name]) => name);

  const preferredSpiceLevel =
    Array.from(spiceCounts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;

  const favoriteRestaurantNames = Array.from(restaurantCounts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 3)
    .map(([name]) => name);

  return {
    deliveredOrderCount: ownDelivered.length,
    ignoredNonDeliveredCount,
    topCuisines,
    preferredSpiceLevel,
    averageOrderTotal: Math.round(totalSum / ownDelivered.length),
    favoriteRestaurantNames,
    reorderCandidates,
    excludedForSafety: excludedForSafety.slice(0, 6),
  };
}
