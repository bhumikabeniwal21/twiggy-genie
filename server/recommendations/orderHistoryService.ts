import { getPrismaClient } from '../db/client.ts';
import { calculateDeliveryEta } from '../eta/etaService.ts';
import type {
  DietaryPreference,
  OrderStatus,
  SpiceLevel,
  UserProfileRecord,
} from '../types/domain.ts';
import {
  buildOrderHistoryContext,
  DELIVERY_FEE_RUPEES,
  TAX_RATE,
  type DerivedUserPreferences,
  type HistoricalOrderInput,
  type LiveCatalogDishSnapshot,
  type OrderHistoryContext,
} from './preferenceEngine.ts';

function computeProportionalTotal(subtotal: number): number {
  return subtotal + DELIVERY_FEE_RUPEES + Math.round(subtotal * TAX_RATE);
}

/**
 * Loads the authenticated user's real persisted order history from PostgreSQL,
 * strictly isolating:
 * - Solo orders belonging to `userId` (`groupOrder === null`)
 * - Placed group orders where `userId` is a member — containing ONLY that
 *   participant's own `GroupCartItem` rows (never other participants' dishes,
 *   even when `userId` is the group host).
 *
 * Revalidates every delivered dish against live catalog metadata and the user's
 * current dietary, allergen, city, budget, and restaurant opening-status rules.
 */
export async function loadAuthenticatedOrderHistoryContext(
  userId: string,
  profile: UserProfileRecord,
  options?: {
    personalizationEnabled?: boolean;
    maxCandidates?: number;
  },
): Promise<{
  context: OrderHistoryContext;
  derived: DerivedUserPreferences;
}> {
  const prisma = getPrismaClient();
  const personalizationEnabled = options?.personalizationEnabled ?? true;

  const rawSoloOrders = await prisma.order.findMany({
    where: {
      userId,
      groupOrder: null,
    },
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
    orderBy: [{ placedAt: 'desc' }, { id: 'desc' }],
    take: 100,
  });

  let rawGroupOrders: Awaited<
    ReturnType<
      typeof prisma.groupOrder.findMany<{
        include: {
          restaurant: { select: { id: true; name: true; city: true; cuisines: true } };
          placedOrder: {
            select: { id: true; orderNumber: true; status: true; placedAt: true; deliveredAt: true };
          };
          items: { include: { dish: { select: { name: true } } } };
        };
      }>
    >
  > = [];
  try {
    rawGroupOrders = await prisma.groupOrder.findMany({
      where: {
        status: 'PLACED',
        placedOrderId: { not: null },
        members: {
          some: { userId },
        },
      },
      include: {
        restaurant: {
          select: {
            id: true,
            name: true,
            city: true,
            cuisines: true,
          },
        },
        placedOrder: {
          select: {
            id: true,
            orderNumber: true,
            status: true,
            placedAt: true,
            deliveredAt: true,
          },
        },
        items: {
          where: { userId },
          include: {
            dish: {
              select: {
                name: true,
              },
            },
          },
        },
      },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      take: 30,
    });
  } catch (err: unknown) {
    console.error(
      '[orderHistory] Group order history lookup failed; continuing with solo orders:',
      err instanceof Error ? err.message : 'unknown',
    );
  }

  const historicalOrders: HistoricalOrderInput[] = rawSoloOrders.map((o) => ({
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
    source: 'solo',
    groupOrderName: null,
  }));

  for (const group of rawGroupOrders) {
    if (!group.placedOrder) continue;
    // Defense-in-depth participant item isolation (never leak another member's dishes)
    const ownItems = group.items.filter((item) => item.userId === userId);
    if (ownItems.length === 0) continue;

    const ownSubtotal = ownItems.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);
    historicalOrders.push({
      id: group.placedOrder.id,
      orderNumber: group.placedOrder.orderNumber,
      userId,
      status: group.placedOrder.status as OrderStatus,
      total: computeProportionalTotal(ownSubtotal),
      placedAt: group.placedOrder.placedAt,
      deliveredAt: group.placedOrder.deliveredAt,
      restaurantId: group.restaurant.id,
      restaurantName: group.restaurant.name,
      restaurantCity: group.restaurant.city,
      restaurantCuisines: group.restaurant.cuisines,
      items: ownItems.map((item) => ({
        dishId: item.dishId,
        dishNameSnapshot: item.dish.name,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        lineTotal: item.unitPrice * item.quantity,
      })),
      source: 'group',
      groupOrderName: group.name,
    });
  }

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
        userCity: profile.city,
        userLat: profile.latitude,
        userLng: profile.longitude,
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

  return buildOrderHistoryContext({
    ownerUserId: userId,
    orders: historicalOrders,
    profile,
    liveCatalog,
    personalizationEnabled,
    maxCandidates: options?.maxCandidates ?? 6,
  });
}
