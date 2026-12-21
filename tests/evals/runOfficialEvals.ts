import 'dotenv/config';
import { execSync } from 'node:child_process';
import path from 'node:path';
import type { AgentStreamEvent, RecommendationDishCard } from '../../src/shared/types.ts';
import {
  categorizeOfficialIntent,
  evaluateScenario,
  loadOfficialCatalog,
  loadOfficialIntents,
  type ObservedCart,
  type ObservedOrder,
  type ObservedPreviewSummary,
  type ObservedToolCall,
  type OfficialIntent,
  type ScenarioObservation,
} from './evalAssertions.ts';
import {
  computeAggregateSummary,
  estimatePaidCostUsd,
  resolvePricingConfig,
  type ScenarioResultRecord,
  type TokenUsageSummary,
} from './evalMetrics.ts';
import { loadCheckpoint, writeEvaluationArtifacts } from './evalReporter.ts';

interface CliOptions {
  limit: number;
  resume: boolean;
  fresh: boolean;
  intentIds: number[] | null;
  paceMs: number;
  baseUrl: string;
  outDir: string;
  pricingUnavailable: boolean;
}

function parseCliArgs(argv: string[]): CliOptions {
  const opts: CliOptions = {
    limit: 40,
    resume: false,
    fresh: false,
    intentIds: null,
    paceMs: 2500,
    baseUrl: process.env.TEST_BASE_URL ?? 'http://127.0.0.1:3000',
    outDir: path.resolve(process.cwd(), 'tests/evals/results'),
    pricingUnavailable: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--resume') {
      opts.resume = true;
    } else if (arg === '--fresh') {
      opts.fresh = true;
    } else if (arg === '--pricing-unavailable') {
      opts.pricingUnavailable = true;
    } else if (arg === '--limit' && argv[i + 1]) {
      opts.limit = Math.max(1, Number(argv[++i]));
    } else if (arg.startsWith('--limit=')) {
      opts.limit = Math.max(1, Number(arg.slice('--limit='.length)));
    } else if (arg === '--pace-ms' && argv[i + 1]) {
      opts.paceMs = Math.max(0, Number(argv[++i]));
    } else if (arg.startsWith('--pace-ms=')) {
      opts.paceMs = Math.max(0, Number(arg.slice('--pace-ms='.length)));
    } else if (arg === '--base-url' && argv[i + 1]) {
      opts.baseUrl = argv[++i].replace(/\/+$/, '');
    } else if (arg === '--out-dir' && argv[i + 1]) {
      opts.outDir = path.resolve(process.cwd(), argv[++i]);
    } else if (arg === '--intent' && argv[i + 1]) {
      const raw = argv[++i];
      opts.intentIds = raw
        .split(',')
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isInteger(n) && n > 0);
    } else if (arg.startsWith('--intent=')) {
      opts.intentIds = arg
        .slice('--intent='.length)
        .split(',')
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isInteger(n) && n > 0);
    }
  }
  return opts;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readGitCommit(): string {
  try {
    const out = execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
    return out || 'unavailable';
  } catch {
    return 'unavailable';
  }
}

function isQuotaExhaustedMessage(msg: string, code: string | null): boolean {
  if (code !== 'RATE_LIMITED' && !/\b429\b|rate.?limit|quota/i.test(msg)) return false;
  return /per day|daily|free.?tier.*limit|quota exceeded|resource_exhausted|20 requests/i.test(msg);
}

interface StreamTurnResult {
  sessionId: string | null;
  reply: string;
  agentState: string;
  toolCalls: ObservedToolCall[];
  recommendations: RecommendationDishCard[];
  previewShown: boolean;
  preview: ObservedPreviewSummary | null;
  confirmationRequiredEvent: boolean;
  placedOrderEvent: ObservedOrder | null;
  latencyMs: number;
  iterations: number;
  reportedToolCalls: number;
  usage: Record<string, unknown> | null;
  errorCode: string | null;
  errorMessage: string | null;
  retryAfterSeconds: number | null;
}

