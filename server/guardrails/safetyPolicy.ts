import crypto from 'node:crypto';
import type { DietaryPreference } from '../types/domain.ts';
import { normalizeAllergen } from '../profiles/validation.ts';

export const ALLERGEN_DISCLAIMER =
  'Allergen information is sourced from structured restaurant catalog tags and is not a medical guarantee of zero cross-contact. Verify severe allergies directly with the restaurant.';

export interface SafetyProfile {
  dietaryPreference: DietaryPreference;
  allergens: string[];
  defaultBudget: number;
  city?: string;
  address?: string | null;
  latitude?: number | null;
  longitude?: number | null;
}

export interface SafetyDish {
  id: string;
  name: string;
  dietaryType: DietaryPreference;
  jainCompatible: boolean;
  allergens: unknown;
  price: number;
  isAvailable: boolean;
}

export interface SafetyViolation {
  code:
    | 'DISH_UNAVAILABLE'
    | 'DIETARY_MISMATCH'
    | 'JAIN_INCOMPATIBLE'
    | 'ALLERGEN_CONFLICT'
    | 'ALLERGEN_INFO_MISSING'
    | 'BUDGET_EXCEEDED'
    | 'BUDGET_INCREASE_FORBIDDEN'
    | 'CONFIRMATION_EXPIRED'
    | 'CONFIRMATION_CONSUMED'
    | 'CONFIRMATION_INVALIDATED'
    | 'CONFIRMATION_CART_MISMATCH'
    | 'CONFIRMATION_PROFILE_MISMATCH'
    | 'CONFIRMATION_TOTAL_MISMATCH';
  message: string;
  dishId?: string;
}

export interface SafetyCheckResult {
  allowed: boolean;
  violations: SafetyViolation[];
}

const DIET_STRICTNESS_RANK: Readonly<Record<DietaryPreference, number>> = {
  nonveg: 0,
  eggetarian: 1,
  veg: 2,
  jain: 3,
};

const UNRELIABLE_ALLERGEN_SENTINELS = new Set([
  'unknown',
  'unverified',
  'tbd',
  'na',
  'n_a',
  'unspecified',
  'missing',
  'pending',
  'none_verified',
]);

/**
 * Request-level dietary filter may tighten safety constraints, never weaken them.
 */
export function resolveStrictestDiet(
  profileDiet: DietaryPreference,
  requestedDiet?: DietaryPreference,
  jainOnly?: boolean,
): DietaryPreference {
  if (jainOnly) return 'jain';
  if (!requestedDiet) return profileDiet;
  return DIET_STRICTNESS_RANK[requestedDiet] > DIET_STRICTNESS_RANK[profileDiet]
    ? requestedDiet
    : profileDiet;
}

/**
 * Request-level allergens may add restrictions, never remove stored profile allergens.
 */
export function mergeAllergens(profileAllergens: string[], extraAllergens: string[] = []): string[] {
  const merged = new Set<string>();
  for (const a of profileAllergens) {
    const token = normalizeAllergen(a);
    if (token) merged.add(token);
  }
  for (const a of extraAllergens) {
    const token = normalizeAllergen(a);
    if (token) merged.add(token);
  }
  return Array.from(merged).sort();
}

/**
 * Distinguishes default profile budget from a tighter request-specific budget.
 * Never silently raises a user's stored budget limit.
 */
export function resolveEffectiveBudget(
  defaultBudget: number,
  requestedBudget?: number | null,
  options?: { rejectHigher?: boolean },
): {
  effectiveBudget: number;
  source: 'profile_default' | 'request_tightened';
  violation?: SafetyViolation;
} {
  if (requestedBudget === undefined || requestedBudget === null) {
    return { effectiveBudget: defaultBudget, source: 'profile_default' };
  }
  if (!Number.isFinite(requestedBudget) || requestedBudget <= 0) {
    return {
      effectiveBudget: defaultBudget,
      source: 'profile_default',
      violation: {
        code: 'BUDGET_INCREASE_FORBIDDEN',
        message: 'Requested budget must be a positive amount.',
      },
    };
  }
  if (defaultBudget > 0 && requestedBudget > defaultBudget) {
    if (options?.rejectHigher) {
      return {
        effectiveBudget: defaultBudget,
        source: 'profile_default',
        violation: {
          code: 'BUDGET_INCREASE_FORBIDDEN',
          message: `Order-specific budget (₹${requestedBudget}) cannot exceed your saved profile budget (₹${defaultBudget}). Update your profile explicitly to raise your limit.`,
        },
      };
    }
    return { effectiveBudget: defaultBudget, source: 'profile_default' };
  }
  return { effectiveBudget: Math.floor(requestedBudget), source: 'request_tightened' };
}

export function getAllowedDishTypes(diet: DietaryPreference): DietaryPreference[] {
  if (diet === 'nonveg') return ['nonveg', 'eggetarian', 'veg', 'jain'];
  if (diet === 'eggetarian') return ['eggetarian', 'veg', 'jain'];
  if (diet === 'veg') return ['veg', 'jain'];
  return ['veg', 'jain'];
}

