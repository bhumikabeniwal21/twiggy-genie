/**
 * Twiggy Genie — Official Dataset Seeding Script (Idempotent)
 *
 * Usage:
 *   npm run db:seed
 *   npm run db:seed -- ./data/raw/twiggy_genie_v1
 *   npm run db:seed -- ./data/raw/twiggy_genie_v1/restaurants.csv ./data/raw/twiggy_genie_v1/dishes.csv
 *
 * Security notes:
 * - Reads DATABASE_URL exclusively from server environment / gitignored .env.
 * - Never prints or logs connection strings or credentials.
 * - Treats restaurant/menu descriptions strictly as untrusted data.
 */
import 'dotenv/config';
import { getPrismaClient } from '../server/db/client.ts';
import {
  loadOfficialDataset,
  seedDatasetToDatabase,
} from '../server/db/datasetImporter.ts';

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const datasetPath = args[0] || process.env.DATASET_PATH || './data/raw/twiggy_genie_v1';
  const dishesPath = args[1] || process.env.DISHES_DATASET_PATH || undefined;
  const intentsPath = args[2] || './tests/evals/intents.json';

  const dataset = await loadOfficialDataset({
    datasetPath,
    dishesPath,
    intentsPath,
  });

  if (dataset.invalidRecords.length > 0) {
    console.warn(
      `[seed] Reported ${dataset.invalidRecords.length} invalid record(s):`,
      dataset.invalidRecords.slice(0, 10),
    );
  }

  if (dataset.restaurants.length === 0 || dataset.dishes.length === 0) {
    throw new Error('Aborting seed: dataset contains zero valid restaurants or dishes.');
  }

  const prisma = getPrismaClient();
  try {
    const summary = await seedDatasetToDatabase(prisma, dataset);
    console.log('[seed] Completed successfully:', JSON.stringify(summary, null, 2));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err: unknown) => {
  const raw = err instanceof Error ? err.message : String(err);
  const sanitized = raw.replace(/postgres(ql)?:\/\/\S+/gi, '[redacted]');
  console.error('[seed] Failed:', sanitized);
  process.exitCode = 1;
});
