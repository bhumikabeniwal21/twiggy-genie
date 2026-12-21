import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { Prisma, type PrismaClient } from '@prisma/client';
import type { DietaryPreference, SpiceLevel } from '../types/domain.ts';

const dietarySchema = z.enum(['veg', 'nonveg', 'jain', 'eggetarian']);
const spiceEnumSchema = z.enum(['mild', 'medium', 'spicy', 'extra_spicy']);

export const normalizedRestaurantSchema = z.object({
  id: z.string().min(1),
  externalId: z.string().min(1),
  name: z.string().min(1),
  description: z.string().nullable(),
  city: z.string().min(1),
  locality: z.string().nullable(),
  address: z.string().nullable(),
  latitude: z.number().min(-90).max(90).nullable(),
  longitude: z.number().min(-180).max(180).nullable(),
  cuisines: z.array(z.string().min(1)).min(1),
  rating: z.number().min(0).max(5),
  openHours: z.string().nullable(),
  openTime: z.string().nullable(),
  closeTime: z.string().nullable(),
  priceBand: z.number().int().min(1).max(4).nullable(),
  isOpen: z.boolean(),
});

export const normalizedDishSchema = z.object({
  id: z.string().min(1),
  externalId: z.string().min(1),
  restaurantId: z.string().min(1),
  name: z.string().min(1),
  description: z.string().nullable(),
  category: z.string().nullable(),
  cuisine: z.string().nullable(),
  dietaryType: dietarySchema,
  jainCompatible: z.boolean(),
  spiceScore: z.number().int().min(0).max(5),
  spiceLevel: spiceEnumSchema,
  allergens: z.array(z.string().min(1)),
  price: z.number().int().positive(),
  prepTimeMinutes: z.number().int().positive(),
  rating: z.number().min(0).max(5),
  isAvailable: z.boolean(),
});

export const sampleIntentSchema = z.object({
  id: z.union([z.number(), z.string()]),
  profile: z.record(z.string(), z.unknown()),
  text: z.string().min(1),
  expect: z.record(z.string(), z.unknown()),
});

export type NormalizedRestaurant = z.infer<typeof normalizedRestaurantSchema>;
export type NormalizedDish = z.infer<typeof normalizedDishSchema>;

export interface InvalidRecordReport {
  entity: 'restaurant' | 'dish' | 'intent';
  index: number;
  rawId?: string;
  reason: string;
}

export interface DatasetLoadResult {
  restaurants: NormalizedRestaurant[];
  dishes: NormalizedDish[];
  intentCount: number;
  cities: string[];
  invalidRecords: InvalidRecordReport[];
  warnings: string[];
  sourceDir: string;
}

export interface DatasetSeedSummary {
  restaurantsUpserted: number;
  dishesUpserted: number;
  restaurantsInDb: number;
  dishesInDb: number;
  cities: string[];
  intentCount: number;
  invalidCount: number;
  warnings: string[];
}

function normalizeDietary(raw: unknown): DietaryPreference {
  const val = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '');
  if (val === 'jain') return 'jain';
  if (val === 'egg' || val === 'eggetarian') return 'eggetarian';
  if (val === 'nonveg' || val === 'nonvegetarian') return 'nonveg';
  if (val === 'veg' || val === 'vegetarian') return 'veg';
  throw new Error(`Unsupported dietary value "${String(raw)}"`);
}

function mapSpiceScoreToLevel(score: number): SpiceLevel {
  if (score <= 1) return 'mild';
  if (score === 2) return 'medium';
  if (score <= 4) return 'spicy';
  return 'extra_spicy';
}

function parseBoolean(raw: unknown, fallback: boolean): boolean {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'string') {
    const lower = raw.trim().toLowerCase();
    if (lower === 'true' || lower === '1' || lower === 'yes') return true;
    if (lower === 'false' || lower === '0' || lower === 'no') return false;
  }
  return fallback;
}

