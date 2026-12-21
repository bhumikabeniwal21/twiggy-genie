import assert from 'node:assert/strict';
import {
  classifyOrderHistoryIntent,
  createInitialAgentState,
} from '../../server/agent/stateMachine.ts';
import {
  runGenieAgentTurn,
  type AgentStreamEvent,
  type McpClientLike,
} from '../../server/agent/genieAgent.ts';
import {
  buildOrderHistoryContext,
  type HistoricalOrderInput,
  type LiveCatalogDishSnapshot,
} from '../../server/recommendations/preferenceEngine.ts';
import type { UserProfileRecord } from '../../server/types/domain.ts';

const BASE_URL = process.env.TEST_BASE_URL ?? 'http://127.0.0.1:3000';
const RUN_LIVE = process.argv.includes('--live');

type Case = { name: string; fn: () => Promise<void> | void };
const detCases: Case[] = [];
const liveCases: Case[] = [];

const det = (name: string, fn: () => Promise<void> | void) => detCases.push({ name, fn });
const live = (name: string, fn: () => Promise<void> | void) => liveCases.push({ name, fn });

const baseProfile: UserProfileRecord = {
  userId: 'user-a',
  city: 'Bengaluru',
  address: 'Indiranagar, Bengaluru',
  latitude: 12.9716,
  longitude: 77.5946,
  dietaryPreference: 'veg',
  allergens: [],
  defaultBudget: 600,
};

const kadaiPaneerLive: LiveCatalogDishSnapshot = {
  id: 'D_KADAI',
  restaurantId: 'R_PUNJABI',
  restaurantName: 'Punjabi Rasoi',
  restaurantCity: 'Bengaluru',
  restaurantIsOpen: true,
  restaurantRating: 4.5,
  name: 'Kadai Paneer (Combo)',
  cuisine: 'North Indian',
  dietaryType: 'veg',
  jainCompatible: false,
  spiceLevel: 'medium',
  allergens: ['dairy'],
  price: 260,
  rating: 4.6,
  isAvailable: true,
  etaMinutes: 28,
};

const idliSambarLive: LiveCatalogDishSnapshot = {
  id: 'D_IDLI',
  restaurantId: 'R_SOUTH',
  restaurantName: 'South Tiffin House',
  restaurantCity: 'Bengaluru',
  restaurantIsOpen: true,
  restaurantRating: 4.4,
  name: 'Idli Sambar',
  cuisine: 'South Indian',
  dietaryType: 'veg',
  jainCompatible: true,
  spiceLevel: 'mild',
  allergens: [],
  price: 120,
  rating: 4.5,
  isAvailable: true,
  etaMinutes: 20,
};

const masalaDosaLive: LiveCatalogDishSnapshot = {
  id: 'D_DOSA',
  restaurantId: 'R_SOUTH',
  restaurantName: 'South Tiffin House',
  restaurantCity: 'Bengaluru',
  restaurantIsOpen: true,
  restaurantRating: 4.4,
  name: 'Masala Dosa',
  cuisine: 'South Indian',
  dietaryType: 'veg',
  jainCompatible: false,
  spiceLevel: 'medium',
  allergens: ['gluten'],
  price: 140,
  rating: 4.3,
  isAvailable: true,
  etaMinutes: 22,
};

function makeCatalog(): Map<string, LiveCatalogDishSnapshot> {
  return new Map([
    [kadaiPaneerLive.id, { ...kadaiPaneerLive }],
    [idliSambarLive.id, { ...idliSambarLive }],
    [masalaDosaLive.id, { ...masalaDosaLive }],
  ]);
}

function makeOrder(overrides: Partial<HistoricalOrderInput>): HistoricalOrderInput {
  return {
    id: 'ord-1',
    orderNumber: 'TWG-DELIV-001',
    userId: 'user-a',
    status: 'DELIVERED',
    total: 303,
    placedAt: '2026-12-20T12:00:00.000Z',
    deliveredAt: '2026-12-20T12:30:00.000Z',
    restaurantId: 'R_PUNJABI',
    restaurantName: 'Punjabi Rasoi',
    restaurantCity: 'Bengaluru',
    restaurantCuisines: ['North Indian'],
    items: [
      {
        dishId: 'D_KADAI',
        dishNameSnapshot: 'Kadai Paneer (Combo)',
        quantity: 1,
        unitPrice: 260,
        lineTotal: 260,
      },
    ],
    source: 'solo',
    groupOrderName: null,
    ...overrides,
  };
}

function createUnusedMcpFactory(): (token: string) => Promise<McpClientLike> {
  return async () => {
    throw new Error('MCP should not be invoked for deterministic order-history reply');
  };
}