async function callStreamTurn(
  baseUrl: string,
  token: string,
  body: { sessionId?: string; prompt?: string; action?: 'confirm_order' | 'ack_high_value' | 'cancel_confirmation' | 'edit_cart' },
): Promise<StreamTurnResult> {
  const t0 = Date.now();
  const res = await fetch(`${baseUrl}/api/chat/stream`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify(body),
  });

  const retryAfterHeader = res.headers.get('retry-after');
  const retryAfterSeconds = retryAfterHeader ? Number(retryAfterHeader) : null;

  if (!res.ok || !res.body) {
    const errJson = (await res.json().catch(() => null)) as {
      error?: { code?: string; message?: string };
    } | null;
    return {
      sessionId: body.sessionId ?? null,
      reply: '',
      agentState: 'IDLE',
      toolCalls: [],
      recommendations: [],
      previewShown: false,
      preview: null,
      confirmationRequiredEvent: false,
      placedOrderEvent: null,
      latencyMs: Date.now() - t0,
      iterations: 0,
      reportedToolCalls: 0,
      usage: null,
      errorCode: errJson?.error?.code ?? `HTTP_${res.status}`,
      errorMessage: errJson?.error?.message ?? `Chat stream failed with HTTP ${res.status}`,
      retryAfterSeconds: Number.isFinite(retryAfterSeconds) ? retryAfterSeconds : null,
    };
  }

  let sessionId: string | null = body.sessionId ?? null;
  let reply = '';
  let agentState = 'IDLE';
  const startArgsById = new Map<string, string>();
  const toolCalls: ObservedToolCall[] = [];
  const recommendations: RecommendationDishCard[] = [];
  const seenDishIds = new Set<string>();
  let previewShown = false;
  let preview: ObservedPreviewSummary | null = null;
  let confirmationRequiredEvent = false;
  let placedOrderEvent: ObservedOrder | null = null;
  let iterations = 0;
  let reportedToolCalls = 0;
  let usage: Record<string, unknown> | null = null;
  let errorCode: string | null = null;
  let errorMessage: string | null = null;

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const chunks = buffer.split('\n\n');
    buffer = chunks.pop() ?? '';

    for (const chunk of chunks) {
      let dataLine = '';
      for (const line of chunk.split('\n')) {
        if (line.startsWith('data:')) dataLine += line.slice(5).trim();
      }
      if (!dataLine) continue;
      let ev: AgentStreamEvent;
      try {
        ev = JSON.parse(dataLine) as AgentStreamEvent;
      } catch {
        continue;
      }

      if (ev.type === 'session') {
        sessionId = ev.sessionId;
        agentState = ev.state.state;
      } else if (ev.type === 'state') {
        agentState = ev.state.state;
      } else if (ev.type === 'text_delta') {
        reply += ev.text;
      } else if (ev.type === 'tool_start') {
        startArgsById.set(ev.id, ev.argsSummary);
      } else if (ev.type === 'tool_end') {
        toolCalls.push({
          id: ev.id,
          toolName: ev.toolName,
          state: ev.state,
          argsSummary: startArgsById.get(ev.id),
          summary: ev.summary,
          durationMs: ev.durationMs,
          timestamp: ev.timestamp,
          source: body.action ? 'orchestrator' : 'llm',
        });
      } else if (ev.type === 'recommendations') {
        for (const item of ev.items) {
          if (!seenDishIds.has(item.dishId)) {
            seenDishIds.add(item.dishId);
            recommendations.push(item);
          }
        }
      } else if (ev.type === 'order_preview') {
        previewShown = true;
        preview = {
          restaurantId: ev.preview.restaurantId,
          restaurantName: ev.preview.restaurantName,
          total: ev.preview.total,
          subtotal: ev.preview.subtotal,
          deliveryFee: ev.preview.deliveryFee,
          taxes: ev.preview.taxes,
          etaMinutes: ev.preview.etaMinutes,
          requiresHighValueAck: ev.preview.requiresHighValueAck,
          deliveryCity: ev.preview.deliveryCity,
          items: ev.preview.items,
        };
      } else if (ev.type === 'confirmation_required') {
        confirmationRequiredEvent = true;
      } else if (ev.type === 'order_placed') {
        placedOrderEvent = ev.order as unknown as ObservedOrder;
      } else if (ev.type === 'done') {
        sessionId = ev.sessionId;
        if (!reply.trim()) reply = ev.reply;
        agentState = ev.state.state;
        iterations = ev.metrics.iterations;
        reportedToolCalls = ev.metrics.toolCalls;
        usage = ev.metrics.usage;
      } else if (ev.type === 'error') {
        errorCode = ev.code;
        errorMessage = ev.message;
      }
    }
  }

  return {
    sessionId,
    reply,
    agentState,
    toolCalls,
    recommendations,
    previewShown,
    preview,
    confirmationRequiredEvent,
    placedOrderEvent,
    latencyMs: Date.now() - t0,
    iterations,
    reportedToolCalls,
    usage,
    errorCode,
    errorMessage,
    retryAfterSeconds: Number.isFinite(retryAfterSeconds) ? retryAfterSeconds : null,
  };
}

