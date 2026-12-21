import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import jwt from 'jsonwebtoken';
import 'dotenv/config';

import { authRouter } from '../../server/auth/routes.ts';
import { profileRouter } from '../../server/profiles/routes.ts';
import { evalRouter } from '../../server/eval/routes.ts';
import {
  assertCartOwnership,
  assertChatSessionOwnership,
  assertProfileAccess,
  ResourceForbiddenError,
} from '../../server/auth/ownership.ts';
import { getPrismaClient } from '../../server/db/client.ts';
import { normalizeAllergens } from '../../server/profiles/validation.ts';
import { env } from '../../server/config/env.ts';

// If JWT_SECRET is not configured in the live environment, set a temporary
// test-only secret exclusively inside this test process so real JWT flows can
// be verified without writing any secret into .env or app server code.
const usedTestOnlySecret = !process.env.JWT_SECRET || process.env.JWT_SECRET.trim().length < 16;
if (usedTestOnlySecret) {
  process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex');
}

async function run(): Promise<void> {
  const prisma = getPrismaClient();
  const createdUserIds: string[] = [];
  const createdSessionIds: string[] = [];

  const app = express();
  app.use(express.json());
  app.use('/api/auth', authRouter);
  app.use('/api/profile', profileRouter);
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
  const check = async (label: string, fn: () => Promise<void> | void) => {
    await fn();
    passed += 1;
    console.log(`PASS [${passed}]: ${label}`);
  };

  try {
    const testRunId = crypto.randomUUID().slice(0, 8);
    const userAEmail = `TestUserA.${testRunId}@Example.COM`;
    const userBEmail = `testuserb.${testRunId}@example.com`;
    const password = `Str0ng!Pass_${testRunId}`;

    let userAToken = '';
    let userAId = '';
    let userBToken = '';
    let userBId = '';

    await check('Allergen normalization matches official dataset tokens', () => {
      assert.deepEqual(
        normalizeAllergens(['Peanuts', 'peanuts', 'TREE NUTS', 'Dairy', 'Eggs', 'Gluten', 'Soya', 'Prawns']),
        ['peanut', 'tree_nut', 'dairy', 'egg', 'gluten', 'soy', 'shellfish'],
      );
    });

    await check('Unauthenticated requests rejected (401)', async () => {
      const r1 = await jsonFetch('/api/auth/me');
      const r2 = await jsonFetch('/api/profile');
      const r3 = await jsonFetch('/api/profile', { method: 'PATCH', body: { city: 'Delhi' } });
      assert.equal(r1.status, 401);
      assert.equal(r2.status, 401);
      assert.equal(r3.status, 401);
    });

    await check('Successful signup normalizes email, hides passwordHash, creates profile & cart', async () => {
      const res = await jsonFetch('/api/auth/signup', {
        method: 'POST',
        body: { fullName: 'Test User A', email: userAEmail, password },
      });
      assert.equal(res.status, 201);
      assert.ok(typeof res.data.token === 'string' && res.data.token.length > 20);
      assert.equal(res.data.user.email, userAEmail.trim().toLowerCase());
      assert.equal('passwordHash' in res.data.user, false);
      assert.equal('password' in res.data.user, false);
      userAToken = res.data.token;
      userAId = res.data.user.id;
      createdUserIds.push(userAId);

      const cart = await prisma.cart.findUnique({ where: { userId: userAId } });
      assert.ok(cart, 'Expected empty cart initialized on signup');
    });

    await check('Duplicate email signup rejected (409)', async () => {
      const res = await jsonFetch('/api/auth/signup', {
        method: 'POST',
        body: { fullName: 'Dup User', email: userAEmail.toLowerCase(), password },
      });
      assert.equal(res.status, 409);
      assert.equal(res.data.error.code, 'DUPLICATE_EMAIL');
    });

    await check('Successful login issues valid JWT without passwordHash', async () => {
      const res = await jsonFetch('/api/auth/login', {
        method: 'POST',
        body: { email: `  ${userAEmail.toUpperCase()}  `, password },
      });
      assert.equal(res.status, 200);
      assert.ok(typeof res.data.token === 'string');
      assert.equal('passwordHash' in res.data.user, false);
      userAToken = res.data.token;
    });

    await check('Incorrect password rejected (401)', async () => {
      const res = await jsonFetch('/api/auth/login', {
        method: 'POST',
        body: { email: userAEmail, password: 'WrongPassword123!' },
      });
      assert.equal(res.status, 401);
    });

    await check('Invalid and tampered JWTs rejected (401)', async () => {
      const invalidRes = await jsonFetch('/api/auth/me', { token: 'not-a-valid-jwt' });
      assert.equal(invalidRes.status, 401);
      const tampered = `${userAToken.slice(0, -4)}xxxx`;
      const tamperedRes = await jsonFetch('/api/auth/me', { token: tampered });
      assert.equal(tamperedRes.status, 401);
    });

    await check('Expired JWT rejected (401)', async () => {
      const expiredToken = jwt.sign(
        { sub: userAId, email: userAEmail.toLowerCase(), fullName: 'Test User A', isEvalUser: false, role: 'user', scope: [] },
        process.env.JWT_SECRET!,
        {
          algorithm: 'HS256',
          issuer: env.JWT_ISSUER,
          audience: env.JWT_AUDIENCE,
          expiresIn: -60,
        },
      );
      const res = await jsonFetch('/api/auth/me', { token: expiredToken });
      assert.equal(res.status, 401);
    });

    await check('Profile retrieval and PATCH update persist cleanly with allergen normalization', async () => {
      const getBefore = await jsonFetch('/api/profile', { token: userAToken });
      assert.equal(getBefore.status, 200);
      assert.equal(getBefore.data.profile.email, userAEmail.toLowerCase());

      const patchRes = await jsonFetch('/api/profile', {
        method: 'PATCH',
        token: userAToken,
        body: {
          fullName: 'Updated Test User A',
          city: 'delhi',
          address: '42 Connaught Place, New Delhi',
          latitude: 28.6315,
          longitude: 77.2167,
          dietaryPreference: 'jain',
          allergens: ['Peanuts', 'Dairy', 'peanuts'],
          defaultBudget: 750,
        },
      });
      assert.equal(patchRes.status, 200);
      assert.equal(patchRes.data.profile.fullName, 'Updated Test User A');
      assert.equal(patchRes.data.profile.city, 'Delhi');
      assert.equal(patchRes.data.profile.dietaryPreference, 'jain');
      assert.deepEqual(patchRes.data.profile.allergens, ['peanut', 'dairy']);
      assert.equal(patchRes.data.profile.defaultBudget, 750);
      assert.equal(patchRes.data.profile.latitude, 28.6315);
    });

    await check('Invalid dietary preference, city, and budget rejected (400)', async () => {
      const badDiet = await jsonFetch('/api/profile', {
        method: 'PATCH',
        token: userAToken,
        body: { dietaryPreference: 'keto' },
      });
      const badCity = await jsonFetch('/api/profile', {
        method: 'PATCH',
        token: userAToken,
        body: { city: 'Atlantis' },
      });
      const badBudget = await jsonFetch('/api/profile', {
        method: 'PATCH',
        token: userAToken,
        body: { defaultBudget: -100 },
      });
      assert.equal(badDiet.status, 400);
      assert.equal(badCity.status, 400);
      assert.equal(badBudget.status, 400);
    });

    await check('POST /api/eval/token works for all 4 diets without extra secret headers', async () => {
      const diets = ['veg', 'nonveg', 'jain', 'eggetarian'] as const;
      const evalUserIds = new Set<string>();

      for (const diet of diets) {
        const res = await jsonFetch('/api/eval/token', {
          method: 'POST',
          body: { diet, allergens: ['peanuts'], city: 'Delhi', budget: 500 },
        });
        assert.equal(res.status, 200);
        assert.deepEqual(Object.keys(res.data), ['token']);

        const me = await jsonFetch('/api/profile', { token: res.data.token });
        assert.equal(me.status, 200);
        assert.equal(me.data.profile.dietaryPreference, diet);
        assert.deepEqual(me.data.profile.allergens, ['peanut']);
        assert.equal(me.data.profile.city, 'Delhi');
        assert.equal(me.data.profile.defaultBudget, 500);
        assert.equal(me.data.profile.address, null);
        assert.ok(me.data.profile.fallbackCoordinates, 'Expected deterministic city fallback coordinates');

        evalUserIds.add(me.data.profile.userId);
        createdUserIds.push(me.data.profile.userId);
      }

      assert.equal(evalUserIds.size, 4, 'Each eval token request must create a distinct user');
    });

    await check('Two identical eval requests create two distinct users', async () => {
      const r1 = await jsonFetch('/api/eval/token', {
        method: 'POST',
        body: { diet: 'veg', allergens: ['peanuts'], city: 'Mumbai', budget: 400 },
      });
      const r2 = await jsonFetch('/api/eval/token', {
        method: 'POST',
        body: { diet: 'veg', allergens: ['peanuts'], city: 'Mumbai', budget: 400 },
      });
      assert.equal(r1.status, 200);
      assert.equal(r2.status, 200);
      assert.notEqual(r1.data.token, r2.data.token);

      const p1 = await jsonFetch('/api/auth/me', { token: r1.data.token });
      const p2 = await jsonFetch('/api/auth/me', { token: r2.data.token });
      createdUserIds.push(p1.data.user.id, p2.data.user.id);
      assert.notEqual(p1.data.user.id, p2.data.user.id);
    });

    await check('Cross-user resource access rejected & spoofed userId blocked', async () => {
      const signupB = await jsonFetch('/api/auth/signup', {
        method: 'POST',
        body: { fullName: 'Test User B', email: userBEmail, password },
      });
      assert.equal(signupB.status, 201);
      userBToken = signupB.data.token;
      userBId = signupB.data.user.id;
      createdUserIds.push(userBId);

      // Strict schema rejects spoofed userId in PATCH /api/profile
      const spoofRes = await jsonFetch('/api/profile', {
        method: 'PATCH',
        token: userBToken,
        body: { userId: userAId, city: 'Pune' },
      });
      assert.equal(spoofRes.status, 400);

      // Verify ownership guards reject cross-user access on profile, cart, and chat session
      await assert.rejects(
        () => assertProfileAccess(prisma, userBId, userAId),
        ResourceForbiddenError,
      );

      const cartA = await prisma.cart.findUniqueOrThrow({ where: { userId: userAId } });
      await assert.rejects(
        () => assertCartOwnership(prisma, userBId, cartA.id),
        ResourceForbiddenError,
      );

      const sessionA = await prisma.chatSession.create({
        data: { userId: userAId, title: 'Isolated test session' },
      });
      createdSessionIds.push(sessionA.id);
      await assert.rejects(
        () => assertChatSessionOwnership(prisma, userBId, sessionA.id),
        ResourceForbiddenError,
      );
    });

    // Confirm dataset was untouched
    const [restCount, dishCount] = await Promise.all([
      prisma.restaurant.count(),
      prisma.dish.count(),
    ]);
    assert.equal(restCount, 120);
    assert.equal(dishCount, 3000);

    console.log(
      `\nALL ${passed} TESTS PASSED (usedTestOnlyJwtSecret=${usedTestOnlySecret}; restaurants=${restCount}, dishes=${dishCount}).`,
    );
  } finally {
    // Clean up ONLY records created by this test run
    if (createdSessionIds.length > 0) {
      await prisma.chatSession.deleteMany({ where: { id: { in: createdSessionIds } } });
    }
    if (createdUserIds.length > 0) {
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await prisma.$disconnect();
  }
}

run().catch((err: unknown) => {
  console.error('TEST SUITE FAILED:', err);
  process.exitCode = 1;
});