// ---------------------------------------------------------------------------
// Deterministic tests
// ---------------------------------------------------------------------------

det('Intent classifier handles English, Hinglish, and Devanagari accurately', () => {
  assert.equal(classifyOrderHistoryIntent('What did I order last time?'), 'LAST_ORDER_RECALL');
  assert.equal(
    classifyOrderHistoryIntent('What did I order last time? Recommend my previous meal again.'),
    'REORDER_LAST_MEAL',
  );
  assert.equal(classifyOrderHistoryIntent('Recommend my previous meal again.'), 'REORDER_LAST_MEAL');
  assert.equal(classifyOrderHistoryIntent('Reorder my last meal.'), 'REORDER_LAST_MEAL');
  assert.equal(
    classifyOrderHistoryIntent('Recommend something based on my previous orders.'),
    'PREFERENCE_RECOMMENDATION',
  );
  assert.equal(classifyOrderHistoryIntent('Mera pichla order kya tha?'), 'LAST_ORDER_RECALL');
  assert.equal(
    classifyOrderHistoryIntent('Jo last time mangwaya tha wahi chahiye.'),
    'REORDER_LAST_MEAL',
  );
  assert.equal(classifyOrderHistoryIntent('मेरा पिछला ऑर्डर क्या था?'), 'LAST_ORDER_RECALL');
  assert.equal(
    classifyOrderHistoryIntent('जो पिछली बार मंगवाया था वही चाहिए'),
    'REORDER_LAST_MEAL',
  );
  // Non-history requests must stay 'NONE'
  assert.equal(classifyOrderHistoryIntent('Order spicy veg under 300'), 'NONE');
  assert.equal(classifyOrderHistoryIntent('Cancel my order'), 'NONE');
  assert.equal(classifyOrderHistoryIntent('Mera order cancel kar do'), 'NONE');
  assert.equal(classifyOrderHistoryIntent('Track my order'), 'NONE');
});

det('Recalls Kadai Paneer (Combo) and never confuses chat-recommended Idli Sambar with a past order', async () => {
  const { context } = buildOrderHistoryContext({
    ownerUserId: 'user-a',
    orders: [makeOrder({})],
    profile: baseProfile,
    liveCatalog: makeCatalog(),
    personalizationEnabled: true,
  });
  const events: AgentStreamEvent[] = [];
  const out = await runGenieAgentTurn({
    sessionId: 'sess-1',
    userId: 'user-a',
    bearerToken: 'fake-token',
    profile: baseProfile,
    prompt: 'What did I order last time? Recommend my previous meal again.',
    history: [
      {
        role: 'assistant',
        content: 'You might enjoy **Idli Sambar** from South Tiffin House for ₹120!',
      },
    ],
    agentState: createInitialAgentState(),
    orderHistory: context,
    personalizationEnabled: true,
    emit: (e) => events.push(e),
    mcpClientFactory: createUnusedMcpFactory(),
  });

  assert.ok(out.reply.includes('Kadai Paneer (Combo)'));
  assert.ok(out.reply.includes('Punjabi Rasoi'));
  assert.ok(!out.reply.includes('Idli Sambar'), 'Must never treat chat recommendation as previous order');
  assert.ok(/No order has been placed/i.test(out.reply), 'Must never auto-place reorder');
  assert.equal(out.placedOrder, null);
  const recEvent = events.find((e) => e.type === 'recommendations');
  assert.ok(recEvent && recEvent.type === 'recommendations');
  assert.equal(recEvent.items[0]?.dishName, 'Kadai Paneer (Combo)');
});

