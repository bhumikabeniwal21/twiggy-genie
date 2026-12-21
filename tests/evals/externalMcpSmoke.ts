/**
 * Standalone external MCP smoke test for Twiggy Genie.
 *
 * Accepts a local or public deployment base URL (never hardcodes secrets or tokens):
 *   npm run mcp:smoke -- --base-url https://your-deployed-url
 *   TARGET_BASE_URL=https://your-deployed-url npm run mcp:smoke
 *
 * Verifies:
 *   1. GET /api/health -> HTTP 200, DB connected, 120/3,000/6 catalog, 8 MCP tools
 *   2. POST /mcp rejects missing and invalid Bearer tokens with HTTP 401
 *   3. POST /api/eval/token exact request/response contract
 *   4. Official @modelcontextprotocol/sdk StreamableHTTPClientTransport connection
 *   5. tools/list returns the exact 8 expected tools
 *   6. search_restaurants -> get_menu -> add_to_cart -> view_cart -> preview_order
 *      -> place_order -> track_order -> cancel_order (when eligible)
 *   7. Self-scoped cleanup via DELETE /api/eval/session in finally
 *
 * Zero Gemini API calls are made by this smoke test.
 */
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const EXPECTED_TOOLS = [
  'add_to_cart',
  'cancel_order',
  'get_menu',
  'place_order',
  'preview_order',
  'search_restaurants',
  'track_order',
  'view_cart',
] as const;

function resolveBaseUrl(argv: string[]): string {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--base-url' && argv[i + 1]) {
      return argv[i + 1].replace(/\/+$/, '');
    }
    if (arg.startsWith('--base-url=')) {
      return arg.slice('--base-url='.length).replace(/\/+$/, '');
    }
    if (/^https?:\/\//i.test(arg)) {
      return arg.replace(/\/+$/, '');
    }
  }
  const envUrl = process.env.TARGET_BASE_URL ?? process.env.APP_URL;
  if (envUrl && /^https?:\/\//i.test(envUrl) && !envUrl.includes('MY_APP_URL')) {
    return envUrl.replace(/\/+$/, '');
  }
  return 'http://127.0.0.1:3000';
}

function parseToolPayload(result: {
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  content?: Array<{ type: string; text?: string }>;
}): Record<string, unknown> {
  if (result.structuredContent) {
    return result.structuredContent;
  }
  const textItem = result.content?.find((c) => c.type === 'text' && typeof c.text === 'string');
  if (!textItem?.text) {
    return {};
  }
  return JSON.parse(textItem.text) as Record<string, unknown>;
}

