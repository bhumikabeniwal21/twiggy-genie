import { z } from 'zod';
import type { DietaryPreference } from '../types/domain.ts';

export const SUPPORTED_DIETS = ['veg', 'nonveg', 'jain', 'eggetarian'] as const;

export const SUPPORTED_CITIES = [
  'Bengaluru',
  'Chennai',
  'Delhi',
  'Hyderabad',
  'Mumbai',
  'Pune',
] as const;

export type SupportedCity = (typeof SUPPORTED_CITIES)[number];

/**
 * Deterministic fallback coordinates derived from the mean latitude/longitude
 * of the 20 official dataset restaurants in each city. Used exclusively for
 * future ETA estimation when an evaluation profile omits coordinates—never
 * presented as a personal street address.
 */
export const CITY_FALLBACK_COORDINATES: Readonly<
  Record<SupportedCity, { latitude: number; longitude: number }>
> = {
  Bengaluru: { latitude: 12.96801, longitude: 77.5871 },
  Chennai: { latitude: 13.06893, longitude: 80.27467 },
  Delhi: { latitude: 28.62248, longitude: 77.21457 },
  Hyderabad: { latitude: 17.38923, longitude: 78.48036 },
  Mumbai: { latitude: 19.05897, longitude: 72.87822 },
  Pune: { latitude: 18.51159, longitude: 73.87447 },
};

const CITY_LOOKUP = new Map<string, SupportedCity>(
  SUPPORTED_CITIES.map((city) => [city.toLowerCase(), city]),
);

const ALLERGEN_ALIASES: Readonly<Record<string, string>> = {
  peanut: 'peanut',
  peanuts: 'peanut',
  groundnut: 'peanut',
  groundnuts: 'peanut',
  dairy: 'dairy',
  milk: 'dairy',
  lactose: 'dairy',
  cheese: 'dairy',
  butter: 'dairy',
  egg: 'egg',
  eggs: 'egg',
  gluten: 'gluten',
  wheat: 'gluten',
  shellfish: 'shellfish',
  shrimp: 'shellfish',
  prawn: 'shellfish',
  prawns: 'shellfish',
  crab: 'shellfish',
  lobster: 'shellfish',
  soy: 'soy',
  soya: 'soy',
  soybean: 'soy',
  soybeans: 'soy',
  tree_nut: 'tree_nut',
  tree_nuts: 'tree_nut',
  treenut: 'tree_nut',
  treenuts: 'tree_nut',
  nut: 'tree_nut',
  nuts: 'tree_nut',
  almond: 'tree_nut',
  almonds: 'tree_nut',
  cashew: 'tree_nut',
  cashews: 'tree_nut',
  walnut: 'tree_nut',
  walnuts: 'tree_nut',
  pistachio: 'tree_nut',
  pistachios: 'tree_nut',
};

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function normalizeCity(raw: string): SupportedCity | null {
  const key = raw.trim().toLowerCase();
  return CITY_LOOKUP.get(key) ?? null;
}

export function normalizeAllergen(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_')
    .replace(/[^a-z0-9_]/g, '');
  if (!cleaned) return '';
  return ALLERGEN_ALIASES[cleaned] ?? cleaned;
}

export function normalizeAllergens(values: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of values) {
    const token = normalizeAllergen(raw);
    if (token && !seen.has(token)) {
      seen.add(token);
      result.push(token);
    }
  }
  return result;
}

export const citySchema = z
  .string()
  .trim()
  .min(1, 'City is required.')
  .transform((val, ctx) => {
    const canonical = normalizeCity(val);
    if (!canonical) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Unsupported city "${val}". Choose one of: ${SUPPORTED_CITIES.join(', ')}.`,
      });
      return z.NEVER;
    }
    return canonical;
  });

export const dietSchema = z.enum(SUPPORTED_DIETS);

export const budgetSchema = z
  .number()
  .int('Budget must be a whole number in rupees.')
  .positive('Budget must be a positive amount.')
  .max(100000, 'Budget exceeds maximum supported limit.');

export const allergensSchema = z
  .array(z.string().trim().min(1).max(60))
  .max(25)
  .default([])
  .transform(normalizeAllergens);

export const optionalCoordinateLat = z.number().min(-90).max(90).nullable().optional();
export const optionalCoordinateLng = z.number().min(-180).max(180).nullable().optional();

export const profilePatchSchema = z
  .object({
    fullName: z.string().trim().min(2, 'Full name must be at least 2 characters.').max(120).optional(),
    city: citySchema.optional(),
    address: z.string().trim().min(5, 'Enter a complete delivery address.').max(300).nullable().optional(),
    latitude: optionalCoordinateLat,
    longitude: optionalCoordinateLng,
    dietaryPreference: dietSchema.optional(),
    allergens: z
      .array(z.string().trim().min(1).max(60))
      .max(25)
      .transform(normalizeAllergens)
      .optional(),
    defaultBudget: budgetSchema.optional(),
  })
  .strict();

export const evalTokenRequestSchema = z
  .object({
    diet: dietSchema,
    allergens: allergensSchema,
    city: citySchema,
    budget: z.coerce
      .number()
      .int('Budget must be a positive integer.')
      .positive('Budget must be a positive amount.')
      .max(100000, 'Budget exceeds maximum supported limit.'),
  })
  .strict();

export function serializeUserProfile(user: {
  id: string;
  email: string;
  fullName: string;
  isEvalUser: boolean;
  profile: {
    city: string;
    address: string | null;
    latitude: { toString(): string } | null;
    longitude: { toString(): string } | null;
    dietaryPreference: DietaryPreference;
    allergens: string[];
    defaultBudget: number;
  } | null;
}) {
  const profile = user.profile;
  const city = (profile?.city ?? 'Bengaluru') as SupportedCity;
  const hasExplicitCoords = profile?.latitude != null && profile?.longitude != null;

  return {
    userId: user.id,
    fullName: user.fullName,
    email: user.email,
    isEvalUser: user.isEvalUser,
    city,
    address: profile?.address ?? null,
    latitude: profile?.latitude != null ? Number(profile.latitude) : null,
    longitude: profile?.longitude != null ? Number(profile.longitude) : null,
    fallbackCoordinates: hasExplicitCoords
      ? null
      : (CITY_FALLBACK_COORDINATES[city] ?? null),
    dietaryPreference: (profile?.dietaryPreference ?? 'veg') as DietaryPreference,
    allergens: profile?.allergens ?? [],
    defaultBudget: profile?.defaultBudget ?? 600,
  };
}