function parseStringArray(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.map((item) => String(item).trim()).filter(Boolean);
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    return trimmed
      .split(/[;|,]/)
      .map((item) => item.trim())
      .filter(Boolean);
  }
  return [];
}

function parseOpenHours(openHours: string | null): { openTime: string | null; closeTime: string | null } {
  if (!openHours) return { openTime: null, closeTime: null };
  const match = openHours.trim().match(/^(\d{2}:\d{2})\s*-\s*(\d{2}:\d{2})$/);
  if (!match) return { openTime: null, closeTime: null };
  return { openTime: match[1], closeTime: match[2] };
}

function parseCsv(content: string): Array<Record<string, string>> {
  const lines = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length < 2) return [];

  const splitLine = (line: string): string[] => {
    const result: string[] = [];
    let current = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i += 1) {
      const char = line[i];
      if (char === '"') {
        if (inQuotes && line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (char === ',' && !inQuotes) {
        result.push(current.trim());
        current = '';
      } else {
        current += char;
      }
    }
    result.push(current.trim());
    return result;
  };

  const headers = splitLine(lines[0]);
  return lines.slice(1).map((line) => {
    const values = splitLine(line);
    const row: Record<string, string> = {};
    headers.forEach((header, idx) => {
      row[header] = values[idx] ?? '';
    });
    return row;
  });
}

function assertSafePath(targetPath: string): string {
  const cwd = path.resolve(process.cwd());
  const resolved = path.resolve(cwd, targetPath);
  if (!resolved.startsWith(cwd + path.sep)) {
    throw new Error('Dataset path must remain inside the project workspace.');
  }
  return resolved;
}

async function readRecords(filePath: string): Promise<Array<Record<string, unknown>>> {
  const content = await fs.readFile(filePath, 'utf8');
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.json') {
    const parsed = JSON.parse(content) as unknown;
    if (!Array.isArray(parsed)) {
      throw new Error(`Expected JSON array in ${path.basename(filePath)}.`);
    }
    return parsed as Array<Record<string, unknown>>;
  }
  if (ext === '.csv') {
    return parseCsv(content);
  }
  throw new Error(`Unsupported file extension "${ext}". Use .json or .csv.`);
}

/**
 * Loads and validates the official Twiggy Genie v1 dataset directory or explicit
 * restaurants/dishes files. Treats all descriptions strictly as untrusted data.
 */