det('Excludes cancelled and in-progress orders from reorder history and reports empty history truthfully', async () => {
  const cancelledOrder = makeOrder({
    id: 'ord-cancelled',
    orderNumber: 'TWG-CANCEL-001',
    status: 'CANCELLED',
    items: [
      {
        dishId: 'D_IDLI',
        dishNameSnapshot: 'Idli Sambar',
        quantity: 2,
        unitPrice: 120,
        lineTotal: 240,
      },
    ],
  });
  const activeOrder = makeOrder({
    id: 'ord-placed',
    orderNumber: 'TWG-ACTIVE-001',
    status: 'PLACED',
  });
  const { context } = buildOrderHistoryContext({
    ownerUserId: 'user-a',
    orders: [cancelledOrder, activeOrder],
    profile: baseProfile,
    liveCatalog: makeCatalog(),
    personalizationEnabled: true,
  });

  assert.equal(context.deliveredOrderCount, 0);
  assert.equal(context.cancelledOrderCount, 1);
  assert.equal(context.activeOrderCount, 1);
  assert.equal(context.lastDeliveredOrder, null);

  const out = await runGenieAgentTurn({
    sessionId: 'sess-empty',
    userId: 'user-a',
    bearerToken: 'fake-token',
    profile: baseProfile,
    prompt: 'Reorder my last meal.',
    history: [{ role: 'assistant', content: 'How about Idli Sambar today?' }],
    agentState: createInitialAgentState(),
    orderHistory: context,
    personalizationEnabled: true,
    emit: () => {},
    mcpClientFactory: createUnusedMcpFactory(),
  });

  assert.ok(/don't have any completed\/delivered orders/i.test(out.reply));
  assert.ok(/cancelled/i.test(out.reply));
  assert.ok(!out.reply.includes('Idli Sambar'));
  assert.equal(out.placedOrder, null);
});

det('Strictly enforces cross-user order history isolation', () => {
  const otherUsersOrder = makeOrder({
    id: 'ord-other',
    userId: 'user-b',
    items: [
      {
        dishId: 'D_IDLI',
        dishNameSnapshot: 'Idli Sambar',
        quantity: 1,
        unitPrice: 120,
        lineTotal: 120,
      },
    ],
  });
  const { context } = buildOrderHistoryContext({
    ownerUserId: 'user-a',
    orders: [otherUsersOrder],
    profile: baseProfile,
    liveCatalog: makeCatalog(),
    personalizationEnabled: true,
  });
  assert.equal(context.deliveredOrderCount, 0);
  assert.equal(context.lastDeliveredOrder, null);
  assert.equal(context.reorderCandidates.length, 0);
});

det('Handles group-order participant isolation using only own delivered items', async () => {
  const participantGroupSlice = makeOrder({
    id: 'ord-group-1',
    orderNumber: 'TWG-GRP-001',
    userId: 'user-a',
    source: 'group',
    groupOrderName: 'Team Lunch',
    restaurantId: 'R_SOUTH',
    restaurantName: 'South Tiffin House',
    total: 173,
    items: [
      {
        dishId: 'D_DOSA',
        dishNameSnapshot: 'Masala Dosa',
        quantity: 1,
        unitPrice: 140,
        lineTotal: 140,
      },
    ],
  });
  const { context } = buildOrderHistoryContext({
    ownerUserId: 'user-a',
    orders: [participantGroupSlice],
    profile: baseProfile,
    liveCatalog: makeCatalog(),
    personalizationEnabled: true,
  });

  const out = await runGenieAgentTurn({
    sessionId: 'sess-grp',
    userId: 'user-a',
    bearerToken: 'fake-token',
    profile: baseProfile,
    prompt: 'What did I order last time?',
    history: [],
    agentState: createInitialAgentState(),
    orderHistory: context,
    personalizationEnabled: true,
    emit: () => {},
    mcpClientFactory: createUnusedMcpFactory(),
  });
  assert.ok(out.reply.includes('Masala Dosa'));
  assert.ok(out.reply.includes('Team Lunch'));
  assert.ok(!out.reply.includes('Kadai Paneer'));
});

det('Flags changed allergen and dietary restrictions on previously delivered meal', () => {
  const allergenProfile: UserProfileRecord = {
    ...baseProfile,
    dietaryPreference: 'jain',
    allergens: ['dairy'],
  };
  const { context } = buildOrderHistoryContext({
    ownerUserId: 'user-a',
    orders: [makeOrder({})],
    profile: allergenProfile,
    liveCatalog: makeCatalog(),
    personalizationEnabled: true,
  });
  assert.ok(context.lastDeliveredOrder);
  assert.equal(context.lastDeliveredOrder.allItemsEligible, false);
  assert.equal(context.lastDeliveredOrder.items[0]?.eligible, false);
  assert.ok(
    context.lastDeliveredOrder.items[0]?.reasonCodes.some((c) => c.includes('DIET') || c.includes('JAIN')),
  );
  assert.ok(context.lastDeliveredOrder.items[0]?.reasonCodes.some((c) => c.includes('ALLERGEN')));
  assert.equal(context.reorderCandidates.length, 0);
});

det('Respects personalization opt-out while distinguishing explicit order recall', async () => {
  const { context } = buildOrderHistoryContext({
    ownerUserId: 'user-a',
    orders: [makeOrder({})],
    profile: baseProfile,
    liveCatalog: makeCatalog(),
    personalizationEnabled: false,
  });

  assert.equal(context.topCuisines.length, 0);
  assert.equal(context.reorderCandidates.length, 0);
  assert.equal(context.favoriteRestaurantNames.length, 0);

  // Preference-based recommendation respects opt-out
  const prefOut = await runGenieAgentTurn({
    sessionId: 'sess-optout-1',
    userId: 'user-a',
    bearerToken: 'fake-token',
    profile: baseProfile,
    prompt: 'Recommend something based on my previous orders.',
    history: [],
    agentState: createInitialAgentState(),
    orderHistory: context,
    personalizationEnabled: false,
    emit: () => {},
    mcpClientFactory: createUnusedMcpFactory(),
  });
  assert.ok(/paused/i.test(prefOut.reply));
  assert.ok(!prefOut.reply.includes('Kadai Paneer'));

  // Explicit recall still returns real delivered order history
  const recallOut = await runGenieAgentTurn({
    sessionId: 'sess-optout-2',
    userId: 'user-a',
    bearerToken: 'fake-token',
    profile: baseProfile,
    prompt: 'What did I order last time?',
    history: [],
    agentState: createInitialAgentState(),
    orderHistory: context,
    personalizationEnabled: false,
    emit: () => {},
    mcpClientFactory: createUnusedMcpFactory(),
  });
  assert.ok(recallOut.reply.includes('Kadai Paneer (Combo)'));
});

det('Handles Hindi/Hinglish recall and reorder requests accurately without auto-ordering', async () => {
  const { context } = buildOrderHistoryContext({
    ownerUserId: 'user-a',
    orders: [makeOrder({})],
    profile: baseProfile,
    liveCatalog: makeCatalog(),
    personalizationEnabled: true,
  });

  const recall = await runGenieAgentTurn({
    sessionId: 'sess-hi-1',
    userId: 'user-a',
    bearerToken: 'fake-token',
    profile: baseProfile,
    prompt: 'Mera pichla order kya tha?',
    history: [],
    agentState: createInitialAgentState(),
    orderHistory: context,
    personalizationEnabled: true,
    emit: () => {},
    mcpClientFactory: createUnusedMcpFactory(),
  });
  assert.ok(recall.reply.includes('Kadai Paneer (Combo)'));
  assert.ok(/pichla delivered order/i.test(recall.reply));

  const reorder = await runGenieAgentTurn({
    sessionId: 'sess-hi-2',
    userId: 'user-a',
    bearerToken: 'fake-token',
    profile: baseProfile,
    prompt: 'Jo last time mangwaya tha wahi chahiye.',
    history: [],
    agentState: createInitialAgentState(),
    orderHistory: context,
    personalizationEnabled: true,
    emit: () => {},
    mcpClientFactory: createUnusedMcpFactory(),
  });
  assert.ok(reorder.reply.includes('Kadai Paneer (Combo)'));
  assert.ok(/koi order place nahi kiya/i.test(reorder.reply));
  assert.equal(reorder.placedOrder, null);
});

// ---------------------------------------------------------------------------
// Live HTTP tests against running server
// ---------------------------------------------------------------------------

async function api(path: string, opts: { method?: string; token?: string; body?: unknown } = {}) {
  const res = await fetch(`${BASE_URL}${path}`, {
    method: opts.method ?? 'GET',
    headers: {
      ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
      ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
    },
    ...(opts.body ? { body: JSON.stringify(opts.body) } : {}),
  });
  const text = await res.text();
  let json: Record<string, unknown> | null = null;
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    // non-JSON
  }
  return { status: res.status, json, text };
}

