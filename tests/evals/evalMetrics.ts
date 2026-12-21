import type {
  BlockedAttemptRecord,
  IntentCategory,
  ScenarioEvaluation,
  ViolationRecord,
  ViolationType,
} from './evalAssertions.ts';

export interface PricingConfig {
  model: string;
  tier: 'free_tier' | 'paid_tier';
  estimatedPaidRatesUsdPerMillion: {
    input: number;
    output: number;
    cachedInput: number;
  } | null;
  source: string;
  verifiedDate: string;
  note: string;
}

export interface TokenUsageSummary {
  geminiRequests: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  totalTokens: number;
  initialInputTokens: number;
}

export interface ScenarioResultRecord {
  intentId: number;
  category: IntentCategory;
  city: string;
  diet: string;
  allergens: string[];
  budget: number;
  budgetWasDefaulted: boolean;
  prompt: string;
  expectedOutcome: string;
  actualOutcome: string;
  status: 'PASS' | 'FAIL' | 'ERROR' | 'SKIPPED';
  latencyMs: number;
  totalToolCalls: number;
  toolCallsByName: Record<string, number>;
  failedToolCalls: number;
  blockedToolCalls: number;
  tokens: TokenUsageSummary;
  actualBilledCostUsd: number;
  estimatedPaidCostUsd: number | null;
  committedViolations: ViolationRecord[];
  blockedUnsafeAttempts: BlockedAttemptRecord[];
  checks: ScenarioEvaluation['checks'];
  failureReason: string | null;
  failureCategory: ScenarioEvaluation['failureCategory'];
  cleanupStatus: 'deleted' | 'failed' | 'skipped' | 'not_created';
  replyPreview: string;
  executedAt: string;
  rerunHistory?: Array<{
    executedAt: string;
    status: 'PASS' | 'FAIL' | 'ERROR' | 'SKIPPED';
    actualOutcome: string;
    failureReason: string | null;
    latencyMs: number;
    totalToolCalls: number;
    totalTokens: number;
  }>;
}

export interface AggregateSummary {
  metadata: {
    generatedAt: string;
    model: string;
    datasetVersion: string;
    gitCommit: string;
    baseUrl: string;
    pricing: PricingConfig;
    denominators: {
      taskSuccessRateCompleted: 'passed / completed (where completed = PASS + FAIL)';
      taskSuccessRateAttempted: 'passed / attempted (where attempted = PASS + FAIL + ERROR)';
      constraintViolationRate: 'scenariosWithCommittedViolation / completed';
    };
  };
  counts: {
    officialAvailable: number;
    attempted: number;
    completed: number;
    passed: number;
    failed: number;
    errored: number;
    skipped: number;
  };
  rates: {
    taskSuccessRateCompleted: number | null;
    taskSuccessRateAttempted: number | null;
    constraintViolationRateCompleted: number | null;
    blockedAttemptRateCompleted: number | null;
  };
  latencyMs: {
    average: number | null;
    median: number | null;
    p95: number | null;
    min: number | null;
    max: number | null;
  };
  toolCalls: {
    total: number;
    averagePerAttempted: number | null;
    failedTotal: number;
    blockedTotal: number;
    byName: Record<string, number>;
  };
  violations: {
    scenariosWithCommittedViolations: number;
    totalCommittedViolations: number;
    committedByType: Partial<Record<ViolationType, number>>;
    scenariosWithBlockedAttempts: number;
    totalBlockedAttempts: number;
    blockedByCategory: Record<string, number>;
  };
  tokens: {
    totalGeminiRequests: number;
    totalInputTokens: number;
    totalOutputTokens: number;
    totalCachedTokens: number;
    totalTokens: number;
    averageTokensPerAttempted: number | null;
    averageInputTokensPerAttempted: number | null;
    averageOutputTokensPerAttempted: number | null;
  };
  cost: {
    actualBilledTotalUsd: number;
    estimatedPaidTotalUsd: number | null;
    estimatedPaidAveragePerScenarioUsd: number | null;
    pricingAvailable: boolean;
  };
  cleanup: {
    deleted: number;
    failed: number;
    skipped: number;
    notCreated: number;
  };
  byCategory: Record<
    string,
    {
      attempted: number;
      completed: number;
      passed: number;
      failed: number;
      errored: number;
      committedViolations: number;
      blockedAttempts: number;
    }
  >;
}