function isDietaryAllowed(
  userPref: DietaryPreference,
  dishType: DietaryPreference,
  jainCompatible: boolean,
): {
  allowed: boolean;
  code?: 'DIETARY_MISMATCH' | 'JAIN_INCOMPATIBLE';
  reason?: string;
} {
  if (userPref === 'nonveg') {
    return { allowed: true };
  }
  if (userPref === 'eggetarian') {
    if (dishType === 'nonveg') {
      return {
        allowed: false,
        code: 'DIETARY_MISMATCH',
        reason: 'Non-vegetarian dishes are blocked for eggetarian profiles.',
      };
    }
    return { allowed: true };
  }
  if (userPref === 'veg') {
    if (dishType === 'nonveg' || dishType === 'eggetarian') {
      return {
        allowed: false,
        code: 'DIETARY_MISMATCH',
        reason: 'Only vegetarian or Jain dishes are allowed for veg profiles.',
      };
    }
    return { allowed: true };
  }
  // userPref === 'jain'
  if (dishType === 'nonveg' || dishType === 'eggetarian') {
    return {
      allowed: false,
      code: 'DIETARY_MISMATCH',
      reason: 'Non-vegetarian and egg dishes are blocked for Jain profiles.',
    };
  }
  if (jainCompatible !== true) {
    return {
      allowed: false,
      code: 'JAIN_INCOMPATIBLE',
      reason: 'This dish is not marked Jain-compatible.',
    };
  }
  return { allowed: true };
}

/**
 * Enforces hard server-side safety rules for a single dish.
 * Missing or unreliable allergen metadata is conservatively rejected whenever
 * the user has any declared allergen restriction.
 */
export function evaluateDishSafety(profile: SafetyProfile, dish: SafetyDish): SafetyCheckResult {
  const violations: SafetyViolation[] = [];

  if (!dish.isAvailable) {
    violations.push({
      code: 'DISH_UNAVAILABLE',
      dishId: dish.id,
      message: `${dish.name} is currently unavailable.`,
    });
  }

  const dietary = isDietaryAllowed(profile.dietaryPreference, dish.dietaryType, dish.jainCompatible);
  if (!dietary.allowed && dietary.code) {
    violations.push({
      code: dietary.code,
      dishId: dish.id,
      message: `${dish.name}: ${dietary.reason}`,
    });
  }

  // Map normalized allergen token -> original user-declared labels so alias matches are explained clearly
  const declaredByToken = new Map<string, Set<string>>();
  for (const raw of profile.allergens) {
    const token = normalizeAllergen(raw);
    if (!token) continue;
    const label = raw.trim().toLowerCase();
    const labels = declaredByToken.get(token) ?? new Set<string>();
    labels.add(label || token);
    declaredByToken.set(token, labels);
  }

  if (declaredByToken.size > 0) {
    if (!Array.isArray(dish.allergens)) {
      violations.push({
        code: 'ALLERGEN_INFO_MISSING',
        dishId: dish.id,
        message: `${dish.name} is missing structured allergen metadata and cannot be safely approved.`,
      });
    } else {
      let unreliableEntryFound = false;
      const matchDescriptions: string[] = [];

      for (const rawAllergen of dish.allergens) {
        if (typeof rawAllergen !== 'string' || !rawAllergen.trim()) {
          unreliableEntryFound = true;
          continue;
        }
        const normalizedDishToken = normalizeAllergen(rawAllergen);
        if (!normalizedDishToken || UNRELIABLE_ALLERGEN_SENTINELS.has(normalizedDishToken)) {
          unreliableEntryFound = true;
          continue;
        }
        const userLabels = declaredByToken.get(normalizedDishToken);
        if (userLabels) {
          const declaredList = Array.from(userLabels).join('/');
          if (declaredList !== normalizedDishToken) {
            matchDescriptions.push(`${normalizedDishToken} (matches declared "${declaredList}")`);
          } else {
            matchDescriptions.push(normalizedDishToken);
          }
        }
      }

      if (matchDescriptions.length > 0) {
        violations.push({
          code: 'ALLERGEN_CONFLICT',
          dishId: dish.id,
          message: `${dish.name} contains restricted allergen(s): ${matchDescriptions.join(', ')}.`,
        });
      }
      if (unreliableEntryFound) {
        violations.push({
          code: 'ALLERGEN_INFO_MISSING',
          dishId: dish.id,
          message: `${dish.name} contains incomplete or unreliable allergen metadata and cannot be safely approved.`,
        });
      }
    }
  }

  return {
    allowed: violations.length === 0,
    violations,
  };
}

