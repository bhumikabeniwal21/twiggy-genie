import crypto from 'node:crypto';
import { Prisma } from '@prisma/client';
import { env } from '../config/env.ts';
import { getPrismaClient } from '../db/client.ts';
import { CommerceError } from '../cart/service.ts';
import { calculateCartPrepMinutes, calculateDeliveryEta } from '../eta/etaService.ts';
import {
  ALLERGEN_DISCLAIMER,
  computeHighValueAckHash,
  evaluateDishSafety,
  hashSecretToken,
  verifyHighValueAckToken,
} from '../guardrails/safetyPolicy.ts';
import { normalizeCity } from '../profiles/validation.ts';
import { emitOrderStatusEvent, getStatusNote } from '../simulator/orderStatusSimulator.ts';
import type { DietaryPreference, OrderStatus, SpiceLevel } from '../types/domain.ts';
import { ensureGroupOrderSchema } from './schemaInit.ts';
import {
  GROUP_INVITE_TTL_HOURS,
  SHARED_PREP_DISCLAIMER,
  computeGroupAllocationsHash,
  computeGroupCartHash,
  computeGroupConstraintsHash,
  evaluateGroupSafety,
  generateInviteToken,
  hashInviteToken,
  isInviteUsable,
  type GroupAllocationInputMember,
} from './groupPolicy.ts';
import { emitGroupEvent } from './groupEvents.ts';

export type GroupOrderStatusDto = 'OPEN' | 'CHECKOUT_READY' | 'PLACED' | 'CLOSED';
export type GroupMemberRoleDto = 'HOST' | 'PARTICIPANT';

export interface GroupOrderSummaryDto {
  id: string;
  name: string;
  status: GroupOrderStatusDto;
  role: GroupMemberRoleDto;
  restaurant: {
    id: string;
    name: string;
    city: string;
    isOpen: boolean;
  };
  deliveryCity: string;
  memberCount: number;
  itemCount: number;
  total: number;
  placedOrderId: string | null;
  updatedAt: string;
}

export interface GroupMemberItemDto {
  id: string;
  dishId: string;
  dishName: string;
  cuisine: string;
  dietaryType: DietaryPreference;
  spiceLevel: SpiceLevel;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  specialInstructions: string | null;
  isAvailable: boolean;
}

export interface GroupMemberViewDto {
  id: string;
  role: GroupMemberRoleDto;
  displayName: string;
  isSelf: boolean;
  /** Visible ONLY to the member themselves (redacted to null for others). */
  contributionBudget: number | null;
  /** Visible ONLY to the member themselves (redacted to null for others). */
  effectiveBudgetLimit: number | null;
  joinedAt: string;
  itemCount: number;
  subtotal: number;
  deliveryFeeShare: number;
  taxShare: number;
  totalShare: number;
  withinBudget: boolean;
  safetyAllowed: boolean;
  violationCount: number;
  /** High-level notice that never exposes another user's diet or allergens. */
  hostSafeNotice: string | null;
  /** Detailed violations visible ONLY to the member themselves. */
  selfViolationMessages: string[];
  items: GroupMemberItemDto[];
}

export interface GroupOrderDetailDto {
  id: string;
  name: string;
  status: GroupOrderStatusDto;
  myRole: GroupMemberRoleDto;
  myMemberId: string;
  restaurant: {
    id: string;
    name: string;
    city: string;
    cuisines: string[];
    rating: number;
    openHours: string;
    isOpen: boolean;
  };
  delivery: {
    city: string;
    /** Full address visible strictly to the HOST. */
    address: string | null;
  };
  groupBudgetLimit: number | null;
  withinGroupBudget: boolean;
  invite: {
    enabled: boolean;
    usable: boolean;
    reason: string | null;
    expiresAt: string | null;
    revokedAt: string | null;
  };
  pricing: {
    subtotal: number;
    deliveryFee: number;
    taxes: number;
    total: number;
  };
  readyForCheckout: boolean;
  blockingIssues: Array<{
    code: string;
    memberId?: string;
    displayName?: string;
    message: string;
  }>;
  members: GroupMemberViewDto[];
  combinedCart: Array<{
    dishId: string;
    dishName: string;
    quantity: number;
    unitPrice: number;
    lineTotal: number;
    orderedBy: string[];
  }>;
  placedOrder: {
    id: string;
    orderNumber: string;
    status: OrderStatus;
    total: number;
  } | null;
  hasActiveConfirmation: boolean;
  activeConfirmationExpiresAt: string | null;
  sharedPrepDisclaimer: string;
  allergenDisclaimer: string;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
}

export interface GroupOrderPreviewDto {
  groupOrderId: string;
  confirmationId: string;
  expiresAt: string;
  ttlSeconds: number;
  restaurant: {
    id: string;
    name: string;
    city: string;
  };
  delivery: {
    city: string;
    address: string | null;
  };
  pricing: {
    subtotal: number;
    deliveryFee: number;
    taxes: number;
    total: number;
  };
  groupBudgetLimit: number | null;
  memberShares: Array<{
    memberId: string;
    displayName: string;
    role: GroupMemberRoleDto;
    itemCount: number;
    subtotal: number;
    deliveryFeeShare: number;
    taxShare: number;
    totalShare: number;
  }>;
  eta: {
    distanceKm: number;
    prepTimeMinutes: number;
    travelTimeMinutes: number;
    totalEtaMinutes: number;
  };
  requiresHighValueAck: boolean;
  highValueThreshold: number;
  highValueAckToken: string | null;
  sharedPrepDisclaimer: string;
  allergenDisclaimer: string;
}