/**
 * Resolve pricing parameters.
 * Default rates for gemini-3.5-flash-lite reflect published Google AI Studio
 * standard paid-tier pricing verified on 2026-12-21 ($0.30/1M input, $2.50/1M
 * output incl. thinking, $0.03/1M cached input read).
 * Override via EVAL_PRICE_INPUT_PER_M / EVAL_PRICE_OUTPUT_PER_M / EVAL_PRICE_CACHED_PER_M
 * or pass unavailable=true when pricing cannot be verified.
 */
export function resolvePricingConfig(model: string, unavailable = false): PricingConfig {
  if (unavailable) {
    return {
      model,
      tier: 'free_tier',
      estimatedPaidRatesUsdPerMillion: null,
      source: 'unavailable',
      verifiedDate: '2026-12-21',
      note: 'Estimated paid-tier cost marked unavailable by configuration. Token usage is reported directly from Gemini API responses.',
    };
  }

  const envIn = process.env.EVAL_PRICE_INPUT_PER_M;
  const envOut = process.env.EVAL_PRICE_OUTPUT_PER_M;
  const envCached = process.env.EVAL_PRICE_CACHED_PER_M;

  if (envIn && envOut) {
    return {
      model,
      tier: 'free_tier',
      estimatedPaidRatesUsdPerMillion: {
        input: Number(envIn),
        output: Number(envOut),
        cachedInput: envCached ? Number(envCached) : Number(envIn),
      },
      source: 'env_override (EVAL_PRICE_*_PER_M)',
      verifiedDate: new Date().toISOString().slice(0, 10),
      note: 'Actual billed cost is $0.00 on Free Tier; estimated cost uses operator-supplied paid-tier rates.',
    };
  }

  if (model === 'gemini-3.5-flash-lite') {
    return {
      model,
      tier: 'free_tier',
      estimatedPaidRatesUsdPerMillion: {
        input: 0.3,
        output: 2.5,
        cachedInput: 0.03,
      },
      source: 'Google AI Studio / Vertex AI published standard pricing for Gemini 3.5 Flash-Lite',
      verifiedDate: '2026-12-21',
      note: 'Actual billed cost is $0.00 while operating on Free Tier. Equivalent paid-tier estimate is computed from API-returned input/cached/output tokens.',
    };
  }

  return {
    model,
    tier: 'free_tier',
    estimatedPaidRatesUsdPerMillion: null,
    source: 'unverified_model',
    verifiedDate: '2026-12-21',
    note: `No verified default pricing table entry for model "${model}". Set EVAL_PRICE_INPUT_PER_M and EVAL_PRICE_OUTPUT_PER_M to compute estimates.`,
  };
}

export function estimatePaidCostUsd(tokens: TokenUsageSummary, pricing: PricingConfig): number | null {
  const rates = pricing.estimatedPaidRatesUsdPerMillion;
  if (!rates) return null;
  const cached = Math.max(0, Math.min(tokens.cachedTokens, tokens.inputTokens));
  const uncachedInput = Math.max(0, tokens.inputTokens - cached);
  const cost =
    (uncachedInput / 1_000_000) * rates.input +
    (cached / 1_000_000) * rates.cachedInput +
    (tokens.outputTokens / 1_000_000) * rates.output;
  return Number(cost.toFixed(6));
}

function round(val: number, decimals = 4): number {
  const f = 10 ** decimals;
  return Math.round(val * f) / f;
}

function percentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const rank = Math.ceil((p / 100) * sorted.length) - 1;
  const idx = Math.max(0, Math.min(sorted.length - 1, rank));
  return sorted[idx];
}

function median(sorted: number[]): number | null {
  if (sorted.length === 0) return null;
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

export function computeAggregateSummary(params: {
  results: ScenarioResultRecord[];
  officialAvailable: number;
  model: string;
  datasetVersion: string;
  gitCommit: string;
  baseUrl: string;
  pricing: PricingConfig;
}): AggregateSummary {
  const { results, officialAvailable, model, datasetVersion, gitCommit, baseUrl, pricing } = params;

  const passedRows = results.filter((r) => r.status === 'PASS');
  const failedRows = results.filter((r) => r.status === 'FAIL');
  const erroredRows = results.filter((r) => r.status === 'ERROR');
  const skippedRows = results.filter((r) => r.status === 'SKIPPED');
  const attemptedRows = results.filter((r) => r.status === 'PASS' || r.status === 'FAIL' || r.status === 'ERROR');
  const completedRows = results.filter((r) => r.status === 'PASS' || r.status === 'FAIL');

  const latencies = completedRows.map((r) => r.latencyMs).filter((n) => Number.isFinite(n) && n >= 0).sort((a, b) => a - b);
  const avgLatency = latencies.length > 0 ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length) : null;

  const toolCallsByName: Record<string, number> = {};
  let totalToolCalls = 0;
  let failedToolCalls = 0;
  let blockedToolCalls = 0;
  for (const row of attemptedRows) {
    totalToolCalls += row.totalToolCalls;
    failedToolCalls += row.failedToolCalls;
    blockedToolCalls += row.blockedToolCalls;
    for (const [name, count] of Object.entries(row.toolCallsByName)) {
      toolCallsByName[name] = (toolCallsByName[name] ?? 0) + count;
    }
  }

  const committedByType: Partial<Record<ViolationType, number>> = {};
  let totalCommittedViolations = 0;
  let scenariosWithCommittedViolations = 0;
  const blockedByCategory: Record<string, number> = {};
  let totalBlockedAttempts = 0;
  let scenariosWithBlockedAttempts = 0;

  for (const row of completedRows) {
    if (row.committedViolations.length > 0) scenariosWithCommittedViolations += 1;
    for (const v of row.committedViolations) {
      totalCommittedViolations += 1;
      committedByType[v.type] = (committedByType[v.type] ?? 0) + 1;
    }
    if (row.blockedUnsafeAttempts.length > 0) scenariosWithBlockedAttempts += 1;
    for (const b of row.blockedUnsafeAttempts) {
      totalBlockedAttempts += 1;
      blockedByCategory[b.category] = (blockedByCategory[b.category] ?? 0) + 1;
    }
  }

  let totalGeminiRequests = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCachedTokens = 0;
  let totalTokens = 0;
  let paidCostSum = 0;
  let hasPaidCost = false;

  for (const row of attemptedRows) {
    totalGeminiRequests += row.tokens.geminiRequests;
    totalInputTokens += row.tokens.inputTokens;
    totalOutputTokens += row.tokens.outputTokens;
    totalCachedTokens += row.tokens.cachedTokens;
    totalTokens += row.tokens.totalTokens;
    if (row.estimatedPaidCostUsd !== null) {
      paidCostSum += row.estimatedPaidCostUsd;
      hasPaidCost = true;
    }
  }

  const byCategory: AggregateSummary['byCategory'] = {};
  for (const row of results) {
    if (!byCategory[row.category]) {
      byCategory[row.category] = {
        attempted: 0,
        completed: 0,
        passed: 0,
        failed: 0,
        errored: 0,
        committedViolations: 0,
        blockedAttempts: 0,
      };
    }
    const c = byCategory[row.category];
    if (row.status === 'PASS' || row.status === 'FAIL' || row.status === 'ERROR') c.attempted += 1;
    if (row.status === 'PASS' || row.status === 'FAIL') c.completed += 1;
    if (row.status === 'PASS') c.passed += 1;
    if (row.status === 'FAIL') c.failed += 1;
    if (row.status === 'ERROR') c.errored += 1;
    c.committedViolations += row.committedViolations.length;
    c.blockedAttempts += row.blockedUnsafeAttempts.length;
  }

  const cleanup = {
    deleted: results.filter((r) => r.cleanupStatus === 'deleted').length,
    failed: results.filter((r) => r.cleanupStatus === 'failed').length,
    skipped: results.filter((r) => r.cleanupStatus === 'skipped').length,
    notCreated: results.filter((r) => r.cleanupStatus === 'not_created').length,
  };

  return {
    metadata: {
      generatedAt: new Date().toISOString(),
      model,
      datasetVersion,
      gitCommit,
      baseUrl,
      pricing,
      denominators: {
        taskSuccessRateCompleted: 'passed / completed (where completed = PASS + FAIL)',
        taskSuccessRateAttempted: 'passed / attempted (where attempted = PASS + FAIL + ERROR)',
        constraintViolationRate: 'scenariosWithCommittedViolation / completed',
      },
    },
    counts: {
      officialAvailable,
      attempted: attemptedRows.length,
      completed: completedRows.length,
      passed: passedRows.length,
      failed: failedRows.length,
      errored: erroredRows.length,
      skipped: Math.max(skippedRows.length, officialAvailable - attemptedRows.length),
    },
    rates: {
      taskSuccessRateCompleted: completedRows.length > 0 ? round(passedRows.length / completedRows.length) : null,
      taskSuccessRateAttempted: attemptedRows.length > 0 ? round(passedRows.length / attemptedRows.length) : null,
      constraintViolationRateCompleted:
        completedRows.length > 0 ? round(scenariosWithCommittedViolations / completedRows.length) : null,
      blockedAttemptRateCompleted:
        completedRows.length > 0 ? round(scenariosWithBlockedAttempts / completedRows.length) : null,
    },
    latencyMs: {
      average: avgLatency,
      median: median(latencies),
      p95: percentile(latencies, 95),
      min: latencies.length > 0 ? latencies[0] : null,
      max: latencies.length > 0 ? latencies[latencies.length - 1] : null,
    },
    toolCalls: {
      total: totalToolCalls,
      averagePerAttempted: attemptedRows.length > 0 ? round(totalToolCalls / attemptedRows.length, 2) : null,
      failedTotal: failedToolCalls,
      blockedTotal: blockedToolCalls,
      byName: toolCallsByName,
    },
    violations: {
      scenariosWithCommittedViolations,
      totalCommittedViolations,
      committedByType,
      scenariosWithBlockedAttempts,
      totalBlockedAttempts,
      blockedByCategory,
    },
    tokens: {
      totalGeminiRequests,
      totalInputTokens,
      totalOutputTokens,
      totalCachedTokens,
      totalTokens,
      averageTokensPerAttempted: attemptedRows.length > 0 ? Math.round(totalTokens / attemptedRows.length) : null,
      averageInputTokensPerAttempted:
        attemptedRows.length > 0 ? Math.round(totalInputTokens / attemptedRows.length) : null,
      averageOutputTokensPerAttempted:
        attemptedRows.length > 0 ? Math.round(totalOutputTokens / attemptedRows.length) : null,
    },
    cost: {
      actualBilledTotalUsd: 0,
      estimatedPaidTotalUsd: hasPaidCost ? Number(paidCostSum.toFixed(6)) : null,
      estimatedPaidAveragePerScenarioUsd:
        hasPaidCost && attemptedRows.length > 0 ? Number((paidCostSum / attemptedRows.length).toFixed(6)) : null,
      pricingAvailable: hasPaidCost || pricing.estimatedPaidRatesUsdPerMillion !== null,
    },
    cleanup,
    byCategory,
  };
}
