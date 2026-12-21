import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  APP_URL: z.string().optional(),
  DATABASE_URL: z.string().optional(),
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODEL: z.string().default('gemini-3.5-flash-lite'),
  JWT_SECRET: z.string().optional(),
  JWT_ISSUER: z.string().default('twiggy-genie'),
  JWT_AUDIENCE: z.string().default('twiggy-genie-mcp'),
  JWT_EXPIRES_IN: z.string().default('1h'),
  MCP_ENDPOINT_URL: z.string().optional(),
  MCP_SERVER_NAME: z.string().default('twiggy-mcp'),
  MCP_SERVER_VERSION: z.string().default('1.0.0'),
  DATASET_PATH: z.string().default('./data/raw/twiggy_genie_v1'),
  CORS_ALLOWED_ORIGINS: z.string().default(''),
  ETA_SPEED_KMH: z.coerce.number().positive().max(120).default(25),
  ORDER_SIM_INTERVAL_SECONDS: z.coerce.number().int().min(1).max(3600).default(15),
  DELIVERY_FEE_FLAT: z.coerce.number().int().min(0).max(500).default(30),
  TAX_RATE_PERCENT: z.coerce.number().min(0).max(30).default(5),
  CONFIRMATION_TTL_MINUTES: z.coerce.number().int().min(1).max(60).default(5),
  HIGH_VALUE_ORDER_THRESHOLD: z.coerce.number().int().positive().default(2000),
});

const parsed = envSchema.parse(process.env);

export class MissingJwtSecretError extends Error {
  public readonly code = 'CONFIG_MISSING' as const;

  constructor() {
    super(
      'JWT_SECRET is not configured. Add a persistent JWT_SECRET (minimum 32 characters) in Settings > Secrets.',
    );
    this.name = 'MissingJwtSecretError';
  }
}

export function readJwtSecret(): string {
  const secret = process.env.JWT_SECRET?.trim() ?? '';
  if (!secret || secret === 'MY_JWT_SECRET' || secret.length < 16) {
    throw new MissingJwtSecretError();
  }
  return secret;
}

export function isJwtSecretConfigured(): boolean {
  const secret = process.env.JWT_SECRET?.trim() ?? '';
  return Boolean(secret) && secret !== 'MY_JWT_SECRET' && secret.length >= 16;
}

function resolveMcpEndpointUrl(): string {
  const explicit = parsed.MCP_ENDPOINT_URL?.trim();
  if (explicit) return explicit;
  const appUrl = parsed.APP_URL?.trim();
  if (appUrl && /^https?:\/\//i.test(appUrl) && !appUrl.includes('MY_APP_URL')) {
    return `${appUrl.replace(/\/+$/, '')}/mcp`;
  }
  return `http://localhost:${parsed.PORT}/mcp`;
}

export const env = {
  ...parsed,
  MCP_ENDPOINT_URL: resolveMcpEndpointUrl(),
  get isJwtConfigured(): boolean {
    return isJwtSecretConfigured();
  },
  isDatabaseConfigured:
    Boolean(parsed.DATABASE_URL) &&
    parsed.DATABASE_URL!.startsWith('postgres') &&
    !parsed.DATABASE_URL!.includes('MY_'),
  isGeminiConfigured:
    Boolean(parsed.GEMINI_API_KEY) && parsed.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY',
  allowedOrigins: parsed.CORS_ALLOWED_ORIGINS.split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
};