const groupDetailInclude = {
  restaurant: {
    select: {
      id: true,
      name: true,
      city: true,
      cuisines: true,
      rating: true,
      openHours: true,
      isOpen: true,
      latitude: true,
      longitude: true,
    },
  },
  placedOrder: {
    select: {
      id: true,
      orderNumber: true,
      status: true,
      total: true,
    },
  },
  members: {
    where: { leftAt: null },
    orderBy: [{ role: 'asc' as const }, { joinedAt: 'asc' as const }],
    include: {
      user: {
        select: {
          id: true,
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
      },
    },
  },
  items: {
    orderBy: [{ createdAt: 'asc' as const }, { id: 'asc' as const }],
    include: {
      dish: {
        select: {
          id: true,
          restaurantId: true,
          name: true,
          cuisine: true,
          dietaryType: true,
          jainCompatible: true,
          spiceLevel: true,
          allergens: true,
          price: true,
          prepTimeMinutes: true,
          isAvailable: true,
        },
      },
    },
  },
  confirmations: {
    where: {
      consumedAt: null,
      invalidatedAt: null,
    },
    orderBy: { createdAt: 'desc' as const },
    take: 1,
    select: {
      id: true,
      expiresAt: true,
      constraintsHash: true,
      groupCartHash: true,
    },
  },
};

type LoadedGroupOrder = Prisma.GroupOrderGetPayload<{ include: typeof groupDetailInclude }>;

function buildDisplayName(fullName: string | null | undefined, email?: string | null): string {
  const trimmed = (fullName ?? '').trim();
  if (trimmed) {
    // Keep concise public display label without exposing email.
    return trimmed.slice(0, 60);
  }
  if (email) {
    const local = email.split('@')[0] ?? 'Member';
    return local.slice(0, 24);
  }
  return 'Member';
}

function buildInviteUrl(origin: string | undefined, rawToken: string): string {
  const base = (origin && /^https?:\/\//i.test(origin) ? origin : env.APP_URL || `http://localhost:${env.PORT}`)
    .replace(/\/+$/, '');
  return `${base}/?groupInvite=${encodeURIComponent(rawToken)}`;
}

function buildAllocationMembers(group: LoadedGroupOrder): GroupAllocationInputMember[] {
  const itemsByMember = new Map<string, LoadedGroupOrder['items']>();
  for (const item of group.items) {
    const list = itemsByMember.get(item.memberId) ?? [];
    list.push(item);
    itemsByMember.set(item.memberId, list);
  }

  return group.members.map((m) => {
    const p = m.user.profile;
    const items = (itemsByMember.get(m.id) ?? []).map((item) => ({
      itemId: item.id,
      dishId: item.dishId,
      quantity: item.quantity,
      dish: {
        id: item.dish.id,
        name: item.dish.name,
        dietaryType: item.dish.dietaryType as DietaryPreference,
        jainCompatible: item.dish.jainCompatible,
        allergens: item.dish.allergens,
        price: item.dish.price,
        isAvailable: item.dish.isAvailable,
      },
    }));

    return {
      memberId: m.id,
      userId: m.userId,
      role: m.role as GroupMemberRoleDto,
      displayName: m.displayName,
      contributionBudget: m.contributionBudget,
      profile: {
        dietaryPreference: (p?.dietaryPreference ?? 'veg') as DietaryPreference,
        allergens: p?.allergens ?? [],
        defaultBudget: p?.defaultBudget ?? 0,
        city: p?.city ?? group.deliveryCity,
        address: p?.address ?? null,
        latitude: p?.latitude != null ? Number(p.latitude) : null,
        longitude: p?.longitude != null ? Number(p.longitude) : null,
      },
      items,
    };
  });
}

function serializeGroupDetail(group: LoadedGroupOrder, viewerUserId: string): GroupOrderDetailDto {
  const viewerMember = group.members.find((m) => m.userId === viewerUserId);
  if (!viewerMember) {
    throw new CommerceError(403, 'FORBIDDEN', 'You are not a member of this group order.');
  }

  const isHost = viewerMember.role === 'HOST';
  const allocationMembers = buildAllocationMembers(group);
  const validation = evaluateGroupSafety({
    groupCity: group.deliveryCity,
    restaurantName: group.restaurant.name,
    restaurantCity: group.restaurant.city,
    restaurantIsOpen: group.restaurant.isOpen,
    groupBudgetLimit: group.groupBudgetLimit,
    members: allocationMembers,
    deliveryFeeFlat: env.DELIVERY_FEE_FLAT,
    taxRatePercent: env.TAX_RATE_PERCENT,
  });

  const shareByMemberId = new Map(validation.memberShares.map((s) => [s.memberId, s]));
  const itemsByMember = new Map<string, LoadedGroupOrder['items']>();
  for (const item of group.items) {
    const list = itemsByMember.get(item.memberId) ?? [];
    list.push(item);
    itemsByMember.set(item.memberId, list);
  }

  const members: GroupMemberViewDto[] = group.members.map((m) => {
    const isSelf = m.userId === viewerUserId;
    const share = shareByMemberId.get(m.id);
    const memberItems = (itemsByMember.get(m.id) ?? []).map((item) => ({
      id: item.id,
      dishId: item.dishId,
      dishName: item.dish.name,
      cuisine: item.dish.cuisine,
      dietaryType: item.dish.dietaryType as DietaryPreference,
      spiceLevel: item.dish.spiceLevel as SpiceLevel,
      quantity: item.quantity,
      unitPrice: item.dish.price,
      lineTotal: item.dish.price * item.quantity,
      specialInstructions: item.specialInstructions,
      isAvailable: item.dish.isAvailable,
    }));

    return {
      id: m.id,
      role: m.role as GroupMemberRoleDto,
      displayName: m.displayName,
      isSelf,
      // Strict privacy: never expose another member's budget limit or medical diet/allergen details.
      contributionBudget: isSelf ? m.contributionBudget : null,
      effectiveBudgetLimit: isSelf ? (share?.effectiveBudgetLimit ?? null) : null,
      joinedAt: m.joinedAt.toISOString(),
      itemCount: share?.itemCount ?? 0,
      subtotal: share?.subtotal ?? 0,
      deliveryFeeShare: share?.deliveryFeeShare ?? 0,
      taxShare: share?.taxShare ?? 0,
      totalShare: share?.totalShare ?? 0,
      withinBudget: share?.withinBudget ?? true,
      safetyAllowed: share?.safetyAllowed ?? true,
      violationCount: share?.violationCount ?? 0,
      hostSafeNotice: share?.hostSafeNotice ?? null,
      selfViolationMessages: isSelf ? (share?.selfViolationMessages ?? []) : [],
      items: memberItems,
    };
  });

  // Aggregate combined cart across all active members
  const activeMemberIds = new Set(group.members.map((m) => m.id));
  const memberNameById = new Map(group.members.map((m) => [m.id, m.displayName]));
  const combinedMap = new Map<
    string,
    { dishId: string; dishName: string; quantity: number; unitPrice: number; orderedBy: Set<string> }
  >();
  for (const item of group.items) {
    if (!activeMemberIds.has(item.memberId)) continue;
    const existing = combinedMap.get(item.dishId);
    const label = memberNameById.get(item.memberId) ?? 'Member';
    if (existing) {
      existing.quantity += item.quantity;
      existing.orderedBy.add(label);
    } else {
      combinedMap.set(item.dishId, {
        dishId: item.dishId,
        dishName: item.dish.name,
        quantity: item.quantity,
        unitPrice: item.dish.price,
        orderedBy: new Set([label]),
      });
    }
  }

  const combinedCart = Array.from(combinedMap.values()).map((c) => ({
    dishId: c.dishId,
    dishName: c.dishName,
    quantity: c.quantity,
    unitPrice: c.unitPrice,
    lineTotal: c.quantity * c.unitPrice,
    orderedBy: Array.from(c.orderedBy),
  }));

  const inviteCheck = isInviteUsable({
    inviteEnabled: group.inviteEnabled,
    inviteTokenHash: group.inviteTokenHash,
    inviteExpiresAt: group.inviteExpiresAt,
    inviteRevokedAt: group.inviteRevokedAt,
    status: group.status as GroupOrderStatusDto,
  });

  const activeConfirmation = group.confirmations[0] ?? null;
  const confirmationLive =
    activeConfirmation !== null && activeConfirmation.expiresAt.getTime() > Date.now();

  return {
    id: group.id,
    name: group.name,
    status: group.status as GroupOrderStatusDto,
    myRole: viewerMember.role as GroupMemberRoleDto,
    myMemberId: viewerMember.id,
    restaurant: {
      id: group.restaurant.id,
      name: group.restaurant.name,
      city: group.restaurant.city,
      cuisines: group.restaurant.cuisines,
      rating: Number(group.restaurant.rating),
      openHours: group.restaurant.openHours ?? '',
      isOpen: group.restaurant.isOpen,
    },
    delivery: {
      city: group.deliveryCity,
      // Strict privacy: street address is visible only to HOST
      address: isHost ? group.deliveryAddress : null,
    },
    groupBudgetLimit: group.groupBudgetLimit,
    withinGroupBudget: validation.withinGroupBudget,
    invite: {
      enabled: group.inviteEnabled,
      usable: inviteCheck.usable,
      reason: inviteCheck.reason ?? null,
      expiresAt: group.inviteExpiresAt ? group.inviteExpiresAt.toISOString() : null,
      revokedAt: group.inviteRevokedAt ? group.inviteRevokedAt.toISOString() : null,
    },
    pricing: validation.pricing,
    readyForCheckout:
      (group.status === 'OPEN' || group.status === 'CHECKOUT_READY') && validation.allowed,
    blockingIssues: validation.blockingIssues,
    members,
    combinedCart,
    placedOrder: group.placedOrder
      ? {
          id: group.placedOrder.id,
          orderNumber: group.placedOrder.orderNumber,
          status: group.placedOrder.status as OrderStatus,
          total: group.placedOrder.total,
        }
      : null,
    hasActiveConfirmation: confirmationLive,
    activeConfirmationExpiresAt: confirmationLive
      ? activeConfirmation!.expiresAt.toISOString()
      : null,
    sharedPrepDisclaimer: SHARED_PREP_DISCLAIMER,
    allergenDisclaimer: ALLERGEN_DISCLAIMER,
    createdAt: group.createdAt.toISOString(),
    updatedAt: group.updatedAt.toISOString(),
    closedAt: group.closedAt ? group.closedAt.toISOString() : null,
  };
}

async function invalidateConfirmationsTx(
  tx: Prisma.TransactionClient,
  groupOrderId: string,
): Promise<boolean> {
  const res = await tx.groupOrderConfirmation.updateMany({
    where: {
      groupOrderId,
      consumedAt: null,
      invalidatedAt: null,
    },
    data: { invalidatedAt: new Date() },
  });
  if (res.count > 0) {
    await tx.groupOrder.updateMany({
      where: {
        id: groupOrderId,
        status: 'CHECKOUT_READY',
      },
      data: { status: 'OPEN' },
    });
    return true;
  }
  return false;
}

function generateOrderNumber(): string {
  const randomSuffix = crypto.randomBytes(3).toString('hex').toUpperCase();
  const stamp = Date.now().toString(36).toUpperCase().slice(-5);
  return `TWG-GRP-${stamp}-${randomSuffix}`;
}

export async function listUserGroups(userId: string): Promise<GroupOrderSummaryDto[]> {
  await ensureGroupOrderSchema();
  const prisma = getPrismaClient();

  const groups = await prisma.groupOrder.findMany({
    where: {
      members: {
        some: {
          userId,
          leftAt: null,
        },
      },
    },
    include: groupDetailInclude,
    orderBy: { updatedAt: 'desc' },
    take: 50,
  });

  return groups.map((g) => {
    const detail = serializeGroupDetail(g, userId);
    return {
      id: detail.id,
      name: detail.name,
      status: detail.status,
      role: detail.myRole,
      restaurant: {
        id: detail.restaurant.id,
        name: detail.restaurant.name,
        city: detail.restaurant.city,
        isOpen: detail.restaurant.isOpen,
      },
      deliveryCity: detail.delivery.city,
      memberCount: detail.members.length,
      itemCount: detail.combinedCart.reduce((sum, i) => sum + i.quantity, 0),
      total: detail.pricing.total,
      placedOrderId: detail.placedOrder?.id ?? null,
      updatedAt: detail.updatedAt,
    };
  });
}

export async function getGroupDetail(
  userId: string,
  groupOrderId: string,
): Promise<GroupOrderDetailDto> {
  await ensureGroupOrderSchema();
  const prisma = getPrismaClient();
  const group = await prisma.groupOrder.findUnique({
    where: { id: groupOrderId },
    include: groupDetailInclude,
  });
  if (!group) {
    throw new CommerceError(404, 'NOT_FOUND', 'Group order not found.');
  }
  return serializeGroupDetail(group, userId);
}

export async function createGroupOrder(
  hostUserId: string,
  input: {
    name: string;
    restaurantId: string;
    groupBudgetLimit?: number | null;
    inviteTtlHours?: number;
    appOrigin?: string;
  },
): Promise<{
  group: GroupOrderDetailDto;
  inviteToken: string;
  inviteUrl: string;
}> {
  await ensureGroupOrderSchema();
  const prisma = getPrismaClient();
  const ttlHours = input.inviteTtlHours ?? GROUP_INVITE_TTL_HOURS;
  const rawInviteToken = generateInviteToken();
  const inviteTokenHash = hashInviteToken(rawInviteToken);
  const inviteExpiresAt = new Date(Date.now() + ttlHours * 60 * 60 * 1000);

  const createdId = await prisma.$transaction(async (tx) => {
    const hostUser = await tx.user.findUnique({
      where: { id: hostUserId },
      select: {
        id: true,
        fullName: true,
        email: true,
        profile: {
          select: {
            city: true,
            address: true,
          },
        },
      },
    });
    if (!hostUser || !hostUser.profile) {
      throw new CommerceError(404, 'NOT_FOUND', 'Host user profile not found.');
    }

    const restaurant = await tx.restaurant.findUnique({
      where: { id: input.restaurantId },
      select: { id: true, name: true, city: true, isOpen: true },
    });
    if (!restaurant) {
      throw new CommerceError(404, 'NOT_FOUND', 'Selected restaurant was not found.');
    }
    if (!restaurant.isOpen) {
      throw new CommerceError(
        400,
        'RESTAURANT_CLOSED',
        `${restaurant.name} is currently closed and cannot host a group order.`,
      );
    }

    const hostNorm = normalizeCity(hostUser.profile.city) ?? hostUser.profile.city.trim().toLowerCase();
    const restNorm = normalizeCity(restaurant.city) ?? restaurant.city.trim().toLowerCase();
    if (hostNorm !== restNorm) {
      throw new CommerceError(
        400,
        'SAFETY_VIOLATION',
        `${restaurant.name} is in ${restaurant.city}, which does not deliver to your saved city (${hostUser.profile.city}).`,
      );
    }

    const group = await tx.groupOrder.create({
      data: {
        name: input.name.trim(),
        hostUserId,
        restaurantId: restaurant.id,
        deliveryCity: hostUser.profile.city,
        deliveryAddress: hostUser.profile.address,
        groupBudgetLimit: input.groupBudgetLimit ?? null,
        inviteTokenHash,
        inviteEnabled: true,
        inviteExpiresAt,
        inviteRevokedAt: null,
        status: 'OPEN',
        members: {
          create: {
            userId: hostUserId,
            role: 'HOST',
            displayName: buildDisplayName(hostUser.fullName, hostUser.email),
            contributionBudget: null,
          },
        },
      },
      select: { id: true },
    });
    return group.id;
  });

  const group = await getGroupDetail(hostUserId, createdId);
  return {
    group,
    inviteToken: rawInviteToken,
    inviteUrl: buildInviteUrl(input.appOrigin, rawInviteToken),
  };
}

export async function updateGroupSettings(
  hostUserId: string,
  groupOrderId: string,
  input: {
    name?: string;
    restaurantId?: string;
    groupBudgetLimit?: number | null;
    inviteEnabled?: boolean;
  },
): Promise<GroupOrderDetailDto> {
  await ensureGroupOrderSchema();
  const prisma = getPrismaClient();

  let invalidated = false;
  await prisma.$transaction(async (tx) => {
    const group = await tx.groupOrder.findUnique({
      where: { id: groupOrderId },
      include: {
        items: { select: { id: true, userId: true } },
      },
    });
    if (!group) {
      throw new CommerceError(404, 'NOT_FOUND', 'Group order not found.');
    }
    if (group.hostUserId !== hostUserId) {
      throw new CommerceError(403, 'FORBIDDEN', 'Only the group host can update group settings.');
    }
    if (group.status === 'PLACED' || group.status === 'CLOSED') {
      throw new CommerceError(409, 'INVALID_STATE', 'This group order can no longer be edited.');
    }

    const updateData: Prisma.GroupOrderUpdateInput = {};
    if (input.name !== undefined) {
      updateData.name = input.name.trim();
    }
    if (input.groupBudgetLimit !== undefined) {
      updateData.groupBudgetLimit = input.groupBudgetLimit;
    }
    if (input.inviteEnabled !== undefined) {
      updateData.inviteEnabled = input.inviteEnabled;
    }

    if (input.restaurantId !== undefined && input.restaurantId !== group.restaurantId) {
      if (group.items.length > 0) {
        throw new CommerceError(
          409,
          'CONFLICT',
          'Cannot switch restaurants while members have items in the group cart. Ask members to remove their items first.',
        );
      }
      const nextRestaurant = await tx.restaurant.findUnique({
        where: { id: input.restaurantId },
        select: { id: true, name: true, city: true, isOpen: true },
      });
      if (!nextRestaurant) {
        throw new CommerceError(404, 'NOT_FOUND', 'Selected restaurant was not found.');
      }
      if (!nextRestaurant.isOpen) {
        throw new CommerceError(400, 'RESTAURANT_CLOSED', `${nextRestaurant.name} is currently closed.`);
      }
      const gNorm = normalizeCity(group.deliveryCity) ?? group.deliveryCity.trim().toLowerCase();
      const rNorm = normalizeCity(nextRestaurant.city) ?? nextRestaurant.city.trim().toLowerCase();
      if (gNorm !== rNorm) {
        throw new CommerceError(
          400,
          'SAFETY_VIOLATION',
          `${nextRestaurant.name} is in ${nextRestaurant.city} and does not deliver to ${group.deliveryCity}.`,
        );
      }
      updateData.restaurant = { connect: { id: nextRestaurant.id } };
    }

    await tx.groupOrder.update({
      where: { id: groupOrderId },
      data: updateData,
    });

    if (input.restaurantId !== undefined || input.groupBudgetLimit !== undefined) {
      invalidated = await invalidateConfirmationsTx(tx, groupOrderId);
    }
  });

  if (invalidated) {
    emitGroupEvent({
      type: 'confirmation_invalidated',
      groupOrderId,
      timestamp: new Date().toISOString(),
      summary: 'Checkout quote invalidated because group settings changed.',
    });
  } else if (input.inviteEnabled !== undefined) {
    emitGroupEvent({
      type: 'invite_updated',
      groupOrderId,
      timestamp: new Date().toISOString(),
      summary: input.inviteEnabled ? 'Group invite link resumed.' : 'Group invite link paused.',
    });
  }

  return getGroupDetail(hostUserId, groupOrderId);
}

export async function rotateGroupInvite(
  hostUserId: string,
  groupOrderId: string,
  input: { ttlHours?: number; appOrigin?: string },
): Promise<{
  group: GroupOrderDetailDto;
  inviteToken: string;
  inviteUrl: string;
}> {
  await ensureGroupOrderSchema();
  const prisma = getPrismaClient();
  const rawInviteToken = generateInviteToken();
  const inviteTokenHash = hashInviteToken(rawInviteToken);
  const ttlHours = input.ttlHours ?? GROUP_INVITE_TTL_HOURS;
  const inviteExpiresAt = new Date(Date.now() + ttlHours * 60 * 60 * 1000);

  await prisma.$transaction(async (tx) => {
    const group = await tx.groupOrder.findUnique({ where: { id: groupOrderId } });
    if (!group) throw new CommerceError(404, 'NOT_FOUND', 'Group order not found.');
    if (group.hostUserId !== hostUserId) {
      throw new CommerceError(403, 'FORBIDDEN', 'Only the group host can rotate the invite link.');
    }
    if (group.status === 'PLACED' || group.status === 'CLOSED') {
      throw new CommerceError(409, 'INVALID_STATE', 'Cannot rotate invite on a closed or placed group order.');
    }
    await tx.groupOrder.update({
      where: { id: groupOrderId },
      data: {
        inviteTokenHash,
        inviteEnabled: true,
        inviteRevokedAt: null,
        inviteExpiresAt,
      },
    });
  });

  emitGroupEvent({
    type: 'invite_updated',
    groupOrderId,
    timestamp: new Date().toISOString(),
    summary: 'Host rotated the invitation link. Previous link is now invalid.',
  });

  const group = await getGroupDetail(hostUserId, groupOrderId);
  return {
    group,
    inviteToken: rawInviteToken,
    inviteUrl: buildInviteUrl(input.appOrigin, rawInviteToken),
  };
}

export async function revokeGroupInvite(
  hostUserId: string,
  groupOrderId: string,
): Promise<GroupOrderDetailDto> {
  await ensureGroupOrderSchema();
  const prisma = getPrismaClient();

  await prisma.$transaction(async (tx) => {
    const group = await tx.groupOrder.findUnique({ where: { id: groupOrderId } });
    if (!group) throw new CommerceError(404, 'NOT_FOUND', 'Group order not found.');
    if (group.hostUserId !== hostUserId) {
      throw new CommerceError(403, 'FORBIDDEN', 'Only the group host can revoke the invite link.');
    }
    await tx.groupOrder.update({
      where: { id: groupOrderId },
      data: {
        inviteRevokedAt: new Date(),
        inviteEnabled: false,
      },
    });
  });

  emitGroupEvent({
    type: 'invite_updated',
    groupOrderId,
    timestamp: new Date().toISOString(),
    summary: 'Host revoked the invitation link.',
  });

  return getGroupDetail(hostUserId, groupOrderId);
}

export async function joinGroupByInvite(
  userId: string,
  rawToken: string,
): Promise<GroupOrderDetailDto> {
  await ensureGroupOrderSchema();
  const prisma = getPrismaClient();
  const tokenHash = hashInviteToken(rawToken);

  const result = await prisma.$transaction(async (tx) => {
    const group = await tx.groupOrder.findUnique({
      where: { inviteTokenHash: tokenHash },
      select: {
        id: true,
        hostUserId: true,
        status: true,
        inviteEnabled: true,
        inviteTokenHash: true,
        inviteExpiresAt: true,
        inviteRevokedAt: true,
      },
    });
    if (!group) {
      throw new CommerceError(404, 'NOT_FOUND', 'Invitation link is invalid or no longer active.');
    }

    const inviteCheck = isInviteUsable({
      inviteEnabled: group.inviteEnabled,
      inviteTokenHash: group.inviteTokenHash,
      inviteExpiresAt: group.inviteExpiresAt,
      inviteRevokedAt: group.inviteRevokedAt,
      status: group.status as GroupOrderStatusDto,
    });
    if (!inviteCheck.usable) {
      throw new CommerceError(
        403,
        'FORBIDDEN',
        inviteCheck.reason ?? 'Invitation link cannot be used.',
      );
    }

    const user = await tx.user.findUnique({
      where: { id: userId },
      select: { id: true, fullName: true, email: true },
    });
    if (!user) {
      throw new CommerceError(404, 'NOT_FOUND', 'User account not found.');
    }

    const displayName = buildDisplayName(user.fullName, user.email);
    const existingMember = await tx.groupMember.findUnique({
      where: {
        groupOrderId_userId: {
          groupOrderId: group.id,
          userId,
        },
      },
    });

    let joinedFresh = false;
    if (!existingMember) {
      await tx.groupMember.create({
        data: {
          groupOrderId: group.id,
          userId,
          role: 'PARTICIPANT',
          displayName,
          leftAt: null,
        },
      });
      joinedFresh = true;
    } else if (existingMember.leftAt !== null) {
      await tx.groupMember.update({
        where: { id: existingMember.id },
        data: {
          leftAt: null,
          displayName,
        },
      });
      joinedFresh = true;
    }

    const invalidated = joinedFresh ? await invalidateConfirmationsTx(tx, group.id) : false;
    return { groupId: group.id, displayName, joinedFresh, invalidated };
  });

  if (result.joinedFresh) {
    emitGroupEvent({
      type: 'user_joined',
      groupOrderId: result.groupId,
      timestamp: new Date().toISOString(),
      actorDisplayName: result.displayName,
      summary: `${result.displayName} joined the group order.`,
    });
  }
  if (result.invalidated) {
    emitGroupEvent({
      type: 'confirmation_invalidated',
      groupOrderId: result.groupId,
      timestamp: new Date().toISOString(),
      summary: 'Checkout quote invalidated because group membership changed.',
    });
  }

  return getGroupDetail(userId, result.groupId);
}

export async function upsertGroupItem(
  userId: string,
  groupOrderId: string,
  input: {
    dishId: string;
    quantity: number;
    specialInstructions?: string | null;
  },
): Promise<GroupOrderDetailDto> {
  await ensureGroupOrderSchema();
  const prisma = getPrismaClient();

  const eventInfo = await prisma.$transaction(async (tx) => {
    const group = await tx.groupOrder.findUnique({
      where: { id: groupOrderId },
      include: {
        restaurant: { select: { id: true, name: true, city: true, isOpen: true } },
      },
    });
    if (!group) throw new CommerceError(404, 'NOT_FOUND', 'Group order not found.');
    if (group.status === 'PLACED' || group.status === 'CLOSED') {
      throw new CommerceError(409, 'INVALID_STATE', 'This group order is no longer accepting edits.');
    }

    const member = await tx.groupMember.findUnique({
      where: { groupOrderId_userId: { groupOrderId, userId } },
    });
    if (!member || member.leftAt !== null) {
      throw new CommerceError(403, 'FORBIDDEN', 'You must join this group before modifying items.');
    }

    if (input.quantity === 0) {
      await tx.groupCartItem.deleteMany({
        where: { groupOrderId, memberId: member.id, dishId: input.dishId },
      });
      const invalidated = await invalidateConfirmationsTx(tx, groupOrderId);
      return { displayName: member.displayName, removed: true, dishName: 'item', invalidated };
    }

    const dish = await tx.dish.findUnique({
      where: { id: input.dishId },
      select: {
        id: true,
        restaurantId: true,
        name: true,
        dietaryType: true,
        jainCompatible: true,
        allergens: true,
        price: true,
        isAvailable: true,
      },
    });
    if (!dish) throw new CommerceError(404, 'NOT_FOUND', 'Dish not found.');
    if (dish.restaurantId !== group.restaurantId) {
      throw new CommerceError(
        400,
        'VALIDATION_ERROR',
        `All group items must come from ${group.restaurant.name}.`,
      );
    }
    if (!group.restaurant.isOpen) {
      throw new CommerceError(400, 'RESTAURANT_CLOSED', `${group.restaurant.name} is currently closed.`);
    }

    const profile = await tx.userProfile.findUnique({ where: { userId } });
    if (!profile) throw new CommerceError(404, 'NOT_FOUND', 'User profile not found.');

    const safety = evaluateDishSafety(
      {
        dietaryPreference: profile.dietaryPreference as DietaryPreference,
        allergens: profile.allergens,
        defaultBudget: profile.defaultBudget,
        city: profile.city,
      },
      {
        id: dish.id,
        name: dish.name,
        dietaryType: dish.dietaryType as DietaryPreference,
        jainCompatible: dish.jainCompatible,
        allergens: dish.allergens,
        price: dish.price,
        isAvailable: dish.isAvailable,
      },
    );
    if (!safety.allowed) {
      throw new CommerceError(
        400,
        'SAFETY_VIOLATION',
        safety.violations[0]?.message ?? 'This dish conflicts with your dietary or allergen preferences.',
        { violations: safety.violations },
      );
    }

    await tx.groupCartItem.upsert({
      where: {
        groupOrderId_memberId_dishId: {
          groupOrderId,
          memberId: member.id,
          dishId: dish.id,
        },
      },
      create: {
        groupOrderId,
        memberId: member.id,
        userId,
        dishId: dish.id,
        quantity: input.quantity,
        unitPrice: dish.price,
        specialInstructions: input.specialInstructions?.trim() || null,
      },
      update: {
        quantity: input.quantity,
        unitPrice: dish.price,
        specialInstructions:
          input.specialInstructions !== undefined
            ? input.specialInstructions?.trim() || null
            : undefined,
      },
    });

    const invalidated = await invalidateConfirmationsTx(tx, groupOrderId);
    return { displayName: member.displayName, removed: false, dishName: dish.name, invalidated };
  });

  emitGroupEvent({
    type: 'cart_updated',
    groupOrderId,
    timestamp: new Date().toISOString(),
    actorDisplayName: eventInfo.displayName,
    summary: eventInfo.removed
      ? `${eventInfo.displayName} removed an item.`
      : `${eventInfo.displayName} updated ${eventInfo.dishName}.`,
  });
  if (eventInfo.invalidated) {
    emitGroupEvent({
      type: 'confirmation_invalidated',
      groupOrderId,
      timestamp: new Date().toISOString(),
      summary: 'Checkout quote invalidated because the group cart changed.',
    });
  }

  return getGroupDetail(userId, groupOrderId);
}

export async function updateGroupItem(
  userId: string,
  groupOrderId: string,
  itemId: string,
  input: {
    quantity?: number;
    specialInstructions?: string | null;
  },
): Promise<GroupOrderDetailDto> {
  await ensureGroupOrderSchema();
  const prisma = getPrismaClient();

  const eventInfo = await prisma.$transaction(async (tx) => {
    const group = await tx.groupOrder.findUnique({ where: { id: groupOrderId } });
    if (!group) throw new CommerceError(404, 'NOT_FOUND', 'Group order not found.');
    if (group.status === 'PLACED' || group.status === 'CLOSED') {
      throw new CommerceError(409, 'INVALID_STATE', 'This group order is no longer accepting edits.');
    }

    const member = await tx.groupMember.findUnique({
      where: { groupOrderId_userId: { groupOrderId, userId } },
    });
    if (!member || member.leftAt !== null) {
      throw new CommerceError(403, 'FORBIDDEN', 'You are not an active member of this group.');
    }

    const item = await tx.groupCartItem.findFirst({
      where: { id: itemId, groupOrderId },
      include: { dish: true },
    });
    if (!item) throw new CommerceError(404, 'NOT_FOUND', 'Group cart item not found.');

    // Strict item ownership: even the host cannot alter another participant's selection.
    if (item.userId !== userId || item.memberId !== member.id) {
      throw new CommerceError(
        403,
        'FORBIDDEN',
        'You can only edit your own items in a group order.',
      );
    }

    if (input.quantity === 0) {
      await tx.groupCartItem.delete({ where: { id: item.id } });
    } else {
      await tx.groupCartItem.update({
        where: { id: item.id },
        data: {
          ...(input.quantity !== undefined ? { quantity: input.quantity } : {}),
          unitPrice: item.dish.price,
          ...(input.specialInstructions !== undefined
            ? { specialInstructions: input.specialInstructions?.trim() || null }
            : {}),
        },
      });
    }

    const invalidated = await invalidateConfirmationsTx(tx, groupOrderId);
    return { displayName: member.displayName, dishName: item.dish.name, invalidated };
  });

  emitGroupEvent({
    type: 'cart_updated',
    groupOrderId,
    timestamp: new Date().toISOString(),
    actorDisplayName: eventInfo.displayName,
    summary: `${eventInfo.displayName} updated ${eventInfo.dishName}.`,
  });
  if (eventInfo.invalidated) {
    emitGroupEvent({
      type: 'confirmation_invalidated',
      groupOrderId,
      timestamp: new Date().toISOString(),
      summary: 'Checkout quote invalidated because the group cart changed.',
    });
  }

  return getGroupDetail(userId, groupOrderId);
}

export async function removeGroupItem(
  userId: string,
  groupOrderId: string,
  itemId: string,
): Promise<GroupOrderDetailDto> {
  return updateGroupItem(userId, groupOrderId, itemId, { quantity: 0 });
}

export async function updateMemberBudget(
  userId: string,
  groupOrderId: string,
  contributionBudget: number | null,
): Promise<GroupOrderDetailDto> {
  await ensureGroupOrderSchema();
  const prisma = getPrismaClient();

  const invalidated = await prisma.$transaction(async (tx) => {
    const group = await tx.groupOrder.findUnique({ where: { id: groupOrderId } });
    if (!group) throw new CommerceError(404, 'NOT_FOUND', 'Group order not found.');
    if (group.status === 'PLACED' || group.status === 'CLOSED') {
      throw new CommerceError(409, 'INVALID_STATE', 'This group order can no longer be edited.');
    }
    const member = await tx.groupMember.findUnique({
      where: { groupOrderId_userId: { groupOrderId, userId } },
    });
    if (!member || member.leftAt !== null) {
      throw new CommerceError(403, 'FORBIDDEN', 'You are not an active member of this group.');
    }
    await tx.groupMember.update({
      where: { id: member.id },
      data: { contributionBudget },
    });
    return invalidateConfirmationsTx(tx, groupOrderId);
  });

  if (invalidated) {
    emitGroupEvent({
      type: 'confirmation_invalidated',
      groupOrderId,
      timestamp: new Date().toISOString(),
      summary: 'Checkout quote invalidated because a member updated their budget.',
    });
  }

  return getGroupDetail(userId, groupOrderId);
}

export async function leaveGroup(
  userId: string,
  groupOrderId: string,
): Promise<{ left: true; groupOrderId: string }> {
  await ensureGroupOrderSchema();
  const prisma = getPrismaClient();

  const info = await prisma.$transaction(async (tx) => {
    const group = await tx.groupOrder.findUnique({ where: { id: groupOrderId } });
    if (!group) throw new CommerceError(404, 'NOT_FOUND', 'Group order not found.');
    const member = await tx.groupMember.findUnique({
      where: { groupOrderId_userId: { groupOrderId, userId } },
    });
    if (!member || member.leftAt !== null) {
      throw new CommerceError(403, 'FORBIDDEN', 'You are not an active member of this group.');
    }
    if (member.role === 'HOST') {
      throw new CommerceError(
        400,
        'INVALID_STATE',
        'The host cannot leave the group. Close the group order instead.',
      );
    }
    if (group.status === 'PLACED') {
      throw new CommerceError(409, 'INVALID_STATE', 'Cannot leave a group order that has already been placed.');
    }

    await tx.groupCartItem.deleteMany({
      where: { groupOrderId, memberId: member.id },
    });
    await tx.groupMember.update({
      where: { id: member.id },
      data: { leftAt: new Date() },
    });
    const invalidated = await invalidateConfirmationsTx(tx, groupOrderId);
    return { displayName: member.displayName, invalidated };
  });

  emitGroupEvent({
    type: 'user_left',
    groupOrderId,
    timestamp: new Date().toISOString(),
    actorDisplayName: info.displayName,
    summary: `${info.displayName} left the group order.`,
  });
  if (info.invalidated) {
    emitGroupEvent({
      type: 'confirmation_invalidated',
      groupOrderId,
      timestamp: new Date().toISOString(),
      summary: 'Checkout quote invalidated because a member left.',
    });
  }

  return { left: true, groupOrderId };
}

export async function closeGroupOrder(
  hostUserId: string,
  groupOrderId: string,
): Promise<GroupOrderDetailDto> {
  await ensureGroupOrderSchema();
  const prisma = getPrismaClient();

  await prisma.$transaction(async (tx) => {
    const group = await tx.groupOrder.findUnique({ where: { id: groupOrderId } });
    if (!group) throw new CommerceError(404, 'NOT_FOUND', 'Group order not found.');
    if (group.hostUserId !== hostUserId) {
      throw new CommerceError(403, 'FORBIDDEN', 'Only the host can close this group order.');
    }
    if (group.status === 'PLACED') {
      throw new CommerceError(409, 'INVALID_STATE', 'A placed group order cannot be closed.');
    }
    await invalidateConfirmationsTx(tx, groupOrderId);
    await tx.groupOrder.update({
      where: { id: groupOrderId },
      data: {
        status: 'CLOSED',
        closedAt: new Date(),
        inviteEnabled: false,
        inviteRevokedAt: group.inviteRevokedAt ?? new Date(),
      },
    });
  });

  emitGroupEvent({
    type: 'group_closed',
    groupOrderId,
    timestamp: new Date().toISOString(),
    summary: 'Host closed this group order.',
  });

  return getGroupDetail(hostUserId, groupOrderId);
}

function buildGroupCryptoHashes(
  group: LoadedGroupOrder,
  validation: ReturnType<typeof evaluateGroupSafety>,
) {
  const groupCartHash = computeGroupCartHash({
    groupOrderId: group.id,
    hostUserId: group.hostUserId,
    restaurantId: group.restaurantId,
    items: group.items.map((i) => ({
      memberId: i.memberId,
      userId: i.userId,
      dishId: i.dishId,
      quantity: i.quantity,
      unitPrice: i.dish.price,
    })),
  });
  const allocationsHash = computeGroupAllocationsHash(validation.memberShares);
  const constraintsHash = computeGroupConstraintsHash({
    deliveryCity: group.deliveryCity,
    deliveryAddress: group.deliveryAddress,
    groupBudgetLimit: group.groupBudgetLimit,
    members: group.members.map((m) => ({
      memberId: m.id,
      userId: m.userId,
      contributionBudget: m.contributionBudget,
      dietaryPreference: m.user.profile?.dietaryPreference ?? 'veg',
      allergens: m.user.profile?.allergens ?? [],
      defaultBudget: m.user.profile?.defaultBudget ?? 0,
      city: m.user.profile?.city ?? group.deliveryCity,
    })),
  });
  return { groupCartHash, allocationsHash, constraintsHash };
}

export async function previewGroupOrder(
  hostUserId: string,
  groupOrderId: string,
): Promise<GroupOrderPreviewDto> {
  await ensureGroupOrderSchema();
  const prisma = getPrismaClient();

  return prisma.$transaction(async (tx) => {
    const group = await tx.groupOrder.findUnique({
      where: { id: groupOrderId },
      include: groupDetailInclude,
    });
    if (!group) throw new CommerceError(404, 'NOT_FOUND', 'Group order not found.');
    if (group.hostUserId !== hostUserId) {
      throw new CommerceError(
        403,
        'FORBIDDEN',
        'Only the group host can preview and place the final group order.',
      );
    }
    if (group.status === 'PLACED' || group.status === 'CLOSED') {
      throw new CommerceError(409, 'INVALID_STATE', 'This group order is already placed or closed.');
    }
    if (group.items.length === 0) {
      throw new CommerceError(400, 'VALIDATION_ERROR', 'Add at least one item before previewing checkout.');
    }

    const allocationMembers = buildAllocationMembers(group);
    const validation = evaluateGroupSafety({
      groupCity: group.deliveryCity,
      restaurantName: group.restaurant.name,
      restaurantCity: group.restaurant.city,
      restaurantIsOpen: group.restaurant.isOpen,
      groupBudgetLimit: group.groupBudgetLimit,
      members: allocationMembers,
      deliveryFeeFlat: env.DELIVERY_FEE_FLAT,
      taxRatePercent: env.TAX_RATE_PERCENT,
    });

    if (!validation.allowed) {
      const first = validation.blockingIssues[0];
      throw new CommerceError(
        400,
        first?.code === 'RESTAURANT_CLOSED' ? 'RESTAURANT_CLOSED' : 'SAFETY_VIOLATION',
        first?.message ?? 'Group order failed safety or budget validation.',
        { blockingIssues: validation.blockingIssues },
      );
    }

    const hostMember = group.members.find((m) => m.userId === hostUserId);
    const hostProfile = hostMember?.user.profile;
    const prepTimeMinutes = calculateCartPrepMinutes(
      group.items.map((i) => ({
        prepTimeMinutes: i.dish.prepTimeMinutes,
        quantity: i.quantity,
      })),
    );
    const eta = calculateDeliveryEta({
      restaurantLat: group.restaurant.latitude != null ? Number(group.restaurant.latitude) : null,
      restaurantLng: group.restaurant.longitude != null ? Number(group.restaurant.longitude) : null,
      userCity: group.deliveryCity,
      userLat: hostProfile?.latitude != null ? Number(hostProfile.latitude) : null,
      userLng: hostProfile?.longitude != null ? Number(hostProfile.longitude) : null,
      prepTimeMinutes,
    });

    const { groupCartHash, allocationsHash, constraintsHash } = buildGroupCryptoHashes(group, validation);

    // Invalidate previous unconsumed quotes
    await tx.groupOrderConfirmation.updateMany({
      where: {
        groupOrderId,
        consumedAt: null,
        invalidatedAt: null,
      },
      data: { invalidatedAt: new Date() },
    });

    const confirmationId = crypto.randomBytes(24).toString('base64url');
    const tokenHash = hashSecretToken(confirmationId);
    const requiresHighValueAck = validation.pricing.total > env.HIGH_VALUE_ORDER_THRESHOLD;
    const ttlSeconds = env.CONFIRMATION_TTL_MINUTES * 60;
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
    const expiresAtIso = expiresAt.toISOString();

    const highValueAckToken = requiresHighValueAck
      ? crypto.randomBytes(24).toString('base64url')
      : null;
    const highValueAckHash = highValueAckToken
      ? computeHighValueAckHash({
          token: highValueAckToken,
          userId: hostUserId,
          cartHash: `${groupCartHash}:${allocationsHash}`,
          quotedTotal: validation.pricing.total,
          expiresAtIso,
        })
      : null;

    await tx.groupOrderConfirmation.create({
      data: {
        groupOrderId,
        hostUserId,
        tokenHash,
        groupCartHash,
        allocationsHash,
        constraintsHash,
        quotedTotal: validation.pricing.total,
        hostBudgetLimit: group.groupBudgetLimit,
        requiresHighValueAck,
        highValueAckHash,
        guardrailLog: {
          memberCount: group.members.length,
          itemCount: group.items.reduce((sum, i) => sum + i.quantity, 0),
          requiresHighValueAck,
          sharedPrepDisclaimer: SHARED_PREP_DISCLAIMER,
        },
        expiresAt,
      },
    });

    await tx.groupOrder.update({
      where: { id: groupOrderId },
      data: { status: 'CHECKOUT_READY' },
    });

    return {
      groupOrderId,
      confirmationId,
      expiresAt: expiresAtIso,
      ttlSeconds,
      restaurant: {
        id: group.restaurant.id,
        name: group.restaurant.name,
        city: group.restaurant.city,
      },
      delivery: {
        city: group.deliveryCity,
        address: group.deliveryAddress,
      },
      pricing: validation.pricing,
      groupBudgetLimit: group.groupBudgetLimit,
      memberShares: validation.memberShares.map((s) => ({
        memberId: s.memberId,
        displayName: s.displayName,
        role: s.role,
        itemCount: s.itemCount,
        subtotal: s.subtotal,
        deliveryFeeShare: s.deliveryFeeShare,
        taxShare: s.taxShare,
        totalShare: s.totalShare,
      })),
      eta: {
        distanceKm: eta.distanceKm,
        prepTimeMinutes: eta.prepTimeMinutes,
        travelTimeMinutes: eta.travelTimeMinutes,
        totalEtaMinutes: eta.totalEtaMinutes,
      },
      requiresHighValueAck,
      highValueThreshold: env.HIGH_VALUE_ORDER_THRESHOLD,
      highValueAckToken,
      sharedPrepDisclaimer: SHARED_PREP_DISCLAIMER,
      allergenDisclaimer: ALLERGEN_DISCLAIMER,
    };
  });
}

export async function placeGroupOrder(
  hostUserId: string,
  groupOrderId: string,
  input: {
    confirmationId: string;
    highValueAckToken?: string;
  },
): Promise<{
  group: GroupOrderDetailDto;
  order: {
    id: string;
    orderNumber: string;
    status: OrderStatus;
    total: number;
  };
}> {
  await ensureGroupOrderSchema();
  const prisma = getPrismaClient();
  const tokenHash = hashSecretToken(input.confirmationId);

  const createdOrder = await prisma.$transaction(async (tx) => {
    const group = await tx.groupOrder.findUnique({
      where: { id: groupOrderId },
      include: groupDetailInclude,
    });
    if (!group) throw new CommerceError(404, 'NOT_FOUND', 'Group order not found.');
    if (group.hostUserId !== hostUserId) {
      throw new CommerceError(403, 'FORBIDDEN', 'Only the group host can place the final group order.');
    }
    if (group.status === 'PLACED') {
      throw new CommerceError(409, 'CONFLICT', 'This group order has already been placed.');
    }
    if (group.status === 'CLOSED') {
      throw new CommerceError(409, 'INVALID_STATE', 'This group order has been closed.');
    }

    const confirmation = await tx.groupOrderConfirmation.findUnique({
      where: { tokenHash },
    });
    if (!confirmation || confirmation.groupOrderId !== groupOrderId || confirmation.hostUserId !== hostUserId) {
      throw new CommerceError(
        400,
        'CONFIRMATION_REQUIRED',
        'A valid confirmation token from the group order preview is required.',
      );
    }
    if (confirmation.consumedAt) {
      throw new CommerceError(409, 'CONFLICT', 'This confirmation token has already been used.');
    }
    if (confirmation.invalidatedAt) {
      throw new CommerceError(
        409,
        'CONFIRMATION_REQUIRED',
        'Group cart or membership changed after preview. Please preview again before placing.',
      );
    }
    if (confirmation.expiresAt.getTime() <= Date.now()) {
      throw new CommerceError(
        409,
        'CONFIRMATION_REQUIRED',
        'This confirmation quote has expired. Please preview the group order again.',
      );
    }

    const allocationMembers = buildAllocationMembers(group);
    const validation = evaluateGroupSafety({
      groupCity: group.deliveryCity,
      restaurantName: group.restaurant.name,
      restaurantCity: group.restaurant.city,
      restaurantIsOpen: group.restaurant.isOpen,
      groupBudgetLimit: group.groupBudgetLimit,
      members: allocationMembers,
      deliveryFeeFlat: env.DELIVERY_FEE_FLAT,
      taxRatePercent: env.TAX_RATE_PERCENT,
    });

    if (!validation.allowed) {
      const first = validation.blockingIssues[0];
      throw new CommerceError(
        400,
        first?.code === 'RESTAURANT_CLOSED' ? 'RESTAURANT_CLOSED' : 'SAFETY_VIOLATION',
        first?.message ?? 'Group order failed safety or budget validation.',
        { blockingIssues: validation.blockingIssues },
      );
    }

    const { groupCartHash, allocationsHash, constraintsHash } = buildGroupCryptoHashes(group, validation);
    if (
      confirmation.groupCartHash !== groupCartHash ||
      confirmation.allocationsHash !== allocationsHash ||
      confirmation.constraintsHash !== constraintsHash ||
      confirmation.quotedTotal !== validation.pricing.total
    ) {
      await tx.groupOrderConfirmation.updateMany({
        where: { id: confirmation.id, consumedAt: null },
        data: { invalidatedAt: new Date() },
      });
      throw new CommerceError(
        409,
        'CONFIRMATION_REQUIRED',
        'Group items, allocations, or participant safety profiles changed after preview. Please preview again.',
      );
    }

    if (confirmation.requiresHighValueAck) {
      const ok = verifyHighValueAckToken({
        storedHashHex: confirmation.highValueAckHash,
        candidateToken: input.highValueAckToken,
        userId: hostUserId,
        cartHash: `${groupCartHash}:${allocationsHash}`,
        quotedTotal: confirmation.quotedTotal,
        expiresAtIso: confirmation.expiresAt.toISOString(),
      });
      if (!ok) {
        throw new CommerceError(
          400,
          'HIGH_VALUE_ACK_REQUIRED',
          `This group order exceeds ₹${env.HIGH_VALUE_ORDER_THRESHOLD}. Explicit high-value acknowledgment is required.`,
        );
      }
    }

    // Atomic single-use claim prevents concurrent duplicate placement races
    const claimed = await tx.groupOrderConfirmation.updateMany({
      where: {
        id: confirmation.id,
        consumedAt: null,
        invalidatedAt: null,
      },
      data: {
        consumedAt: new Date(),
      },
    });
    if (claimed.count !== 1) {
      throw new CommerceError(409, 'CONFLICT', 'This group confirmation is already being processed.');
    }

    // Also atomically transition GroupOrder status so two distinct confirmations can't double-place
    const statusClaim = await tx.groupOrder.updateMany({
      where: {
        id: groupOrderId,
        status: { in: ['OPEN', 'CHECKOUT_READY'] },
        placedOrderId: null,
      },
      data: {
        status: 'PLACED',
        inviteEnabled: false,
        inviteRevokedAt: group.inviteRevokedAt ?? new Date(),
      },
    });
    if (statusClaim.count !== 1) {
      throw new CommerceError(409, 'CONFLICT', 'This group order has already been placed.');
    }

    const hostMember = group.members.find((m) => m.userId === hostUserId);
    const hostProfile = hostMember?.user.profile;
    const prepTimeMinutes = calculateCartPrepMinutes(
      group.items.map((i) => ({
        prepTimeMinutes: i.dish.prepTimeMinutes,
        quantity: i.quantity,
      })),
    );
    const eta = calculateDeliveryEta({
      restaurantLat: group.restaurant.latitude != null ? Number(group.restaurant.latitude) : null,
      restaurantLng: group.restaurant.longitude != null ? Number(group.restaurant.longitude) : null,
      userCity: group.deliveryCity,
      userLat: hostProfile?.latitude != null ? Number(hostProfile.latitude) : null,
      userLng: hostProfile?.longitude != null ? Number(hostProfile.longitude) : null,
      prepTimeMinutes,
    });

    const now = new Date();
    const estimatedDeliveryAt = new Date(now.getTime() + eta.totalEtaMinutes * 60 * 1000);
    const nextStatusAt = new Date(now.getTime() + env.ORDER_SIM_INTERVAL_SECONDS * 1000);

    // Aggregate items by dishId for the Order record (preserve exact quantities & totals)
    const groupedItems = new Map<
      string,
      {
        dishId: string;
        dishNameSnapshot: string;
        dietarySnapshot: DietaryPreference;
        jainSnapshot: boolean;
        allergensSnapshot: string[];
        quantity: number;
        unitPrice: number;
        lineTotal: number;
      }
    >();
    for (const item of group.items) {
      const existing = groupedItems.get(item.dishId);
      if (existing) {
        existing.quantity += item.quantity;
        existing.lineTotal += item.dish.price * item.quantity;
      } else {
        groupedItems.set(item.dishId, {
          dishId: item.dishId,
          dishNameSnapshot: item.dish.name,
          dietarySnapshot: item.dish.dietaryType as DietaryPreference,
          jainSnapshot: item.dish.jainCompatible,
          allergensSnapshot: item.dish.allergens,
          quantity: item.quantity,
          unitPrice: item.dish.price,
          lineTotal: item.dish.price * item.quantity,
        });
      }
    }

    const order = await tx.order.create({
      data: {
        orderNumber: generateOrderNumber(),
        userId: hostUserId,
        restaurantId: group.restaurantId,
        status: 'PLACED',
        subtotal: validation.pricing.subtotal,
        deliveryFee: validation.pricing.deliveryFee,
        taxes: validation.pricing.taxes,
        total: validation.pricing.total,
        deliveryCity: group.deliveryCity,
        deliveryAddress: group.deliveryAddress,
        distanceKm: new Prisma.Decimal(eta.distanceKm.toFixed(3)),
        prepTimeMinutes: eta.prepTimeMinutes,
        travelTimeMinutes: eta.travelTimeMinutes,
        estimatedEtaMinutes: eta.totalEtaMinutes,
        estimatedDeliveryAt,
        highValueAcknowledged: confirmation.requiresHighValueAck,
        simIntervalSeconds: env.ORDER_SIM_INTERVAL_SECONDS,
        nextStatusAt,
        placedAt: now,
        items: {
          create: Array.from(groupedItems.values()),
        },
      },
      select: {
        id: true,
        orderNumber: true,
        status: true,
        total: true,
        nextStatusAt: true,
      },
    });

    await tx.groupOrder.update({
      where: { id: groupOrderId },
      data: { placedOrderId: order.id },
    });

    await tx.groupOrderConfirmation.update({
      where: { id: confirmation.id },
      data: { orderId: order.id },
    });

    return order;
  });

  emitOrderStatusEvent({
    orderId: createdOrder.id,
    orderNumber: createdOrder.orderNumber,
    userId: hostUserId,
    status: createdOrder.status as OrderStatus,
    timestamp: new Date().toISOString(),
    note: getStatusNote(createdOrder.status as OrderStatus),
    nextStatusAt: createdOrder.nextStatusAt ? createdOrder.nextStatusAt.toISOString() : null,
    canCancel: true,
  });

  emitGroupEvent({
    type: 'order_placed',
    groupOrderId,
    timestamp: new Date().toISOString(),
    summary: `Host placed the group order (${createdOrder.orderNumber}) for ₹${createdOrder.total}.`,
  });

  const group = await getGroupDetail(hostUserId, groupOrderId);
  return {
    group,
    order: {
      id: createdOrder.id,
      orderNumber: createdOrder.orderNumber,
      status: createdOrder.status as OrderStatus,
      total: createdOrder.total,
    },
  };
}
