import crypto from 'node:crypto';
import {
  evaluateDishSafety,
  type SafetyDish,
  type SafetyProfile,
} from '../guardrails/safetyPolicy.ts';
import { normalizeCity } from '../profiles/validation.ts';

export const SHARED_PREP_DISCLAIMER =
  'Shared food preparation and cross-contact cannot be guaranteed allergen-free. Group orders are prepared together by the restaurant kitchen.';

export const GROUP_INVITE_TTL_HOURS = 24;

export interface GroupAllocationInputMember {
  memberId: string;
  userId: string;
  role: 'HOST' | 'PARTICIPANT';
  displayName: string;
  contributionBudget: number | null;
  profile: SafetyProfile;
  items: Array<{
    itemId: string;
    dishId: string;
    quantity: number;
    dish: SafetyDish;
  }>;
}

export interface GroupMemberCostShare {
  memberId: string;
  userId: string;
  displayName: string;
  role: 'HOST' | 'PARTICIPANT';
  itemCount: number;
  subtotal: number;
  deliveryFeeShare: number;
  taxShare: number;
  totalShare: number;
  effectiveBudgetLimit: number;
  withinBudget: boolean;
  safetyAllowed: boolean;
  violationCount: number;
  /** Safe high-level message without leaking another user's medical diet/allergen list. */
  hostSafeNotice: string | null;
  /** Detailed violations returned strictly to the item owner themselves. */
  selfViolationMessages: string[];
}

export interface GroupValidationSummary {
  allowed: boolean;
  pricing: {
    subtotal: number;
    deliveryFee: number;
    taxes: number;
    total: number;
  };
  groupBudgetLimit: number | null;
  withinGroupBudget: boolean;
  memberShares: GroupMemberCostShare[];
  blockingIssues: Array<{
    code: string;
    memberId?: string;
    displayName?: string;
    message: string;
  }>;
}

export function generateInviteToken(): string {
  return crypto.randomBytes(24).toString('base64url');
}

export function hashInviteToken(token: string): string {
  return crypto.createHash('sha256').update(`twiggy-group-invite-v1:${token.trim()}`).digest('hex');
}

export function isInviteUsable(input: {
  inviteEnabled: boolean;
  inviteTokenHash: string | null;
  inviteExpiresAt: Date | null;
  inviteRevokedAt: Date | null;
  status: 'OPEN' | 'CHECKOUT_READY' | 'PLACED' | 'CLOSED';
  nowMs?: number;
}): { usable: boolean; reason?: string } {
  const nowMs = input.nowMs ?? Date.now();
  if (input.status === 'PLACED' || input.status === 'CLOSED') {
    return { usable: false, reason: 'This group order is no longer accepting new members.' };
  }
  if (!input.inviteEnabled || !input.inviteTokenHash) {
    return { usable: false, reason: 'Invitations are currently paused for this group.' };
  }
  if (input.inviteRevokedAt) {
    return { usable: false, reason: 'This invitation link has been revoked.' };
  }
  if (!input.inviteExpiresAt || input.inviteExpiresAt.getTime() <= nowMs) {
    return { usable: false, reason: 'This invitation link has expired.' };
  }
  return { usable: true };
}

/**
 * Deterministic integer rupee split so member shares ALWAYS sum exactly to
 * the server-calculated group `total` (zero rounding drift).
 */