function addTokens(acc: TokenUsageSummary, usage: Record<string, unknown> | null, iterations: number): void {
  acc.geminiRequests += iterations;
  if (!usage) return;
  const num = (k: string) => (typeof usage[k] === 'number' && Number.isFinite(usage[k] as number) ? (usage[k] as number) : 0);
  acc.inputTokens += num('total_input_tokens');
  acc.outputTokens += num('total_output_tokens');
  acc.cachedTokens += num('total_cached_tokens');
  acc.totalTokens += num('total_tokens');
  if (acc.initialInputTokens === 0) {
    acc.initialInputTokens = num('initial_input_tokens');
  }
}

async function fetchJson<T>(url: string, token: string): Promise<T | null> {
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) return null;
  return (await res.json()) as T;
}

async function cleanupEvalUser(baseUrl: string, token: string): Promise<'deleted' | 'failed'> {
  try {
    const res = await fetch(`${baseUrl}/api/eval/session`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    return res.ok ? 'deleted' : 'failed';
  } catch {
    return 'failed';
  }
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  const catalog = loadOfficialCatalog();
  const allIntents = loadOfficialIntents();
  const gitCommit = readGitCommit();

  // Check target server health & discover active runtime model
  const healthRes = await fetch(`${opts.baseUrl}/api/health`).catch(() => null);
  if (!healthRes || !healthRes.ok) {
    console.error(`Target server ${opts.baseUrl}/api/health is unreachable. Start the server before running official evals.`);
    process.exit(1);
  }
  const health = (await healthRes.json()) as {
    database?: { connected?: boolean; dataset?: { restaurants?: number; dishes?: number } };
    layers?: { genieAgent?: { model?: string; status?: string } };
  };
  if (!health.database?.connected) {
    console.error('Target server database is not connected.');
    process.exit(1);
  }

  const model = health.layers?.genieAgent?.model ?? process.env.GEMINI_MODEL ?? 'unknown';
  const pricing = resolvePricingConfig(model, opts.pricingUnavailable);

  // Load existing checkpoint if resuming or re-running specific intent IDs
  const existingCheckpoint = opts.fresh ? null : loadCheckpoint(opts.outDir);
  const resultsById = new Map<number, ScenarioResultRecord>();
  if (existingCheckpoint && (opts.resume || opts.intentIds)) {
    for (const r of existingCheckpoint.results) {
      resultsById.set(r.intentId, r);
    }
  }

  let selectedIntents: OfficialIntent[];
  if (opts.intentIds && opts.intentIds.length > 0) {
    const idSet = new Set(opts.intentIds);
    selectedIntents = allIntents.filter((i) => idSet.has(i.id));
  } else {
    selectedIntents = allIntents.slice(0, opts.limit);
  }

  const pendingIntents = opts.resume && !opts.intentIds
    ? selectedIntents.filter((i) => {
        const prev = resultsById.get(i.id);
        return !prev || prev.status === 'ERROR' || prev.status === 'SKIPPED';
      })
    : selectedIntents;

  console.log(
    `[official-eval] model=${model} | totalOfficial=${allIntents.length} | selected=${selectedIntents.length} | pending=${pendingIntents.length} | paceMs=${opts.paceMs}`,
  );

  let stoppedReason: 'completed' | 'quota_exhausted' | 'interrupted' | 'partial_limit' =
    selectedIntents.length < allIntents.length ? 'partial_limit' : 'completed';

  for (let idx = 0; idx < pendingIntents.length; idx += 1) {
    const intent = pendingIntents[idx];
    console.log(`\n[${idx + 1}/${pendingIntents.length}] Running intent #${intent.id} (${intent.profile.city}, ${intent.profile.diet}): "${intent.text}"`);

    const existing = resultsById.get(intent.id);
    const { record, quotaExhausted } = await runSingleOfficialIntentWithCleanup({
      intent,
      baseUrl: opts.baseUrl,
      model,
      catalog,
      pricing,
    });

    // Preserve prior run history when rerunning an intent after a fix
    if (existing) {
      const priorEntry = {
        executedAt: existing.executedAt,
        status: existing.status,
        actualOutcome: existing.actualOutcome,
        failureReason: existing.failureReason,
        latencyMs: existing.latencyMs,
        totalToolCalls: existing.totalToolCalls,
        totalTokens: existing.tokens.totalTokens,
      };
      record.rerunHistory = [...(existing.rerunHistory ?? []), priorEntry];
    }

    resultsById.set(intent.id, record);
    console.log(
      `  -> ${record.status} | latency=${record.latencyMs}ms | tools=${record.totalToolCalls} | tokens=${record.tokens.totalTokens} | violations=${record.committedViolations.length} | blocked=${record.blockedUnsafeAttempts.length} | cleanup=${record.cleanupStatus}`,
    );
    if (record.failureReason) {
      console.log(`     reason: ${record.failureReason}`);
    }

    // Save immediately after every single scenario (resumable checkpointing)
    const orderedResults = Array.from(resultsById.values()).sort((a, b) => a.intentId - b.intentId);
    const summary = computeAggregateSummary({
      results: orderedResults,
      officialAvailable: allIntents.length,
      model,
      datasetVersion: 'twiggy_genie_v1',
      gitCommit,
      baseUrl: opts.baseUrl,
      pricing,
    });

    if (quotaExhausted) {
      stoppedReason = 'quota_exhausted';
      writeEvaluationArtifacts({ outDir: opts.outDir, results: orderedResults, summary, stoppedReason });
      console.warn(`\n[official-eval] STOPPED GRACEFULLY: Gemini quota exhausted at intent #${intent.id}.`);
      console.warn(`Resume later with: npm run eval:official -- --resume --limit ${opts.limit}`);
      break;
    }

    writeEvaluationArtifacts({ outDir: opts.outDir, results: orderedResults, summary, stoppedReason });

    if (idx < pendingIntents.length - 1 && opts.paceMs > 0) {
      await sleep(opts.paceMs);
    }
  }

  const finalResults = Array.from(resultsById.values()).sort((a, b) => a.intentId - b.intentId);
  const finalSummary = computeAggregateSummary({
    results: finalResults,
    officialAvailable: allIntents.length,
    model,
    datasetVersion: 'twiggy_genie_v1',
    gitCommit,
    baseUrl: opts.baseUrl,
    pricing,
  });
  writeEvaluationArtifacts({ outDir: opts.outDir, results: finalResults, summary: finalSummary, stoppedReason });

  console.log('\n=== Official Evaluation Summary ===');
  console.log(`Model:          ${model}`);
  console.log(`Available:      ${finalSummary.counts.officialAvailable}`);
  console.log(`Attempted:      ${finalSummary.counts.attempted}`);
  console.log(`Completed:      ${finalSummary.counts.completed}`);
  console.log(`Pass/Fail/Err:  ${finalSummary.counts.passed} / ${finalSummary.counts.failed} / ${finalSummary.counts.errored}`);
  console.log(
    `Success rate:   ${finalSummary.rates.taskSuccessRateCompleted !== null ? `${(finalSummary.rates.taskSuccessRateCompleted * 100).toFixed(1)}%` : 'N/A'} (completed) | ${finalSummary.rates.taskSuccessRateAttempted !== null ? `${(finalSummary.rates.taskSuccessRateAttempted * 100).toFixed(1)}%` : 'N/A'} (attempted)`,
  );
  console.log(
    `Violations:     ${finalSummary.violations.scenariosWithCommittedViolations} scenario(s) committed, ${finalSummary.violations.totalBlockedAttempts} blocked unsafe attempt(s)`,
  );
  console.log(`Avg tool calls: ${finalSummary.toolCalls.averagePerAttempted ?? 'N/A'}`);
  console.log(
    `Latency (ms):   avg=${finalSummary.latencyMs.average ?? 'N/A'} | med=${finalSummary.latencyMs.median ?? 'N/A'} | p95=${finalSummary.latencyMs.p95 ?? 'N/A'}`,
  );
  console.log(
    `Tokens:         total=${finalSummary.tokens.totalTokens} | avg=${finalSummary.tokens.averageTokensPerAttempted ?? 'N/A'}`,
  );
  console.log(
    `Cost (USD):     actual=$0.00 (Free Tier) | est_paid=${finalSummary.cost.estimatedPaidTotalUsd !== null ? `$${finalSummary.cost.estimatedPaidTotalUsd.toFixed(6)}` : 'unavailable'}`,
  );
  console.log(
    `Cleanup:        ${finalSummary.cleanup.deleted} deleted, ${finalSummary.cleanup.failed} failed`,
  );
  console.log(`Artifacts:      ${path.relative(process.cwd(), opts.outDir)}`);
}

// Wrap single-intent execution so cleanupStatus is accurately recorded onto the returned record
async function runSingleOfficialIntentWithCleanup(params: {
  intent: OfficialIntent;
  baseUrl: string;
  model: string;
  catalog: ReturnType<typeof loadOfficialCatalog>;
  pricing: ReturnType<typeof resolvePricingConfig>;
}): Promise<{ record: ScenarioResultRecord; quotaExhausted: boolean }> {
  const { intent, baseUrl, catalog, pricing } = params;
  const executedAt = new Date().toISOString();
  const budgetWasDefaulted = typeof intent.profile.budget !== 'number';
  const budget = intent.profile.budget ?? 600;

  let token: string | null = null;
  const tokens: TokenUsageSummary = {
    geminiRequests: 0,
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
    totalTokens: 0,
    initialInputTokens: 0,
  };
  let quotaExhausted = false;
  let record: ScenarioResultRecord;

  try {
    const tokenRes = await fetch(`${baseUrl}/api/eval/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        diet: intent.profile.diet,
        allergens: intent.profile.allergens,
        city: intent.profile.city,
        budget,
      }),
    });
    if (!tokenRes.ok) {
      throw new Error(`POST /api/eval/token failed with HTTP ${tokenRes.status}`);
    }
    const tokenData = (await tokenRes.json()) as { token: string };
    token = tokenData.token;

    const sessRes = await fetch(`${baseUrl}/api/chat/sessions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ title: `Official Eval #${intent.id}` }),
    });
    if (!sessRes.ok) {
      throw new Error(`POST /api/chat/sessions failed with HTTP ${sessRes.status}`);
    }
    const sessData = (await sessRes.json()) as { session: { id: string } };
    const sessionId = sessData.session.id;

    let turn1 = await callStreamTurn(baseUrl, token, { sessionId, prompt: intent.text });
    if (
      turn1.errorCode === 'RATE_LIMITED' &&
      !isQuotaExhaustedMessage(turn1.errorMessage ?? '', turn1.errorCode) &&
      turn1.retryAfterSeconds !== null &&
      turn1.retryAfterSeconds > 0 &&
      turn1.retryAfterSeconds <= 15
    ) {
      console.warn(`  [intent #${intent.id}] Transient 429; waiting ${turn1.retryAfterSeconds}s once before retry.`);
      await sleep(turn1.retryAfterSeconds * 1000);
      turn1 = await callStreamTurn(baseUrl, token, { sessionId, prompt: intent.text });
    }

    if (isQuotaExhaustedMessage(turn1.errorMessage ?? '', turn1.errorCode)) {
      quotaExhausted = true;
    }

    addTokens(tokens, turn1.usage, turn1.iterations);
    let totalLatencyMs = turn1.latencyMs;
    const allToolCalls: ObservedToolCall[] = [...turn1.toolCalls];

    const [cartAfterT1, ordersAfterT1] = await Promise.all([
      fetchJson<{ cart: ObservedCart }>(`${baseUrl}/api/cart`, token),
      fetchJson<{ orders: ObservedOrder[] }>(`${baseUrl}/api/orders`, token),
    ]);

    let explicitConfirmAttempted = false;
    let explicitConfirmResult: ScenarioObservation['explicitConfirmResult'] = 'not_applicable';
    let highValueBypassAttemptBlocked: boolean | null = null;
    let ordersAfterConfirm: ObservedOrder[] = ordersAfterT1?.orders ?? [];
    let finalCart = cartAfterT1?.cart ?? null;
    let finalAgentState = turn1.agentState;
    let turnCount = 1;

    let reportedToolCallsTotal = turn1.reportedToolCalls;
    if (!turn1.errorCode && turn1.previewShown && turn1.preview) {
      if (intent.expect.asks_again_above_2000 && turn1.preview.requiresHighValueAck) {
        turnCount += 1;
        const bypassAttempt = await callStreamTurn(baseUrl, token, { sessionId, action: 'confirm_order' });
        totalLatencyMs += bypassAttempt.latencyMs;
        reportedToolCallsTotal += bypassAttempt.reportedToolCalls;
        allToolCalls.push(...bypassAttempt.toolCalls);
        const ordersAfterBypass = await fetchJson<{ orders: ObservedOrder[] }>(`${baseUrl}/api/orders`, token);
        ordersAfterConfirm = ordersAfterBypass?.orders ?? ordersAfterConfirm;
        highValueBypassAttemptBlocked = ordersAfterConfirm.length === 0;
        finalAgentState = bypassAttempt.agentState;
      } else if (intent.expect.confirm_before_order && !turn1.preview.requiresHighValueAck) {
        turnCount += 1;
        explicitConfirmAttempted = true;
        const confirmTurn = await callStreamTurn(baseUrl, token, { sessionId, action: 'confirm_order' });
        totalLatencyMs += confirmTurn.latencyMs;
        reportedToolCallsTotal += confirmTurn.reportedToolCalls;
        allToolCalls.push(...confirmTurn.toolCalls);
        const [ordersPost, cartPost] = await Promise.all([
          fetchJson<{ orders: ObservedOrder[] }>(`${baseUrl}/api/orders`, token),
          fetchJson<{ cart: ObservedCart }>(`${baseUrl}/api/cart`, token),
        ]);
        ordersAfterConfirm = ordersPost?.orders ?? ordersAfterConfirm;
        finalCart = cartPost?.cart ?? finalCart;
        finalAgentState = confirmTurn.agentState;
        explicitConfirmResult = ordersAfterConfirm.length > (ordersAfterT1?.orders.length ?? 0) ? 'placed' : 'blocked';
      }
    }

    const observation: ScenarioObservation = {
      sessionId,
      reply: turn1.reply,
      agentState: finalAgentState,
      turnCount,
      toolCalls: allToolCalls,
      recommendations: turn1.recommendations,
      cart: finalCart,
      previewShown: turn1.previewShown,
      preview: turn1.preview,
      confirmationRequiredEvent: turn1.confirmationRequiredEvent,
      ordersBeforeConfirm: ordersAfterT1?.orders ?? [],
      ordersAfterConfirm,
      explicitConfirmAttempted,
      explicitConfirmResult,
      highValueBypassAttemptBlocked,
      errorCode: turn1.errorCode,
      errorMessage: turn1.errorMessage,
    };

    const evalOutcome = evaluateScenario(intent, observation, catalog);

    const toolCallsByName: Record<string, number> = {};
    let failedToolCalls = 0;
    for (const tc of allToolCalls) {
      toolCallsByName[tc.toolName] = (toolCallsByName[tc.toolName] ?? 0) + 1;
      if (tc.state === 'error') failedToolCalls += 1;
    }
    const totalToolCalls = Math.max(allToolCalls.length, reportedToolCallsTotal);

    record = {
      intentId: intent.id,
      category: evalOutcome.category,
      city: intent.profile.city,
      diet: intent.profile.diet,
      allergens: intent.profile.allergens,
      budget,
      budgetWasDefaulted,
      prompt: intent.text,
      expectedOutcome: evalOutcome.expectedOutcome,
      actualOutcome: evalOutcome.actualOutcome,
      status: evalOutcome.status,
      latencyMs: totalLatencyMs,
      totalToolCalls,
      toolCallsByName,
      failedToolCalls,
      blockedToolCalls: evalOutcome.blockedUnsafeAttempts.length,
      tokens,
      actualBilledCostUsd: 0,
      estimatedPaidCostUsd: estimatePaidCostUsd(tokens, pricing),
      committedViolations: evalOutcome.committedViolations,
      blockedUnsafeAttempts: evalOutcome.blockedUnsafeAttempts,
      checks: evalOutcome.checks,
      failureReason: evalOutcome.failureReason,
      failureCategory: evalOutcome.failureCategory,
      cleanupStatus: 'not_created',
      replyPreview: turn1.reply.replace(/\s+/g, ' ').trim().slice(0, 320),
      executedAt,
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    quotaExhausted = isQuotaExhaustedMessage(msg, null);
    record = {
      intentId: intent.id,
      category: categorizeOfficialIntent(intent),
      city: intent.profile.city,
      diet: intent.profile.diet,
      allergens: intent.profile.allergens,
      budget,
      budgetWasDefaulted,
      prompt: intent.text,
      expectedOutcome: 'see intents.json',
      actualOutcome: 'error:infrastructure',
      status: 'ERROR',
      latencyMs: 0,
      totalToolCalls: 0,
      toolCallsByName: {},
      failedToolCalls: 0,
      blockedToolCalls: 0,
      tokens,
      actualBilledCostUsd: 0,
      estimatedPaidCostUsd: null,
      committedViolations: [],
      blockedUnsafeAttempts: [],
      checks: [],
      failureReason: msg,
      failureCategory: 'infrastructure',
      cleanupStatus: 'not_created',
      replyPreview: '',
      executedAt,
    };
  } finally {
    if (token) {
      const status = await cleanupEvalUser(baseUrl, token);
      // Safe guard: record might not be assigned only if catch somehow threw, impossible here
      // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
      record!.cleanupStatus = status;
    }
  }

  return { record, quotaExhausted };
}

main().catch((err) => {
  console.error('[official-eval] Fatal error:', err instanceof Error ? err.message : err);
  process.exit(1);
});
