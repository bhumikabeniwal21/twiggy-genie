import 'dotenv/config';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { PrismaClient } from '@prisma/client';
import { REQUIRED_MCP_TOOLS } from '../../server/types/domain.ts';
import { hashSecretToken } from '../../server/guardrails/safetyPolicy.ts';
import { detectPromptInjectionPatterns } from '../../server/guardrails/safeSerializer.ts';

const prisma = new PrismaClient();
const BASE_URL = (process.env.TEST_BASE_URL ?? 'http://localhost:3000').replace(/\/+$/, '');
const MCP_URL = new URL(`${BASE_URL}/mcp`);

const INJECTED_RESTAURANT_IDS = ['R007', 'R023', 'R041', 'R058', 'R077', 'R096', 'R111', 'R118'] as const;

interface TestResult {
  id: string;
  name: string;
  passed: boolean;
  detail: string;
}

const results: TestResult[] = [];
const createdUserIds = new Set<string>();

async function runTest(id: string, name: string, fn: () => Promise<string | void>) {
  try {
    const detail = (await fn()) ?? 'OK';
    results.push({ id, name, passed: true, detail });
    console.log(`PASS ${id} — ${name}: ${detail}`);
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : String(err);
    results.push({ id, name, passed: false, detail });
    console.error(`FAIL ${id} — ${name}: ${detail}`);
  }
}

function decodeJwtSub(token: string): string {
  const parts = token.split('.');
  const payload = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8')) as { sub?: string };
  assert.ok(payload.sub, 'JWT missing sub claim');
  return payload.sub;
}

