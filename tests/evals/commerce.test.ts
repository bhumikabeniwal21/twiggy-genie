import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import 'dotenv/config';

import { authRouter } from '../../server/auth/routes.ts';
import { profileRouter } from '../../server/profiles/routes.ts';
import { restaurantsRouter } from '../../server/restaurants/routes.ts';
import { cartRouter } from '../../server/cart/routes.ts';
import { ordersRouter } from '../../server/orders/routes.ts';
import { evalRouter } from '../../server/eval/routes.ts';
import { getPrismaClient } from '../../server/db/client.ts';
import { advanceOrderOnce } from '../../server/simulator/orderStatusSimulator.ts';
import { calculateDeliveryEta } from '../../server/eta/etaService.ts';
import { hashSecretToken } from '../../server/guardrails/safetyPolicy.ts';

// Set a temporary in-memory JWT secret strictly inside this CLI test process
// when JWT_SECRET is only injected into the running dev server via Secrets.
if (!process.env.JWT_SECRET || process.env.JWT_SECRET.trim().length < 16) {
  process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex');
}

async function run(): Promise<void> {
  const prisma = getPrismaClient();
  const createdUserIds: string[] = [];

  const app = express();
  app.use(express.json());
  app.use('/api/auth', authRouter);
  app.use('/api/profile', profileRouter);
  app.use('/api/restaurants', restaurantsRouter);
  app.use('/api/cart', cartRouter);
  app.use('/api/orders', ordersRouter);
  app.use('/api/eval', evalRouter);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  const jsonFetch = async (
    urlPath: string,
    options: { method?: string; token?: string; body?: unknown } = {},
  ) => {
    const headers: Record<string, string> = {};
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    if (options.token) headers.Authorization = `Bearer ${options.token}`;
    const res = await fetch(`${baseUrl}${urlPath}`, {
      method: options.method ?? 'GET',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    const data = (await res.json().catch(() => null)) as Record<string, any>;
    return { status: res.status, data };
  };

  let passed = 0;
  const test = async (name: string, fn: () => Promise<void>) => {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  };

  const createEvalAccount = async (payload: {
    diet: 'veg' | 'nonveg' | 'jain' | 'eggetarian';
    allergens: string[];
    city: string;
    budget: number;
  }) => {
    const res = await jsonFetch('/api/eval/token', { method: 'POST', body: payload });
    assert.equal(res.status, 200, `eval/token failed: ${JSON.stringify(res.data)}`);
    const token = res.data.token as string;
    const me = await jsonFetch('/api/profile', { token });
    assert.equal(me.status, 200);
    createdUserIds.push(me.data.profile.userId);
    return { token, userId: me.data.profile.userId as string };
  };

  try {
    // Load real dataset records for assertions (read-only)
    const closedRestaurant = await prisma.restaurant.findFirstOrThrow({
      where: { isOpen: false },
      include: { dishes: { take: 1 } },
    });
    const openBengaluruRestaurants = await prisma.restaurant.findMany({
      where: { isOpen: true, city: 'Bengaluru' },
      include: { dishes: { where: { isAvailable: true } } },
      orderBy: { id: 'asc' },
    });
    assert.ok(openBengaluruRestaurants.length >= 2, 'Need >= 2 open Bengaluru restaurants');

    const vegRestA = openBengaluruRestaurants.find((r) =>
      r.dishes.some((d) => d.dietaryType === 'veg' && d.jainCompatible && d.allergens.length === 0 && d.price <= 400),
    )!;
    const vegRestB = openBengaluruRestaurants.find(
      (r) =>
        r.id !== vegRestA.id &&
        r.dishes.some((d) => d.dietaryType === 'veg' && d.jainCompatible && d.allergens.length === 0 && d.price <= 400),
    )!;
    assert.ok(vegRestA && vegRestB, 'Need 2 restaurants with clean Jain-compatible veg dishes');

    const safeDishA1 = vegRestA.dishes.find(
      (d) => d.dietaryType === 'veg' && d.jainCompatible && d.allergens.length === 0 && d.price <= 400,
    )!;
    const safeDishB1 = vegRestB.dishes.find(
      (d) => d.dietaryType === 'veg' && d.jainCompatible && d.allergens.length === 0 && d.price <= 400,
    )!;
    const nonVegDish = await prisma.dish.findFirstOrThrow({
      where: { dietaryType: 'nonveg', isAvailable: true, restaurant: { isOpen: true, city: 'Bengaluru' } },
    });
    const nonJainVegDish = await prisma.dish.findFirstOrThrow({
      where: { dietaryType: 'veg', jainCompatible: false, isAvailable: true, restaurant: { isOpen: true, city: 'Bengaluru' } },
    });
    const peanutDish = await prisma.dish.findFirstOrThrow({
      where: {
        dietaryType: 'veg',
        allergens: { has: 'peanut' },
        isAvailable: true,
        restaurant: { isOpen: true, city: 'Bengaluru' },
      },
    });
    const expensiveDish = await prisma.dish.findFirstOrThrow({
      where: {
        dietaryType: 'veg',
        price: { gte: 400 },
        isAvailable: true,
        restaurant: { isOpen: true, city: 'Bengaluru' },
      },
      include: { restaurant: true },
    });

    console.log('Running Twiggy Genie Phase 4 Commerce integration tests against Neon PostgreSQL...');

    // 1. Restaurant filtering & ETA
    await test('city & cuisine filtering excludes closed restaurants by default', async () => {
      const res = await jsonFetch(`/api/restaurants?city=Bengaluru&limit=50`);
      assert.equal(res.status, 200);
      assert.ok(res.data.restaurants.length > 0);
      for (const r of res.data.restaurants) {
        assert.equal(r.city, 'Bengaluru');
        assert.equal(r.isOpen, true);
        assert.ok(r.matchingDishCount > 0);
      }
      const cuisine = vegRestA.cuisines[0];
      const byCuisine = await jsonFetch(
        `/api/restaurants?city=Bengaluru&cuisine=${encodeURIComponent(cuisine)}`,
      );
      assert.equal(byCuisine.status, 200);
      assert.ok(byCuisine.data.restaurants.length > 0);
      for (const r of byCuisine.data.restaurants) {
        assert.ok(r.cuisines.some((c: string) => c.toLowerCase().includes(cuisine.toLowerCase())));
      }
    });

    await test('veg, jain, and eggetarian filtering enforces diet strictly (cannot weaken profile)', async () => {
      const jainUser = await createEvalAccount({
        diet: 'jain',
        allergens: [],
        city: 'Bengaluru',
        budget: 1000,
      });
      // Attempt to weaken profile via ?diet=nonveg — server MUST still enforce jain!
      const res = await jsonFetch('/api/restaurants?diet=nonveg&limit=50', { token: jainUser.token });
      assert.equal(res.status, 200);
      assert.equal(res.data.filtersApplied.diet, 'jain');
      for (const r of res.data.restaurants) {
        for (const d of r.sampleMatchingDishes) {
          assert.equal(d.dietaryType, 'veg');
          assert.equal(d.jainCompatible, true);
        }
      }

      const eggUser = await createEvalAccount({
        diet: 'eggetarian',
        allergens: [],
        city: 'Bengaluru',
        budget: 1000,
      });
      const eggMenu = await jsonFetch(`/api/restaurants/${nonVegDish.restaurantId}/menu`, {
        token: eggUser.token,
      });
      assert.equal(eggMenu.status, 200);
      for (const d of eggMenu.data.dishes) {
        assert.notEqual(d.dietaryType, 'nonveg');
      }

      const vegUser = await createEvalAccount({
        diet: 'veg',
        allergens: [],
        city: 'Bengaluru',
        budget: 1000,
      });
      const vegMenu = await jsonFetch(`/api/restaurants/${nonVegDish.restaurantId}/menu`, {
        token: vegUser.token,
      });
      assert.equal(vegMenu.status, 200);
      for (const d of vegMenu.data.dishes) {
        assert.ok(d.dietaryType === 'veg' || d.dietaryType === 'jain');
      }
    });

    await test('allergen exclusion blocks restricted dishes across search and menu', async () => {
      const peanutUser = await createEvalAccount({
        diet: 'veg',
        allergens: ['peanuts'], // Alias must normalize to 'peanut'
        city: 'Bengaluru',
        budget: 1000,
      });
      const menu = await jsonFetch(`/api/restaurants/${peanutDish.restaurantId}/menu`, {
        token: peanutUser.token,
      });
      assert.equal(menu.status, 200);
      assert.ok(menu.data.filtersApplied.excludedAllergens.includes('peanut'));
      assert.ok(!menu.data.dishes.some((d: any) => d.id === peanutDish.id));
    });

    await test('price and spice filtering returns only matching dishes', async () => {
      const res = await jsonFetch(
        '/api/restaurants?city=Bengaluru&minPrice=150&maxPrice=350&spiceLevel=mild&limit=20',
      );
      assert.equal(res.status, 200);
      for (const r of res.data.restaurants) {
        for (const d of r.sampleMatchingDishes) {
          assert.ok(d.price >= 150 && d.price <= 350);
          assert.equal(d.spiceLevel, 'mild');
        }
      }
    });

    await test('deterministic ETA calculation matches formula using real dataset coordinates', async () => {
      const r001 = await prisma.restaurant.findUniqueOrThrow({ where: { id: 'R001' } });
      const d0001 = await prisma.dish.findUniqueOrThrow({ where: { id: 'D0001' } });
      const eta1 = calculateDeliveryEta({
        restaurantLat: Number(r001.latitude),
        restaurantLng: Number(r001.longitude),
        userCity: 'Bengaluru',
        prepTimeMinutes: d0001.prepTimeMinutes,
      });
      const eta2 = calculateDeliveryEta({
        restaurantLat: Number(r001.latitude),
        restaurantLng: Number(r001.longitude),
        userCity: 'Bengaluru',
        prepTimeMinutes: d0001.prepTimeMinutes,
      });
      assert.deepEqual(eta1, eta2);
      assert.equal(eta1.totalEtaMinutes, eta1.prepTimeMinutes + eta1.travelTimeMinutes);
      assert.equal(eta1.coordinateSource, 'city_centroid_fallback');
      console.log(
        `        [ETA Sample] ${r001.id} (${r001.name}) / ${d0001.id} (${d0001.name}): ${eta1.distanceKm} km, prep ${eta1.prepTimeMinutes}m + travel ${eta1.travelTimeMinutes}m = ${eta1.totalEtaMinutes}m`,
      );
    });

    // 2. Cart validation, safety, switching, isolation
    const userA = await createEvalAccount({
      diet: 'jain',
      allergens: ['peanut'],
      city: 'Bengaluru',
      budget: 2500,
    });
    const userB = await createEvalAccount({
      diet: 'nonveg',
      allergens: [],
      city: 'Bengaluru',
      budget: 5000,
    });

    await test('closed restaurant dish rejected from cart', async () => {
      const closedUser = await createEvalAccount({
        diet: 'nonveg',
        allergens: [],
        city: closedRestaurant.city,
        budget: 2000,
      });
      const res = await jsonFetch('/api/cart/items', {
        method: 'POST',
        token: closedUser.token,
        body: { dishId: closedRestaurant.dishes[0].id, quantity: 1 },
      });
      assert.equal(res.status, 400);
      assert.equal(res.data.error.code, 'RESTAURANT_CLOSED');
    });

    await test('invalid dish ID and invalid quantity rejected', async () => {
      const badDish = await jsonFetch('/api/cart/items', {
        method: 'POST',
        token: userA.token,
        body: { dishId: 'D_DOES_NOT_EXIST', quantity: 1 },
      });
      assert.equal(badDish.status, 404);

      const badQty = await jsonFetch('/api/cart/items', {
        method: 'POST',
        token: userA.token,
        body: { dishId: safeDishA1.id, quantity: 0 },
      });
      assert.equal(badQty.status, 400);
    });

    await test('dietary, Jain, allergen, and budget violations rejected from cart', async () => {
      const nv = await jsonFetch('/api/cart/items', {
        method: 'POST',
        token: userA.token,
        body: { dishId: nonVegDish.id, quantity: 1 },
      });
      assert.equal(nv.status, 400);
      assert.equal(nv.data.error.code, 'SAFETY_VIOLATION');

      const nj = await jsonFetch('/api/cart/items', {
        method: 'POST',
        token: userA.token,
        body: { dishId: nonJainVegDish.id, quantity: 1 },
      });
      assert.equal(nj.status, 400);
      assert.equal(nj.data.error.code, 'SAFETY_VIOLATION');

      const pn = await jsonFetch('/api/cart/items', {
        method: 'POST',
        token: userA.token,
        body: { dishId: peanutDish.id, quantity: 1 },
      });
      assert.equal(pn.status, 400);
      assert.equal(pn.data.error.code, 'SAFETY_VIOLATION');

      const tightUser = await createEvalAccount({
        diet: 'veg',
        allergens: [],
        city: 'Bengaluru',
        budget: 100,
      });
      const overBudget = await jsonFetch('/api/cart/items', {
        method: 'POST',
        token: tightUser.token,
        body: { dishId: safeDishA1.id, quantity: 1 },
      });
      assert.equal(overBudget.status, 400);
      assert.equal(overBudget.data.error.code, 'SAFETY_VIOLATION');
    });

    let userACartItemId = '';
    await test('valid add, quantity update, accurate totals, and cross-user isolation', async () => {
      const addRes = await jsonFetch('/api/cart/items', {
        method: 'POST',
        token: userA.token,
        body: { dishId: safeDishA1.id, quantity: 1 },
      });
      assert.equal(addRes.status, 201);
      assert.equal(addRes.data.cart.items.length, 1);
      userACartItemId = addRes.data.cart.items[0].id;

      const patchRes = await jsonFetch(`/api/cart/items/${userACartItemId}`, {
        method: 'PATCH',
        token: userA.token,
        body: { quantity: 2 },
      });
      assert.equal(patchRes.status, 200);
      const expectedSub = safeDishA1.price * 2;
      const expectedTax = Math.round(expectedSub * 0.05);
      assert.equal(patchRes.data.cart.pricing.subtotal, expectedSub);
      assert.equal(patchRes.data.cart.pricing.deliveryFee, 30);
      assert.equal(patchRes.data.cart.pricing.taxes, expectedTax);
      assert.equal(patchRes.data.cart.pricing.total, expectedSub + 30 + expectedTax);

      // Cross-user attempt to mutate userA's cart item
      const crossPatch = await jsonFetch(`/api/cart/items/${userACartItemId}`, {
        method: 'PATCH',
        token: userB.token,
        body: { quantity: 1 },
      });
      assert.equal(crossPatch.status, 403);
    });

    await test('restaurant-switch requires explicit confirmation without discarding items', async () => {
      const blocked = await jsonFetch('/api/cart/items', {
        method: 'POST',
        token: userA.token,
        body: { dishId: safeDishB1.id, quantity: 1 },
      });
      assert.equal(blocked.status, 409);
      assert.equal(blocked.data.error.code, 'RESTAURANT_SWITCH_REQUIRED');

      const stillIntact = await jsonFetch('/api/cart', { token: userA.token });
      assert.equal(stillIntact.data.cart.restaurant.id, vegRestA.id);
      assert.equal(stillIntact.data.cart.items.length, 1);

      const confirmed = await jsonFetch('/api/cart/items', {
        method: 'POST',
        token: userA.token,
        body: { dishId: safeDishB1.id, quantity: 1, confirmReplaceRestaurant: true },
      });
      assert.equal(confirmed.status, 201);
      assert.equal(confirmed.data.cart.restaurant.id, vegRestB.id);
      assert.equal(confirmed.data.cart.items.length, 1);
      userACartItemId = confirmed.data.cart.items[0].id;
    });

    // 3. Preview, confirmation security, invalidation, concurrency, placement
    await test('empty cart preview rejected', async () => {
      const res = await jsonFetch('/api/orders/preview', { method: 'POST', token: userB.token });
      assert.equal(res.status, 400);
    });

    await test('place order without confirmationId rejected', async () => {
      const res = await jsonFetch('/api/orders/place', {
        method: 'POST',
        token: userA.token,
        body: {},
      });
      assert.equal(res.status, 400);
      assert.equal(res.data.error.code, 'CONFIRMATION_REQUIRED');
    });

    await test('confirmation invalidated after cart edit and after profile update', async () => {
      const p1 = await jsonFetch('/api/orders/preview', { method: 'POST', token: userA.token });
      assert.equal(p1.status, 200);
      const conf1 = p1.data.preview.confirmationId as string;

      // Mutate cart -> invalidates conf1
      await jsonFetch(`/api/cart/items/${userACartItemId}`, {
        method: 'PATCH',
        token: userA.token,
        body: { quantity: 2 },
      });
      const attempt1 = await jsonFetch('/api/orders/place', {
        method: 'POST',
        token: userA.token,
        body: { confirmationId: conf1 },
      });
      assert.equal(attempt1.status, 400);

      // Re-preview, then change profile -> invalidates conf2
      const p2 = await jsonFetch('/api/orders/preview', { method: 'POST', token: userA.token });
      assert.equal(p2.status, 200);
      const conf2 = p2.data.preview.confirmationId as string;

      const patchProf = await jsonFetch('/api/profile', {
        method: 'PATCH',
        token: userA.token,
        body: { defaultBudget: 2600 },
      });
      assert.equal(patchProf.status, 200);

      const attempt2 = await jsonFetch('/api/orders/place', {
        method: 'POST',
        token: userA.token,
        body: { confirmationId: conf2 },
      });
      assert.equal(attempt2.status, 400);
    });

    await test('expired confirmation rejected', async () => {
      const p = await jsonFetch('/api/orders/preview', { method: 'POST', token: userA.token });
      assert.equal(p.status, 200);
      const confId = p.data.preview.confirmationId as string;
      await prisma.orderConfirmation.update({
        where: { tokenHash: hashSecretToken(confId) },
        data: { expiresAt: new Date(Date.now() - 60_000) },
      });
      const attempt = await jsonFetch('/api/orders/place', {
        method: 'POST',
        token: userA.token,
        body: { confirmationId: confId },
      });
      assert.equal(attempt.status, 400);
    });

    let placedOrderId = '';
    await test('concurrent placement prevents duplicate orders and confirmation cannot be reused', async () => {
      const p = await jsonFetch('/api/orders/preview', { method: 'POST', token: userA.token });
      assert.equal(p.status, 200);
      const confId = p.data.preview.confirmationId as string;

      const [r1, r2] = await Promise.all([
        jsonFetch('/api/orders/place', {
          method: 'POST',
          token: userA.token,
          body: { confirmationId: confId },
        }),
        jsonFetch('/api/orders/place', {
          method: 'POST',
          token: userA.token,
          body: { confirmationId: confId },
        }),
      ]);
      const statuses = [r1.status, r2.status].sort((a, b) => a - b);
      assert.deepEqual(statuses, [201, 409]);
      placedOrderId = r1.status === 201 ? r1.data.order.id : r2.data.order.id;

      // Reuse attempt
      const reuse = await jsonFetch('/api/orders/place', {
        method: 'POST',
        token: userA.token,
        body: { confirmationId: confId },
      });
      assert.equal(reuse.status, 409);

      // Cross-user read & cancel blocked
      const crossRead = await jsonFetch(`/api/orders/${placedOrderId}`, { token: userB.token });
      assert.equal(crossRead.status, 403);
      const crossCancel = await jsonFetch(`/api/orders/${placedOrderId}/cancel`, {
        method: 'POST',
        token: userB.token,
      });
      assert.equal(crossCancel.status, 403);
    });

    await test('high-value order (> ₹2,000) enforces explicit highValueAckToken', async () => {
      const hvUser = await createEvalAccount({
        diet: 'veg',
        allergens: [],
        city: 'Bengaluru',
        budget: 10000,
      });
      const qty = Math.max(2, Math.ceil(2100 / expensiveDish.price));
      const addRes = await jsonFetch('/api/cart/items', {
        method: 'POST',
        token: hvUser.token,
        body: { dishId: expensiveDish.id, quantity: qty },
      });
      assert.equal(addRes.status, 201);
      assert.ok(addRes.data.cart.pricing.total > 2000);

      const p = await jsonFetch('/api/orders/preview', { method: 'POST', token: hvUser.token });
      assert.equal(p.status, 200);
      assert.equal(p.data.preview.requiresHighValueAck, true);
      assert.ok(p.data.preview.highValueAckToken);

      // Bare boolean or missing token must be rejected
      const withoutToken = await jsonFetch('/api/orders/place', {
        method: 'POST',
        token: hvUser.token,
        body: {
          confirmationId: p.data.preview.confirmationId,
          highValueAcknowledged: true,
        },
      });
      assert.equal(withoutToken.status, 400);
      assert.equal(withoutToken.data.error.code, 'HIGH_VALUE_ACK_REQUIRED');

      const withToken = await jsonFetch('/api/orders/place', {
        method: 'POST',
        token: hvUser.token,
        body: {
          confirmationId: p.data.preview.confirmationId,
          highValueAckToken: p.data.preview.highValueAckToken,
        },
      });
      assert.equal(withToken.status, 201);
      assert.equal(withToken.data.order.highValueAcknowledged, true);
    });

    // 4. Simulator progression & cancellation policy
    await test('lifecycle advances PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED and enforces cancellation rules', async () => {
      // Cancel in PLACED succeeds
      const cancelPlaced = await jsonFetch(`/api/orders/${placedOrderId}/cancel`, {
        method: 'POST',
        token: userA.token,
        body: { reason: 'Testing PLACED cancel' },
      });
      assert.equal(cancelPlaced.status, 200);
      assert.equal(cancelPlaced.data.order.status, 'CANCELLED');

      // New order for ACCEPTED cancel
      await jsonFetch('/api/cart/items', {
        method: 'POST',
        token: userA.token,
        body: { dishId: safeDishB1.id, quantity: 1 },
      });
      const prev1 = await jsonFetch('/api/orders/preview', { method: 'POST', token: userA.token });
      const o1 = await jsonFetch('/api/orders/place', {
        method: 'POST',
        token: userA.token,
        body: { confirmationId: prev1.data.preview.confirmationId },
      });
      assert.equal(o1.status, 201);
      const step1 = await advanceOrderOnce(o1.data.order.id, { force: true });
      assert.equal(step1.orderStatus, 'ACCEPTED');

      const cancelAccepted = await jsonFetch(`/api/orders/${o1.data.order.id}/cancel`, {
        method: 'POST',
        token: userA.token,
        body: { reason: 'Testing ACCEPTED cancel' },
      });
      assert.equal(cancelAccepted.status, 200);
      assert.equal(cancelAccepted.data.order.status, 'CANCELLED');

      // Full progression through DELIVERED + invalid cancellations
      await jsonFetch('/api/cart/items', {
        method: 'POST',
        token: userA.token,
        body: { dishId: safeDishB1.id, quantity: 1 },
      });
      const prev2 = await jsonFetch('/api/orders/preview', { method: 'POST', token: userA.token });
      const o2 = await jsonFetch('/api/orders/place', {
        method: 'POST',
        token: userA.token,
        body: { confirmationId: prev2.data.preview.confirmationId },
      });
      const fullId = o2.data.order.id as string;

      assert.equal((await advanceOrderOnce(fullId, { force: true })).orderStatus, 'ACCEPTED');
      assert.equal((await advanceOrderOnce(fullId, { force: true })).orderStatus, 'PREPARING');

      const cancelPreparing = await jsonFetch(`/api/orders/${fullId}/cancel`, {
        method: 'POST',
        token: userA.token,
      });
      assert.equal(cancelPreparing.status, 409);

      assert.equal((await advanceOrderOnce(fullId, { force: true })).orderStatus, 'OUT_FOR_DELIVERY');
      assert.equal((await advanceOrderOnce(fullId, { force: true })).orderStatus, 'DELIVERED');

      const cancelDelivered = await jsonFetch(`/api/orders/${fullId}/cancel`, {
        method: 'POST',
        token: userA.token,
      });
      assert.equal(cancelDelivered.status, 409);
    });

    await test('cart removal and clear cart reset restaurant association', async () => {
      const addRes = await jsonFetch('/api/cart/items', {
        method: 'POST',
        token: userB.token,
        body: { dishId: safeDishA1.id, quantity: 1 },
      });
      assert.equal(addRes.status, 201);
      const itemId = addRes.data.cart.items[0].id;
      const delItem = await jsonFetch(`/api/cart/items/${itemId}`, {
        method: 'DELETE',
        token: userB.token,
      });
      assert.equal(delItem.status, 200);
      assert.equal(delItem.data.cart.items.length, 0);
      assert.equal(delItem.data.cart.restaurant, null);

      await jsonFetch('/api/cart/items', {
        method: 'POST',
        token: userB.token,
        body: { dishId: safeDishA1.id, quantity: 1 },
      });
      const cleared = await jsonFetch('/api/cart', { method: 'DELETE', token: userB.token });
      assert.equal(cleared.status, 200);
      assert.equal(cleared.data.cart.items.length, 0);
      assert.equal(cleared.data.cart.pricing.total, 0);
    });

    console.log(`\nALL ${passed} COMMERCE TESTS PASSED!`);
  } finally {
    // Clean up ONLY test-created rows; preserve official dataset untouched
    if (createdUserIds.length > 0) {
      await prisma.orderConfirmation.deleteMany({ where: { userId: { in: createdUserIds } } });
      await prisma.order.deleteMany({ where: { userId: { in: createdUserIds } } });
      await prisma.cart.deleteMany({ where: { userId: { in: createdUserIds } } });
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
    const [restCount, dishCount] = await Promise.all([
      prisma.restaurant.count(),
      prisma.dish.count(),
    ]);
    assert.equal(restCount, 120, `Expected 120 restaurants, got ${restCount}`);
    assert.equal(dishCount, 3000, `Expected 3000 dishes, got ${dishCount}`);
    console.log(`Dataset integrity verified: ${restCount} restaurants, ${dishCount} dishes.`);
    server.close();
    await prisma.$disconnect();
  }
}

run().catch((err) => {
  console.error('COMMERCE TEST FAILED:', err);
  process.exit(1);
});
