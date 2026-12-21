import crypto from 'node:crypto';
import { Prisma } from '@prisma/client';
import { env } from '../config/env.ts';
import { getPrismaClient } from '../db/client.ts';
import { calculateOrderTotals, CommerceError } from '../cart/service.ts';
import {
  calculateCartPrepMinutes,
  calculateDeliveryEta,
  type EtaBreakdown,
} from '../eta/etaService.ts';
import {
  ALLERGEN_DISCLAIMER,
  computeCartHash,
  computeHighValueAckHash,
  computeProfileHash,
  evaluateCartSafety,
  hashSecretToken,
  resolveEffectiveBudget,
  verifyHighValueAckToken,
  verifyOrderConfirmation,
} from '../guardrails/safetyPolicy.ts';
import { normalizeCity } from '../profiles/validation.ts';
import {
  canCancelOrder,
  emitOrderStatusEvent,
  getStatusNote,
} from '../simulator/orderStatusSimulator.ts';
import type { DietaryPreference, OrderStatus } from '../types/domain.ts';

const orderInclude = {
  restaurant: {
    select: {
      id: true,
      name: true,
      city: true,
      cuisines: true,
      rating: true,
      openHours: true,
    },
  },
  items: {
    orderBy: [{ id: 'asc' as const }],
  },
};

export interface OrderPreviewDto {
  confirmationId: string;
  expiresAt: string;
  ttlSeconds: number;
  restaurant: {
    id: string;
    name: string;
    city: string;
    cuisines: string[];
    rating: number;
  };
  items: Array<{
    dishId: string;
    dishName: string;
    dietaryType: DietaryPreference;
    jainCompatible: boolean;
    allergens: string[];
    quantity: number;
    unitPrice: number;
    lineTotal: number;
    prepTimeMinutes: number;
  }>;
  pricing: {
    subtotal: number;
    deliveryFee: number;
    taxes: number;
    total: number;
  };
  eta: EtaBreakdown;
  delivery: {
    city: string;
    address: string | null;
  };
  budgetLimit: number;
  budgetSource: 'profile_default' | 'request_tightened';
  allergenDisclaimer: string;
  requiresHighValueAck: boolean;
  highValueThreshold: number;
  highValueAckToken: string | null;
}

export interface OrderDto {
  id: string;
  orderNumber: string;
  status: OrderStatus;
  canCancel: boolean;
  restaurant: {
    id: string;
    name: string;
    city: string;
    cuisines: string[];
    rating: number;
  };
  items: Array<{
    id: string;
    dishId: string;
    dishName: string;
    dietaryType: DietaryPreference;
    jainCompatible: boolean;
    allergens: string[];
    quantity: number;
    unitPrice: number;
    lineTotal: number;
  }>;
  pricing: {
    subtotal: number;
    deliveryFee: number;
    taxes: number;
    total: number;
  };
  delivery: {
    city: string;
    address: string | null;
  };
  eta: {
    distanceKm: number | null;
    prepTimeMinutes: number | null;
    travelTimeMinutes: number | null;
    estimatedEtaMinutes: number | null;
    estimatedDeliveryAt: string | null;
  };
  highValueAcknowledged: boolean;
  simIntervalSeconds: number;
  nextStatusAt: string | null;
  timestamps: {
    placedAt: string;
    acceptedAt: string | null;
    preparingAt: string | null;
    outForDeliveryAt: string | null;
    deliveredAt: string | null;
    cancelledAt: string | null;
  };
  cancelReason: string | null;
}