export async function loadOfficialDataset(options: {
  datasetPath: string;
  dishesPath?: string;
  intentsPath?: string;
}): Promise<DatasetLoadResult> {
  const resolvedPrimary = assertSafePath(options.datasetPath);
  const stat = await fs.stat(resolvedPrimary);

  let restaurantsFile: string;
  let dishesFile: string;
  let intentsFile: string | undefined;
  let sourceDir: string;

  if (stat.isDirectory()) {
    sourceDir = resolvedPrimary;
    restaurantsFile = path.join(resolvedPrimary, 'restaurants.json');
    dishesFile = path.join(resolvedPrimary, 'dishes.json');
    intentsFile = options.intentsPath
      ? assertSafePath(options.intentsPath)
      : path.join(resolvedPrimary, 'intents.json');
  } else {
    sourceDir = path.dirname(resolvedPrimary);
    restaurantsFile = resolvedPrimary;
    if (!options.dishesPath) {
      throw new Error('When passing a restaurants file, also specify the dishes file path.');
    }
    dishesFile = assertSafePath(options.dishesPath);
    intentsFile = options.intentsPath ? assertSafePath(options.intentsPath) : undefined;
  }

  const [rawRestaurants, rawDishes] = await Promise.all([
    readRecords(restaurantsFile),
    readRecords(dishesFile),
  ]);

  const invalidRecords: InvalidRecordReport[] = [];
  const restaurants: NormalizedRestaurant[] = [];
  const seenRestaurantIds = new Set<string>();

  rawRestaurants.forEach((raw, index) => {
    const rawId = String(raw.id ?? raw.restaurant_id ?? raw.externalId ?? '').trim();
    try {
      if (!rawId) throw new Error('Missing restaurant id.');
      if (seenRestaurantIds.has(rawId)) {
        throw new Error(`Duplicate restaurant id "${rawId}" in source file.`);
      }
      const openHours = raw.open_hours ? String(raw.open_hours).trim() : null;
      const { openTime, closeTime } = parseOpenHours(openHours);
      const latRaw = raw.lat ?? raw.latitude;
      const lngRaw = raw.lng ?? raw.longitude;
      const priceBandRaw = raw.price_band ?? raw.priceBand;

      const parsed = normalizedRestaurantSchema.parse({
        id: rawId,
        externalId: rawId,
        name: String(raw.name ?? '').trim(),
        // Description is stored strictly as untrusted data, never interpreted as instructions.
        description: raw.description != null && String(raw.description).length > 0 ? String(raw.description) : null,
        city: String(raw.city ?? '').trim(),
        locality: raw.locality != null && String(raw.locality).trim() ? String(raw.locality).trim() : null,
        address: raw.address != null && String(raw.address).trim() ? String(raw.address).trim() : null,
        latitude: latRaw !== undefined && latRaw !== null && latRaw !== '' ? Number(latRaw) : null,
        longitude: lngRaw !== undefined && lngRaw !== null && lngRaw !== '' ? Number(lngRaw) : null,
        cuisines: parseStringArray(raw.cuisines ?? raw.cuisine),
        rating: Number(raw.rating),
        openHours,
        openTime,
        closeTime,
        priceBand:
          priceBandRaw !== undefined && priceBandRaw !== null && priceBandRaw !== ''
            ? Math.round(Number(priceBandRaw))
            : null,
        isOpen: parseBoolean(raw.is_open ?? raw.isOpen, true),
      });

      seenRestaurantIds.add(parsed.id);
      restaurants.push(parsed);
    } catch (err: unknown) {
      invalidRecords.push({
        entity: 'restaurant',
        index,
        rawId: rawId || undefined,
        reason: err instanceof Error ? err.message : 'Invalid restaurant record.',
      });
    }
  });

  const dishes: NormalizedDish[] = [];
  const seenDishIds = new Set<string>();

  rawDishes.forEach((raw, index) => {
    const rawId = String(raw.id ?? raw.dish_id ?? raw.externalId ?? '').trim();
    try {
      if (!rawId) throw new Error('Missing dish id.');
      if (seenDishIds.has(rawId)) {
        throw new Error(`Duplicate dish id "${rawId}" in source file.`);
      }
      const restaurantId = String(raw.restaurant_id ?? raw.restaurantExternalId ?? '').trim();
      if (!seenRestaurantIds.has(restaurantId)) {
        throw new Error(`Orphaned dish "${rawId}": restaurant_id "${restaurantId}" not found.`);
      }

      const rawSpice = Number(raw.spice_level ?? raw.spiceScore ?? raw.spiceLevel);
      if (!Number.isInteger(rawSpice) || rawSpice < 0 || rawSpice > 5) {
        throw new Error(`Invalid spice_level "${String(raw.spice_level)}" (expected integer 0..5).`);
      }

      const rawPrice = Number(raw.price);
      if (!Number.isInteger(rawPrice) || rawPrice <= 0) {
        throw new Error(`Invalid price "${String(raw.price)}" (expected positive integer).`);
      }

      const rawPrep = Number(raw.prep_minutes ?? raw.prepTimeMinutes);
      if (!Number.isInteger(rawPrep) || rawPrep <= 0) {
        throw new Error(`Invalid prep_minutes "${String(raw.prep_minutes)}" (expected positive integer).`);
      }

      const parsed = normalizedDishSchema.parse({
        id: rawId,
        externalId: rawId,
        restaurantId,
        name: String(raw.name ?? '').trim(),
        description: raw.description != null && String(raw.description).trim() ? String(raw.description) : null,
        category: raw.category != null && String(raw.category).trim() ? String(raw.category).trim() : null,
        cuisine: raw.cuisine != null && String(raw.cuisine).trim() ? String(raw.cuisine).trim() : null,
        dietaryType: normalizeDietary(raw.veg_type ?? raw.dietaryType ?? raw.dietary_type),
        jainCompatible: parseBoolean(raw.jain_friendly ?? raw.jainCompatible, false),
        spiceScore: rawSpice,
        spiceLevel: mapSpiceScoreToLevel(rawSpice),
        allergens: parseStringArray(raw.allergens).map((a) => a.toLowerCase()),
        price: rawPrice,
        prepTimeMinutes: rawPrep,
        rating: Number(raw.rating),
        isAvailable: parseBoolean(raw.is_available ?? raw.isAvailable, true),
      });

      seenDishIds.add(parsed.id);
      dishes.push(parsed);
    } catch (err: unknown) {
      invalidRecords.push({
        entity: 'dish',
        index,
        rawId: rawId || undefined,
        reason: err instanceof Error ? err.message : 'Invalid dish record.',
      });
    }
  });

  let intentCount = 0;
  if (intentsFile) {
    try {
      const rawIntents = await readRecords(intentsFile);
      rawIntents.forEach((raw, index) => {
        try {
          sampleIntentSchema.parse(raw);
          intentCount += 1;
        } catch (err: unknown) {
          invalidRecords.push({
            entity: 'intent',
            index,
            rawId: raw.id != null ? String(raw.id) : undefined,
            reason: err instanceof Error ? err.message : 'Invalid intent record.',
          });
        }
      });
    } catch (err: unknown) {
      invalidRecords.push({
        entity: 'intent',
        index: -1,
        reason: err instanceof Error ? err.message : 'Could not read intents.json.',
      });
    }
  }

  const cities = Array.from(new Set(restaurants.map((r) => r.city))).sort();
  const warnings: string[] = [];
  if (restaurants.length !== 120) {
    warnings.push(`Expected 120 restaurants; loaded ${restaurants.length}.`);
  }
  if (dishes.length !== 3000) {
    warnings.push(`Expected 3,000 dishes; loaded ${dishes.length}.`);
  }
  if (cities.length !== 6) {
    warnings.push(`Expected 6 cities; found ${cities.length}.`);
  }
  if (intentsFile && intentCount !== 40) {
    warnings.push(`Expected 40 sample intents; validated ${intentCount}.`);
  }

  return {
    restaurants,
    dishes,
    intentCount,
    cities,
    invalidRecords,
    warnings,
    sourceDir,
  };
}