export function allocateGroupShares(input: {
  members: GroupAllocationInputMember[];
  deliveryFeeFlat: number;
  taxRatePercent: number;
}): {
  pricing: { subtotal: number; deliveryFee: number; taxes: number; total: number };
  byMemberId: Map<
    string,
    { subtotal: number; deliveryFeeShare: number; taxShare: number; totalShare: number }
  >;
} {
  const byMemberId = new Map<
    string,
    { subtotal: number; deliveryFeeShare: number; taxShare: number; totalShare: number }
  >();

  let totalSubtotal = 0;
  const orderingMembers: Array<{ memberId: string; role: 'HOST' | 'PARTICIPANT'; subtotal: number }> = [];

  for (const m of input.members) {
    const subtotal = m.items.reduce((sum, item) => sum + item.dish.price * item.quantity, 0);
    totalSubtotal += subtotal;
    byMemberId.set(m.memberId, {
      subtotal,
      deliveryFeeShare: 0,
      taxShare: 0,
      totalShare: 0,
    });
    if (subtotal > 0) {
      orderingMembers.push({ memberId: m.memberId, role: m.role, subtotal });
    }
  }

  if (totalSubtotal <= 0 || orderingMembers.length === 0) {
    return {
      pricing: { subtotal: 0, deliveryFee: 0, taxes: 0, total: 0 },
      byMemberId,
    };
  }

  const deliveryFee = input.deliveryFeeFlat;
  const taxes = Math.round((totalSubtotal * input.taxRatePercent) / 100);
  const total = totalSubtotal + deliveryFee + taxes;

  // Split delivery fee evenly across ordering members; remainder goes to HOST (or first ordering member).
  const sortedOrdering = [...orderingMembers].sort((a, b) => {
    if (a.role !== b.role) return a.role === 'HOST' ? -1 : 1;
    return a.memberId.localeCompare(b.memberId);
  });

  const baseFee = Math.floor(deliveryFee / sortedOrdering.length);
  let feeRemainder = deliveryFee - baseFee * sortedOrdering.length;
  for (const om of sortedOrdering) {
    const entry = byMemberId.get(om.memberId)!;
    const share = baseFee + (feeRemainder > 0 ? 1 : 0);
    if (feeRemainder > 0) feeRemainder -= 1;
    entry.deliveryFeeShare = share;
  }

  // Split tax proportionally to each member's subtotal using largest-remainder balancing.
  const exactTax = sortedOrdering.map((om) => {
    const raw = (taxes * om.subtotal) / totalSubtotal;
    const floored = Math.floor(raw);
    return {
      memberId: om.memberId,
      floored,
      fraction: raw - floored,
    };
  });
  let taxRemainder = taxes - exactTax.reduce((sum, x) => sum + x.floored, 0);
  const byRemainder = [...exactTax].sort(
    (a, b) => b.fraction - a.fraction || a.memberId.localeCompare(b.memberId),
  );
  for (const x of byRemainder) {
    const entry = byMemberId.get(x.memberId)!;
    const share = x.floored + (taxRemainder > 0 ? 1 : 0);
    if (taxRemainder > 0) taxRemainder -= 1;
    entry.taxShare = share;
  }

  for (const om of sortedOrdering) {
    const entry = byMemberId.get(om.memberId)!;
    entry.totalShare = entry.subtotal + entry.deliveryFeeShare + entry.taxShare;
  }

  return {
    pricing: { subtotal: totalSubtotal, deliveryFee, taxes, total },
    byMemberId,
  };
}

/**
 * Revalidates EVERY participant's dishes strictly against THAT participant's
 * own current dietary/allergen profile and individual contribution budget, plus
 * restaurant open status, city compatibility, and the host's group spending cap.
 * Never silently discards or modifies participant items.
 */
export function evaluateGroupSafety(input: {
  groupCity: string;
  restaurantName: string;
  restaurantCity: string;
  restaurantIsOpen: boolean;
  groupBudgetLimit: number | null;
  members: GroupAllocationInputMember[];
  deliveryFeeFlat: number;
  taxRatePercent: number;
}): GroupValidationSummary {
  const { pricing, byMemberId } = allocateGroupShares({
    members: input.members,
    deliveryFeeFlat: input.deliveryFeeFlat,
    taxRatePercent: input.taxRatePercent,
  });

  const blockingIssues: GroupValidationSummary['blockingIssues'] = [];
  const restNorm = normalizeCity(input.restaurantCity) ?? input.restaurantCity.trim().toLowerCase();
  const groupNorm = normalizeCity(input.groupCity) ?? input.groupCity.trim().toLowerCase();

  if (!input.restaurantIsOpen) {
    blockingIssues.push({
      code: 'RESTAURANT_CLOSED',
      message: `${input.restaurantName} is currently closed and cannot accept group orders.`,
    });
  }

  if (restNorm !== groupNorm) {
    blockingIssues.push({
      code: 'CITY_MISMATCH',
      message: `${input.restaurantName} is in ${input.restaurantCity}, which does not deliver to ${input.groupCity}.`,
    });
  }

  const memberShares: GroupMemberCostShare[] = [];

  for (const m of input.members) {
    const share = byMemberId.get(m.memberId) ?? {
      subtotal: 0,
      deliveryFeeShare: 0,
      taxShare: 0,
      totalShare: 0,
    };

    const effectiveBudgetLimit =
      m.contributionBudget != null && m.contributionBudget > 0 && m.profile.defaultBudget > 0
        ? Math.min(m.contributionBudget, m.profile.defaultBudget)
        : m.profile.defaultBudget > 0
          ? m.profile.defaultBudget
          : (m.contributionBudget ?? 0);

    const selfViolations: string[] = [];

    // Check member delivery city compatibility when they have items
    if (m.items.length > 0 && m.profile.city) {
      const mCityNorm = normalizeCity(m.profile.city) ?? m.profile.city.trim().toLowerCase();
      if (mCityNorm !== groupNorm) {
        selfViolations.push(
          `Your profile delivery city (${m.profile.city}) does not match this group's delivery city (${input.groupCity}).`,
        );
        blockingIssues.push({
          code: 'MEMBER_CITY_MISMATCH',
          memberId: m.memberId,
          displayName: m.displayName,
          message: `${m.displayName}'s delivery city does not match ${input.groupCity}.`,
        });
      }
    }

    for (const item of m.items) {
      const dishSafety = evaluateDishSafety(m.profile, item.dish);
      if (!dishSafety.allowed) {
        for (const v of dishSafety.violations) {
          selfViolations.push(v.message);
        }
      }
    }

    const withinBudget =
      share.totalShare === 0 ||
      effectiveBudgetLimit <= 0 ||
      share.totalShare <= effectiveBudgetLimit;

    if (!withinBudget) {
      selfViolations.push(
        `Your share (₹${share.totalShare} incl. fee & tax share) exceeds your budget limit (₹${effectiveBudgetLimit}).`,
      );
      blockingIssues.push({
        code: 'MEMBER_BUDGET_EXCEEDED',
        memberId: m.memberId,
        displayName: m.displayName,
        message: `${m.displayName}'s share exceeds their configured budget limit.`,
      });
    }

    const safetyAllowed = selfViolations.length === 0;
    const hasDishSafetyFailure = m.items.some((item) => !evaluateDishSafety(m.profile, item.dish).allowed);
    if (hasDishSafetyFailure) {
      blockingIssues.push({
        code: 'MEMBER_SAFETY_VIOLATION',
        memberId: m.memberId,
        displayName: m.displayName,
        message: `${m.displayName}'s selected items conflict with their saved safety preferences. They must update their items before checkout.`,
      });
    }

    memberShares.push({
      memberId: m.memberId,
      userId: m.userId,
      displayName: m.displayName,
      role: m.role,
      itemCount: m.items.reduce((sum, item) => sum + item.quantity, 0),
      subtotal: share.subtotal,
      deliveryFeeShare: share.deliveryFeeShare,
      taxShare: share.taxShare,
      totalShare: share.totalShare,
      effectiveBudgetLimit,
      withinBudget,
      safetyAllowed,
      violationCount: selfViolations.length,
      hostSafeNotice: safetyAllowed
        ? null
        : `${m.displayName} needs to update their items to satisfy their current safety or budget settings.`,
      selfViolationMessages: selfViolations,
    });
  }

  const withinGroupBudget =
    input.groupBudgetLimit == null ||
    input.groupBudgetLimit <= 0 ||
    pricing.total <= input.groupBudgetLimit;

  if (!withinGroupBudget) {
    blockingIssues.push({
      code: 'GROUP_BUDGET_EXCEEDED',
      message: `Group payable total (₹${pricing.total}) exceeds the host's group spending limit (₹${input.groupBudgetLimit}).`,
    });
  }

  return {
    allowed: pricing.subtotal > 0 && blockingIssues.length === 0,
    pricing,
    groupBudgetLimit: input.groupBudgetLimit,
    withinGroupBudget,
    memberShares,
    blockingIssues,
  };
}

