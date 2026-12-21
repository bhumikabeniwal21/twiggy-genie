import assert from 'node:assert/strict';
import {
  SHARED_PREP_DISCLAIMER,
  allocateGroupShares,
  computeGroupAllocationsHash,
  computeGroupCartHash,
  computeGroupConstraintsHash,
  evaluateGroupSafety,
  generateInviteToken,
  hashInviteToken,
  isInviteUsable,
  type GroupAllocationInputMember,
} from '../../server/groups/groupPolicy.ts';
import {
  classifyWeatherCategory,
  clearWeatherCache,
  getWeatherForCity,
  openMeteoResponseSchema,
} from '../../server/weather/weatherService.ts';

const BASE_URL = process.env.EVAL_BASE_URL ?? 'http://127.0.0.1:3000';
const RUN_LIVE = process.argv.includes('--live');

interface TestResult {
  name: string;
  ok: boolean;
  detail?: string;
}

const results: TestResult[] = [];

async function test(name: string, fn: () => Promise<void> | void): Promise<void> {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`PASS  ${name}`);
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : String(err);
    results.push({ name, ok: false, detail });
    console.error(`FAIL  ${name}: ${detail}`);
  }
}

async function createEvalSession(profile: {
  diet: 'veg' | 'jain' | 'eggetarian' | 'nonveg';
  allergens: string[];
  city: string;
  budget: number;
}): Promise<string> {
  const res = await fetch(`${BASE_URL}/api/eval/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(profile),
  });
  assert.equal(res.status, 200, `eval token expected 200, got ${res.status}`);
  const data = (await res.json()) as { token: string };
  assert.ok(data.token && data.token.length > 20, 'missing JWT');
  return data.token;
}

async function deleteEvalSession(token: string): Promise<void> {
  await fetch(`${BASE_URL}/api/eval/session`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
  }).catch(() => undefined);
}

async function apiJson<T>(
  path: string,
  options: RequestInit & { token?: string } = {},
): Promise<{ status: number; body: T }> {
  const headers = new Headers(options.headers);
  if (options.token) headers.set('Authorization', `Bearer ${options.token}`);
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const res = await fetch(`${BASE_URL}${path}`, { ...options, headers });
  const body = (await res.json()) as T;
  return { status: res.status, body };
}

function makeSampleMembers(): GroupAllocationInputMember[] {
  return [
    {
      memberId: 'm_host',
      userId: 'u_host',
      role: 'HOST',
      displayName: 'Aarav',
      contributionBudget: null,
      profile: {
        dietaryPreference: 'veg',
        allergens: [],
        defaultBudget: 1000,
        city: 'Bengaluru',
      },
      items: [
        {
          itemId: 'i1',
          dishId: 'd1',
          quantity: 1,
          dish: {
            id: 'd1',
            name: 'Paneer Tikka',
            dietaryType: 'veg',
            jainCompatible: false,
            allergens: ['dairy'],
            price: 250,
            isAvailable: true,
          },
        },
      ],
    },
    {
      memberId: 'm_p1',
      userId: 'u_p1',
      role: 'PARTICIPANT',
      displayName: 'Priya',
      contributionBudget: 400,
      profile: {
        dietaryPreference: 'jain',
        allergens: ['peanut'],
        defaultBudget: 500,
        city: 'Bengaluru',
      },
      items: [
        {
          itemId: 'i2',
          dishId: 'd2',
          quantity: 1,
          dish: {
            id: 'd2',
            name: 'Jain Dal Tadka',
            dietaryType: 'jain',
            jainCompatible: true,
            allergens: [],
            price: 180,
            isAvailable: true,
          },
        },
      ],
    },
  ];
}

async function runUnitTests(): Promise<void> {
  await test('invite token hashing is deterministic, non-reversible, and high-entropy', () => {
    const t1 = generateInviteToken();
    const t2 = generateInviteToken();
    assert.notEqual(t1, t2);
    assert.ok(t1.length >= 24);
    assert.equal(hashInviteToken(t1), hashInviteToken(t1));
    assert.notEqual(hashInviteToken(t1), t1);
    assert.equal(hashInviteToken(t1).length, 64);
  });

  await test('invite usability blocks expired, revoked, paused, and closed groups', () => {
    const hash = hashInviteToken('sample-invite-token-123456');
    const now = Date.now();
    const future = new Date(now + 60_000);
    const past = new Date(now - 60_000);

    assert.equal(
      isInviteUsable({
        inviteEnabled: true,
        inviteTokenHash: hash,
        inviteExpiresAt: future,
        inviteRevokedAt: null,
        status: 'OPEN',
        nowMs: now,
      }).usable,
      true,
    );
    assert.equal(
      isInviteUsable({
        inviteEnabled: false,
        inviteTokenHash: hash,
        inviteExpiresAt: future,
        inviteRevokedAt: null,
        status: 'OPEN',
        nowMs: now,
      }).usable,
      false,
    );
    assert.equal(
      isInviteUsable({
        inviteEnabled: true,
        inviteTokenHash: hash,
        inviteExpiresAt: past,
        inviteRevokedAt: null,
        status: 'OPEN',
        nowMs: now,
      }).usable,
      false,
    );
    assert.equal(
      isInviteUsable({
        inviteEnabled: true,
        inviteTokenHash: hash,
        inviteExpiresAt: future,
        inviteRevokedAt: new Date(now - 1000),
        status: 'OPEN',
        nowMs: now,
      }).usable,
      false,
    );
    assert.equal(
      isInviteUsable({
        inviteEnabled: true,
        inviteTokenHash: hash,
        inviteExpiresAt: future,
        inviteRevokedAt: null,
        status: 'CLOSED',
        nowMs: now,
      }).usable,
      false,
    );
  });

  await test('integer cost-share balancing sums identically to server total with zero drift', () => {
    const members: GroupAllocationInputMember[] = [
      ...makeSampleMembers(),
      {
        memberId: 'm_p2',
        userId: 'u_p2',
        role: 'PARTICIPANT',
        displayName: 'Rohan',
        contributionBudget: 600,
        profile: {
          dietaryPreference: 'nonveg',
          allergens: [],
          defaultBudget: 600,
          city: 'Bengaluru',
        },
        items: [
          {
            itemId: 'i3',
            dishId: 'd3',
            quantity: 1,
            dish: {
              id: 'd3',
              name: 'Grilled Wrap',
              dietaryType: 'nonveg',
              jainCompatible: false,
              allergens: ['gluten'],
              price: 199,
              isAvailable: true,
            },
          },
        ],
      },
    ];
    const { pricing, byMemberId } = allocateGroupShares({
      members,
      deliveryFeeFlat: 30,
      taxRatePercent: 5,
    });
    const sumSub = Array.from(byMemberId.values()).reduce((s, x) => s + x.subtotal, 0);
    const sumFee = Array.from(byMemberId.values()).reduce((s, x) => s + x.deliveryFeeShare, 0);
    const sumTax = Array.from(byMemberId.values()).reduce((s, x) => s + x.taxShare, 0);
    const sumTotal = Array.from(byMemberId.values()).reduce((s, x) => s + x.totalShare, 0);

    assert.equal(sumSub, pricing.subtotal);
    assert.equal(sumFee, pricing.deliveryFee);
    assert.equal(sumTax, pricing.taxes);
    assert.equal(sumTotal, pricing.total);
  });

  await test('group safety enforces per-member allergens/diet and redacts medical tokens from hostSafeNotice', () => {
    const members = makeSampleMembers();
    // Give participant Priya (jain, peanut allergy) a dish with peanut + non-jain
    members[1].items[0].dish = {
      id: 'd_bad',
      name: 'Peanut Masala Bowl',
      dietaryType: 'veg',
      jainCompatible: false,
      allergens: ['peanut'],
      price: 180,
      isAvailable: true,
    };

    const result = evaluateGroupSafety({
      groupCity: 'Bengaluru',
      restaurantName: 'Spice Garden',
      restaurantCity: 'Bengaluru',
      restaurantIsOpen: true,
      groupBudgetLimit: 2000,
      members,
      deliveryFeeFlat: 30,
      taxRatePercent: 5,
    });

    assert.equal(result.allowed, false);
    const priya = result.memberShares.find((s) => s.memberId === 'm_p1')!;
    assert.equal(priya.safetyAllowed, false);
    assert.ok(priya.selfViolationMessages.length >= 1);
    assert.ok(priya.hostSafeNotice !== null);
    // Strict privacy: hostSafeNotice must NEVER leak allergen or Jain tokens
    assert.equal(/peanut/i.test(priya.hostSafeNotice!), false);
    assert.equal(/jain/i.test(priya.hostSafeNotice!), false);
  });

  await test('group safety enforces participant budget cap and host group spending cap', () => {
    const members = makeSampleMembers();
    members[1].contributionBudget = 150;
    const result = evaluateGroupSafety({
      groupCity: 'Bengaluru',
      restaurantName: 'Spice Garden',
      restaurantCity: 'Bengaluru',
      restaurantIsOpen: true,
      groupBudgetLimit: 300,
      members,
      deliveryFeeFlat: 30,
      taxRatePercent: 5,
    });
    assert.equal(result.allowed, false);
    assert.ok(result.blockingIssues.some((b) => b.code === 'MEMBER_BUDGET_EXCEEDED'));
    assert.ok(result.blockingIssues.some((b) => b.code === 'GROUP_BUDGET_EXCEEDED'));
    assert.ok(SHARED_PREP_DISCLAIMER.toLowerCase().includes('cross-contact'));
  });

  await test('confirmation hashes change when cart, allocations, or member safety profiles change', () => {
    const cartH1 = computeGroupCartHash({
      groupOrderId: 'g1',
      hostUserId: 'h1',
      restaurantId: 'r1',
      items: [{ memberId: 'm1', userId: 'u1', dishId: 'd1', quantity: 1, unitPrice: 200 }],
    });
    const cartH2 = computeGroupCartHash({
      groupOrderId: 'g1',
      hostUserId: 'h1',
      restaurantId: 'r1',
      items: [{ memberId: 'm1', userId: 'u1', dishId: 'd1', quantity: 2, unitPrice: 200 }],
    });
    assert.notEqual(cartH1, cartH2);

    const allocH1 = computeGroupAllocationsHash([
      { memberId: 'm1', subtotal: 200, deliveryFeeShare: 30, taxShare: 10, totalShare: 240 },
    ]);
    const allocH2 = computeGroupAllocationsHash([
      { memberId: 'm1', subtotal: 200, deliveryFeeShare: 15, taxShare: 10, totalShare: 225 },
    ]);
    assert.notEqual(allocH1, allocH2);

    const cH1 = computeGroupConstraintsHash({
      deliveryCity: 'Bengaluru',
      deliveryAddress: '12 MG Rd',
      groupBudgetLimit: 1000,
      members: [
        {
          memberId: 'm1',
          userId: 'u1',
          contributionBudget: 400,
          dietaryPreference: 'veg',
          allergens: [],
          defaultBudget: 500,
          city: 'Bengaluru',
        },
      ],
    });
    const cH2 = computeGroupConstraintsHash({
      deliveryCity: 'Bengaluru',
      deliveryAddress: '12 MG Rd',
      groupBudgetLimit: 1000,
      members: [
        {
          memberId: 'm1',
          userId: 'u1',
          contributionBudget: 400,
          dietaryPreference: 'veg',
          allergens: ['peanut'],
          defaultBudget: 500,
          city: 'Bengaluru',
        },
      ],
    });
    assert.notEqual(cH1, cH2);
  });

  await test('weather schema validation and WMO category classification work deterministically', () => {
    assert.equal(
      classifyWeatherCategory({ weatherCode: 61, temperatureC: 24, precipitationMm: 2.1, rainMm: 2.1 }),
      'rainy',
    );
    assert.equal(
      classifyWeatherCategory({ weatherCode: 0, temperatureC: 34, precipitationMm: 0, rainMm: 0 }),
      'hot',
    );
    assert.equal(
      classifyWeatherCategory({ weatherCode: 2, temperatureC: 15, precipitationMm: 0, rainMm: 0 }),
      'cold',
    );
    assert.equal(
      classifyWeatherCategory({ weatherCode: 1, temperatureC: 24, precipitationMm: 0, rainMm: 0 }),
      'pleasant',
    );

    const bad = openMeteoResponseSchema.safeParse({ latitude: 12.97, current: { temperature_2m: 999 } });
    assert.equal(bad.success, false);
  });

  await test('weather service handles invalid JSON and network failure without fabricating weather', async () => {
    clearWeatherCache();
    const invalidFetch = (async () =>
      new Response(JSON.stringify({ surprise: 'not-weather' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    const badRes = await getWeatherForCity('Bengaluru', { fetchImpl: invalidFetch, bypassCache: true });
    assert.equal(badRes.available, false);
    assert.equal(badRes.weather, null);

    const failFetch = (async () => {
      throw new Error('ECONNREFUSED');
    }) as typeof fetch;
    const errRes = await getWeatherForCity('Bengaluru', { fetchImpl: failFetch, bypassCache: true });
    assert.equal(errRes.available, false);
    assert.equal(errRes.weather, null);

    // Valid mocked payload should succeed and cache cleanly
    let callCount = 0;
    const goodFetch = (async () => {
      callCount += 1;
      return new Response(
        JSON.stringify({
          latitude: 12.97,
          longitude: 77.59,
          current: {
            time: '2026-12-21T12:00',
            temperature_2m: 26.5,
            relative_humidity_2m: 62,
            apparent_temperature: 27.1,
            precipitation: 0,
            rain: 0,
            weather_code: 2,
            wind_speed_10m: 9.4,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;
    const r1 = await getWeatherForCity('Bengaluru', { fetchImpl: goodFetch, nowMs: 1_000_000 });
    const r2 = await getWeatherForCity('Bengaluru', { fetchImpl: goodFetch, nowMs: 1_000_500 });
    assert.equal(r1.available, true);
    assert.equal(r2.available, true);
    assert.equal(r1.weather?.cached, false);
    assert.equal(r2.weather?.cached, true);
    assert.equal(callCount, 1);
    clearWeatherCache();
  });
}

async function runLiveTests(): Promise<void> {
  const hostToken = await createEvalSession({
    diet: 'nonveg',
    allergens: [],
    city: 'Bengaluru',
    budget: 5000,
  });
  const p1Token = await createEvalSession({
    diet: 'veg',
    allergens: ['peanut'],
    city: 'Bengaluru',
    budget: 5000,
  });
  const p2Token = await createEvalSession({
    diet: 'nonveg',
    allergens: [],
    city: 'Bengaluru',
    budget: 5000,
  });

  try {
    // Pick an open restaurant in Bengaluru that has both veg-peanut-free and peanut or nonveg dishes
    const searchRes = await apiJson<{
      restaurants: Array<{ id: string; name: string; isOpen: boolean }>;
    }>('/api/restaurants?city=Bengaluru&limit=25', { token: hostToken });
    assert.equal(searchRes.status, 200);
    const openRest = searchRes.body.restaurants.find((r) => r.isOpen);
    assert.ok(openRest, 'need at least one open restaurant in Bengaluru');

    const menuRes = await apiJson<{
      dishes: Array<{
        id: string;
        name: string;
        price: number;
        dietaryType: string;
        allergens: string[];
        isAvailable: boolean;
      }>;
    }>(`/api/restaurants/${openRest.id}/menu`, { token: hostToken });
    assert.equal(menuRes.status, 200);

    const availableDishes = menuRes.body.dishes.filter((d) => d.isAvailable);
    const hostSafeDish = availableDishes[0];
    const p1SafeDish = availableDishes.find(
      (d) =>
        (d.dietaryType === 'veg' || d.dietaryType === 'jain') &&
        !d.allergens.some((a) => a.toLowerCase() === 'peanut'),
    );
    const p1UnsafeDish = availableDishes.find(
      (d) =>
        d.dietaryType === 'nonveg' ||
        d.dietaryType === 'eggetarian' ||
        d.allergens.some((a) => a.toLowerCase() === 'peanut'),
    );
    assert.ok(hostSafeDish && p1SafeDish, 'need safe dishes for host and veg participant');

    let groupId = '';
    let inviteToken = '';
    let p1ItemId = '';

    await test('[live] host creates group order and invite token is generated', async () => {
      const res = await apiJson<{
        group: { id: string; myRole: string; invite: { usable: boolean } };
        inviteToken: string;
        inviteUrl: string;
      }>('/api/groups', {
        method: 'POST',
        token: hostToken,
        body: JSON.stringify({
          name: 'Phase 10B Test Group',
          restaurantId: openRest.id,
          groupBudgetLimit: 10000,
        }),
      });
      assert.equal(res.status, 201);
      assert.equal(res.body.group.myRole, 'HOST');
      assert.equal(res.body.group.invite.usable, true);
      assert.ok(res.body.inviteToken.length >= 24);
      groupId = res.body.group.id;
      inviteToken = res.body.inviteToken;
    });

    await test('[live] non-member is blocked with 403 from reading group', async () => {
      const res = await apiJson(`/api/groups/${groupId}`, { token: p2Token });
      assert.equal(res.status, 403);
    });

    await test('[live] participant joins via valid invite and invalid/rotated invite is rejected', async () => {
      const joinBad = await apiJson('/api/groups/join', {
        method: 'POST',
        token: p1Token,
        body: JSON.stringify({ token: 'invalid-token-value-1234567890' }),
      });
      assert.equal(joinBad.status, 404);

      const joinOk = await apiJson<{
        group: { id: string; myRole: string; delivery: { address: string | null } };
      }>('/api/groups/join', {
        method: 'POST',
        token: p1Token,
        body: JSON.stringify({ token: inviteToken }),
      });
      assert.equal(joinOk.status, 200);
      assert.equal(joinOk.body.group.myRole, 'PARTICIPANT');
      assert.equal(joinOk.body.group.delivery.address, null);

      // Rotate invite — old token must fail
      const rotated = await apiJson<{ inviteToken: string }>(
        `/api/groups/${groupId}/invite/rotate`,
        { method: 'POST', token: hostToken, body: '{}' },
      );
      assert.equal(rotated.status, 200);
      const oldJoin = await apiJson('/api/groups/join', {
        method: 'POST',
        token: p2Token,
        body: JSON.stringify({ token: inviteToken }),
      });
      assert.equal(oldJoin.status, 404);
      inviteToken = rotated.body.inviteToken;

      // Pause invite — joining while paused must return 403
      const paused = await apiJson(`/api/groups/${groupId}`, {
        method: 'PATCH',
        token: hostToken,
        body: JSON.stringify({ inviteEnabled: false }),
      });
      assert.equal(paused.status, 200);
      const joinPaused = await apiJson('/api/groups/join', {
        method: 'POST',
        token: p2Token,
        body: JSON.stringify({ token: inviteToken }),
      });
      assert.equal(joinPaused.status, 403);

      // Resume so P2 can join later if needed
      await apiJson(`/api/groups/${groupId}`, {
        method: 'PATCH',
        token: hostToken,
        body: JSON.stringify({ inviteEnabled: true }),
      });
    });

    await test('[live] participant diet/allergen violation is blocked with 400 SAFETY_VIOLATION', async () => {
      if (!p1UnsafeDish) return; // Skip only if chosen restaurant has no non-veg/peanut dishes
      const res = await apiJson<{ error: { code: string } }>(`/api/groups/${groupId}/items`, {
        method: 'POST',
        token: p1Token,
        body: JSON.stringify({ dishId: p1UnsafeDish.id, quantity: 1 }),
      });
      assert.equal(res.status, 400);
      assert.equal(res.body.error.code, 'SAFETY_VIOLATION');
    });

    await test('[live] host & participant add own items; cross-participant edits & participant checkout blocked with 403', async () => {
      const addHost = await apiJson<{ group: { members: Array<{ isSelf: boolean; items: Array<{ id: string }> }> } }>(
        `/api/groups/${groupId}/items`,
        {
          method: 'POST',
          token: hostToken,
          body: JSON.stringify({ dishId: hostSafeDish.id, quantity: 1 }),
        },
      );
      assert.equal(addHost.status, 200);

      const addP1 = await apiJson<{ group: { members: Array<{ isSelf: boolean; items: Array<{ id: string }> }> } }>(
        `/api/groups/${groupId}/items`,
        {
          method: 'POST',
          token: p1Token,
          body: JSON.stringify({ dishId: p1SafeDish.id, quantity: 1 }),
        },
      );
      assert.equal(addP1.status, 200);
      const selfMember = addP1.body.group.members.find((m) => m.isSelf);
      assert.ok(selfMember && selfMember.items.length === 1);
      p1ItemId = selfMember.items[0].id;

      // Host cannot edit or delete participant's item
      const hostPatchP1 = await apiJson(`/api/groups/${groupId}/items/${p1ItemId}`, {
        method: 'PATCH',
        token: hostToken,
        body: JSON.stringify({ quantity: 2 }),
      });
      assert.equal(hostPatchP1.status, 403);

      const hostDelP1 = await apiJson(`/api/groups/${groupId}/items/${p1ItemId}`, {
        method: 'DELETE',
        token: hostToken,
      });
      assert.equal(hostDelP1.status, 403);

      // Participant cannot preview or place final order
      const p1Preview = await apiJson(`/api/groups/${groupId}/preview`, {
        method: 'POST',
        token: p1Token,
        body: '{}',
      });
      assert.equal(p1Preview.status, 403);
    });

    await test('[live] confirmation invalidates after cart edit', async () => {
      const prev1 = await apiJson<{ preview: { confirmationId: string } }>(
        `/api/groups/${groupId}/preview`,
        { method: 'POST', token: hostToken, body: '{}' },
      );
      assert.equal(prev1.status, 200);

      // Participant changes quantity -> invalidates confirmation
      const edit = await apiJson(`/api/groups/${groupId}/items/${p1ItemId}`, {
        method: 'PATCH',
        token: p1Token,
        body: JSON.stringify({ quantity: 2 }),
      });
      assert.equal(edit.status, 200);

      const placeStale = await apiJson(`/api/groups/${groupId}/place`, {
        method: 'POST',
        token: hostToken,
        body: JSON.stringify({ confirmationId: prev1.body.preview.confirmationId }),
      });
      assert.equal(placeStale.status, 409);
    });

    await test('[live] high-value ack (>2000) enforced and concurrent placement allows exactly 1 order', async () => {
      // Force total above ₹2000 using quantity up to 20 (or pick highest priced dish)
      const pricey = [...availableDishes].sort((a, b) => b.price - a.price)[0];
      const qtyNeeded = Math.min(20, Math.max(1, Math.ceil(2200 / pricey.price)));
      const bump = await apiJson(`/api/groups/${groupId}/items`, {
        method: 'POST',
        token: hostToken,
        body: JSON.stringify({ dishId: pricey.id, quantity: qtyNeeded }),
      });
      assert.equal(bump.status, 200);

      const prev2 = await apiJson<{
        preview: {
          confirmationId: string;
          requiresHighValueAck: boolean;
          highValueAckToken: string | null;
          pricing: { total: number };
        };
      }>(`/api/groups/${groupId}/preview`, { method: 'POST', token: hostToken, body: '{}' });
      assert.equal(prev2.status, 200);

      if (prev2.body.preview.requiresHighValueAck) {
        const missingAck = await apiJson(`/api/groups/${groupId}/place`, {
          method: 'POST',
          token: hostToken,
          body: JSON.stringify({ confirmationId: prev2.body.preview.confirmationId }),
        });
        assert.equal(missingAck.status, 400);
      }

      const payload = JSON.stringify({
        confirmationId: prev2.body.preview.confirmationId,
        ...(prev2.body.preview.highValueAckToken
          ? { highValueAckToken: prev2.body.preview.highValueAckToken }
          : {}),
      });

      const [r1, r2] = await Promise.all([
        apiJson<{ order?: { id: string; orderNumber: string } }>(`/api/groups/${groupId}/place`, {
          method: 'POST',
          token: hostToken,
          body: payload,
        }),
        apiJson<{ order?: { id: string; orderNumber: string } }>(`/api/groups/${groupId}/place`, {
          method: 'POST',
          token: hostToken,
          body: payload,
        }),
      ]);

      const statuses = [r1.status, r2.status].sort((a, b) => a - b);
      assert.deepEqual(statuses, [201, 409], `expected [201, 409], got ${JSON.stringify(statuses)}`);
    });

    await test('[live] participant leave & host close work cleanly on a fresh group', async () => {
      const created = await apiJson<{ group: { id: string }; inviteToken: string }>('/api/groups', {
        method: 'POST',
        token: hostToken,
        body: JSON.stringify({ name: 'Leave & Close Group', restaurantId: openRest.id }),
      });
      assert.equal(created.status, 201);
      const gid = created.body.group.id;

      const joined = await apiJson('/api/groups/join', {
        method: 'POST',
        token: p2Token,
        body: JSON.stringify({ token: created.body.inviteToken }),
      });
      assert.equal(joined.status, 200);

      const left = await apiJson(`/api/groups/${gid}/leave`, {
        method: 'POST',
        token: p2Token,
        body: '{}',
      });
      assert.equal(left.status, 200);

      const afterLeave = await apiJson(`/api/groups/${gid}`, { token: p2Token });
      assert.equal(afterLeave.status, 403);

      const closed = await apiJson<{ group: { status: string; invite: { usable: boolean } } }>(
        `/api/groups/${gid}/close`,
        { method: 'POST', token: hostToken, body: '{}' },
      );
      assert.equal(closed.status, 200);
      assert.equal(closed.body.group.status, 'CLOSED');
      assert.equal(closed.body.group.invite.usable, false);
    });

    await test('[live] GET /api/recommendations/weather respects profile diet/allergens/city and never fabricates weather', async () => {
      const res = await apiJson<{
        city: string;
        weatherAvailable: boolean;
        weather: { source: string; temperatureC: number } | null;
        dishes: Array<{ allergens: string[]; dietaryType: string; isOpen: boolean }>;
      }>('/api/recommendations/weather', { token: p1Token });
      assert.equal(res.status, 200);
      assert.equal(res.body.city, 'Bengaluru');
      if (res.body.weatherAvailable) {
        assert.ok(res.body.weather !== null);
        assert.equal(res.body.weather.source, 'open-meteo');
        assert.ok(Number.isFinite(res.body.weather.temperatureC));
      } else {
        assert.equal(res.body.weather, null);
      }
      for (const d of res.body.dishes) {
        assert.equal(d.isOpen, true);
        assert.ok(d.dietaryType === 'veg' || d.dietaryType === 'jain');
        assert.equal(
          d.allergens.some((a) => a.toLowerCase() === 'peanut'),
          false,
        );
      }
    });
  } finally {
    await deleteEvalSession(p2Token);
    await deleteEvalSession(p1Token);
    await deleteEvalSession(hostToken);
  }
}

async function main(): Promise<void> {
  await runUnitTests();
  if (RUN_LIVE) {
    await runLiveTests();
  }
  const passed = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\nPhase 10B tests: ${passed} passed, ${failed} failed (total ${results.length})`);
  if (failed > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Fatal test error:', err);
  process.exit(1);
});