async function run(): Promise<void> {
  const baseUrl = resolveBaseUrl(process.argv.slice(2));
  const mcpUrl = `${baseUrl}/mcp`;
  console.log(`[mcp-smoke] Target base URL: ${baseUrl}`);

  // 1. Health check
  const healthRes = await fetch(`${baseUrl}/api/health`);
  assert.equal(healthRes.status, 200, `GET /api/health expected 200, got ${healthRes.status}`);
  const health = (await healthRes.json()) as {
    database?: { connected?: boolean; dataset?: { restaurants?: number; dishes?: number; cities?: number } };
    auth?: { jwtConfigured?: boolean };
    layers?: { mcpServer?: { tools?: string[] } };
  };
  assert.equal(health.database?.connected, true, 'Database must be connected');
  assert.equal(health.auth?.jwtConfigured, true, 'JWT_SECRET must be configured');
  assert.equal(health.database?.dataset?.restaurants, 120, 'Expected 120 restaurants');
  assert.equal(health.database?.dataset?.dishes, 3000, 'Expected 3,000 dishes');
  assert.equal(health.database?.dataset?.cities, 6, 'Expected 6 cities');
  console.log('PASS  GET /api/health (DB connected, 120/3,000/6, JWT ready)');

  // 2. Reject missing & invalid Bearer tokens on /mcp
  const missingRes = await fetch(mcpUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  assert.equal(missingRes.status, 401, `Missing token expected 401, got ${missingRes.status}`);

  const invalidRes = await fetch(mcpUrl, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer invalid.jwt.token',
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
  });
  assert.equal(invalidRes.status, 401, `Invalid token expected 401, got ${invalidRes.status}`);
  console.log('PASS  POST /mcp rejects missing and invalid Bearer tokens with 401');

  // 3. Mint isolated evaluation token
  const tokenRes = await fetch(`${baseUrl}/api/eval/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      diet: 'veg',
      allergens: ['peanut'],
      city: 'Bengaluru',
      budget: 800,
    }),
  });
  assert.equal(tokenRes.status, 200, `POST /api/eval/token expected 200, got ${tokenRes.status}`);
  const tokenJson = (await tokenRes.json()) as { token?: string };
  assert.ok(tokenJson.token && tokenJson.token.split('.').length === 3, 'Expected signed JWT');
  const token = tokenJson.token;
  console.log('PASS  POST /api/eval/token minted isolated JWT');

  const client = new Client({ name: 'twiggy-external-smoke', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
    requestInit: {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
  });

  try {
    // 4. Connect via official MCP SDK & list tools
    await client.connect(transport);
    const listed = await client.listTools();
    const names = listed.tools.map((t) => t.name).sort();
    assert.deepEqual(names, [...EXPECTED_TOOLS], `Unexpected MCP tool set: ${JSON.stringify(names)}`);
    console.log('PASS  MCP SDK connected & verified exact 8 tools');

    // 5. search_restaurants
    const searchOut = await client.callTool({
      name: 'search_restaurants',
      arguments: { city: 'Bengaluru', maxPrice: 400, limit: 10 },
    });
    assert.notEqual(searchOut.isError, true, 'search_restaurants returned error');
    const searchData = parseToolPayload(searchOut as Parameters<typeof parseToolPayload>[0]);
    const restaurants = (searchData.restaurants ?? []) as Array<{ id: string; name: string; isOpen: boolean }>;
    const openRest = restaurants.find((r) => r.isOpen);
    assert.ok(openRest, 'Expected at least one open Bengaluru restaurant');
    console.log(`PASS  search_restaurants (${openRest.id} ${openRest.name})`);

    // 6. get_menu
    const menuOut = await client.callTool({
      name: 'get_menu',
      arguments: { restaurantId: openRest.id },
    });
    assert.notEqual(menuOut.isError, true, 'get_menu returned error');
    const menuData = parseToolPayload(menuOut as Parameters<typeof parseToolPayload>[0]);
    const dishes = (menuData.dishes ?? []) as Array<{
      id: string;
      name: string;
      price: number;
      isAvailable: boolean;
      dietaryType: string;
      allergens: string[];
    }>;
    const safeDish = dishes.find((d) => d.isAvailable && d.price <= 400);
    assert.ok(safeDish, 'Expected at least one compatible available dish <= ₹400');
    console.log(`PASS  get_menu (${safeDish.id} ${safeDish.name}, ₹${safeDish.price})`);

    // 7. add_to_cart & view_cart
    const addOut = await client.callTool({
      name: 'add_to_cart',
      arguments: { dishId: safeDish.id, quantity: 1 },
    });
    assert.notEqual(addOut.isError, true, 'add_to_cart returned error');

    const cartOut = await client.callTool({
      name: 'view_cart',
      arguments: {},
    });
    assert.notEqual(cartOut.isError, true, 'view_cart returned error');
    const cartData = parseToolPayload(cartOut as Parameters<typeof parseToolPayload>[0]);
    assert.equal(cartData.itemCount, 1, 'Expected 1 cart item');
    console.log('PASS  add_to_cart & view_cart');

    // 8. preview_order
    const previewOut = await client.callTool({
      name: 'preview_order',
      arguments: {},
    });
    assert.notEqual(previewOut.isError, true, 'preview_order returned error');
    const previewData = parseToolPayload(previewOut as Parameters<typeof parseToolPayload>[0]);
    const confirmationId = previewData.confirmationId as string | undefined;
    const requiresHighValueAck = Boolean(previewData.requiresHighValueAck);
    const highValueAckToken = previewData.highValueAckToken as string | undefined;
    assert.ok(confirmationId && confirmationId.length >= 16, 'Expected confirmationId from preview_order');
    console.log('PASS  preview_order (confirmationId issued)');

    // 9. place_order (explicit confirmation)
    const placeArgs: Record<string, unknown> = { confirmationId };
    if (requiresHighValueAck && highValueAckToken) {
      placeArgs.highValueAckToken = highValueAckToken;
    }
    const placeOut = await client.callTool({
      name: 'place_order',
      arguments: placeArgs,
    });
    assert.notEqual(placeOut.isError, true, 'place_order returned error');
    const placeData = parseToolPayload(placeOut as Parameters<typeof parseToolPayload>[0]);
    const orderId = (placeData.id ?? (placeData.order as { id?: string } | undefined)?.id) as string | undefined;
    assert.ok(orderId, 'Expected placed order ID');
    console.log(`PASS  place_order (${orderId})`);

    // 10. track_order & cancel_order
    const trackOut = await client.callTool({
      name: 'track_order',
      arguments: { orderId },
    });
    assert.notEqual(trackOut.isError, true, 'track_order returned error');
    const trackData = parseToolPayload(trackOut as Parameters<typeof parseToolPayload>[0]);
    const canCancel = Boolean(trackData.canCancel);
    console.log(`PASS  track_order (status=${String(trackData.status)}, canCancel=${canCancel})`);

    if (canCancel) {
      const cancelOut = await client.callTool({
        name: 'cancel_order',
        arguments: { orderId, reason: 'External MCP smoke test cleanup' },
      });
      assert.notEqual(cancelOut.isError, true, 'cancel_order returned error');
      const cancelData = parseToolPayload(cancelOut as Parameters<typeof parseToolPayload>[0]);
      assert.equal(cancelData.status, 'CANCELLED', 'Expected CANCELLED status');
      console.log('PASS  cancel_order (CANCELLED)');
    }
  } finally {
    await client.close().catch(() => {});
    const delRes = await fetch(`${baseUrl}/api/eval/session`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (delRes.ok) {
      console.log('PASS  DELETE /api/eval/session cleaned up synthetic user');
    } else {
      console.warn(`WARN  Cleanup returned HTTP ${delRes.status}`);
    }
  }

  console.log('\n[mcp-smoke] ALL CHECKS PASSED');
}

run().catch((err: unknown) => {
  console.error('[mcp-smoke] FAILED:', err instanceof Error ? err.message : err);
  process.exit(1);
});