export function computeGroupCartHash(input: {
  groupOrderId: string;
  hostUserId: string;
  restaurantId: string;
  items: Array<{ memberId: string; userId: string; dishId: string; quantity: number; unitPrice: number }>;
}): string {
  const canonical = JSON.stringify({
    purpose: 'twiggy-group-cart-v1',
    groupOrderId: input.groupOrderId,
    hostUserId: input.hostUserId,
    restaurantId: input.restaurantId,
    items: [...input.items]
      .sort((a, b) =>
        a.memberId.localeCompare(b.memberId) || a.dishId.localeCompare(b.dishId),
      )
      .map((i) => ({
        memberId: i.memberId,
        userId: i.userId,
        dishId: i.dishId,
        quantity: i.quantity,
        unitPrice: i.unitPrice,
      })),
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

export function computeGroupAllocationsHash(
  shares: Array<{
    memberId: string;
    subtotal: number;
    deliveryFeeShare: number;
    taxShare: number;
    totalShare: number;
  }>,
): string {
  const canonical = JSON.stringify({
    purpose: 'twiggy-group-allocations-v1',
    shares: [...shares]
      .sort((a, b) => a.memberId.localeCompare(b.memberId))
      .map((s) => ({
        memberId: s.memberId,
        subtotal: s.subtotal,
        deliveryFeeShare: s.deliveryFeeShare,
        taxShare: s.taxShare,
        totalShare: s.totalShare,
      })),
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

export function computeGroupConstraintsHash(input: {
  deliveryCity: string;
  deliveryAddress: string | null;
  groupBudgetLimit: number | null;
  members: Array<{
    memberId: string;
    userId: string;
    contributionBudget: number | null;
    dietaryPreference: string;
    allergens: string[];
    defaultBudget: number;
    city: string;
  }>;
}): string {
  const canonical = JSON.stringify({
    purpose: 'twiggy-group-constraints-v1',
    deliveryCity: input.deliveryCity,
    deliveryAddress: input.deliveryAddress,
    groupBudgetLimit: input.groupBudgetLimit,
    members: [...input.members]
      .sort((a, b) => a.memberId.localeCompare(b.memberId))
      .map((m) => ({
        memberId: m.memberId,
        userId: m.userId,
        contributionBudget: m.contributionBudget,
        dietaryPreference: m.dietaryPreference,
        allergens: [...m.allergens].map((a) => a.trim().toLowerCase()).sort(),
        defaultBudget: m.defaultBudget,
        city: m.city,
      })),
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}
