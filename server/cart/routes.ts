import { Router, type Response } from 'express';
import { z } from 'zod';
import { requireAuth, type AuthenticatedRequest } from '../auth/middleware.ts';
import { createRateLimiter } from '../auth/rateLimit.ts';
import {
  addItemToUserCart,
  clearUserCart,
  CommerceError,
  removeCartItem,
  updateCartItem,
  viewUserCart,
} from './service.ts';

export const cartRouter = Router();

const cartWriteLimit = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 120,
  keyPrefix: 'cart',
  message: 'Too many cart modifications. Please slow down and try again.',
});

const identifierSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_-]{1,64}$/, 'Invalid identifier format.');

const addItemSchema = z
  .object({
    dishId: identifierSchema,
    quantity: z.number().int('Quantity must be a whole number.').min(1).max(20),
    specialInstructions: z.string().trim().max(200).optional(),
    confirmReplaceRestaurant: z.boolean().optional(),
  })
  .strict();

const patchItemSchema = z
  .object({
    quantity: z.number().int('Quantity must be a whole number.').min(0).max(20).optional(),
    replaceDishId: identifierSchema.optional(),
    specialInstructions: z.string().trim().max(200).nullable().optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.quantity !== undefined ||
      value.replaceDishId !== undefined ||
      value.specialInstructions !== undefined,
    { message: 'Provide quantity, replaceDishId, or specialInstructions.' },
  );

function sendCommerceError(res: Response, err: unknown, label: string): void {
  if (err instanceof CommerceError) {
    res.status(err.statusCode).json({
      error: {
        code: err.code,
        message: err.message,
        ...(err.details !== undefined ? { details: err.details } : {}),
      },
    });
    return;
  }
  console.error(`[cart] ${label} error:`, err instanceof Error ? err.message : 'unknown');
  res.status(500).json({
    error: {
      code: 'INTERNAL_ERROR',
      message: 'Could not complete the cart request.',
    },
  });
}

cartRouter.get('/', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const cart = await viewUserCart(req.userId!);
    res.status(200).json({ cart });
  } catch (err: unknown) {
    sendCommerceError(res, err, 'GET');
  }
});

cartRouter.post(
  '/items',
  requireAuth,
  cartWriteLimit,
  async (req: AuthenticatedRequest, res: Response) => {
    const parsed = addItemSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid cart item payload.',
        },
      });
      return;
    }

    try {
      const cart = await addItemToUserCart({
        userId: req.userId!,
        dishId: parsed.data.dishId,
        quantity: parsed.data.quantity,
        specialInstructions: parsed.data.specialInstructions,
        confirmReplaceRestaurant: parsed.data.confirmReplaceRestaurant,
      });
      res.status(201).json({ cart });
    } catch (err: unknown) {
      sendCommerceError(res, err, 'POST /items');
    }
  },
);

cartRouter.patch(
  '/items/:itemId',
  requireAuth,
  cartWriteLimit,
  async (req: AuthenticatedRequest, res: Response) => {
    const itemIdParsed = identifierSchema.safeParse(req.params.itemId);
    if (!itemIdParsed.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: itemIdParsed.error.issues[0]?.message ?? 'Invalid cart item ID.',
        },
      });
      return;
    }

    const parsed = patchItemSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid cart update payload.',
        },
      });
      return;
    }

    try {
      const cart = await updateCartItem({
        userId: req.userId!,
        cartItemId: itemIdParsed.data,
        quantity: parsed.data.quantity,
        replaceDishId: parsed.data.replaceDishId,
        specialInstructions: parsed.data.specialInstructions,
      });
      res.status(200).json({ cart });
    } catch (err: unknown) {
      sendCommerceError(res, err, 'PATCH /items/:itemId');
    }
  },
);

cartRouter.delete(
  '/items/:itemId',
  requireAuth,
  cartWriteLimit,
  async (req: AuthenticatedRequest, res: Response) => {
    const itemIdParsed = identifierSchema.safeParse(req.params.itemId);
    if (!itemIdParsed.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: itemIdParsed.error.issues[0]?.message ?? 'Invalid cart item ID.',
        },
      });
      return;
    }

    try {
      const cart = await removeCartItem(req.userId!, itemIdParsed.data);
      res.status(200).json({ cart });
    } catch (err: unknown) {
      sendCommerceError(res, err, 'DELETE /items/:itemId');
    }
  },
);

cartRouter.delete(
  '/',
  requireAuth,
  cartWriteLimit,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const cart = await clearUserCart(req.userId!);
      res.status(200).json({ cart });
    } catch (err: unknown) {
      sendCommerceError(res, err, 'DELETE /');
    }
  },
);
