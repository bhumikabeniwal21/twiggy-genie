import { GoogleGenAI } from '@google/genai';
import { env } from '../config/env.ts';

let sharedClient: GoogleGenAI | null = null;

export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';

export function resolveGeminiModel(): string {
  const configured = process.env.GEMINI_MODEL?.trim() || env.GEMINI_MODEL?.trim();
  if (configured && configured.length > 0) {
    return configured;
  }
  return DEFAULT_GEMINI_MODEL;
}

export function getGenerationConfigForModel(model: string): { thinking_level: 'minimal' | 'low' } {
  const normalized = model.trim().toLowerCase();
  if (normalized.startsWith('gemini-4-')) {
    return { thinking_level: 'low' };
  }
  return { thinking_level: 'minimal' };
}

/**
 * Server-only @google/genai SDK client.
 * Never import this module from src/ or browser bundles.
 */
export function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim() || env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new GeminiProviderError(
      'CONFIG_MISSING',
      'GEMINI_API_KEY is not configured on the server.',
      503,
    );
  }

  if (!sharedClient) {
    sharedClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }

  return sharedClient;
}

export class GeminiProviderError extends Error {
  public readonly code: string;
  public readonly statusCode: number;

  constructor(code: string, message: string, statusCode = 502) {
    super(message);
    this.name = 'GeminiProviderError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export function classifyGeminiError(err: unknown): GeminiProviderError {
  if (err instanceof GeminiProviderError) {
    return err;
  }

  const rawMsg = err instanceof Error ? err.message : String(err ?? 'Unknown error');
  const status =
    typeof err === 'object' && err !== null && 'status' in err
      ? Number((err as { status?: unknown }).status)
      : undefined;

  if (err instanceof Error && err.name === 'AbortError') {
    return new GeminiProviderError('STREAM_ABORTED', 'Response generation was stopped.', 499);
  }

  if (status === 429 || /RESOURCE_EXHAUSTED|quota|rate limit/i.test(rawMsg)) {
    return new GeminiProviderError(
      'RATE_LIMITED',
      'Gemini API quota or rate limit reached. Please retry shortly or check your API billing tier.',
      429,
    );
  }

  if (status === 403 || /PERMISSION_DENIED|API_KEY_INVALID|invalid api key/i.test(rawMsg)) {
    return new GeminiProviderError(
      'CONFIG_MISSING',
      'Gemini API credentials were rejected. Check GEMINI_API_KEY in Settings > Secrets.',
      403,
    );
  }

  if (status === 404 || /NOT_FOUND|model.*not found/i.test(rawMsg)) {
    return new GeminiProviderError(
      'MODEL_UNAVAILABLE',
      `Configured Gemini model "${resolveGeminiModel()}" is unavailable.`,
      404,
    );
  }

  if (/timeout|timed out|ETIMEDOUT|ECONNRESET|fetch failed/i.test(rawMsg)) {
    return new GeminiProviderError(
      'UPSTREAM_TIMEOUT',
      'Gemini request timed out. Please try again.',
      504,
    );
  }

  return new GeminiProviderError(
    'GEMINI_ERROR',
    'Could not complete the assistant response due to an upstream model error.',
    502,
  );
}

export async function verifyGeminiConnection(): Promise<{
  ok: boolean;
  model: string;
  latencyMs: number;
  output?: string;
  usage?: Record<string, unknown> | null;
  error?: string;
}> {
  const model = resolveGeminiModel();
  const startedAt = Date.now();
  try {
    const ai = getGeminiClient();
    const res = await ai.interactions.create({
      model,
      input: 'Reply with the single word OK.',
      generation_config: getGenerationConfigForModel(model),
      store: false,
    });
    return {
      ok: true,
      model,
      latencyMs: Date.now() - startedAt,
      output: res.output_text,
      usage: ((res as unknown as { usage?: Record<string, unknown> }).usage ?? null),
    };
  } catch (err: unknown) {
    const classified = classifyGeminiError(err);
    return {
      ok: false,
      model,
      latencyMs: Date.now() - startedAt,
      error: classified.message,
    };
  }
}