function serializeOrder(order: Prisma.OrderGetPayload<{ include: typeof orderInclude }>): OrderDto {
  const status = order.status as OrderStatus;
  return {
    id: order.id,
    orderNumber: order.orderNumber,
    status,
    canCancel: canCancelOrder(status),
    restaurant: {
      id: order.restaurant.id,
      name: order.restaurant.name,
      city: order.restaurant.city,
      cuisines: order.restaurant.cuisines,
      rating: Number(order.restaurant.rating),
    },
    items: order.items.map((item) => ({
      id: item.id,
      dishId: item.dishId,
      dishName: item.dishNameSnapshot,
      dietaryType: item.dietarySnapshot,
      jainCompatible: item.jainSnapshot,
      allergens: item.allergensSnapshot,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      lineTotal: item.lineTotal,
    })),
    pricing: {
      subtotal: order.subtotal,
      deliveryFee: order.deliveryFee,
      taxes: order.taxes,
      total: order.total,
    },
    delivery: {
      city: order.deliveryCity,
      address: order.deliveryAddress,
    },
    eta: {
      distanceKm: order.distanceKm != null ? Number(order.distanceKm) : null,
      prepTimeMinutes: order.prepTimeMinutes,
      travelTimeMinutes: order.travelTimeMinutes,
      estimatedEtaMinutes: order.estimatedEtaMinutes,
      estimatedDeliveryAt: order.estimatedDeliveryAt
        ? order.estimatedDeliveryAt.toISOString()
        : null,
    },
    highValueAcknowledged: order.highValueAcknowledged,
    simIntervalSeconds: order.simIntervalSeconds,
    nextStatusAt: order.nextStatusAt ? order.nextStatusAt.toISOString() : null,
    timestamps: {
      placedAt: order.placedAt.toISOString(),
      acceptedAt: order.acceptedAt ? order.acceptedAt.toISOString() : null,
      preparingAt: order.preparingAt ? order.preparingAt.toISOString() : null,
      outForDeliveryAt: order.outForDeliveryAt ? order.outForDeliveryAt.toISOString() : null,
      deliveredAt: order.deliveredAt ? order.deliveredAt.toISOString() : null,
      cancelledAt: order.cancelledAt ? order.cancelledAt.toISOString() : null,
    },
    cancelReason: order.cancelReason,
  };
}

function generateOrderNumber(): string {
  const randomSuffix = crypto.randomBytes(3).toString('hex').toUpperCase();
  const stamp = Date.now().toString(36).toUpperCase().slice(-5);
  return `TWG-${stamp}-${randomSuffix}`;
}

function assertCityCompatibility(restaurantCity: string, profileCity: string): void {
  const restNorm = normalizeCity(restaurantCity) ?? restaurantCity.trim().toLowerCase();
  const userNorm = normalizeCity(profileCity) ?? profileCity.trim().toLowerCase();
  if (restNorm !== userNorm) {
    throw new CommerceError(
      400,
      'SAFETY_VIOLATION',
      `This restaurant is in ${restaurantCity}, which does not deliver to your selected city (${profileCity}).`,
    );
  }
}