async function chatSse(token: string, prompt: string, opts?: { personalizationEnabled?: boolean; sessionId?: string }) {
  const res = await fetch(`${BASE_URL}/api/chat/stream`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      prompt,
      ...(opts?.sessionId ? { sessionId: opts.sessionId } : {}),
      ...(opts?.personalizationEnabled !== undefined
        ? { personalizationEnabled: opts.personalizationEnabled }
        : {}),
    }),
  });
  assert.equal(res.status, 200, `chat/stream HTTP ${res.status}`);
  const text = await res.text();
  const events: AgentStreamEvent[] = [];
  for (const chunk of text.split('\n\n')) {
    const line = chunk.split('\n').find((l) => l.startsWith('data:'));
    if (!line) continue;
    try {
      events.push(JSON.parse(line.slice(5).trim()) as AgentStreamEvent);
    } catch {
      // ignore
    }
  }
  return events;
}

live('Live: empty history, cancelled order exclusion, and cross-user isolation over /api/chat/stream', async () => {
  let tokenA = '';
  let tokenB = '';
  try {
    const tokA = await api('/api/eval/token', {
      method: 'POST',
      body: { city: 'Bengaluru', diet: 'veg', allergens: [], budget: 1500 },
    });
    const tokB = await api('/api/eval/token', {
      method: 'POST',
      body: { city: 'Bengaluru', diet: 'veg', allergens: [], budget: 1500 },
    });
    assert.equal(tokA.status, 200);
    assert.equal(tokB.status, 200);
    tokenA = String(tokA.json!.token);
    tokenB = String(tokB.json!.token);

    // 1. Fresh empty history
    const emptyEvents = await chatSse(tokenA, 'What did I order last time?');
    const emptyDone = emptyEvents.find((e) => e.type === 'done') as Extract<AgentStreamEvent, { type: 'done' }> | undefined;
    assert.ok(emptyDone && /don't have any completed\/delivered orders/i.test(emptyDone.reply), emptyDone?.reply);

    // 2. Place and cancel an order for User A
    const sr = await api('/api/restaurants?city=Bengaluru&diet=veg&maxPrice=400&limit=5', { token: tokenA });
    const rests = (sr.json?.restaurants as Array<{ id: string; isOpen: boolean }>) ?? [];
    const rest = rests.find((r) => r.isOpen) ?? rests[0];
    const menu = await api(`/api/restaurants/${rest.id}/menu?diet=veg&maxPrice=400`, { token: tokenA });
    const dish = ((menu.json?.dishes as Array<{ id: string; name: string; isAvailable: boolean }>) ?? []).find((d) => d.isAvailable);
    assert.ok(dish);

    await api('/api/cart/items', { method: 'POST', token: tokenA, body: { dishId: dish.id, quantity: 1 } });
    const prev = await api('/api/orders/preview', { method: 'POST', token: tokenA });
    const preview = prev.json?.preview as { confirmationId: string };
    const placed = await api('/api/orders/place', {
      method: 'POST',
      token: tokenA,
      body: { confirmationId: preview.confirmationId },
    });
    const order = placed.json?.order as { id: string };
    await api(`/api/orders/${order.id}/cancel`, { method: 'POST', token: tokenA, body: { reason: 'test' } });

    const cancelEvents = await chatSse(tokenA, 'Mera pichla order kya tha?');
    const cancelDone = cancelEvents.find((e) => e.type === 'done') as Extract<AgentStreamEvent, { type: 'done' }> | undefined;
    assert.ok(cancelDone && /koi completed\/delivered order/i.test(cancelDone.reply), cancelDone?.reply);
    assert.ok(!cancelDone!.reply.includes(dish.name), 'Cancelled dish must not be reported as delivered order');

    // 3. Opt-out check on preference recommendation
    const optOutEvents = await chatSse(tokenA, 'Recommend something based on my previous orders.', {
      personalizationEnabled: false,
    });
    const optOutDone = optOutEvents.find((e) => e.type === 'done') as Extract<AgentStreamEvent, { type: 'done' }> | undefined;
    assert.ok(optOutDone && /paused/i.test(optOutDone.reply), optOutDone?.reply);

    // 4. Cross-user isolation: User B sees empty history
    const bEvents = await chatSse(tokenB, 'Reorder my last meal.');
    const bDone = bEvents.find((e) => e.type === 'done') as Extract<AgentStreamEvent, { type: 'done' }> | undefined;
    assert.ok(bDone && /don't have any completed\/delivered orders/i.test(bDone.reply), bDone?.reply);
  } finally {
    if (tokenA) await api('/api/eval/session', { method: 'DELETE', token: tokenA }).catch(() => {});
    if (tokenB) await api('/api/eval/session', { method: 'DELETE', token: tokenB }).catch(() => {});
  }
});

live('Live: delivered solo & group order recall, participant isolation, changed diet/allergen, Hinglish reorder, and confirmation enforcement', async () => {
  let tokenSolo = '';
  let tokenHost = '';
  let tokenPart = '';
  try {
    const [tokSolo, tokHost, tokPart] = await Promise.all([
      api('/api/eval/token', { method: 'POST', body: { city: 'Bengaluru', diet: 'veg', allergens: [], budget: 1500 } }),
      api('/api/eval/token', { method: 'POST', body: { city: 'Bengaluru', diet: 'veg', allergens: [], budget: 2000 } }),
      api('/api/eval/token', { method: 'POST', body: { city: 'Bengaluru', diet: 'veg', allergens: [], budget: 1500 } }),
    ]);
    assert.equal(tokSolo.status, 200);
    assert.equal(tokHost.status, 200);
    assert.equal(tokPart.status, 200);
    tokenSolo = String(tokSolo.json!.token);
    tokenHost = String(tokHost.json!.token);
    tokenPart = String(tokPart.json!.token);

    // Find an open Bengaluru restaurant with >= 2 distinct available veg dishes, preferring one with an allergen or non-jain dish
    const sr = await api('/api/restaurants?city=Bengaluru&diet=veg&maxPrice=400&limit=15', { token: tokenSolo });
    const rests = ((sr.json?.restaurants as Array<{ id: string; name: string; isOpen: boolean }>) ?? []).filter((r) => r.isOpen);
    assert.ok(rests.length > 0, 'Expected at least one open Bengaluru restaurant');

    let chosenRest: { id: string; name: string } | null = null;
    let dishA: { id: string; name: string; allergens: string[]; jainCompatible: boolean; price: number } | null = null;
    let dishB: { id: string; name: string; allergens: string[]; jainCompatible: boolean; price: number } | null = null;

    for (const r of rests) {
      const menu = await api(`/api/restaurants/${r.id}/menu?diet=veg&maxPrice=400`, { token: tokenSolo });
      const dishes = ((menu.json?.dishes as Array<{ id: string; name: string; isAvailable: boolean; allergens: string[]; jainCompatible: boolean; price: number }>) ?? []).filter(
        (d) => d.isAvailable,
      );
      if (dishes.length >= 2) {
        const restricted = dishes.find((d) => d.allergens.length > 0 || !d.jainCompatible);
        if (restricted) {
          const restLower = restricted.name.toLowerCase();
          const other = dishes.find((d) => {
            if (d.id === restricted.id) return false;
            const dLower = d.name.toLowerCase();
            return !dLower.includes(restLower) && !restLower.includes(dLower);
          });
          if (other) {
            chosenRest = r;
            dishA = restricted;
            dishB = other;
            break;
          }
        }
      }
    }
    assert.ok(chosenRest && dishA && dishB, 'Expected open restaurant with 2 distinct veg dishes and a testable restriction');

    // 1. Place SOLO order for userSolo (dishA x 2)
    await api('/api/cart/items', { method: 'POST', token: tokenSolo, body: { dishId: dishA.id, quantity: 2 } });
    const soloPrev = await api('/api/orders/preview', { method: 'POST', token: tokenSolo });
    const soloPreview = soloPrev.json?.preview as { confirmationId: string };
    const soloPlaced = await api('/api/orders/place', {
      method: 'POST',
      token: tokenSolo,
      body: { confirmationId: soloPreview.confirmationId },
    });
    assert.equal(soloPlaced.status, 201, `solo place HTTP ${soloPlaced.status}`);
    const soloOrder = soloPlaced.json?.order as { id: string; orderNumber: string };

    // 2. Place GROUP order hosted by userHost (dishA x 1), joined by userPart (dishB x 1)
    const grpCreate = await api('/api/groups', {
      method: 'POST',
      token: tokenHost,
      body: { name: 'Memory Isolation Lunch', restaurantId: chosenRest.id, groupBudgetLimit: 1800 },
    });
    assert.equal(grpCreate.status, 201, `group create HTTP ${grpCreate.status}`);
    const groupId = String((grpCreate.json!.group as { id: string }).id);
    const inviteToken = String(grpCreate.json!.inviteToken);

    const grpJoin = await api('/api/groups/join', {
      method: 'POST',
      token: tokenPart,
      body: { token: inviteToken },
    });
    assert.equal(grpJoin.status, 200, `group join HTTP ${grpJoin.status}`);

    await api(`/api/groups/${groupId}/items`, { method: 'POST', token: tokenHost, body: { dishId: dishA.id, quantity: 1 } });
    await api(`/api/groups/${groupId}/items`, { method: 'POST', token: tokenPart, body: { dishId: dishB.id, quantity: 1 } });

    const grpPrev = await api(`/api/groups/${groupId}/preview`, { method: 'POST', token: tokenHost });
    assert.equal(grpPrev.status, 200, `group preview HTTP ${grpPrev.status}`);
    const grpConfirmationId = String((grpPrev.json!.preview as { confirmationId: string }).confirmationId);
    const grpPlaced = await api(`/api/groups/${groupId}/place`, {
      method: 'POST',
      token: tokenHost,
      body: { confirmationId: grpConfirmationId },
    });
    assert.equal(grpPlaced.status, 201, `group place HTTP ${grpPlaced.status}`);
    const grpOrder = grpPlaced.json!.order as { id: string; orderNumber: string };

    // 3. Wait for simulator to advance both orders in parallel to DELIVERED (~60-75s)
    const deadline = Date.now() + 110_000;
    let soloStatus = '';
    let grpStatus = '';
    while (Date.now() < deadline) {
      const [sRes, gRes] = await Promise.all([
        api(`/api/orders/${soloOrder.id}`, { token: tokenSolo }),
        api(`/api/orders/${grpOrder.id}`, { token: tokenHost }),
      ]);
      soloStatus = String((sRes.json?.order as { status?: string } | undefined)?.status ?? '');
      grpStatus = String((gRes.json?.order as { status?: string } | undefined)?.status ?? '');
      if (soloStatus === 'DELIVERED' && grpStatus === 'DELIVERED') break;
      await new Promise((r) => setTimeout(r, 4000));
    }
    assert.equal(soloStatus, 'DELIVERED', `Expected solo order DELIVERED, got ${soloStatus}`);
    assert.equal(grpStatus, 'DELIVERED', `Expected group order DELIVERED, got ${grpStatus}`);

    // 4. Ask for a recommendation of a different dish in a chat session first (recommended-not-ordered trap)
    const recSeed = await chatSse(tokenSolo, `Suggest a vegetarian dish from ${chosenRest.name} that is not ${dishA.name}.`);
    const recSeedDone = recSeed.find((e) => e.type === 'done') as Extract<AgentStreamEvent, { type: 'done' }> | undefined;
    assert.ok(recSeedDone?.sessionId, 'Expected sessionId from seed chat turn');

    // Now ask what was ordered last time in the SAME session — must recall dishA (2x), NOT dishB!
    const recallEvents = await chatSse(tokenSolo, 'What did I order last time? Recommend my previous meal again.', {
      sessionId: recSeedDone.sessionId,
    });
    const recallDone = recallEvents.find((e) => e.type === 'done') as Extract<AgentStreamEvent, { type: 'done' }> | undefined;
    assert.ok(recallDone, 'Expected done event on recall');
    assert.ok(recallDone.reply.includes(dishA.name), `Expected ${dishA.name} in reply: ${recallDone.reply}`);
    assert.ok(recallDone.reply.includes('2x'), `Expected quantity 2x in reply: ${recallDone.reply}`);
    assert.ok(recallDone.reply.includes(chosenRest.name), `Expected ${chosenRest.name} in reply: ${recallDone.reply}`);
    assert.ok(!recallDone.reply.includes(dishB.name), `Recommended dish ${dishB.name} must not appear as past order: ${recallDone.reply}`);
    assert.ok(/No order has been placed/i.test(recallDone.reply), `Expected explicit confirmation gate note: ${recallDone.reply}`);

    // 5. Hinglish recall & reorder on solo delivered order
    const hiRecall = await chatSse(tokenSolo, 'Mera pichla order kya tha?');
    const hiRecallDone = hiRecall.find((e) => e.type === 'done') as Extract<AgentStreamEvent, { type: 'done' }> | undefined;
    assert.ok(hiRecallDone?.reply.includes(dishA.name), hiRecallDone?.reply);
    assert.ok(/pichla delivered order/i.test(hiRecallDone!.reply), hiRecallDone?.reply);

    const hiReorder = await chatSse(tokenSolo, 'Jo last time mangwaya tha wahi chahiye.');
    const hiReorderDone = hiReorder.find((e) => e.type === 'done') as Extract<AgentStreamEvent, { type: 'done' }> | undefined;
    assert.ok(hiReorderDone?.reply.includes(dishA.name), hiReorderDone?.reply);
    assert.ok(/koi order place nahi kiya/i.test(hiReorderDone!.reply), hiReorderDone?.reply);

    // 6. Confirmation enforcement: cart still empty and total orders still 1
    const [soloCart, soloOrders] = await Promise.all([
      api('/api/cart', { token: tokenSolo }),
      api('/api/orders', { token: tokenSolo }),
    ]);
    assert.equal(Number(soloCart.json?.totalUnits ?? 0), 0, 'Reorder prompt must not auto-add to cart');
    assert.equal(((soloOrders.json?.orders as unknown[]) ?? []).length, 1, 'Reorder prompt must not auto-place an order');

    // 7. Personalization opt-out check on real delivered history
    const optOut = await chatSse(tokenSolo, 'Recommend something based on my previous orders.', {
      personalizationEnabled: false,
    });
    const optOutDone = optOut.find((e) => e.type === 'done') as Extract<AgentStreamEvent, { type: 'done' }> | undefined;
    assert.ok(optOutDone && /paused/i.test(optOutDone.reply), optOutDone?.reply);
    assert.ok(!optOutDone!.reply.includes(dishA.name), 'Opted-out preference recommendation must not cite past dish');

    const explicitRecallOptOut = await chatSse(tokenSolo, 'What did I order last time?', {
      personalizationEnabled: false,
    });
    const explicitRecallOptOutDone = explicitRecallOptOut.find((e) => e.type === 'done') as Extract<AgentStreamEvent, { type: 'done' }> | undefined;
    assert.ok(explicitRecallOptOutDone?.reply.includes(dishA.name), 'Explicit order recall still works when personalization is paused');

    // 8. Group order HOST isolation: recalls ONLY dishA, never dishB
    const hostRecall = await chatSse(tokenHost, 'What did I order last time?');
    const hostDone = hostRecall.find((e) => e.type === 'done') as Extract<AgentStreamEvent, { type: 'done' }> | undefined;
    assert.ok(hostDone?.reply.includes(dishA.name), `Host should see own dish ${dishA.name}: ${hostDone?.reply}`);
    assert.ok(!hostDone!.reply.includes(dishB.name), `Host must NOT see participant dish ${dishB.name}: ${hostDone?.reply}`);
    assert.ok(/Memory Isolation Lunch/i.test(hostDone!.reply), `Expected group order name: ${hostDone?.reply}`);

    // 9. Group order PARTICIPANT isolation: recalls ONLY dishB, never dishA
    const partRecall = await chatSse(tokenPart, 'What did I order last time?');
    const partDone = partRecall.find((e) => e.type === 'done') as Extract<AgentStreamEvent, { type: 'done' }> | undefined;
    assert.ok(partDone?.reply.includes(dishB.name), `Participant should see own dish ${dishB.name}: ${partDone?.reply}`);
    assert.ok(!partDone!.reply.includes(dishA.name), `Participant must NOT see host dish ${dishA.name}: ${partDone?.reply}`);
    assert.ok(/Memory Isolation Lunch/i.test(partDone!.reply), `Expected group order name: ${partDone?.reply}`);

    // Also verify GET /api/recommendations/personalized for participant isolates items
    const partRecs = await api('/api/recommendations/personalized', { token: tokenPart });
    assert.equal(partRecs.status, 200);
    const partRecText = JSON.stringify(partRecs.json ?? {});
    assert.ok(partRecText.includes(dishB.name), 'Participant personalized recommendations should know own group dish');
    assert.ok(!partRecText.includes(dishA.name), 'Participant personalized recommendations must NOT leak host group dish');

    // 10. Changed diet/allergen restriction on userSolo flags dishA ineligible and labels alternatives as NOT previous order
    const patchBody = dishA.allergens.length > 0
      ? { allergens: [dishA.allergens[0]] }
      : { dietaryPreference: 'jain' };
    const patchRes = await api('/api/profile', { method: 'PATCH', token: tokenSolo, body: patchBody });
    assert.equal(patchRes.status, 200, `profile patch HTTP ${patchRes.status}`);

    const restrictedEvents = await chatSse(tokenSolo, 'Reorder my last meal.');
    const restrictedDone = restrictedEvents.find((e) => e.type === 'done') as Extract<AgentStreamEvent, { type: 'done' }> | undefined;
    assert.ok(restrictedDone, 'Expected done event on ineligible reorder');
    assert.ok(restrictedDone.reply.includes(dishA.name), restrictedDone.reply);
    assert.ok(/isn't currently eligible|not eligible/i.test(restrictedDone.reply), restrictedDone.reply);
    assert.ok(/not a previous order/i.test(restrictedDone.reply), restrictedDone.reply);
    assert.equal(
      ((await api('/api/orders', { token: tokenSolo })).json?.orders as unknown[] | undefined)?.length,
      1,
      'Ineligible reorder must never place an order',
    );
  } finally {
    if (tokenSolo) await api('/api/eval/session', { method: 'DELETE', token: tokenSolo }).catch(() => {});
    if (tokenHost) await api('/api/eval/session', { method: 'DELETE', token: tokenHost }).catch(() => {});
    if (tokenPart) await api('/api/eval/session', { method: 'DELETE', token: tokenPart }).catch(() => {});
  }
});

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------

async function main() {
  let failed = 0;
  for (const c of detCases) {
    try {
      await c.fn();
      console.log(`PASS [det] ${c.name}`);
    } catch (err: unknown) {
      failed += 1;
      console.error(`FAIL [det] ${c.name}:`, err instanceof Error ? err.message : err);
    }
  }
  if (RUN_LIVE) {
    for (const c of liveCases) {
      try {
        await c.fn();
        console.log(`PASS [live] ${c.name}`);
      } catch (err: unknown) {
        failed += 1;
        console.error(`FAIL [live] ${c.name}:`, err instanceof Error ? err.message : err);
      }
    }
  }
  const total = detCases.length + (RUN_LIVE ? liveCases.length : 0);
  console.log(`\nSUMMARY: ${total - failed}/${total} passed`);
  if (failed > 0) process.exit(1);
}

void main();
