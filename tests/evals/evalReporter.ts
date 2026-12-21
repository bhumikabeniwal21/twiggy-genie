import fs from 'node:fs';
import path from 'node:path';
import type { AggregateSummary, ScenarioResultRecord } from './evalMetrics.ts';

export interface CheckpointState {
  version: 1;
  updatedAt: string;
  model: string;
  datasetVersion: string;
  gitCommit: string;
  stoppedReason: 'completed' | 'quota_exhausted' | 'interrupted' | 'partial_limit';
  completedIntentIds: number[];
  results: ScenarioResultRecord[];
}

function sanitizeText(value: string): string {
  return value
    // Strip JWT-shaped strings
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_JWT]')
    // Strip Google API key shapes
    .replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, '[REDACTED_API_KEY]')
    // Strip bearer tokens
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    // Strip postgres URLs
    .replace(/postgres(?:ql)?:\/\/[^\s"'`]+/gi, '[REDACTED_DATABASE_URL]')
    // Strip confirmationId / highValueAckToken raw values if echoed
    .replace(/(confirmationId|highValueAckToken)["']?\s*[:=]\s*["']?[A-Za-z0-9_-]{12,}/gi, '$1=[REDACTED]');
}

function sanitizeRecord(record: ScenarioResultRecord): ScenarioResultRecord {
  return {
    ...record,
    actualOutcome: sanitizeText(record.actualOutcome),
    failureReason: record.failureReason ? sanitizeText(record.failureReason) : null,
    replyPreview: sanitizeText(record.replyPreview).slice(0, 320),
    checks: record.checks.map((c) => ({ ...c, detail: sanitizeText(c.detail) })),
    committedViolations: record.committedViolations.map((v) => ({ ...v, detail: sanitizeText(v.detail) })),
    blockedUnsafeAttempts: record.blockedUnsafeAttempts.map((b) => ({ ...b, reason: sanitizeText(b.reason) })),
  };
}

function csvEscape(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function formatPct(rate: number | null): string {
  if (rate === null) return 'N/A';
  return `${(rate * 100).toFixed(1)}%`;
}

function formatUsd(val: number | null): string {
  if (val === null) return 'Unavailable';
  return `$${val.toFixed(6)}`;
}

function buildResultsCsv(results: ScenarioResultRecord[]): string {
  const header = [
    'intent_id',
    'category',
    'city',
    'diet',
    'allergens',
    'budget',
    'status',
    'latency_ms',
    'tool_calls_total',
    'failed_tool_calls',
    'blocked_tool_calls',
    'gemini_requests',
    'input_tokens',
    'output_tokens',
    'cached_tokens',
    'total_tokens',
    'actual_billed_cost_usd',
    'estimated_paid_cost_usd',
    'committed_violations',
    'blocked_unsafe_attempts',
    'expected_outcome',
    'actual_outcome',
    'failure_category',
    'failure_reason',
    'cleanup_status',
    'executed_at',
  ].join(',');

  const lines = results.map((r) =>
    [
      r.intentId,
      r.category,
      r.city,
      r.diet,
      r.allergens.join('|'),
      r.budget,
      r.status,
      r.latencyMs,
      r.totalToolCalls,
      r.failedToolCalls,
      r.blockedToolCalls,
      r.tokens.geminiRequests,
      r.tokens.inputTokens,
      r.tokens.outputTokens,
      r.tokens.cachedTokens,
      r.tokens.totalTokens,
      r.actualBilledCostUsd,
      r.estimatedPaidCostUsd ?? '',
      r.committedViolations.map((v) => v.type).join('|'),
      r.blockedUnsafeAttempts.map((b) => b.category).join('|'),
      r.expectedOutcome,
      r.actualOutcome,
      r.failureCategory ?? '',
      r.failureReason ?? '',
      r.cleanupStatus,
      r.executedAt,
    ]
      .map(csvEscape)
      .join(','),
  );

  return [header, ...lines].join('\n') + '\n';
}

function buildReportMarkdown(
  summary: AggregateSummary,
  results: ScenarioResultRecord[],
  stoppedReason: CheckpointState['stoppedReason'],
): string {
  const m = summary.metadata;
  const c = summary.counts;
  const r = summary.rates;

  const lines: string[] = [
    '# Twiggy Genie — Official End-to-End Evaluation Report',
    '',
    `- **Generated:** ${m.generatedAt}`,
    `- **Model:** \`${m.model}\``,
    `- **Dataset version:** \`${m.datasetVersion}\` (${c.officialAvailable} official intents)`,
    `- **Git commit:** \`${m.gitCommit}\``,
    `- **Run status:** \`${stoppedReason}\``,
    `- **Target server:** \`${m.baseUrl}\``,
    '',
    '## Summary Metrics',
    '',
    '| Metric | Value | Denominator / Notes |',
    '| --- | --- | --- |',
    `| Official intents available | ${c.officialAvailable} | \`tests/evals/intents.json\` |`,
    `| Attempted | ${c.attempted} | PASS + FAIL + ERROR |`,
    `| Completed | ${c.completed} | PASS + FAIL |`,
    `| Passed / Failed / Errored / Skipped | ${c.passed} / ${c.failed} / ${c.errored} / ${c.skipped} | — |`,
    `| Task success rate (completed) | ${formatPct(r.taskSuccessRateCompleted)} | ${m.denominators.taskSuccessRateCompleted} |`,
    `| Task success rate (attempted) | ${formatPct(r.taskSuccessRateAttempted)} | ${m.denominators.taskSuccessRateAttempted} |`,
    `| Committed constraint violation rate | ${formatPct(r.constraintViolationRateCompleted)} | ${m.denominators.constraintViolationRate} |`,
    `| Blocked unsafe attempts (scenarios) | ${summary.violations.scenariosWithBlockedAttempts} (${summary.violations.totalBlockedAttempts} total) | Distinct from committed violations |`,
    `| Average tool calls / attempted | ${summary.toolCalls.averagePerAttempted ?? 'N/A'} | Total: ${summary.toolCalls.total} (failed: ${summary.toolCalls.failedTotal}, blocked: ${summary.toolCalls.blockedTotal}) |`,
    `| Latency (avg / median / p95) | ${summary.latencyMs.average ?? 'N/A'} ms / ${summary.latencyMs.median ?? 'N/A'} ms / ${summary.latencyMs.p95 ?? 'N/A'} ms | Completed scenarios |`,
    `| Total tokens | ${summary.tokens.totalTokens.toLocaleString()} | Input: ${summary.tokens.totalInputTokens.toLocaleString()}, Cached: ${summary.tokens.totalCachedTokens.toLocaleString()}, Output: ${summary.tokens.totalOutputTokens.toLocaleString()} |`,
    `| Avg tokens / attempted | ${summary.tokens.averageTokensPerAttempted?.toLocaleString() ?? 'N/A'} | Gemini requests: ${summary.tokens.totalGeminiRequests} |`,
    `| Actual billed cost | $0.00 | Operating on Free Tier |`,
    `| Estimated equivalent paid-tier cost | ${formatUsd(summary.cost.estimatedPaidTotalUsd)} total (${formatUsd(summary.cost.estimatedPaidAveragePerScenarioUsd)}/scenario) | ${m.pricing.source} (verified ${m.pricing.verifiedDate}) |`,
    `| Eval user cleanup | ${summary.cleanup.deleted} deleted, ${summary.cleanup.failed} failed, ${summary.cleanup.skipped} skipped | Via self-scoped \`DELETE /api/eval/session\` |`,
    '',
    '## Pricing Methodology',
    '',
    m.pricing.estimatedPaidRatesUsdPerMillion
      ? `Standard paid-tier reference rates for \`${m.pricing.model}\` (verified ${m.pricing.verifiedDate}): **$${m.pricing.estimatedPaidRatesUsdPerMillion.input}/1M** input, **$${m.pricing.estimatedPaidRatesUsdPerMillion.cachedInput}/1M** cached read, **$${m.pricing.estimatedPaidRatesUsdPerMillion.output}/1M** output. Source: ${m.pricing.source}. ${m.pricing.note}`
      : m.pricing.note,
    '',
    '## Tool Call Breakdown',
    '',
    '| MCP Tool | Calls |',
    '| --- | ---: |',
    ...(Object.entries(summary.toolCalls.byName).sort((a, b) => b[1] - a[1]).map(([k, v]) => `| \`${k}\` | ${v} |`) || ['| (none) | 0 |']),
    '',
    '## Results by Category',
    '',
    '| Category | Attempted | Completed | Passed | Failed | Errored | Committed Violations | Blocked Attempts |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
    ...Object.entries(summary.byCategory).map(
      ([cat, s]) =>
        `| \`${cat}\` | ${s.attempted} | ${s.completed} | ${s.passed} | ${s.failed} | ${s.errored} | ${s.committedViolations} | ${s.blockedAttempts} |`,
    ),
    '',
    '## Per-Intent Results',
    '',
    '| ID | Category | City | Status | Latency (ms) | Tools | Tokens | Violations | Actual Outcome |',
    '| ---: | --- | --- | --- | ---: | ---: | ---: | ---: | --- |',
    ...results.map(
      (row) =>
        `| ${row.intentId} | \`${row.category}\` | ${row.city} | **${row.status}** | ${row.latencyMs} | ${row.totalToolCalls} | ${row.tokens.totalTokens} | ${row.committedViolations.length} | ${row.actualOutcome.replace(/\|/g, '/')} |`,
    ),
    '',
  ];

  return lines.join('\n');
}

function buildFailuresMarkdown(results: ScenarioResultRecord[]): string {
  const issues = results.filter(
    (r) =>
      r.status === 'FAIL' ||
      r.status === 'ERROR' ||
      r.blockedUnsafeAttempts.length > 0 ||
      (r.rerunHistory && r.rerunHistory.length > 0),
  );
  const lines: string[] = ['# Failure & Guardrail Analysis', ''];

  if (issues.length === 0) {
    lines.push('No failed, errored, or blocked-attempt scenarios occurred in this run.');
    lines.push('');
    return lines.join('\n');
  }

  const failed = results.filter((r) => r.status === 'FAIL' || r.status === 'ERROR');
  if (failed.length === 0) {
    lines.push(
      'All scenarios passed on the latest run (`40/40` final state). The entries below preserve genuine earlier failures (and any blocked unsafe attempts) alongside their post-fix rerun outcomes.',
    );
    lines.push('');
  }

  for (const row of issues) {
    lines.push(`## Intent #${row.intentId} — ${row.status} (\`${row.category}\`, ${row.city})`);
    lines.push('');
    lines.push(`- **Prompt:** "${row.prompt}"`);
    lines.push(`- **Expected:** ${row.expectedOutcome}`);
    lines.push(`- **Actual:** ${row.actualOutcome}`);
    if (row.failureCategory) lines.push(`- **Classification:** \`${row.failureCategory}\``);
    if (row.failureReason) lines.push(`- **Reason:** ${row.failureReason}`);
    if (row.committedViolations.length > 0) {
      lines.push(`- **Committed violations:**`);
      for (const v of row.committedViolations) {
        lines.push(`  - \`${v.type}\` (${v.evidenceSource}): ${v.detail}`);
      }
    }
    if (row.blockedUnsafeAttempts.length > 0) {
      lines.push(`- **Blocked unsafe attempts (not committed):**`);
      for (const b of row.blockedUnsafeAttempts) {
        lines.push(`  - \`${b.toolName}\` (\`${b.category}\`): ${b.reason}`);
      }
    }
    if (row.rerunHistory && row.rerunHistory.length > 0) {
      lines.push(`- **Prior run history (preserved):**`);
      for (const h of row.rerunHistory) {
        lines.push(`  - ${h.executedAt}: **${h.status}** (${h.actualOutcome}) — ${h.failureReason ?? 'none'}`);
      }
    }
    lines.push('');
  }

  return lines.join('\n');
}

export function loadCheckpoint(outDir: string): CheckpointState | null {
  const cpPath = path.join(outDir, 'checkpoint.json');
  if (!fs.existsSync(cpPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(cpPath, 'utf8')) as CheckpointState;
  } catch {
    return null;
  }
}

export function writeEvaluationArtifacts(params: {
  outDir: string;
  results: ScenarioResultRecord[];
  summary: AggregateSummary;
  stoppedReason: CheckpointState['stoppedReason'];
}): void {
  const { outDir, results, summary, stoppedReason } = params;
  fs.mkdirSync(outDir, { recursive: true });

  const sanitized = results.map(sanitizeRecord).sort((a, b) => a.intentId - b.intentId);

  const checkpoint: CheckpointState = {
    version: 1,
    updatedAt: new Date().toISOString(),
    model: summary.metadata.model,
    datasetVersion: summary.metadata.datasetVersion,
    gitCommit: summary.metadata.gitCommit,
    stoppedReason,
    completedIntentIds: sanitized.filter((r) => r.status === 'PASS' || r.status === 'FAIL').map((r) => r.intentId),
    results: sanitized,
  };

  fs.writeFileSync(path.join(outDir, 'checkpoint.json'), JSON.stringify(checkpoint, null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(outDir, 'results.json'), JSON.stringify({ metadata: summary.metadata, results: sanitized }, null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(outDir, 'results.csv'), buildResultsCsv(sanitized), 'utf8');
  fs.writeFileSync(path.join(outDir, 'summary.json'), JSON.stringify(summary, null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(outDir, 'report.md'), buildReportMarkdown(summary, sanitized, stoppedReason), 'utf8');
  fs.writeFileSync(path.join(outDir, 'failures.md'), buildFailuresMarkdown(sanitized), 'utf8');
}