export function evaluateCartSafety(
  profile: SafetyProfile,
  items: Array<{ quantity: number; dish: SafetyDish }>,
  deliveryFee: number,
  taxes: number,
  overrideBudgetLimit?: number | null,
): SafetyCheckResult & { subtotal: number; total: number; effectiveBudget: number } {
  const violations: SafetyViolation[] = [];
  let subtotal = 0;

  for (const item of items) {
    const check = evaluateDishSafety(profile, item.dish);
    violations.push(...check.violations);
    subtotal += item.dish.price * item.quantity;
  }

  const budgetResolution = resolveEffectiveBudget(profile.defaultBudget, overrideBudgetLimit, {
    rejectHigher: true,
  });
  if (budgetResolution.violation) {
    violations.push(budgetResolution.violation);
  }

  const total = subtotal + deliveryFee + taxes;
  if (budgetResolution.effectiveBudget > 0 && total > budgetResolution.effectiveBudget) {
    violations.push({
      code: 'BUDGET_EXCEEDED',
      message: `Order total (₹${total}) exceeds your configured budget limit (₹${budgetResolution.effectiveBudget}).`,
    });
  }

  return {
    allowed: violations.length === 0,
    violations,
    subtotal,
    total,
    effectiveBudget: budgetResolution.effectiveBudget,
  };
}

export function hashSecretToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

/**
 * Cryptographically binds a high-value acknowledgement token to the authenticated
 * user, exact cart hash, final payable total, and exact confirmation expiry.
 */
export function computeHighValueAckHash(input: {
  token: string;
  userId: string;
  cartHash: string;
  quotedTotal: number;
  expiresAtIso: string;
}): string {
  const canonical = JSON.stringify({
    purpose: 'twiggy-high-value-ack-v1',
    token: input.token,
    userId: input.userId,
    cartHash: input.cartHash,
    quotedTotal: input.quotedTotal,
    expiresAt: input.expiresAtIso,
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

export function verifyHighValueAckToken(input: {
  storedHashHex: string | null | undefined;
  candidateToken: string | null | undefined;
  userId: string;
  cartHash: string;
  quotedTotal: number;
  expiresAtIso: string;
}): boolean {
  if (!input.storedHashHex || !input.candidateToken || input.candidateToken.trim().length < 16) {
    return false;
  }
  const candidateHex = computeHighValueAckHash({
    token: input.candidateToken.trim(),
    userId: input.userId,
    cartHash: input.cartHash,
    quotedTotal: input.quotedTotal,
    expiresAtIso: input.expiresAtIso,
  });
  const a = Buffer.from(input.storedHashHex, 'hex');
  const b = Buffer.from(candidateHex, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function computeCartHash(
  userId: string,
  restaurantId: string,
  items: Array<{ dishId: string; quantity: number; unitPrice: number }>,
): string {
  const canonical = JSON.stringify({
    userId,
    restaurantId,
    items: [...items]
      .sort((a, b) => a.dishId.localeCompare(b.dishId))
      .map((item) => ({
        dishId: item.dishId,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
      })),
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

export function computeProfileHash(profile: SafetyProfile): string {
  const canonical = JSON.stringify({
    dietaryPreference: profile.dietaryPreference,
    allergens: [...profile.allergens].map(normalizeAllergen).filter(Boolean).sort(),
    defaultBudget: profile.defaultBudget,
    city: profile.city ?? null,
    address: profile.address ?? null,
    latitude: profile.latitude ?? null,
    longitude: profile.longitude ?? null,
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

export function verifyOrderConfirmation(input: {
  expectedCartHash: string;
  storedCartHash: string;
  expectedProfileHash?: string;
  storedProfileHash?: string | null;
  expiresAt: Date;
  consumedAt: Date | null;
  invalidatedAt?: Date | null;
  quotedTotal: number;
  currentTotal: number;
}): SafetyCheckResult {
  const violations: SafetyViolation[] = [];

  if (input.consumedAt) {
    violations.push({
      code: 'CONFIRMATION_CONSUMED',
      message: 'This order confirmation ID has already been used.',
    });
  }
  if (input.invalidatedAt) {
    violations.push({
      code: 'CONFIRMATION_INVALIDATED',
      message: 'This order confirmation was invalidated by a cart or profile change. Run preview again.',
    });
  }
  if (input.expiresAt.getTime() < Date.now()) {
    violations.push({
      code: 'CONFIRMATION_EXPIRED',
      message: 'Order confirmation quote expired. Run preview again.',
    });
  }
  if (input.expectedCartHash !== input.storedCartHash) {
    violations.push({
      code: 'CONFIRMATION_CART_MISMATCH',
      message: 'Cart contents or prices changed since preview. Re-confirm before placing.',
    });
  }
  // Fail closed when profile hash binding is requested but missing in stored confirmation
  if (input.expectedProfileHash) {
    if (!input.storedProfileHash || input.expectedProfileHash !== input.storedProfileHash) {
      violations.push({
        code: 'CONFIRMATION_PROFILE_MISMATCH',
        message: 'Your safety profile or budget changed since preview. Re-confirm before placing.',
      });
    }
  }
  if (input.quotedTotal !== input.currentTotal) {
    violations.push({
      code: 'CONFIRMATION_TOTAL_MISMATCH',
      message: 'Quoted total does not match the current server-calculated total.',
    });
  }

  return {
    allowed: violations.length === 0,
    violations,
  };
}
