import { Router, type Response } from 'express';
import { z } from 'zod';
import { requireAuth, type AuthenticatedRequest } from '../auth/middleware.ts';
import { createRateLimiter } from '../auth/rateLimit.ts';
import { CommerceError } from '../cart/service.ts';
import {
  getStatusNote,
  orderEventBus,
  type OrderStatusEvent,
} from '../simulator/orderStatusSimulator.ts';
import {
  cancelUserOrder,
  listUserOrders,
  placeUserOrder,
  previewUserOrder,
  trackUserOrder,
} from './service.ts';

export const ordersRouter = Router();

const orderWriteLimit = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 60,
  keyPrefix: 'orders',
  message: 'Too many order requests. Please wait a moment and try again.',
});

const identifierSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_-]{1,64}$/, 'Invalid order identifier format.');

const previewOrderSchema = z
  .object({
    maxBudget: z
      .number()
      .int('maxBudget must be a whole number in rupees.')
      .positive('maxBudget must be positive.')
      .max(100000)
      .optional(),
  })
  .strict();

const placeOrderSchema = z
  .object({
    confirmationId: z
      .string()
      .trim()
      .min(16, 'Valid confirmationId from POST /api/orders/preview is required.')
      .max(128),
    highValueAckToken: z.string().trim().min(16).max(128).optional(),
    highValueAcknowledged: z.boolean().optional(),
  })
  .strict();

const cancelOrderSchema = z
  .object({
    reason: z.string().trim().max(240).optional(),
  })
  .strict();

function sendOrderError(res: Response, err: unknown, label: string): void {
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
  console.error(`[orders] ${label} error:`, err instanceof Error ? err.message : 'unknown');
  res.status(500).json({
    error: {
      code: 'INTERNAL_ERROR',
      message: 'Could not complete the order request.',
    },
  });
}

ordersRouter.get('/', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const orders = await listUserOrders(req.userId!);
    res.status(200).json({ orders });
  } catch (err: unknown) {
    sendOrderError(res, err, 'GET /');
  }
});

ordersRouter.post(
  '/preview',
  requireAuth,
  orderWriteLimit,
  async (req: AuthenticatedRequest, res: Response) => {
    const parsed = previewOrderSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid order preview payload.',
        },
      });
      return;
    }

    try {
      const preview = await previewUserOrder(req.userId!, {
        maxBudget: parsed.data.maxBudget,
      });
      res.status(200).json({ preview });
    } catch (err: unknown) {
      sendOrderError(res, err, 'POST /preview');
    }
  },
);

async function handlePlaceOrder(req: AuthenticatedRequest, res: Response): Promise<void> {
  const parsed = placeOrderSchema.safeParse(req.body);
  if (!parsed.success) {
    const hasUnexpectedField = parsed.error.issues.some((i) => i.code === 'unrecognized_keys');
    res.status(400).json({
      error: {
        code: hasUnexpectedField ? 'VALIDATION_ERROR' : 'CONFIRMATION_REQUIRED',
        message:
          parsed.error.issues[0]?.message ??
          'Valid confirmationId from POST /api/orders/preview is required.',
      },
    });
    return;
  }

  try {
    const order = await placeUserOrder({
      userId: req.userId!,
      confirmationId: parsed.data.confirmationId,
      highValueAckToken: parsed.data.highValueAckToken,
    });
    res.status(201).json({ order });
  } catch (err: unknown) {
    sendOrderError(res, err, 'POST /place');
  }
}

ordersRouter.post('/place', requireAuth, orderWriteLimit, handlePlaceOrder);
ordersRouter.post('/', requireAuth, orderWriteLimit, handlePlaceOrder);

ordersRouter.get('/:orderId', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const idParsed = identifierSchema.safeParse(req.params.orderId);
  if (!idParsed.success) {
    res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'Invalid order ID format.' },
    });
    return;
  }

  try {
    const order = await trackUserOrder(req.userId!, idParsed.data);
    res.status(200).json({ order });
  } catch (err: unknown) {
    sendOrderError(res, err, 'GET /:orderId');
  }
});

ordersRouter.post(
  '/:orderId/cancel',
  requireAuth,
  orderWriteLimit,
  async (req: AuthenticatedRequest, res: Response) => {
    const idParsed = identifierSchema.safeParse(req.params.orderId);
    if (!idParsed.success) {
      res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: 'Invalid order ID format.' },
      });
      return;
    }

    const parsed = cancelOrderSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid cancel payload.',
        },
      });
      return;
    }

    try {
      const order = await cancelUserOrder(req.userId!, idParsed.data, parsed.data.reason);
      res.status(200).json({ order });
    } catch (err: unknown) {
      sendOrderError(res, err, 'POST /:orderId/cancel');
    }
  },
);

// Authenticated Server-Sent Events (SSE) stream for live order status updates
ordersRouter.get(
  '/:orderId/stream',
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const idParsed = identifierSchema.safeParse(req.params.orderId);
    if (!idParsed.success) {
      res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: 'Invalid order ID format.' },
      });
      return;
    }

    const orderId = idParsed.data;
    let initialOrder;
    try {
      initialOrder = await trackUserOrder(req.userId!, orderId);
    } catch (err: unknown) {
      sendOrderError(res, err, 'GET /:orderId/stream');
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const sendEvent = (eventName: string, payload: unknown) => {
      if (res.writableEnded) return;
      res.write(`event: ${eventName}\n`);
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    const initialEvent: OrderStatusEvent = {
      orderId: initialOrder.id,
      orderNumber: initialOrder.orderNumber,
      userId: req.userId!,
      status: initialOrder.status,
      timestamp: new Date().toISOString(),
      note: initialOrder.cancelReason ?? getStatusNote(initialOrder.status),
      nextStatusAt: initialOrder.nextStatusAt,
      canCancel: initialOrder.canCancel,
    };
    sendEvent('status', initialEvent);

    if (initialOrder.status === 'DELIVERED' || initialOrder.status === 'CANCELLED') {
      res.end();
      return;
    }

    const eventKey = `order:${orderId}`;
    const keepAlive = setInterval(() => {
      if (!res.writableEnded) {
        res.write(': keepalive\n\n');
      }
    }, 15000);
    keepAlive.unref?.();

    const cleanup = () => {
      clearInterval(keepAlive);
      orderEventBus.off(eventKey, onStatus);
    };

    const onStatus = (event: OrderStatusEvent) => {
      if (event.userId !== req.userId) return;
      sendEvent('status', event);
      if (event.status === 'DELIVERED' || event.status === 'CANCELLED') {
        cleanup();
        res.end();
      }
    };

    orderEventBus.on(eventKey, onStatus);
    req.on('close', cleanup);
  },
);
