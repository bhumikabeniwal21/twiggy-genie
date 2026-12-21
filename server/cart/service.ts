import { Prisma } from '@prisma/client';
import { env } from '../config/env.ts';
import { getPrismaClient } from '../db/client.ts';
import {
  calculateCartPrepMinutes,
  calculateDeliveryEta,
  type EtaBreakdown,
} from '../eta/etaService.ts';
import {
  evaluateCartSafety,
  evaluateDishSafety,
  mergeAllergens,
  resolveEffectiveBudget,
  resolveStrictestDiet,
  type SafetyViolation,
} from '../guardrails/safetyPolicy.ts';
import { normalizeCity } from '../profiles/validation.ts';
import type {
  ApiErrorBody,
  DietaryPreference,
  SpiceLevel,
} from '../types/domain.ts';

export class CommerceError extends Error {
  public readonly statusCode: number;
  public readonly code: ApiErrorBody['error']['code'];
  public readonly details?: unknown;

  constructor(
    statusCode: number,
    code: ApiErrorBody['error']['code'],
    message: string,
    details?: unknown,
  ) {
    super(message);
    this.name = 'CommerceError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export interface OrderPricingBreakdown {
  subtotal: number;
  deliveryFee: number;
  taxes: number;
  total: number;
}

export function calculateOrderTotals(subtotal: number): OrderPricingBreakdown {
  if (subtotal <= 0) {
    return { subtotal: 0, deliveryFee: 0, taxes: 0, total: 0 };
  }
  const deliveryFee = env.DELIVERY_FEE_FLAT;
  const taxes = Math.round((subtotal * env.TAX_RATE_PERCENT) / 100);
  return {
    subtotal,
    deliveryFee,
    taxes,
    total: subtotal + deliveryFee + taxes,
  };
}

export interface CartItemDto {
  id: string;
  dishId: string;
  dishName: string;
  cuisine: string;
  dietaryType: DietaryPreference;
  jainCompatible: boolean;
  spiceLevel: SpiceLevel;
  allergens: string[];
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  prepTimeMinutes: number;
  isAvailable: boolean;
  specialInstructions: string | null;
}

export interface CartDto {
  id: string;
  restaurant: {
    id: string;
    name: string;
    city: string;
    cuisines: string[];
    rating: number;
    isOpen: boolean;
    openHours: string | null;
  } | null;
  items: CartItemDto[];
  itemCount: number;
  totalUnits: number;
  pricing: OrderPricingBreakdown;
  eta: EtaBreakdown | null;
  safety: {
    allowed: boolean;
    violations: SafetyViolation[];
    budgetLimit: number;
    dietaryPreference: DietaryPreference;
    allergens: string[];
  };
  updatedAt: string;
}

export interface AddToCartInput {
  userId: string;
  dishId: string;
  quantity: number;
  specialInstructions?: string;
  confirmReplaceRestaurant?: boolean;
  /** Optional tighter-only request constraints (never weaken stored profile rules). */
  extraAllergens?: string[];
  maxBudget?: number;
  diet?: DietaryPreference;
  jainOnly?: boolean;
}

export interface UpdateCartItemInput {
  userId: string;
  cartItemId: string;
  quantity?: number;
  replaceDishId?: string;
  specialInstructions?: string | null;
  /** Optional tighter-only request constraints (never weaken stored profile rules). */
  extraAllergens?: string[];
  maxBudget?: number;
  diet?: DietaryPreference;
  jainOnly?: boolean;
}

const cartInclude = {
  restaurant: true,
  items: {
    include: { dish: true },
    orderBy: [{ createdAt: 'asc' as const }, { id: 'asc' as const }],
  },
};

type PrismaTx = Prisma.TransactionClient;

async function ensureProfile(tx: PrismaTx, userId: string) {
  const profile = await tx.userProfile.findUnique({ where: { userId } });
  if (!profile) {
    throw new CommerceError(404, 'NOT_FOUND', 'User profile not found.');
  }
  return profile;
}

async function ensureCart(tx: PrismaTx, userId: string) {
  const existing = await tx.cart.findUnique({
    where: { userId },
    include: cartInclude,
  });
  if (existing) return existing;

  return tx.cart.create({
    data: { userId },
    include: cartInclude,
  });
}

async function invalidateCartConfirmations(tx: PrismaTx, cartId: string): Promise<void> {
  await tx.orderConfirmation.updateMany({
    where: {
      cartId,
      consumedAt: null,
      invalidatedAt: null,
    },
    data: {
      invalidatedAt: new Date(),
    },
  });
}

function assertCityCompatibility(restaurantCity: string, profileCity: string): void {
  const restNorm = normalizeCity(restaurantCity) ?? restaurantCity.trim().toLowerCase();
  const userNorm = normalizeCity(profileCity) ?? profileCity.trim().toLowerCase();
  if (restNorm !== userNorm) {
    throw new CommerceError(
      400,
      'SAFETY_VIOLATION',
      `This restaurant is in ${restaurantCity}, which does not deliver to your selected city (${profileCity}).`,
      { code: 'CITY_MISMATCH', restaurantCity, profileCity },
    );
  }
}

function serializeCart(
  cart: Prisma.CartGetPayload<{ include: typeof cartInclude }>,
  profile: {
    city: string;
    address: string | null;
    latitude: Prisma.Decimal | null;
    longitude: Prisma.Decimal | null;
    dietaryPreference: DietaryPreference;
    allergens: string[];
    defaultBudget: number;
  },
): CartDto {
  const items: CartItemDto[] = cart.items.map((item) => {
    const unitPrice = item.dish.price;
    return {
      id: item.id,
      dishId: item.dishId,
      dishName: item.dish.name,
      cuisine: item.dish.cuisine,
      dietaryType: item.dish.dietaryType,
      jainCompatible: item.dish.jainCompatible,
      spiceLevel: item.dish.spiceLevel,
      allergens: item.dish.allergens,
      quantity: item.quantity,
      unitPrice,
      lineTotal: unitPrice * item.quantity,
      prepTimeMinutes: item.dish.prepTimeMinutes,
      isAvailable: item.dish.isAvailable,
      specialInstructions: item.specialInstructions,
    };
  });

  const subtotal = items.reduce((sum, item) => sum + item.lineTotal, 0);
  const pricing = calculateOrderTotals(subtotal);
  const totalUnits = items.reduce((sum, item) => sum + item.quantity, 0);

  const eta =
    cart.restaurant && items.length > 0
      ? calculateDeliveryEta({
          restaurantLat: cart.restaurant.latitude != null ? Number(cart.restaurant.latitude) : null,
          restaurantLng:
            cart.restaurant.longitude != null ? Number(cart.restaurant.longitude) : null,
          userCity: profile.city,
          userLat: profile.latitude != null ? Number(profile.latitude) : null,
          userLng: profile.longitude != null ? Number(profile.longitude) : null,
          prepTimeMinutes: calculateCartPrepMinutes(
            items.map((i) => ({ prepTimeMinutes: i.prepTimeMinutes, quantity: i.quantity })),
          ),
        })
      : null;

  const safetyResult = evaluateCartSafety(
    {
      dietaryPreference: profile.dietaryPreference,
      allergens: profile.allergens,
      defaultBudget: profile.defaultBudget,
      city: profile.city,
      address: profile.address,
    },
    cart.items.map((item) => ({
      quantity: item.quantity,
      dish: {
        id: item.dish.id,
        name: item.dish.name,
        dietaryType: item.dish.dietaryType,
        jainCompatible: item.dish.jainCompatible,
        allergens: item.dish.allergens,
        price: item.dish.price,
        isAvailable: item.dish.isAvailable,
      },
    })),
    pricing.deliveryFee,
    pricing.taxes,
  );

  return {
    id: cart.id,
    restaurant: cart.restaurant
      ? {
          id: cart.restaurant.id,
          name: cart.restaurant.name,
          city: cart.restaurant.city,
          cuisines: cart.restaurant.cuisines,
          rating: Number(cart.restaurant.rating),
          isOpen: cart.restaurant.isOpen,
          openHours: cart.restaurant.openHours,
        }
      : null,
    items,
    itemCount: items.length,
    totalUnits,
    pricing,
    eta,
    safety: {
      allowed: safetyResult.allowed,
      violations: safetyResult.violations,
      budgetLimit: profile.defaultBudget,
      dietaryPreference: profile.dietaryPreference,
      allergens: profile.allergens,
    },
    updatedAt: cart.updatedAt.toISOString(),
  };
}

export async function viewUserCart(userId: string): Promise<CartDto> {
  const prisma = getPrismaClient();
  const profile = await prisma.userProfile.findUnique({ where: { userId } });
  if (!profile) {
    throw new CommerceError(404, 'NOT_FOUND', 'User profile not found.');
  }

  let cart = await prisma.cart.findUnique({
    where: { userId },
    include: cartInclude,
  });
  if (!cart) {
    cart = await prisma.cart.create({
      data: { userId },
      include: cartInclude,
    });
  }

  return serializeCart(cart, profile);
}

export async function addItemToUserCart(input: AddToCartInput): Promise<CartDto> {
  if (!Number.isInteger(input.quantity) || input.quantity < 1 || input.quantity > 20) {
    throw new CommerceError(400, 'VALIDATION_ERROR', 'Quantity must be an integer between 1 and 20.');
  }

  const prisma = getPrismaClient();
  return prisma.$transaction(
    async (tx) => {
      const profile = await ensureProfile(tx, input.userId);
      const dish = await tx.dish.findUnique({
        where: { id: input.dishId },
        include: { restaurant: true },
      });
      if (!dish) {
        throw new CommerceError(404, 'NOT_FOUND', `Dish "${input.dishId}" not found.`);
      }
      if (!dish.restaurant.isOpen) {
        throw new CommerceError(
          400,
          'RESTAURANT_CLOSED',
          `${dish.restaurant.name} is currently closed and cannot accept new orders.`,
        );
      }

      assertCityCompatibility(dish.restaurant.city, profile.city);

      const effectiveDiet = resolveStrictestDiet(
        profile.dietaryPreference,
        input.diet,
        input.jainOnly,
      );
      const effectiveAllergens = mergeAllergens(profile.allergens, input.extraAllergens ?? []);
      const budgetResolution = resolveEffectiveBudget(
        profile.defaultBudget,
        input.maxBudget ?? null,
        { rejectHigher: true },
      );
      if (budgetResolution.violation) {
        throw new CommerceError(
          400,
          'SAFETY_VIOLATION',
          budgetResolution.violation.message,
          { violations: [budgetResolution.violation] },
        );
      }

      const dishSafety = evaluateDishSafety(
        {
          dietaryPreference: effectiveDiet,
          allergens: effectiveAllergens,
          defaultBudget: budgetResolution.effectiveBudget,
          city: profile.city,
          address: profile.address,
        },
        {
          id: dish.id,
          name: dish.name,
          dietaryType: dish.dietaryType,
          jainCompatible: dish.jainCompatible,
          allergens: dish.allergens,
          price: dish.price,
          isAvailable: dish.isAvailable,
        },
      );
      if (!dishSafety.allowed) {
        throw new CommerceError(
          400,
          'SAFETY_VIOLATION',
          dishSafety.violations[0]?.message ?? 'This dish violates your safety constraints.',
          { violations: dishSafety.violations },
        );
      }

      const cart = await ensureCart(tx, input.userId);
      const switchingRestaurant =
        cart.items.length > 0 &&
        cart.restaurantId !== null &&
        cart.restaurantId !== dish.restaurantId;

      if (switchingRestaurant && !input.confirmReplaceRestaurant) {
        throw new CommerceError(
          409,
          'RESTAURANT_SWITCH_REQUIRED',
          `Your cart has items from ${cart.restaurant?.name ?? 'another restaurant'}. Confirm to clear the cart and switch to ${dish.restaurant.name}.`,
          {
            currentRestaurantId: cart.restaurantId,
            currentRestaurantName: cart.restaurant?.name ?? null,
            requestedRestaurantId: dish.restaurantId,
            requestedRestaurantName: dish.restaurant.name,
            existingItemCount: cart.items.length,
          },
        );
      }

      // Compute projected cart items to enforce budget before writing
      const baseItems = switchingRestaurant ? [] : cart.items;
      const existingLine = baseItems.find((i) => i.dishId === dish.id);
      const nextQuantity = (existingLine?.quantity ?? 0) + input.quantity;
      if (nextQuantity > 20) {
        throw new CommerceError(
          400,
          'VALIDATION_ERROR',
          'Maximum quantity per dish in a single cart is 20.',
        );
      }

      const projectedSubtotal =
        baseItems
          .filter((i) => i.dishId !== dish.id)
          .reduce((sum, i) => sum + i.dish.price * i.quantity, 0) +
        dish.price * nextQuantity;
      const projectedTotals = calculateOrderTotals(projectedSubtotal);
      if (
        budgetResolution.effectiveBudget > 0 &&
        projectedTotals.total > budgetResolution.effectiveBudget
      ) {
        throw new CommerceError(
          400,
          'SAFETY_VIOLATION',
          `Adding this item brings the total to ₹${projectedTotals.total}, exceeding your budget of ₹${budgetResolution.effectiveBudget}.`,
          {
            violations: [
              {
                code: 'BUDGET_EXCEEDED',
                dishId: dish.id,
                message: `Projected total ₹${projectedTotals.total} (incl. ₹${projectedTotals.deliveryFee} delivery & ₹${projectedTotals.taxes} tax) exceeds budget ₹${budgetResolution.effectiveBudget}.`,
              },
            ],
            projectedTotals,
            budgetLimit: budgetResolution.effectiveBudget,
            budgetSource: budgetResolution.source,
          },
        );
      }

      if (switchingRestaurant) {
        await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
      }

      await tx.cart.update({
        where: { id: cart.id },
        data: { restaurantId: dish.restaurantId },
      });

      if (existingLine && !switchingRestaurant) {
        await tx.cartItem.update({
          where: { id: existingLine.id },
          data: {
            quantity: nextQuantity,
            unitPrice: dish.price,
            ...(input.specialInstructions !== undefined
              ? { specialInstructions: input.specialInstructions }
              : {}),
          },
        });
      } else {
        await tx.cartItem.create({
          data: {
            cartId: cart.id,
            dishId: dish.id,
            quantity: input.quantity,
            unitPrice: dish.price,
            specialInstructions: input.specialInstructions ?? null,
          },
        });
      }

      await invalidateCartConfirmations(tx, cart.id);

      const updated = await tx.cart.findUniqueOrThrow({
        where: { id: cart.id },
        include: cartInclude,
      });
      return serializeCart(updated, profile);
    },
    { timeout: 15000, maxWait: 10000 },
  );
}

export async function updateCartItem(input: UpdateCartItemInput): Promise<CartDto> {
  const prisma = getPrismaClient();
  return prisma.$transaction(
    async (tx) => {
      const profile = await ensureProfile(tx, input.userId);
      const cartItem = await tx.cartItem.findUnique({
        where: { id: input.cartItemId },
        include: {
          cart: { include: cartInclude },
          dish: { include: { restaurant: true } },
        },
      });
      if (!cartItem) {
        throw new CommerceError(404, 'NOT_FOUND', 'Cart item not found.');
      }
      if (cartItem.cart.userId !== input.userId) {
        throw new CommerceError(403, 'FORBIDDEN', 'Access denied: you do not own this cart item.');
      }

      const cart = cartItem.cart;

      // Quantity === 0 removes the item
      if (input.quantity === 0) {
        await tx.cartItem.delete({ where: { id: cartItem.id } });
        const remainingCount = await tx.cartItem.count({ where: { cartId: cart.id } });
        if (remainingCount === 0) {
          await tx.cart.update({
            where: { id: cart.id },
            data: { restaurantId: null },
          });
        }
        await invalidateCartConfirmations(tx, cart.id);
        const refreshed = await tx.cart.findUniqueOrThrow({
          where: { id: cart.id },
          include: cartInclude,
        });
        return serializeCart(refreshed, profile);
      }

      const targetQuantity = input.quantity ?? cartItem.quantity;
      if (!Number.isInteger(targetQuantity) || targetQuantity < 1 || targetQuantity > 20) {
        throw new CommerceError(
          400,
          'VALIDATION_ERROR',
          'Quantity must be an integer between 0 and 20.',
        );
      }

      let targetDish = cartItem.dish;
      if (input.replaceDishId && input.replaceDishId !== cartItem.dishId) {
        const replacement = await tx.dish.findUnique({
          where: { id: input.replaceDishId },
          include: { restaurant: true },
        });
        if (!replacement) {
          throw new CommerceError(404, 'NOT_FOUND', `Dish "${input.replaceDishId}" not found.`);
        }
        if (replacement.restaurantId !== cart.restaurantId) {
          throw new CommerceError(
            409,
            'RESTAURANT_SWITCH_REQUIRED',
            'Replacement dish must belong to the same restaurant as your current cart.',
          );
        }
        targetDish = replacement;
      }

      if (!targetDish.restaurant.isOpen) {
        throw new CommerceError(
          400,
          'RESTAURANT_CLOSED',
          `${targetDish.restaurant.name} is currently closed.`,
        );
      }

      assertCityCompatibility(targetDish.restaurant.city, profile.city);

      const effectiveDiet = resolveStrictestDiet(
        profile.dietaryPreference,
        input.diet,
        input.jainOnly,
      );
      const effectiveAllergens = mergeAllergens(profile.allergens, input.extraAllergens ?? []);
      const budgetResolution = resolveEffectiveBudget(
        profile.defaultBudget,
        input.maxBudget ?? null,
        { rejectHigher: true },
      );
      if (budgetResolution.violation) {
        throw new CommerceError(
          400,
          'SAFETY_VIOLATION',
          budgetResolution.violation.message,
          { violations: [budgetResolution.violation] },
        );
      }

      const safety = evaluateDishSafety(
        {
          dietaryPreference: effectiveDiet,
          allergens: effectiveAllergens,
          defaultBudget: budgetResolution.effectiveBudget,
          city: profile.city,
          address: profile.address,
        },
        {
          id: targetDish.id,
          name: targetDish.name,
          dietaryType: targetDish.dietaryType,
          jainCompatible: targetDish.jainCompatible,
          allergens: targetDish.allergens,
          price: targetDish.price,
          isAvailable: targetDish.isAvailable,
        },
      );
      if (!safety.allowed) {
        throw new CommerceError(
          400,
          'SAFETY_VIOLATION',
          safety.violations[0]?.message ?? 'This dish violates your safety constraints.',
          { violations: safety.violations },
        );
      }

      const otherSubtotal = cart.items
        .filter((i) => i.id !== cartItem.id && i.dishId !== targetDish.id)
        .reduce((sum, i) => sum + i.dish.price * i.quantity, 0);

      const collidingLine =
        input.replaceDishId && input.replaceDishId !== cartItem.dishId
          ? cart.items.find((i) => i.dishId === targetDish.id)
          : null;
      const mergedQuantity = collidingLine
        ? collidingLine.quantity + targetQuantity
        : targetQuantity;
      if (mergedQuantity > 20) {
        throw new CommerceError(
          400,
          'VALIDATION_ERROR',
          'Maximum quantity per dish in a single cart is 20.',
        );
      }

      const projectedTotals = calculateOrderTotals(otherSubtotal + targetDish.price * mergedQuantity);
      if (
        budgetResolution.effectiveBudget > 0 &&
        projectedTotals.total > budgetResolution.effectiveBudget
      ) {
        throw new CommerceError(
          400,
          'SAFETY_VIOLATION',
          `Updating this item brings the total to ₹${projectedTotals.total}, exceeding your budget of ₹${budgetResolution.effectiveBudget}.`,
          {
            violations: [
              {
                code: 'BUDGET_EXCEEDED',
                dishId: targetDish.id,
                message: `Projected total ₹${projectedTotals.total} exceeds budget ₹${budgetResolution.effectiveBudget}.`,
              },
            ],
            projectedTotals,
            budgetLimit: budgetResolution.effectiveBudget,
            budgetSource: budgetResolution.source,
          },
        );
      }

      if (collidingLine) {
        await tx.cartItem.update({
          where: { id: collidingLine.id },
          data: {
            quantity: mergedQuantity,
            unitPrice: targetDish.price,
            ...(input.specialInstructions !== undefined
              ? { specialInstructions: input.specialInstructions }
              : {}),
          },
        });
        await tx.cartItem.delete({ where: { id: cartItem.id } });
      } else {
        await tx.cartItem.update({
          where: { id: cartItem.id },
          data: {
            dishId: targetDish.id,
            quantity: targetQuantity,
            unitPrice: targetDish.price,
            ...(input.specialInstructions !== undefined
              ? { specialInstructions: input.specialInstructions }
              : {}),
          },
        });
      }

      await invalidateCartConfirmations(tx, cart.id);

      const refreshed = await tx.cart.findUniqueOrThrow({
        where: { id: cart.id },
        include: cartInclude,
      });
      return serializeCart(refreshed, profile);
    },
    { timeout: 15000, maxWait: 10000 },
  );
}

export async function removeCartItem(userId: string, cartItemId: string): Promise<CartDto> {
  return updateCartItem({ userId, cartItemId, quantity: 0 });
}

export async function clearUserCart(userId: string): Promise<CartDto> {
  const prisma = getPrismaClient();
  return prisma.$transaction(
    async (tx) => {
      const profile = await ensureProfile(tx, userId);
      const cart = await ensureCart(tx, userId);

      await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
      await tx.cart.update({
        where: { id: cart.id },
        data: { restaurantId: null },
      });
      await invalidateCartConfirmations(tx, cart.id);

      const refreshed = await tx.cart.findUniqueOrThrow({
        where: { id: cart.id },
        include: cartInclude,
      });
      return serializeCart(refreshed, profile);
    },
    { timeout: 15000, maxWait: 10000 },
  );
}
