import crypto from 'node:crypto';
import { Router } from 'express';
import { getPrismaClient } from '../db/client.ts';
import { isJwtSecretConfigured, MissingJwtSecretError } from '../config/env.ts';
import { hashPassword } from '../auth/password.ts';
import { signAccessToken } from '../auth/jwt.ts';
import { requireAuth, type AuthenticatedRequest } from '../auth/middleware.ts';
import { createRateLimiter } from '../auth/rateLimit.ts';
import { evalTokenRequestSchema } from '../profiles/validation.ts';

export const evalRouter = Router();

const EVAL_EMAIL_PREFIX = 'eval-';
const EVAL_EMAIL_SUFFIX = '@eval.twiggy-genie.local';

// Generous limit to allow automated hackathon eval suites while guarding against abuse.
const evalRateLimit = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 120,
  keyPrefix: 'eval-token',
  message: 'Evaluation token rate limit exceeded. Retry shortly.',
});

/**
 * Mandatory evaluation endpoint: POST /api/eval/token
 *
 * Accepts exact contract:
 *   { "diet": "veg" | "jain" | "eggetarian" | "nonveg", "allergens": [...], "city": "...", "budget": 500 }
 *
 * Creates a fresh isolated eval user (`isEvalUser: true`), persists profile
 * (with `address: null` — no invented personal address), initializes an empty
 * cart, and returns `{ "token": "<real-signed-jwt>" }`.
 */
evalRouter.post('/token', evalRateLimit, async (req, res) => {
  const parsed = evalTokenRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? 'Invalid evaluation profile payload.',
        details: parsed.error.flatten(),
      },
    });
    return;
  }

  if (!isJwtSecretConfigured()) {
    res.status(503).json({
      error: {
        code: 'CONFIG_MISSING',
        message: new MissingJwtSecretError().message,
      },
    });
    return;
  }

  const { diet, allergens, city, budget } = parsed.data;
  const nonce = crypto.randomUUID();
  const evalEmail = `${EVAL_EMAIL_PREFIX}${nonce}${EVAL_EMAIL_SUFFIX}`;
  const unreachableSecret = crypto.randomBytes(32).toString('hex');

  try {
    const prisma = getPrismaClient();
    const user = await prisma.$transaction(async (tx) => {
      return tx.user.create({
        data: {
          email: evalEmail,
          fullName: `Evaluation User (${city})`,
          passwordHash: hashPassword(unreachableSecret),
          isEvalUser: true,
          profile: {
            create: {
              city,
              address: null,
              latitude: null,
              longitude: null,
              dietaryPreference: diet,
              allergens,
              defaultBudget: budget,
            },
          },
          carts: {
            create: {},
          },
        },
        select: {
          id: true,
          email: true,
          fullName: true,
          isEvalUser: true,
        },
      });
    });

    const token = signAccessToken(user);
    res.status(200).json({ token });
  } catch (err: unknown) {
    if (err instanceof MissingJwtSecretError) {
      res.status(503).json({
        error: {
          code: 'CONFIG_MISSING',
          message: err.message,
        },
      });
      return;
    }

    console.error('[eval] Token issuance error:', err instanceof Error ? err.message : 'unknown');
    res.status(500).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Could not issue evaluation token.',
      },
    });
  }
});

/**
 * Self-scoped cleanup endpoint: DELETE /api/eval/session
 *
 * Requires a valid Bearer JWT issued exclusively for a synthetic evaluation user
 * (`isEvalUser: true`, `role: "eval"`, email matching `eval-*@eval.twiggy-genie.local`).
 * Deletes only that single caller's synthetic user record and its owned test
 * records (confirmations, orders, carts, chat sessions, profile).
 * Never touches regular users, restaurants, or dishes.
 */
evalRouter.delete(
  '/session',
  evalRateLimit,
  requireAuth,
  async (req: AuthenticatedRequest, res) => {
    const auth = req.auth;
    const userId = req.userId;

    if (!auth || !userId || !auth.isEvalUser || auth.role !== 'eval') {
      res.status(403).json({
        error: {
          code: 'FORBIDDEN',
          message: 'Cleanup endpoint is restricted exclusively to synthetic evaluation accounts.',
        },
      });
      return;
    }

    try {
      const prisma = getPrismaClient();
      const target = await prisma.user.findUnique({
        where: { id: userId },
        select: {
          id: true,
          email: true,
          isEvalUser: true,
        },
      });

      if (!target) {
        res.status(404).json({
          error: {
            code: 'NOT_FOUND',
            message: 'Evaluation user record does not exist.',
          },
        });
        return;
      }

      const isSyntheticEvalEmail =
        target.email.startsWith(EVAL_EMAIL_PREFIX) && target.email.endsWith(EVAL_EMAIL_SUFFIX);

      if (!target.isEvalUser || !isSyntheticEvalEmail) {
        res.status(403).json({
          error: {
            code: 'FORBIDDEN',
            message: 'Refusing to delete a non-evaluation user record.',
          },
        });
        return;
      }

      const deletedCounts = await prisma.$transaction(async (tx) => {
        const hostedGroups = await tx.groupOrder.findMany({
          where: { hostUserId: userId },
          select: { id: true },
        });
        const hostedGroupIds = hostedGroups.map((g) => g.id);

        const groupConfirmations = await tx.groupOrderConfirmation.deleteMany({
          where: {
            OR: [
              { hostUserId: userId },
              ...(hostedGroupIds.length > 0 ? [{ groupOrderId: { in: hostedGroupIds } }] : []),
            ],
          },
        });
        const groupItems = await tx.groupCartItem.deleteMany({
          where: {
            OR: [
              { userId },
              ...(hostedGroupIds.length > 0 ? [{ groupOrderId: { in: hostedGroupIds } }] : []),
            ],
          },
        });
        const groupMembers = await tx.groupMember.deleteMany({
          where: {
            OR: [
              { userId },
              ...(hostedGroupIds.length > 0 ? [{ groupOrderId: { in: hostedGroupIds } }] : []),
            ],
          },
        });
        const groupOrders = hostedGroupIds.length > 0
          ? await tx.groupOrder.deleteMany({ where: { id: { in: hostedGroupIds } } })
          : { count: 0 };

        const confirmations = await tx.orderConfirmation.deleteMany({ where: { userId } });
        const orders = await tx.order.deleteMany({ where: { userId } });
        const carts = await tx.cart.deleteMany({ where: { userId } });
        const sessions = await tx.chatSession.deleteMany({ where: { userId } });
        await tx.user.delete({ where: { id: userId } });
        return {
          groupConfirmations: groupConfirmations.count,
          groupItems: groupItems.count,
          groupMembers: groupMembers.count,
          groupOrders: groupOrders.count,
          confirmations: confirmations.count,
          orders: orders.count,
          carts: carts.count,
          chatSessions: sessions.count,
          users: 1,
        };
      });

      res.status(200).json({
        deleted: true,
        deletedCounts,
      });
    } catch (err: unknown) {
      console.error('[eval] Cleanup error:', err instanceof Error ? err.message : 'unknown');
      res.status(500).json({
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Could not clean up evaluation user records.',
        },
      });
    }
  },
);