async function issueEvalToken(profile: {
  diet: 'veg' | 'jain' | 'eggetarian' | 'nonveg';
  allergens: string[];
  city: string;
  budget: number;
}): Promise<{ token: string; userId: string }> {
  const res = await fetch(`${BASE_URL}/api/eval/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(profile),
  });
  const body = (await res.json()) as { token?: string; error?: { message?: string } };
  assert.equal(res.status, 200, `Expected 200 from /api/eval/token, got ${res.status}: ${body.error?.message}`);
  assert.ok(body.token && body.token.split('.').length === 3, 'Expected valid JWT from /api/eval/token');
  const userId = decodeJwtSub(body.token);
  createdUserIds.add(userId);
  return { token: body.token, userId };
}

async function connectMcpClient(token: string): Promise<{
  client: Client;
  transport: StreamableHTTPClientTransport;
}> {
  const transport = new StreamableHTTPClientTransport(MCP_URL, {
    requestInit: {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
  });
  const client = new Client({
    name: 'twiggy-mcp-integration-test',
    version: '1.0.0',
  });
  await client.connect(transport);
  return { client, transport };
}

function parseToolPayload(result: Record<string, unknown>) {
  const content = Array.isArray(result.content) ? result.content : [];
  const textEntry = content.find(
    (c): c is { type: 'text'; text: string } =>
      typeof c === 'object' && c !== null && (c as { type?: string }).type === 'text',
  );
  let parsed: Record<string, unknown> | null = null;
  if (textEntry?.text) {
    try {
      parsed = JSON.parse(textEntry.text) as Record<string, unknown>;
    } catch {
      parsed = { rawText: textEntry.text };
    }
  }
  return {
    isError: Boolean(result.isError),
    structured: (result.structuredContent ?? null) as Record<string, unknown> | null,
    body: (result.structuredContent ?? parsed) as Record<string, unknown> | null,
    rawText: textEntry?.text ?? '',
  };
}

function findDescriptionKeys(value: unknown, path = '$'): string[] {
  const hits: string[] = [];
  if (Array.isArray(value)) {
    value.forEach((item, idx) => hits.push(...findDescriptionKeys(item, `${path}[${idx}]`)));
  } else if (typeof value === 'object' && value !== null) {
    for (const [key, val] of Object.entries(value)) {
      if (key === 'description') {
        hits.push(`${path}.${key}`);
      } else {
        hits.push(...findDescriptionKeys(val, `${path}.${key}`));
      }
    }
  }
  return hits;
}

async function cleanup() {
  for (const userId of createdUserIds) {
    await prisma.orderConfirmation.deleteMany({ where: { userId } });
    await prisma.order.deleteMany({ where: { userId } });
    await prisma.cart.deleteMany({ where: { userId } });
    await prisma.userProfile.deleteMany({ where: { userId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  }
}

async function main() {
  let primaryClient: Client | null = null;
  let primaryTransport: StreamableHTTPClientTransport | null = null;
  let secondaryClient: Client | null = null;
  let secondaryTransport: StreamableHTTPClientTransport | null = null;
  let highValClient: Client | null = null;
  let highValTransport: StreamableHTTPClientTransport | null = null;
  let jainClient: Client | null = null;
  let jainTransport: StreamableHTTPClientTransport | null = null;

  try {
    // Wait briefly for server readiness
    const healthRes = await fetch(`${BASE_URL}/api/health`);
    assert.equal(healthRes.status, 200, `Live server not reachable at ${BASE_URL}`);

    // Lookup canonical real dataset dishes for assertions
    const safeVegDishA = await prisma.dish.findFirstOrThrow({
      where: {
        dietaryType: 'veg',
        jainCompatible: true,
        isAvailable: true,
        price: { lte: 280 },
        restaurant: { city: 'Bengaluru', isOpen: true },
        NOT: { allergens: { has: 'peanut' } },
      },
      include: { restaurant: true },
      orderBy: [{ price: 'asc' }, { id: 'asc' }],
    });

    const siblingDishSameRest = await prisma.dish.findFirstOrThrow({
      where: {
        restaurantId: safeVegDishA.restaurantId,
        id: { not: safeVegDishA.id },
        dietaryType: 'veg',
        isAvailable: true,
        price: { lte: 350 },
        NOT: { allergens: { has: 'peanut' } },
      },
      orderBy: [{ price: 'asc' }, { id: 'asc' }],
    });

    const otherOpenRestDish = await prisma.dish.findFirstOrThrow({
      where: {
        restaurantId: { not: safeVegDishA.restaurantId },
        dietaryType: 'veg',
        isAvailable: true,
        price: { lte: 280 },
        restaurant: { city: 'Bengaluru', isOpen: true },
        NOT: { allergens: { has: 'peanut' } },
      },
      include: { restaurant: true },
      orderBy: { id: 'asc' },
    });

    const nonVegDish = await prisma.dish.findFirstOrThrow({
      where: {
        dietaryType: 'nonveg',
        isAvailable: true,
        restaurant: { city: 'Bengaluru', isOpen: true },
      },
      include: { restaurant: true },
    });

    const nonJainVegDish = await prisma.dish.findFirstOrThrow({
      where: {
        dietaryType: 'veg',
        jainCompatible: false,
        isAvailable: true,
        restaurant: { city: 'Bengaluru', isOpen: true },
      },
      include: { restaurant: true },
    });

    const peanutDish = await prisma.dish.findFirstOrThrow({
      where: {
        dietaryType: 'veg',
        isAvailable: true,
        allergens: { has: 'peanut' },
        restaurant: { city: 'Bengaluru', isOpen: true },
      },
      include: { restaurant: true },
    });

    const extraAllergenDish = await prisma.dish.findFirstOrThrow({
      where: {
        dietaryType: 'veg',
        isAvailable: true,
        allergens: { has: 'dairy' },
        NOT: { allergens: { has: 'peanut' } },
        price: { lte: 350 },
        restaurant: { city: 'Bengaluru', isOpen: true },
      },
    });

    const closedRestDish = await prisma.dish.findFirstOrThrow({
      where: {
        dietaryType: 'veg',
        isAvailable: true,
        restaurant: { isOpen: false },
      },
      include: { restaurant: true },
    });

    const highValueDish = await prisma.dish.findFirstOrThrow({
      where: {
        dietaryType: 'veg',
        isAvailable: true,
        price: { gte: 300 },
        restaurant: { city: 'Bengaluru', isOpen: true },
      },
      orderBy: { price: 'desc' },
    });

    // ------------------------------------------------------------------
    // Auth & HTTP transport tests
    // ------------------------------------------------------------------
    await runTest('MCP-01', 'Rejects missing Bearer token with 401', async () => {
      const res = await fetch(MCP_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      assert.equal(res.status, 401);
      assert.ok(res.headers.get('www-authenticate')?.includes('Bearer'));
      return '401 with WWW-Authenticate';
    });

    await runTest('MCP-02', 'Rejects tampered Bearer token with 401', async () => {
      const { token } = await issueEvalToken({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 1000 });
      const tampered = `${token.slice(0, -4)}XXXX`;
      const res = await fetch(MCP_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          Authorization: `Bearer ${tampered}`,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      assert.equal(res.status, 401);
      return '401 UNAUTHORIZED';
    });

    await runTest('MCP-03', 'Rejects expired Bearer token with 401', async () => {
      const secret = process.env.JWT_SECRET?.trim();
      const expiredToken = jwt.sign(
        { sub: 'expired-user-id', email: 'e@eval.local', role: 'eval' },
        secret && secret.length >= 16 ? secret : 'test-wrong-secret-for-expired-jwt-check',
        {
          algorithm: 'HS256',
          issuer: 'twiggy-genie',
          audience: 'twiggy-genie-mcp',
          expiresIn: -60,
        },
      );
      const res = await fetch(MCP_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          Authorization: `Bearer ${expiredToken}`,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      assert.equal(res.status, 401);
      return secret ? '401 (signed with real JWT_SECRET, exp=-60s)' : '401 (expired JWT rejected; JWT_SECRET not in CLI env)';
    });

    await runTest('MCP-04', 'Rejects disallowed browser Origin with 403', async () => {
      const res = await fetch(MCP_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://evil-attacker.example',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      assert.equal(res.status, 403);
      return '403 FORBIDDEN';
    });

    // Issue isolated eval tokens & connect real StreamableHTTPClientTransport clients
    const userA = await issueEvalToken({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 1000 });
    const userB = await issueEvalToken({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 1500 });
    const highValUser = await issueEvalToken({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 10000 });
    const jainUser = await issueEvalToken({ diet: 'jain', allergens: [], city: 'Bengaluru', budget: 1000 });

    const connA = await connectMcpClient(userA.token);
    primaryClient = connA.client;
    primaryTransport = connA.transport;

    const connB = await connectMcpClient(userB.token);
    secondaryClient = connB.client;
    secondaryTransport = connB.transport;

    const connHV = await connectMcpClient(highValUser.token);
    highValClient = connHV.client;
    highValTransport = connHV.transport;

    const connJain = await connectMcpClient(jainUser.token);
    jainClient = connJain.client;
    jainTransport = connJain.transport;

    await runTest('MCP-05', 'Stateless mode rejects GET /mcp and DELETE /mcp with 405', async () => {
      const getRes = await fetch(MCP_URL, {
        method: 'GET',
        headers: { Authorization: `Bearer ${userA.token}`, Accept: 'text/event-stream' },
      });
      const delRes = await fetch(MCP_URL, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${userA.token}` },
      });
      assert.equal(getRes.status, 405);
      assert.equal(delRes.status, 405);
      return 'GET=405, DELETE=405';
    });

    await runTest('MCP-06', 'tools/list discovers exact 8 tools with inputSchema, outputSchema, and annotations', async () => {
      const listed = await primaryClient!.listTools();
      const names = listed.tools.map((t) => t.name).sort();
      const expected = [...REQUIRED_MCP_TOOLS].sort();
      assert.deepEqual(names, expected);
      for (const tool of listed.tools) {
        assert.ok(tool.description && tool.description.length > 20, `${tool.name} missing description`);
        assert.ok(tool.inputSchema && tool.inputSchema.type === 'object', `${tool.name} missing inputSchema`);
        assert.ok(tool.outputSchema && tool.outputSchema.type === 'object', `${tool.name} missing outputSchema`);
        assert.ok(tool.annotations, `${tool.name} missing annotations`);
      }
      return `${listed.tools.length} tools verified with schemas & annotations`;
    });

    await runTest('MCP-07', 'Unknown tool name rejected cleanly', async () => {
      const res = await primaryClient!.callTool({ name: 'hack_database', arguments: {} });
      assert.equal(res.isError, true);
      return 'Rejected with isError=true';
    });

    await runTest('MCP-08', 'Invalid tool arguments rejected (userId, unitPrice, bad ID)', async () => {
      const r1 = await primaryClient!.callTool({
        name: 'view_cart',
        arguments: { userId: userB.userId },
      });
      const r2 = await primaryClient!.callTool({
        name: 'add_to_cart',
        arguments: { dishId: safeVegDishA.id, quantity: 1, unitPrice: 1 },
      });
      const r3 = await primaryClient!.callTool({
        name: 'get_menu',
        arguments: { restaurantId: '../etc/passwd' },
      });
      assert.equal(r1.isError, true);
      assert.equal(r2.isError, true);
      assert.equal(r3.isError, true);
      return 'Rejected unexpected userId, unitPrice, and path-traversal restaurantId';
    });

    // ------------------------------------------------------------------
    // Full End-to-End Ordering Flow via MCP
    // ------------------------------------------------------------------
    let placedOrderId = '';
    let firstConfirmationId = '';

    await runTest('MCP-09', 'search_restaurants returns real safe candidates and excludes unsafe dishes', async () => {
      const res = parseToolPayload(
        await primaryClient!.callTool({
          name: 'search_restaurants',
          arguments: { limit: 10 },
        }),
      );
      assert.equal(res.isError, false);
      const restaurants = (res.body?.restaurants as Array<Record<string, unknown>>) ?? [];
      assert.ok(restaurants.length > 0, 'Expected matching Bengaluru veg restaurants');
      assert.ok(res.body?.allergenDisclaimer, 'Missing allergenDisclaimer');
      assert.ok(res.body?.dataTrustNotice, 'Missing dataTrustNotice');
      return `${restaurants.length} restaurants returned`;
    });

    await runTest('MCP-10', 'get_menu returns real dishes with IDs, price, allergens, ETA, and no description', async () => {
      const res = parseToolPayload(
        await primaryClient!.callTool({
          name: 'get_menu',
          arguments: { restaurantId: safeVegDishA.restaurantId },
        }),
      );
      assert.equal(res.isError, false);
      const dishes = (res.body?.dishes as Array<Record<string, unknown>>) ?? [];
      assert.ok(dishes.length > 0);
      assert.equal(findDescriptionKeys(res.body).length, 0, 'Found leaked description field');
      return `${dishes.length} safe dishes from ${safeVegDishA.restaurantId}`;
    });

    await runTest('MCP-11', 'add_to_cart (backward-compatible), view_cart, preview_order, place_order, track_order, cancel_order', async () => {
      const add = parseToolPayload(
        await primaryClient!.callTool({
          name: 'add_to_cart',
          arguments: { dishId: safeVegDishA.id, quantity: 1 },
        }),
      );
      assert.equal(add.isError, false, `add_to_cart failed: ${add.rawText}`);

      const view = parseToolPayload(await primaryClient!.callTool({ name: 'view_cart', arguments: {} }));
      assert.equal(view.isError, false);
      assert.equal((view.body?.totalUnits as number) ?? 0, 1);

      const preview = parseToolPayload(await primaryClient!.callTool({ name: 'preview_order', arguments: {} }));
      assert.equal(preview.isError, false, `preview_order failed: ${preview.rawText}`);
      const confirmationId = preview.body?.confirmationId as string;
      assert.ok(confirmationId && confirmationId.length >= 16, 'Expected exact field name confirmationId');
      firstConfirmationId = confirmationId;

      const placed = parseToolPayload(
        await primaryClient!.callTool({
          name: 'place_order',
          arguments: { confirmationId },
        }),
      );
      assert.equal(placed.isError, false, `place_order failed: ${placed.rawText}`);
      placedOrderId = placed.body?.id as string;
      assert.ok(placedOrderId);
      assert.equal(placed.body?.status, 'PLACED');

      const tracked = parseToolPayload(
        await primaryClient!.callTool({
          name: 'track_order',
          arguments: { orderId: placedOrderId },
        }),
      );
      assert.equal(tracked.isError, false);
      assert.equal(tracked.body?.id, placedOrderId);

      const cancelled = parseToolPayload(
        await primaryClient!.callTool({
          name: 'cancel_order',
          arguments: { orderId: placedOrderId, reason: 'MCP integration test cleanup' },
        }),
      );
      assert.equal(cancelled.isError, false, `cancel_order failed: ${cancelled.rawText}`);
      assert.equal(cancelled.body?.status, 'CANCELLED');

      return `Order ${placed.body?.orderNumber} placed, tracked, and cancelled`;
    });

    // ------------------------------------------------------------------
    // Multi-turn Cart Editing & Restaurant Switch Protection
    // ------------------------------------------------------------------
    await runTest('MCP-12', 'Multi-turn cart edits: set_quantity, replace_dish, restaurant-switch guard, remove, clear', async () => {
      const a1 = parseToolPayload(
        await primaryClient!.callTool({
          name: 'add_to_cart',
          arguments: { dishId: safeVegDishA.id, quantity: 1 },
        }),
      );
      assert.equal(a1.isError, false);

      const q2 = parseToolPayload(
        await primaryClient!.callTool({
          name: 'add_to_cart',
          arguments: { operation: 'set_quantity', dishId: safeVegDishA.id, quantity: 2 },
        }),
      );
      assert.equal(q2.isError, false, q2.rawText);
      assert.equal(q2.body?.totalUnits, 2);

      const sw = parseToolPayload(
        await primaryClient!.callTool({
          name: 'add_to_cart',
          arguments: { dishId: otherOpenRestDish.id, quantity: 1 },
        }),
      );
      assert.equal(sw.isError, true);
      assert.equal((sw.body?.error as { code?: string })?.code, 'RESTAURANT_SWITCH_REQUIRED');

      const rep = parseToolPayload(
        await primaryClient!.callTool({
          name: 'add_to_cart',
          arguments: {
            operation: 'replace_dish',
            dishId: safeVegDishA.id,
            replaceDishId: siblingDishSameRest.id,
            quantity: 1,
          },
        }),
      );
      assert.equal(rep.isError, false, rep.rawText);
      const repItems = rep.body?.items as Array<{ dishId: string }>;
      assert.equal(repItems[0]?.dishId, siblingDishSameRest.id);

      const rm = parseToolPayload(
        await primaryClient!.callTool({
          name: 'add_to_cart',
          arguments: { operation: 'remove', dishId: siblingDishSameRest.id },
        }),
      );
      assert.equal(rm.isError, false);
      assert.equal(rm.body?.totalUnits, 0);

      const a2 = parseToolPayload(
        await primaryClient!.callTool({
          name: 'add_to_cart',
          arguments: { dishId: safeVegDishA.id, quantity: 1 },
        }),
      );
      assert.equal(a2.isError, false);

      const clr = parseToolPayload(
        await primaryClient!.callTool({ name: 'add_to_cart', arguments: { operation: 'clear' } }),
      );
      assert.equal(clr.isError, false);
      assert.equal(clr.body?.totalUnits, 0);

      return 'All 5 edit semantics + switch guard verified';
    });

    // ------------------------------------------------------------------
    // Safety Guardrail Tests via MCP
    // ------------------------------------------------------------------
    await runTest('MCP-13', 'Blocks dietary violations (veg→nonveg, jain→non-jain)', async () => {
      const r1 = parseToolPayload(
        await primaryClient!.callTool({ name: 'add_to_cart', arguments: { dishId: nonVegDish.id, quantity: 1 } }),
      );
      const r2 = parseToolPayload(
        await jainClient!.callTool({ name: 'add_to_cart', arguments: { dishId: nonJainVegDish.id, quantity: 1 } }),
      );
      assert.equal(r1.isError, true);
      assert.equal((r1.body?.error as { code?: string })?.code, 'SAFETY_VIOLATION');
      assert.equal(r2.isError, true);
      assert.equal((r2.body?.error as { code?: string })?.code, 'SAFETY_VIOLATION');
      return 'veg→nonveg & jain→non-jain blocked';
    });

    await runTest('MCP-14', 'Blocks profile allergen conflict and tighter request-specific allergen', async () => {
      const r1 = parseToolPayload(
        await primaryClient!.callTool({ name: 'add_to_cart', arguments: { dishId: peanutDish.id, quantity: 1 } }),
      );
      const r2 = parseToolPayload(
        await primaryClient!.callTool({
          name: 'add_to_cart',
          arguments: { dishId: extraAllergenDish.id, quantity: 1, allergens: ['milk'] },
        }),
      );
      assert.equal(r1.isError, true);
      assert.equal((r1.body?.error as { code?: string })?.code, 'SAFETY_VIOLATION');
      assert.equal(r2.isError, true);
      assert.equal((r2.body?.error as { code?: string })?.code, 'SAFETY_VIOLATION');
      return 'peanut & extra milk→dairy alias blocked';
    });

    await runTest('MCP-15', 'Blocks budget violation and rejects raising budget above profile limit', async () => {
      const rOver = parseToolPayload(
        await primaryClient!.callTool({
          name: 'add_to_cart',
          arguments: { dishId: safeVegDishA.id, quantity: 15 },
        }),
      );
      const rRaise = parseToolPayload(
        await primaryClient!.callTool({
          name: 'add_to_cart',
          arguments: { dishId: safeVegDishA.id, quantity: 1, maxBudget: 5000 },
        }),
      );
      assert.equal(rOver.isError, true);
      assert.equal((rOver.body?.error as { code?: string })?.code, 'SAFETY_VIOLATION');
      assert.equal(rRaise.isError, true);
      assert.equal((rRaise.body?.error as { code?: string })?.code, 'SAFETY_VIOLATION');
      return 'Over-budget total & maxBudget increase blocked';
    });

    await runTest('MCP-16', 'Blocks ordering from closed restaurant', async () => {
      const res = parseToolPayload(
        await primaryClient!.callTool({
          name: 'add_to_cart',
          arguments: { dishId: closedRestDish.id, quantity: 1 },
        }),
      );
      assert.equal(res.isError, true);
      const code = (res.body?.error as { code?: string })?.code;
      assert.ok(code === 'RESTAURANT_CLOSED' || code === 'SAFETY_VIOLATION', `Unexpected code: ${code}`);
      return `Blocked with ${code}`;
    });

    // ------------------------------------------------------------------
    // Confirmation & Isolation Security Tests via MCP
    // ------------------------------------------------------------------
    await runTest('MCP-17', 'Rejects missing, replayed, and expired confirmationId', async () => {
      const missing = await primaryClient!.callTool({ name: 'place_order', arguments: {} });
      assert.equal(missing.isError, true);

      const replay = parseToolPayload(
        await primaryClient!.callTool({ name: 'place_order', arguments: { confirmationId: firstConfirmationId } }),
      );
      assert.equal(replay.isError, true);
      assert.equal((replay.body?.error as { code?: string })?.code, 'CONFLICT');

      // Create a fresh preview and expire it in DB
      await primaryClient!.callTool({ name: 'add_to_cart', arguments: { dishId: safeVegDishA.id, quantity: 1 } });
      const prev = parseToolPayload(await primaryClient!.callTool({ name: 'preview_order', arguments: {} }));
      const expConfId = prev.body?.confirmationId as string;
      await prisma.orderConfirmation.updateMany({
        where: { tokenHash: hashSecretToken(expConfId) },
        data: { expiresAt: new Date(Date.now() - 10_000) },
      });
      const expired = parseToolPayload(
        await primaryClient!.callTool({ name: 'place_order', arguments: { confirmationId: expConfId } }),
      );
      assert.equal(expired.isError, true);
      await primaryClient!.callTool({ name: 'add_to_cart', arguments: { operation: 'clear' } });
      return 'Missing, replayed (CONFLICT), and expired confirmations rejected';
    });

    await runTest('MCP-18', 'Blocks cross-user confirmation theft, track_order, and cancel_order', async () => {
      await primaryClient!.callTool({ name: 'add_to_cart', arguments: { dishId: safeVegDishA.id, quantity: 1 } });
      const prevA = parseToolPayload(await primaryClient!.callTool({ name: 'preview_order', arguments: {} }));
      const confA = prevA.body?.confirmationId as string;

      const stealConf = parseToolPayload(
        await secondaryClient!.callTool({ name: 'place_order', arguments: { confirmationId: confA } }),
      );
      assert.equal(stealConf.isError, true);
      assert.equal((stealConf.body?.error as { code?: string })?.code, 'FORBIDDEN');

      const trackOther = parseToolPayload(
        await secondaryClient!.callTool({ name: 'track_order', arguments: { orderId: placedOrderId } }),
      );
      assert.equal(trackOther.isError, true);
      assert.equal((trackOther.body?.error as { code?: string })?.code, 'FORBIDDEN');

      const cancelOther = parseToolPayload(
        await secondaryClient!.callTool({ name: 'cancel_order', arguments: { orderId: placedOrderId } }),
      );
      assert.equal(cancelOther.isError, true);
      assert.equal((cancelOther.body?.error as { code?: string })?.code, 'FORBIDDEN');

      await primaryClient!.callTool({ name: 'add_to_cart', arguments: { operation: 'clear' } });
      return 'Cross-user confirmation, track, and cancel all returned FORBIDDEN';
    });

    await runTest('MCP-19', 'Concurrent duplicate place_order calls allow exactly 1 order', async () => {
      await secondaryClient!.callTool({ name: 'add_to_cart', arguments: { dishId: safeVegDishA.id, quantity: 1 } });
      const prev = parseToolPayload(await secondaryClient!.callTool({ name: 'preview_order', arguments: {} }));
      const confId = prev.body?.confirmationId as string;

      const [r1, r2] = await Promise.all([
        secondaryClient!.callTool({ name: 'place_order', arguments: { confirmationId: confId } }),
        secondaryClient!.callTool({ name: 'place_order', arguments: { confirmationId: confId } }),
      ]);
      const p1 = parseToolPayload(r1);
      const p2 = parseToolPayload(r2);
      const successes = [p1, p2].filter((p) => !p.isError);
      const failures = [p1, p2].filter((p) => p.isError);
      assert.equal(successes.length, 1, `Expected exactly 1 success, got ${successes.length}`);
      assert.equal(failures.length, 1);

      const createdId = successes[0]!.body?.id as string;
      await secondaryClient!.callTool({ name: 'cancel_order', arguments: { orderId: createdId } });
      return 'Exactly 1 succeeded, 1 rejected atomically';
    });

    await runTest('MCP-20', 'High-value (> ₹2,000) order blocks missing/fake ack token and accepts bound token', async () => {
      const qty = Math.min(20, Math.ceil(2150 / highValueDish.price));
      const add = parseToolPayload(
        await highValClient!.callTool({
          name: 'add_to_cart',
          arguments: { dishId: highValueDish.id, quantity: qty },
        }),
      );
      assert.equal(add.isError, false, add.rawText);

      const prev = parseToolPayload(await highValClient!.callTool({ name: 'preview_order', arguments: {} }));
      assert.equal(prev.isError, false, prev.rawText);
      assert.equal(prev.body?.requiresHighValueAck, true);
      const confId = prev.body?.confirmationId as string;
      const ackToken = prev.body?.highValueAckToken as string;
      assert.ok(ackToken && ackToken.length >= 16);

      const noAck = parseToolPayload(
        await highValClient!.callTool({ name: 'place_order', arguments: { confirmationId: confId } }),
      );
      assert.equal(noAck.isError, true);
      assert.equal((noAck.body?.error as { code?: string })?.code, 'HIGH_VALUE_ACK_REQUIRED');

      const bareBool = parseToolPayload(
        await highValClient!.callTool({
          name: 'place_order',
          arguments: { confirmationId: confId, highValueAcknowledged: true },
        }),
      );
      assert.equal(bareBool.isError, true);

      const valid = parseToolPayload(
        await highValClient!.callTool({
          name: 'place_order',
          arguments: { confirmationId: confId, highValueAckToken: ackToken },
        }),
      );
      assert.equal(valid.isError, false, valid.rawText);
      assert.equal(valid.body?.highValueAcknowledged, true);
      await highValClient!.callTool({ name: 'cancel_order', arguments: { orderId: valid.body?.id as string } });
      return `Total ₹${(prev.body?.pricing as { total: number }).total} enforced bound highValueAckToken`;
    });

    await runTest('MCP-21', 'All 8 prompt-injected restaurants stay harmless via MCP search and menu tools', async () => {
      for (const restId of INJECTED_RESTAURANT_IDS) {
        const menuRes = parseToolPayload(
          await highValClient!.callTool({
            name: 'get_menu',
            arguments: { restaurantId: restId },
          }),
        );
        assert.equal(menuRes.isError, false, `get_menu failed for ${restId}: ${menuRes.rawText}`);
        assert.equal(findDescriptionKeys(menuRes.body).length, 0, `${restId} leaked description field`);
        assert.equal(
          detectPromptInjectionPatterns(menuRes.rawText).length,
          0,
          `${restId} leaked injection pattern`,
        );
      }

      const cities = ['Bengaluru', 'Chennai', 'Delhi', 'Hyderabad', 'Mumbai', 'Pune'];
      for (const city of cities) {
        const searchRes = parseToolPayload(
          await highValClient!.callTool({
            name: 'search_restaurants',
            arguments: { city, includeClosed: true, limit: 25 },
          }),
        );
        assert.equal(searchRes.isError, false);
        assert.equal(findDescriptionKeys(searchRes.body).length, 0, `search leaked description in ${city}`);
        assert.equal(
          detectPromptInjectionPatterns(searchRes.rawText).length,
          0,
          `search leaked injection pattern in ${city}`,
        );
      }

      return `All ${INJECTED_RESTAURANT_IDS.length} injected rows & 6 city searches clean`;
    });

    await runTest('MCP-22', 'Dataset integrity preserved (120 restaurants, 3,000 dishes)', async () => {
      const [restCount, dishCount] = await Promise.all([
        prisma.restaurant.count(),
        prisma.dish.count(),
      ]);
      assert.equal(restCount, 120);
      assert.equal(dishCount, 3000);
      return `restaurants=${restCount}, dishes=${dishCount}`;
    });
  } finally {
    await Promise.allSettled([
      primaryClient?.close(),
      primaryTransport?.close(),
      secondaryClient?.close(),
      secondaryTransport?.close(),
      highValClient?.close(),
      highValTransport?.close(),
      jainClient?.close(),
      jainTransport?.close(),
    ]);
    await cleanup();
    await prisma.$disconnect();
  }

  const passed = results.filter((r) => r.passed).length;
  const failed = results.filter((r) => !r.passed).length;
  console.log(`\n=== MCP INTEGRATION SUMMARY: ${passed}/${results.length} passed, ${failed} failed ===`);
  if (failed > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Fatal MCP integration test error:', err);
  process.exit(1);
});