export async function previewUserOrder(
  userId: string,
  options?: { maxBudget?: number },
): Promise<OrderPreviewDto> {
  const prisma = getPrismaClient();

  return prisma.$transaction(
    async (tx) => {
      const profile = await tx.userProfile.findUnique({ where: { userId } });
      if (!profile) {
        throw new CommerceError(404, 'NOT_FOUND', 'User profile not found.');
      }

      const cart = await tx.cart.findUnique({
        where: { userId },
        include: {
          restaurant: true,
          items: {
            include: { dish: true },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          },
        },
      });

      if (!cart || cart.items.length === 0 || !cart.restaurant) {
        throw new CommerceError(400, 'VALIDATION_ERROR', 'Your cart is empty. Add dishes before previewing an order.');
      }

      if (!cart.restaurant.isOpen) {
        throw new CommerceError(
          400,
          'RESTAURANT_CLOSED',
          `${cart.restaurant.name} is currently closed and cannot accept orders.`,
        );
      }

      assertCityCompatibility(cart.restaurant.city, profile.city);

      const subtotal = cart.items.reduce((sum, item) => sum + item.dish.price * item.quantity, 0);
      const pricing = calculateOrderTotals(subtotal);

      const budgetResolution = resolveEffectiveBudget(
        profile.defaultBudget,
        options?.maxBudget ?? null,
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

      const safety = evaluateCartSafety(
        {
          dietaryPreference: profile.dietaryPreference,
          allergens: profile.allergens,
          defaultBudget: profile.defaultBudget,
          city: profile.city,
          address: profile.address,
          latitude: profile.latitude != null ? Number(profile.latitude) : null,
          longitude: profile.longitude != null ? Number(profile.longitude) : null,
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
        options?.maxBudget ?? null,
      );

      if (!safety.allowed) {
        throw new CommerceError(
          400,
          'SAFETY_VIOLATION',
          safety.violations[0]?.message ?? 'Cart violates your safety or budget constraints.',
          { violations: safety.violations },
        );
      }

      const prepTimeMinutes = calculateCartPrepMinutes(
        cart.items.map((item) => ({
          prepTimeMinutes: item.dish.prepTimeMinutes,
          quantity: item.quantity,
        })),
      );
      const eta = calculateDeliveryEta({
        restaurantLat: cart.restaurant.latitude != null ? Number(cart.restaurant.latitude) : null,
        restaurantLng:
          cart.restaurant.longitude != null ? Number(cart.restaurant.longitude) : null,
        userCity: profile.city,
        userLat: profile.latitude != null ? Number(profile.latitude) : null,
        userLng: profile.longitude != null ? Number(profile.longitude) : null,
        prepTimeMinutes,
      });

      const cartHash = computeCartHash(
        userId,
        cart.restaurant.id,
        cart.items.map((item) => ({
          dishId: item.dishId,
          quantity: item.quantity,
          unitPrice: item.dish.price,
        })),
      );
      const profileHash = computeProfileHash({
        dietaryPreference: profile.dietaryPreference,
        allergens: profile.allergens,
        defaultBudget: profile.defaultBudget,
        city: profile.city,
        address: profile.address,
        latitude: profile.latitude != null ? Number(profile.latitude) : null,
        longitude: profile.longitude != null ? Number(profile.longitude) : null,
      });

      // Invalidate any prior unconsumed confirmations for this cart so only the latest quote is active
      await tx.orderConfirmation.updateMany({
        where: {
          cartId: cart.id,
          consumedAt: null,
          invalidatedAt: null,
        },
        data: { invalidatedAt: new Date() },
      });

      const confirmationId = crypto.randomBytes(24).toString('base64url');
      const tokenHash = hashSecretToken(confirmationId);
      const requiresHighValueAck = pricing.total > env.HIGH_VALUE_ORDER_THRESHOLD;
      const ttlSeconds = env.CONFIRMATION_TTL_MINUTES * 60;
      const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
      const expiresAtIso = expiresAt.toISOString();

      const highValueAckToken = requiresHighValueAck
        ? crypto.randomBytes(24).toString('base64url')
        : null;
      const highValueAckHash = highValueAckToken
        ? computeHighValueAckHash({
            token: highValueAckToken,
            userId,
            cartHash,
            quotedTotal: pricing.total,
            expiresAtIso,
          })
        : null;

      await tx.orderConfirmation.create({
        data: {
          userId,
          cartId: cart.id,
          tokenHash,
          cartHash,
          profileHash,
          quotedTotal: pricing.total,
          budgetLimit: budgetResolution.effectiveBudget,
          requiresHighValueAck,
          highValueAckHash,
          distanceKm: new Prisma.Decimal(eta.distanceKm.toFixed(3)),
          prepTimeMinutes: eta.prepTimeMinutes,
          travelTimeMinutes: eta.travelTimeMinutes,
          deliveryEtaMinutes: eta.totalEtaMinutes,
          guardrailLog: {
            allowed: true,
            dietaryPreference: profile.dietaryPreference,
            excludedAllergens: profile.allergens,
            budgetLimit: budgetResolution.effectiveBudget,
            budgetSource: budgetResolution.source,
            requiresHighValueAck,
          },
          expiresAt,
        },
      });

      return {
        confirmationId,
        expiresAt: expiresAtIso,
        ttlSeconds,
        restaurant: {
          id: cart.restaurant.id,
          name: cart.restaurant.name,
          city: cart.restaurant.city,
          cuisines: cart.restaurant.cuisines,
          rating: Number(cart.restaurant.rating),
        },
        items: cart.items.map((item) => ({
          dishId: item.dishId,
          dishName: item.dish.name,
          dietaryType: item.dish.dietaryType,
          jainCompatible: item.dish.jainCompatible,
          allergens: item.dish.allergens,
          quantity: item.quantity,
          unitPrice: item.dish.price,
          lineTotal: item.dish.price * item.quantity,
          prepTimeMinutes: item.dish.prepTimeMinutes,
        })),
        pricing,
        eta,
        delivery: {
          city: profile.city,
          address: profile.address,
        },
        budgetLimit: budgetResolution.effectiveBudget,
        budgetSource: budgetResolution.source,
        allergenDisclaimer: ALLERGEN_DISCLAIMER,
        requiresHighValueAck,
        highValueThreshold: env.HIGH_VALUE_ORDER_THRESHOLD,
        highValueAckToken,
      };
    },
    { timeout: 15000, maxWait: 10000 },
  );
}

export async function placeUserOrder(input: {
  userId: string;
  confirmationId: string;
  highValueAckToken?: string;
}): Promise<OrderDto> {
  if (!input.confirmationId || input.confirmationId.trim().length < 16) {
    throw new CommerceError(
      400,
      'CONFIRMATION_REQUIRED',
      'A valid order confirmationId from POST /api/orders/preview is required.',
    );
  }

  const prisma = getPrismaClient();
  const tokenHash = hashSecretToken(input.confirmationId.trim());

  const placedOrder = await prisma.$transaction(
    async (tx) => {
      const confirmation = await tx.orderConfirmation.findUnique({
        where: { tokenHash },
      });

      if (!confirmation) {
        throw new CommerceError(
          400,
          'CONFIRMATION_REQUIRED',
          'Invalid or unrecognized order confirmationId. Run preview first.',
        );
      }
      if (confirmation.userId !== input.userId) {
        throw new CommerceError(
          403,
          'FORBIDDEN',
          'Access denied: this order confirmation belongs to another user.',
        );
      }

      const profile = await tx.userProfile.findUnique({ where: { userId: input.userId } });
      if (!profile) {
        throw new CommerceError(404, 'NOT_FOUND', 'User profile not found.');
      }

      if (confirmation.consumedAt) {
        throw new CommerceError(
          409,
          'CONFLICT',
          'This order confirmationId has already been used.',
          { violations: [{ code: 'CONFIRMATION_CONSUMED', message: 'Confirmation already consumed.' }] },
        );
      }

      const cart = await tx.cart.findUnique({
        where: { userId: input.userId },
        include: {
          restaurant: true,
          items: {
            include: { dish: true },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          },
        },
      });

      if (!cart || cart.items.length === 0 || !cart.restaurant) {
        throw new CommerceError(
          400,
          'VALIDATION_ERROR',
          'Your cart is empty. Preview and confirm a cart before placing an order.',
        );
      }

      if (!cart.restaurant.isOpen) {
        throw new CommerceError(
          400,
          'RESTAURANT_CLOSED',
          `${cart.restaurant.name} is currently closed and cannot accept orders.`,
        );
      }

      assertCityCompatibility(cart.restaurant.city, profile.city);

      const subtotal = cart.items.reduce((sum, item) => sum + item.dish.price * item.quantity, 0);
      const pricing = calculateOrderTotals(subtotal);

      const safety = evaluateCartSafety(
        {
          dietaryPreference: profile.dietaryPreference,
          allergens: profile.allergens,
          defaultBudget: profile.defaultBudget,
          city: profile.city,
          address: profile.address,
          latitude: profile.latitude != null ? Number(profile.latitude) : null,
          longitude: profile.longitude != null ? Number(profile.longitude) : null,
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
        confirmation.budgetLimit ?? null,
      );
      if (!safety.allowed) {
        throw new CommerceError(
          400,
          'SAFETY_VIOLATION',
          safety.violations[0]?.message ?? 'Cart violates your safety or budget constraints.',
          { violations: safety.violations },
        );
      }

      const expectedCartHash = computeCartHash(
        input.userId,
        cart.restaurant.id,
        cart.items.map((item) => ({
          dishId: item.dishId,
          quantity: item.quantity,
          unitPrice: item.dish.price,
        })),
      );
      const expectedProfileHash = computeProfileHash({
        dietaryPreference: profile.dietaryPreference,
        allergens: profile.allergens,
        defaultBudget: profile.defaultBudget,
        city: profile.city,
        address: profile.address,
        latitude: profile.latitude != null ? Number(profile.latitude) : null,
        longitude: profile.longitude != null ? Number(profile.longitude) : null,
      });

      const confirmationCheck = verifyOrderConfirmation({
        expectedCartHash,
        storedCartHash: confirmation.cartHash,
        expectedProfileHash,
        storedProfileHash: confirmation.profileHash,
        expiresAt: confirmation.expiresAt,
        consumedAt: confirmation.consumedAt,
        invalidatedAt: confirmation.invalidatedAt,
        quotedTotal: confirmation.quotedTotal,
        currentTotal: pricing.total,
      });

      if (!confirmationCheck.allowed) {
        throw new CommerceError(
          400,
          'SAFETY_VIOLATION',
          confirmationCheck.violations[0]?.message ?? 'Order confirmation verification failed.',
          { violations: confirmationCheck.violations },
        );
      }

      const requiresHighValueAck =
        confirmation.requiresHighValueAck || pricing.total > env.HIGH_VALUE_ORDER_THRESHOLD;
      let highValueAcknowledged = false;
      if (requiresHighValueAck) {
        const ackValid = verifyHighValueAckToken({
          storedHashHex: confirmation.highValueAckHash,
          candidateToken: input.highValueAckToken,
          userId: input.userId,
          cartHash: expectedCartHash,
          quotedTotal: confirmation.quotedTotal,
          expiresAtIso: confirmation.expiresAt.toISOString(),
        });
        if (!ackValid) {
          throw new CommerceError(
            400,
            'HIGH_VALUE_ACK_REQUIRED',
            `Orders above ₹${env.HIGH_VALUE_ORDER_THRESHOLD} require explicit high-value acknowledgement with the bound highValueAckToken from preview.`,
            {
              threshold: env.HIGH_VALUE_ORDER_THRESHOLD,
              total: pricing.total,
            },
          );
        }
        highValueAcknowledged = true;
      }

      const now = new Date();
      // Atomic claim prevents concurrent duplicate orders using the same confirmationId
      const claimed = await tx.orderConfirmation.updateMany({
        where: {
          id: confirmation.id,
          userId: input.userId,
          consumedAt: null,
          invalidatedAt: null,
        },
        data: { consumedAt: now },
      });

      if (claimed.count !== 1) {
        throw new CommerceError(
          409,
          'CONFLICT',
          'This order confirmationId has already been used or invalidated.',
        );
      }

      const prepTimeMinutes = calculateCartPrepMinutes(
        cart.items.map((item) => ({
          prepTimeMinutes: item.dish.prepTimeMinutes,
          quantity: item.quantity,
        })),
      );
      const eta = calculateDeliveryEta({
        restaurantLat: cart.restaurant.latitude != null ? Number(cart.restaurant.latitude) : null,
        restaurantLng:
          cart.restaurant.longitude != null ? Number(cart.restaurant.longitude) : null,
        userCity: profile.city,
        userLat: profile.latitude != null ? Number(profile.latitude) : null,
        userLng: profile.longitude != null ? Number(profile.longitude) : null,
        prepTimeMinutes,
      });

      const simIntervalSeconds = env.ORDER_SIM_INTERVAL_SECONDS;
      const nextStatusAt = new Date(now.getTime() + simIntervalSeconds * 1000);
      const estimatedDeliveryAt = new Date(now.getTime() + eta.totalEtaMinutes * 60_000);

      const created = await tx.order.create({
        data: {
          orderNumber: generateOrderNumber(),
          userId: input.userId,
          restaurantId: cart.restaurant.id,
          status: 'PLACED',
          subtotal: pricing.subtotal,
          deliveryFee: pricing.deliveryFee,
          taxes: pricing.taxes,
          total: pricing.total,
          deliveryCity: profile.city,
          deliveryAddress: profile.address,
          distanceKm: new Prisma.Decimal(eta.distanceKm.toFixed(3)),
          prepTimeMinutes: eta.prepTimeMinutes,
          travelTimeMinutes: eta.travelTimeMinutes,
          estimatedEtaMinutes: eta.totalEtaMinutes,
          highValueAcknowledged,
          simIntervalSeconds,
          nextStatusAt,
          placedAt: now,
          estimatedDeliveryAt,
          items: {
            create: cart.items.map((item) => ({
              dishId: item.dishId,
              dishNameSnapshot: item.dish.name,
              dietarySnapshot: item.dish.dietaryType,
              jainSnapshot: item.dish.jainCompatible,
              allergensSnapshot: item.dish.allergens,
              quantity: item.quantity,
              unitPrice: item.dish.price,
              lineTotal: item.dish.price * item.quantity,
            })),
          },
        },
        include: orderInclude,
      });

      await tx.orderConfirmation.update({
        where: { id: confirmation.id },
        data: { orderId: created.id },
      });

      await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
      await tx.cart.update({
        where: { id: cart.id },
        data: { restaurantId: null },
      });

      return serializeOrder(created);
    },
    { timeout: 15000, maxWait: 10000 },
  );

  emitOrderStatusEvent({
    orderId: placedOrder.id,
    orderNumber: placedOrder.orderNumber,
    userId: input.userId,
    status: 'PLACED',
    timestamp: placedOrder.timestamps.placedAt,
    note: getStatusNote('PLACED'),
    nextStatusAt: placedOrder.nextStatusAt,
    canCancel: true,
  });

  return placedOrder;
}

export async function listUserOrders(userId: string): Promise<OrderDto[]> {
  const prisma = getPrismaClient();
  const orders = await prisma.order.findMany({
    where: { userId },
    include: orderInclude,
    orderBy: [{ placedAt: 'desc' }, { id: 'desc' }],
    take: 100,
  });
  return orders.map(serializeOrder);
}

export async function trackUserOrder(userId: string, orderId: string): Promise<OrderDto> {
  const prisma = getPrismaClient();
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: orderInclude,
  });
  if (!order) {
    throw new CommerceError(404, 'NOT_FOUND', 'Order not found.');
  }
  if (order.userId !== userId) {
    throw new CommerceError(403, 'FORBIDDEN', 'Access denied: you do not own this order.');
  }
  return serializeOrder(order);
}

export async function cancelUserOrder(
  userId: string,
  orderId: string,
  reason?: string,
): Promise<OrderDto> {
  const prisma = getPrismaClient();
  const identifier = orderId.trim();
  const existing =
    (await prisma.order.findUnique({
      where: { id: identifier },
      include: orderInclude,
    })) ??
    (await prisma.order.findUnique({
      where: { orderNumber: identifier },
      include: orderInclude,
    }));
  if (!existing) {
    throw new CommerceError(404, 'NOT_FOUND', 'Order not found.');
  }
  if (existing.userId !== userId) {
    throw new CommerceError(403, 'FORBIDDEN', 'Access denied: you do not own this order.');
  }

  const currentStatus = existing.status as OrderStatus;
  if (!canCancelOrder(currentStatus)) {
    const serialized = serializeOrder(existing);
    throw new CommerceError(
      409,
      'INVALID_STATE',
      currentStatus === 'CANCELLED'
        ? `Order ${existing.orderNumber} is already cancelled.`
        : `Order cannot be cancelled once it is ${currentStatus}. Cancellation is only allowed in PLACED or ACCEPTED status.`,
      {
        currentStatus,
        canCancel: false,
        order: serialized,
      },
    );
  }

  const now = new Date();
  const cancelReason = reason?.trim() || 'Cancelled by customer';

  // Atomic conditional update prevents racing with the simulator transitioning to PREPARING
  const updated = await prisma.order.updateMany({
    where: {
      id: existing.id,
      userId,
      status: { in: ['PLACED', 'ACCEPTED'] },
    },
    data: {
      status: 'CANCELLED',
      cancelledAt: now,
      cancelReason,
      nextStatusAt: null,
    },
  });

  if (updated.count !== 1) {
    const latest = await prisma.order.findUnique({
      where: { id: existing.id },
      include: orderInclude,
    });
    const latestStatus = (latest?.status as OrderStatus | undefined) ?? undefined;
    const latestSerialized = latest ? serializeOrder(latest) : undefined;
    throw new CommerceError(
      409,
      'INVALID_STATE',
      latestStatus === 'CANCELLED'
        ? `Order ${existing.orderNumber} was already cancelled.`
        : `Order cannot be cancelled because its status changed to ${latestStatus ?? 'a non-cancellable state'}.`,
      {
        ...(latestStatus ? { currentStatus: latestStatus } : {}),
        canCancel: false,
        ...(latestSerialized ? { order: latestSerialized } : {}),
      },
    );
  }

  emitOrderStatusEvent({
    orderId: existing.id,
    orderNumber: existing.orderNumber,
    userId,
    status: 'CANCELLED',
    timestamp: now.toISOString(),
    note: cancelReason,
    nextStatusAt: null,
    canCancel: false,
  });

  return trackUserOrder(userId, existing.id);
}
