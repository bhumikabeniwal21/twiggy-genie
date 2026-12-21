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
  /** Distinguishes solo orders from the authenticated user's own share of a group order. */
  source?: 'solo' | 'group';
  groupOrderName?: string | null;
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

export interface LastDeliveredOrderItemSummary {
  dishId: string;
  dishName: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  cuisine: string | null;
  dietaryType: DietaryPreference | null;
  jainCompatible: boolean;
  spiceLevel: SpiceLevel | null;
  allergens: string[];
  rating: number | null;
  etaMinutes: number | null;
  isAvailable: boolean;
  eligible: boolean;
  reasonCodes: string[];
  ineligibilityReason: string | null;
}

export interface LastDeliveredOrderSummary {
  orderId: string;
  orderNumber: string;
  source: 'solo' | 'group';
  groupOrderName: string | null;
  restaurantId: string;
  restaurantName: string;
  restaurantCity: string;
  restaurantIsOpen: boolean;
  deliveredAt: string;
  total: number;
  items: LastDeliveredOrderItemSummary[];
  allItemsEligible: boolean;
  estimatedCurrentReorderTotal: number | null;
  withinCurrentBudget: boolean;
  summaryIssues: string[];
}

export interface OrderHistoryContext {
  personalizationEnabled: boolean;
  deliveredOrderCount: number;
  ignoredNonDeliveredCount: number;
  cancelledOrderCount: number;
  activeOrderCount: number;
  lastDeliveredOrder: LastDeliveredOrderSummary | null;
  topCuisines: string[];
  preferredSpiceLevel: SpiceLevel | null;
  averageOrderTotal: number | null;
  favoriteRestaurantNames: string[];
  reorderCandidates: ReorderCandidateDto[];
  excludedForSafety: PreferenceExclusionReason[];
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

function getOrderSortMs(order: HistoricalOrderInput): number {
  const raw = order.deliveredAt ?? order.placedAt;
  const ms = raw instanceof Date ? raw.getTime() : Date.parse(String(raw));
  return Number.isFinite(ms) ? ms : 0;
}

function revalidateHistoricalItem(input: {
  item: HistoricalOrderItemInput;
  order: HistoricalOrderInput;
  profile: UserProfileRecord;
  profileCity: string;
  live: LiveCatalogDishSnapshot | undefined;
}): {
  reasonCodes: string[];
  messages: string[];
} {
  if (!input.live) {
    return {
      reasonCodes: ['CATALOG_MISSING'],
      messages: [`${input.item.dishNameSnapshot} is no longer on the active catalog.`],
    };
  }

  const reasons: string[] = [];
  const messages: string[] = [];

  const dishCity = normalizeCity(input.live.restaurantCity) ?? input.live.restaurantCity.trim();
  if (dishCity.toLowerCase() !== input.profileCity.toLowerCase()) {
    reasons.push('CITY_MISMATCH');
    messages.push(
      `Restaurant is in ${input.live.restaurantCity}, not your delivery city ${input.profile.city}.`,
    );
  }

  if (!input.live.restaurantIsOpen) {
    reasons.push('RESTAURANT_CLOSED');
    messages.push(`${input.live.restaurantName} is currently closed.`);
  }

  const safety = evaluateDishSafety(
    {
      dietaryPreference: input.profile.dietaryPreference,
      allergens: input.profile.allergens,
      defaultBudget: input.profile.defaultBudget,
    },
    {
      id: input.live.id,
      name: input.live.name,
      dietaryType: input.live.dietaryType,
      jainCompatible: input.live.jainCompatible,
      allergens: input.live.allergens,
      price: input.live.price,
      isAvailable: input.live.isAvailable,
    },
  );
  if (!safety.allowed) {
    for (const v of safety.violations) {
      reasons.push(v.code);
      messages.push(v.message);
    }
  }

  return { reasonCodes: reasons, messages };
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
    if (order.items.length === 0) {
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

    const { reasonCodes: reasons, messages } = revalidateHistoricalItem({
      item: {
        dishId: stat.dishId,
        dishNameSnapshot: stat.dishNameFallback,
        quantity: 1,
        unitPrice: live.price,
        lineTotal: live.price,
      },
      order: ownDelivered[0],
      profile: input.profile,
      profileCity,
      live,
    });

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

/**
 * Extracts ONLY the user's most recent genuinely DELIVERED order (solo or the
 * user's own items in a delivered group order) and revalidates every dish,
 * restaurant status, city, diet, allergen rule, availability, and total budget.
 */
export function buildLastDeliveredOrderSummary(input: {
  ownerUserId: string;
  orders: HistoricalOrderInput[];
  profile: UserProfileRecord;
  liveCatalog: Map<string, LiveCatalogDishSnapshot>;
}): LastDeliveredOrderSummary | null {
  const ownDelivered = input.orders
    .filter(
      (o) =>
        o.userId === input.ownerUserId &&
        o.status === 'DELIVERED' &&
        o.items.length > 0,
    )
    .sort((a, b) => getOrderSortMs(b) - getOrderSortMs(a));

  const latest = ownDelivered[0];
  if (!latest) return null;

  const profileCity = normalizeCity(input.profile.city) ?? input.profile.city.trim();
  const restaurantCity =
    normalizeCity(latest.restaurantCity) ?? latest.restaurantCity.trim();
  const summaryIssues: string[] = [];

  let restaurantIsOpen = true;
  for (const item of latest.items) {
    const live = input.liveCatalog.get(item.dishId);
    if (live) {
      restaurantIsOpen = live.restaurantIsOpen;
      break;
    }
  }

  if (restaurantCity.toLowerCase() !== profileCity.toLowerCase()) {
    summaryIssues.push(
      `${latest.restaurantName} is in ${latest.restaurantCity}, which does not match your current delivery city (${input.profile.city}).`,
    );
  }
  if (!restaurantIsOpen) {
    summaryIssues.push(`${latest.restaurantName} is currently closed.`);
  }

  let reorderSubtotal = 0;
  let allItemsEligible = true;
  const items: LastDeliveredOrderItemSummary[] = [];

  for (const item of latest.items) {
    const live = input.liveCatalog.get(item.dishId);
    const { reasonCodes, messages } = revalidateHistoricalItem({
      item,
      order: latest,
      profile: input.profile,
      profileCity,
      live,
    });
    const eligible = reasonCodes.length === 0;
    if (!eligible) {
      allItemsEligible = false;
    }
    const unitPrice = live?.price ?? item.unitPrice;
    const lineTotal = unitPrice * item.quantity;
    if (live) {
      reorderSubtotal += lineTotal;
    }

    items.push({
      dishId: item.dishId,
      dishName: live?.name ?? item.dishNameSnapshot,
      quantity: item.quantity,
      unitPrice,
      lineTotal,
      cuisine: live?.cuisine ?? null,
      dietaryType: live?.dietaryType ?? null,
      jainCompatible: Boolean(live?.jainCompatible),
      spiceLevel: live?.spiceLevel ?? null,
      allergens: live?.allergens ?? [],
      rating: live?.rating ?? null,
      etaMinutes: live?.etaMinutes ?? null,
      isAvailable: live?.isAvailable ?? false,
      eligible,
      reasonCodes: Array.from(new Set(reasonCodes)),
      ineligibilityReason: eligible
        ? null
        : (messages[0] ?? 'No longer eligible under your current profile settings.'),
    });
  }

  const estimatedCurrentReorderTotal =
    reorderSubtotal > 0 ? estimateSingleOrderPayable(reorderSubtotal) : null;
  const withinCurrentBudget =
    estimatedCurrentReorderTotal === null ||
    input.profile.defaultBudget <= 0 ||
    estimatedCurrentReorderTotal <= input.profile.defaultBudget;

  if (!withinCurrentBudget && estimatedCurrentReorderTotal !== null) {
    summaryIssues.push(
      `Reordering these items now costs about ₹${estimatedCurrentReorderTotal} (incl. ₹${DELIVERY_FEE_RUPEES} delivery + tax), which exceeds your current budget (₹${input.profile.defaultBudget}).`,
    );
  }

  const deliveredIso = latest.deliveredAt
    ? latest.deliveredAt instanceof Date
      ? latest.deliveredAt.toISOString()
      : String(latest.deliveredAt)
    : latest.placedAt instanceof Date
      ? latest.placedAt.toISOString()
      : String(latest.placedAt);

  return {
    orderId: latest.id,
    orderNumber: latest.orderNumber,
    source: latest.source ?? 'solo',
    groupOrderName: latest.groupOrderName ?? null,
    restaurantId: latest.restaurantId,
    restaurantName: latest.restaurantName,
    restaurantCity: latest.restaurantCity,
    restaurantIsOpen,
    deliveredAt: deliveredIso,
    total: latest.total,
    items,
    allItemsEligible,
    estimatedCurrentReorderTotal,
    withinCurrentBudget,
    summaryIssues: Array.from(new Set(summaryIssues)),
  };
}

/**
 * Builds the trusted OrderHistoryContext passed to the Genie agent.
 * Always distinguishes completed (DELIVERED) orders from cancelled/in-progress orders.
 * When `personalizationEnabled` is false, omits proactive preference aggregations
 * (`topCuisines`, `preferredSpiceLevel`, `favoriteRestaurantNames`, `reorderCandidates`).
 */
export function buildOrderHistoryContext(input: {
  ownerUserId: string;
  orders: HistoricalOrderInput[];
  profile: UserProfileRecord;
  liveCatalog: Map<string, LiveCatalogDishSnapshot>;
  personalizationEnabled: boolean;
  maxCandidates?: number;
}): { context: OrderHistoryContext; derived: DerivedUserPreferences } {
  const ownOrders = input.orders.filter((o) => o.userId === input.ownerUserId);
  const cancelledOrderCount = ownOrders.filter((o) => o.status === 'CANCELLED').length;
  const activeOrderCount = ownOrders.filter(
    (o) => o.status !== 'DELIVERED' && o.status !== 'CANCELLED',
  ).length;

  const derived = deriveUserPreferences({
    ownerUserId: input.ownerUserId,
    orders: ownOrders,
    profile: input.profile,
    liveCatalog: input.liveCatalog,
    maxCandidates: input.maxCandidates,
  });

  const lastDeliveredOrder = buildLastDeliveredOrderSummary({
    ownerUserId: input.ownerUserId,
    orders: ownOrders,
    profile: input.profile,
    liveCatalog: input.liveCatalog,
  });

  const context: OrderHistoryContext = {
    personalizationEnabled: input.personalizationEnabled,
    deliveredOrderCount: derived.deliveredOrderCount,
    ignoredNonDeliveredCount: derived.ignoredNonDeliveredCount,
    cancelledOrderCount,
    activeOrderCount,
    lastDeliveredOrder,
    topCuisines: input.personalizationEnabled ? derived.topCuisines : [],
    preferredSpiceLevel: input.personalizationEnabled ? derived.preferredSpiceLevel : null,
    averageOrderTotal: input.personalizationEnabled ? derived.averageOrderTotal : null,
    favoriteRestaurantNames: input.personalizationEnabled ? derived.favoriteRestaurantNames : [],
    reorderCandidates: input.personalizationEnabled ? derived.reorderCandidates : [],
    excludedForSafety: input.personalizationEnabled ? derived.excludedForSafety : [],
  };

  return { context, derived };
}