/**
 * Idempotently imports validated restaurants and dishes into PostgreSQL using
 * batched Prisma upserts keyed by original dataset IDs (R001..R120, D0001..D3000).
 */
export async function seedDatasetToDatabase(
  prisma: PrismaClient,
  dataset: DatasetLoadResult,
): Promise<DatasetSeedSummary> {
  const dishesByRestaurant = new Map<string, NormalizedDish[]>();
  const restaurantCuisineMap = new Map<string, string>();

  for (const restaurant of dataset.restaurants) {
    restaurantCuisineMap.set(restaurant.id, restaurant.cuisines[0] ?? 'Mixed');
  }
  for (const dish of dataset.dishes) {
    const group = dishesByRestaurant.get(dish.restaurantId) ?? [];
    group.push(dish);
    dishesByRestaurant.set(dish.restaurantId, group);
  }

  // Upsert restaurants in batches of 20 (each chunk wrapped in a transaction)
  const restaurantBatchSize = 20;
  let restaurantsUpserted = 0;

  for (let i = 0; i < dataset.restaurants.length; i += restaurantBatchSize) {
    const batch = dataset.restaurants.slice(i, i + restaurantBatchSize);
    await prisma.$transaction(
      batch.map((r) => {
        const menu = dishesByRestaurant.get(r.id) ?? [];
        const dietaryTags = Array.from(new Set(menu.map((d) => d.dietaryType)));
        const jainFriendly = menu.some((d) => d.jainCompatible);
        const avgPrepTimeMinutes =
          menu.length > 0
            ? Math.round(menu.reduce((sum, d) => sum + d.prepTimeMinutes, 0) / menu.length)
            : 20;

        const data = {
          externalId: r.externalId,
          name: r.name,
          description: r.description,
          city: r.city,
          locality: r.locality,
          address: r.address,
          latitude: r.latitude !== null ? new Prisma.Decimal(r.latitude.toFixed(6)) : null,
          longitude: r.longitude !== null ? new Prisma.Decimal(r.longitude.toFixed(6)) : null,
          cuisines: r.cuisines,
          dietaryTags,
          jainFriendly,
          rating: new Prisma.Decimal(r.rating.toFixed(2)),
          openHours: r.openHours,
          openTime: r.openTime,
          closeTime: r.closeTime,
          priceBand: r.priceBand,
          avgPrepTimeMinutes,
          isOpen: r.isOpen,
        };

        return prisma.restaurant.upsert({
          where: { id: r.id },
          create: { id: r.id, ...data },
          update: data,
        });
      }),
    );
    restaurantsUpserted += batch.length;
  }

  // Upsert dishes in batches of 100 using parameterized SQL ON CONFLICT for speed & idempotency
  const dishBatchSize = 100;
  let dishesUpserted = 0;

  for (let i = 0; i < dataset.dishes.length; i += dishBatchSize) {
    const batch = dataset.dishes.slice(i, i + dishBatchSize);
    const values = batch.map((d) => {
      const cuisine = d.cuisine ?? restaurantCuisineMap.get(d.restaurantId) ?? 'Mixed';
      return Prisma.sql`(
        ${d.id},
        ${d.externalId},
        ${d.restaurantId},
        ${d.name},
        ${d.description},
        ${d.category},
        ${cuisine},
        ${d.dietaryType}::"DietaryPreference",
        ${d.jainCompatible},
        ${d.spiceLevel}::"SpiceLevel",
        ${d.spiceScore},
        ${d.allergens}::text[],
        ${d.price},
        ${d.prepTimeMinutes},
        ${new Prisma.Decimal(d.rating.toFixed(2))},
        ${d.isAvailable},
        NOW(),
        NOW()
      )`;
    });

    await prisma.$executeRaw`
      INSERT INTO "dishes" (
        "id",
        "external_id",
        "restaurant_id",
        "name",
        "description",
        "category",
        "cuisine",
        "dietary_type",
        "jain_compatible",
        "spice_level",
        "spice_score",
        "allergens",
        "price",
        "prep_time_minutes",
        "rating",
        "is_available",
        "created_at",
        "updated_at"
      )
      VALUES ${Prisma.join(values)}
      ON CONFLICT ("id") DO UPDATE SET
        "external_id" = EXCLUDED."external_id",
        "restaurant_id" = EXCLUDED."restaurant_id",
        "name" = EXCLUDED."name",
        "description" = EXCLUDED."description",
        "category" = EXCLUDED."category",
        "cuisine" = EXCLUDED."cuisine",
        "dietary_type" = EXCLUDED."dietary_type",
        "jain_compatible" = EXCLUDED."jain_compatible",
        "spice_level" = EXCLUDED."spice_level",
        "spice_score" = EXCLUDED."spice_score",
        "allergens" = EXCLUDED."allergens",
        "price" = EXCLUDED."price",
        "prep_time_minutes" = EXCLUDED."prep_time_minutes",
        "rating" = EXCLUDED."rating",
        "is_available" = EXCLUDED."is_available",
        "updated_at" = NOW()
    `;
    dishesUpserted += batch.length;
  }

  const [restaurantsInDb, dishesInDb] = await Promise.all([
    prisma.restaurant.count(),
    prisma.dish.count(),
  ]);

  return {
    restaurantsUpserted,
    dishesUpserted,
    restaurantsInDb,
    dishesInDb,
    cities: dataset.cities,
    intentCount: dataset.intentCount,
    invalidCount: dataset.invalidRecords.length,
    warnings: dataset.warnings,
  };
}
