import { Router, type Response } from 'express';
import { z } from 'zod';
import { requireAuth, type AuthenticatedRequest } from '../auth/middleware.ts';
import { createRateLimiter } from '../auth/rateLimit.ts';
import { CommerceError } from '../cart/service.ts';
import {
  closeGroupOrder,
  createGroupOrder,
  getGroupDetail,
  joinGroupByInvite,
  leaveGroup,
  listUserGroups,
  placeGroupOrder,
  previewGroupOrder,
  removeGroupItem,
  revokeGroupInvite,
  rotateGroupInvite,
  updateGroupItem,
  updateGroupSettings,
  updateMemberBudget,
  upsertGroupItem,
} from './service.ts';
import { subscribeToGroupEvents, type GroupStreamEvent } from './groupEvents.ts';

export const groupsRouter = Router();

const groupWriteLimit = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 90,
  keyPrefix: 'groups',
  message: 'Too many group order requests. Please wait a moment and try again.',
});

const idSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_-]{1,64}$/, 'Invalid identifier format.');

const createGroupSchema = z
  .object({
    name: z.string().trim().min(2, 'Group name must be at least 2 characters.').max(80),
    restaurantId: idSchema,
    groupBudgetLimit: z.number().int().positive().max(200000).nullable().optional(),
    inviteTtlHours: z.number().int().min(1).max(168).optional(),
  })
  .strict();

const updateGroupSchema = z
  .object({
    name: z.string().trim().min(2).max(80).optional(),
    restaurantId: idSchema.optional(),
    groupBudgetLimit: z.number().int().positive().max(200000).nullable().optional(),
    inviteEnabled: z.boolean().optional(),
  })
  .strict();

const rotateInviteSchema = z
  .object({
    ttlHours: z.number().int().min(1).max(168).optional(),
  })
  .strict();

const joinGroupSchema = z
  .object({
    token: z.string().trim().min(16, 'Valid invite token is required.').max(128),
  })
  .strict();

const upsertItemSchema = z
  .object({
    dishId: idSchema,
    quantity: z.number().int().min(0).max(20),
    specialInstructions: z.string().trim().max(240).nullable().optional(),
  })
  .strict();

const updateItemSchema = z
  .object({
    quantity: z.number().int().min(0).max(20).optional(),
    specialInstructions: z.string().trim().max(240).nullable().optional(),
  })
  .strict();

const updateBudgetSchema = z
  .object({
    contributionBudget: z.number().int().positive().max(100000).nullable(),
  })
  .strict();

const placeGroupSchema = z
  .object({
    confirmationId: z.string().trim().min(16).max(128),
    highValueAckToken: z.string().trim().min(16).max(128).optional(),
  })
  .strict();

function resolveAppOrigin(req: AuthenticatedRequest): string | undefined {
  const origin = req.headers.origin;
  if (typeof origin === 'string' && /^https?:\/\//i.test(origin)) {
    return origin;
  }
  const host = req.headers.host;
  if (typeof host === 'string' && host.trim()) {
    const proto = req.headers['x-forwarded-proto'] === 'https' ? 'https' : req.protocol || 'http';
    return `${proto}://${host}`;
  }
  return undefined;
}

function sendGroupError(res: Response, err: unknown, label: string): void {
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
  console.error(`[groups] ${label} error:`, err instanceof Error ? err.message : 'unknown');
  res.status(500).json({
    error: {
      code: 'INTERNAL_ERROR',
      message: 'Could not complete the group order request.',
    },
  });
}

groupsRouter.get('/', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const groups = await listUserGroups(req.userId!);
    res.status(200).json({ groups });
  } catch (err: unknown) {
    sendGroupError(res, err, 'GET /');
  }
});

groupsRouter.post(
  '/',
  requireAuth,
  groupWriteLimit,
  async (req: AuthenticatedRequest, res: Response) => {
    const parsed = createGroupSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid group creation payload.',
        },
      });
      return;
    }

    try {
      const result = await createGroupOrder(req.userId!, {
        ...parsed.data,
        appOrigin: resolveAppOrigin(req),
      });
      res.status(201).json(result);
    } catch (err: unknown) {
      sendGroupError(res, err, 'POST /');
    }
  },
);

groupsRouter.post(
  '/join',
  requireAuth,
  groupWriteLimit,
  async (req: AuthenticatedRequest, res: Response) => {
    const parsed = joinGroupSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid invitation token.',
        },
      });
      return;
    }

    try {
      const group = await joinGroupByInvite(req.userId!, parsed.data.token);
      res.status(200).json({ group });
    } catch (err: unknown) {
      sendGroupError(res, err, 'POST /join');
    }
  },
);

groupsRouter.get('/:groupId', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const idParsed = idSchema.safeParse(req.params.groupId);
  if (!idParsed.success) {
    res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid group ID format.' } });
    return;
  }

  try {
    const group = await getGroupDetail(req.userId!, idParsed.data);
    res.status(200).json({ group });
  } catch (err: unknown) {
    sendGroupError(res, err, 'GET /:groupId');
  }
});

groupsRouter.patch(
  '/:groupId',
  requireAuth,
  groupWriteLimit,
  async (req: AuthenticatedRequest, res: Response) => {
    const idParsed = idSchema.safeParse(req.params.groupId);
    if (!idParsed.success) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid group ID format.' } });
      return;
    }
    const parsed = updateGroupSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid group update payload.',
        },
      });
      return;
    }

    try {
      const group = await updateGroupSettings(req.userId!, idParsed.data, parsed.data);
      res.status(200).json({ group });
    } catch (err: unknown) {
      sendGroupError(res, err, 'PATCH /:groupId');
    }
  },
);

groupsRouter.post(
  '/:groupId/invite/rotate',
  requireAuth,
  groupWriteLimit,
  async (req: AuthenticatedRequest, res: Response) => {
    const idParsed = idSchema.safeParse(req.params.groupId);
    if (!idParsed.success) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid group ID format.' } });
      return;
    }
    const parsed = rotateInviteSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid invite rotation payload.',
        },
      });
      return;
    }

    try {
      const result = await rotateGroupInvite(req.userId!, idParsed.data, {
        ttlHours: parsed.data.ttlHours,
        appOrigin: resolveAppOrigin(req),
      });
      res.status(200).json(result);
    } catch (err: unknown) {
      sendGroupError(res, err, 'POST /:groupId/invite/rotate');
    }
  },
);

groupsRouter.post(
  '/:groupId/invite/revoke',
  requireAuth,
  groupWriteLimit,
  async (req: AuthenticatedRequest, res: Response) => {
    const idParsed = idSchema.safeParse(req.params.groupId);
    if (!idParsed.success) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid group ID format.' } });
      return;
    }

    try {
      const group = await revokeGroupInvite(req.userId!, idParsed.data);
      res.status(200).json({ group });
    } catch (err: unknown) {
      sendGroupError(res, err, 'POST /:groupId/invite/revoke');
    }
  },
);

groupsRouter.post(
  '/:groupId/items',
  requireAuth,
  groupWriteLimit,
  async (req: AuthenticatedRequest, res: Response) => {
    const idParsed = idSchema.safeParse(req.params.groupId);
    if (!idParsed.success) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid group ID format.' } });
      return;
    }
    const parsed = upsertItemSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid item payload.',
        },
      });
      return;
    }

    try {
      const group = await upsertGroupItem(req.userId!, idParsed.data, parsed.data);
      res.status(200).json({ group });
    } catch (err: unknown) {
      sendGroupError(res, err, 'POST /:groupId/items');
    }
  },
);

groupsRouter.patch(
  '/:groupId/items/:itemId',
  requireAuth,
  groupWriteLimit,
  async (req: AuthenticatedRequest, res: Response) => {
    const groupIdParsed = idSchema.safeParse(req.params.groupId);
    const itemIdParsed = idSchema.safeParse(req.params.itemId);
    if (!groupIdParsed.success || !itemIdParsed.success) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid identifier format.' } });
      return;
    }
    const parsed = updateItemSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid item update payload.',
        },
      });
      return;
    }

    try {
      const group = await updateGroupItem(req.userId!, groupIdParsed.data, itemIdParsed.data, parsed.data);
      res.status(200).json({ group });
    } catch (err: unknown) {
      sendGroupError(res, err, 'PATCH /:groupId/items/:itemId');
    }
  },
);

groupsRouter.delete(
  '/:groupId/items/:itemId',
  requireAuth,
  groupWriteLimit,
  async (req: AuthenticatedRequest, res: Response) => {
    const groupIdParsed = idSchema.safeParse(req.params.groupId);
    const itemIdParsed = idSchema.safeParse(req.params.itemId);
    if (!groupIdParsed.success || !itemIdParsed.success) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid identifier format.' } });
      return;
    }

    try {
      const group = await removeGroupItem(req.userId!, groupIdParsed.data, itemIdParsed.data);
      res.status(200).json({ group });
    } catch (err: unknown) {
      sendGroupError(res, err, 'DELETE /:groupId/items/:itemId');
    }
  },
);

groupsRouter.patch(
  '/:groupId/budget',
  requireAuth,
  groupWriteLimit,
  async (req: AuthenticatedRequest, res: Response) => {
    const idParsed = idSchema.safeParse(req.params.groupId);
    if (!idParsed.success) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid group ID format.' } });
      return;
    }
    const parsed = updateBudgetSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid contribution budget payload.',
        },
      });
      return;
    }

    try {
      const group = await updateMemberBudget(
        req.userId!,
        idParsed.data,
        parsed.data.contributionBudget,
      );
      res.status(200).json({ group });
    } catch (err: unknown) {
      sendGroupError(res, err, 'PATCH /:groupId/budget');
    }
  },
);

groupsRouter.post(
  '/:groupId/leave',
  requireAuth,
  groupWriteLimit,
  async (req: AuthenticatedRequest, res: Response) => {
    const idParsed = idSchema.safeParse(req.params.groupId);
    if (!idParsed.success) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid group ID format.' } });
      return;
    }

    try {
      const result = await leaveGroup(req.userId!, idParsed.data);
      res.status(200).json(result);
    } catch (err: unknown) {
      sendGroupError(res, err, 'POST /:groupId/leave');
    }
  },
);

groupsRouter.post(
  '/:groupId/close',
  requireAuth,
  groupWriteLimit,
  async (req: AuthenticatedRequest, res: Response) => {
    const idParsed = idSchema.safeParse(req.params.groupId);
    if (!idParsed.success) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid group ID format.' } });
      return;
    }

    try {
      const group = await closeGroupOrder(req.userId!, idParsed.data);
      res.status(200).json({ group });
    } catch (err: unknown) {
      sendGroupError(res, err, 'POST /:groupId/close');
    }
  },
);

groupsRouter.post(
  '/:groupId/preview',
  requireAuth,
  groupWriteLimit,
  async (req: AuthenticatedRequest, res: Response) => {
    const idParsed = idSchema.safeParse(req.params.groupId);
    if (!idParsed.success) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid group ID format.' } });
      return;
    }

    try {
      const preview = await previewGroupOrder(req.userId!, idParsed.data);
      res.status(200).json({ preview });
    } catch (err: unknown) {
      sendGroupError(res, err, 'POST /:groupId/preview');
    }
  },
);

groupsRouter.post(
  '/:groupId/place',
  requireAuth,
  groupWriteLimit,
  async (req: AuthenticatedRequest, res: Response) => {
    const idParsed = idSchema.safeParse(req.params.groupId);
    if (!idParsed.success) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid group ID format.' } });
      return;
    }
    const parsed = placeGroupSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: 'CONFIRMATION_REQUIRED',
          message:
            parsed.error.issues[0]?.message ?? 'Valid confirmationId from preview is required.',
        },
      });
      return;
    }

    try {
      const result = await placeGroupOrder(req.userId!, idParsed.data, parsed.data);
      res.status(201).json(result);
    } catch (err: unknown) {
      sendGroupError(res, err, 'POST /:groupId/place');
    }
  },
);

// Authenticated SSE stream isolated strictly to active group members
groupsRouter.get(
  '/:groupId/stream',
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const idParsed = idSchema.safeParse(req.params.groupId);
    if (!idParsed.success) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid group ID format.' } });
      return;
    }
    const groupOrderId = idParsed.data;

    try {
      await getGroupDetail(req.userId!, groupOrderId);
    } catch (err: unknown) {
      sendGroupError(res, err, 'GET /:groupId/stream');
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const sendEvent = (event: GroupStreamEvent) => {
      if (res.writableEnded) return;
      res.write(`event: group_update\n`);
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    };

    sendEvent({
      type: 'snapshot',
      groupOrderId,
      timestamp: new Date().toISOString(),
      summary: 'Connected to live group updates.',
    });

    const keepAlive = setInterval(() => {
      if (!res.writableEnded) {
        res.write(': keepalive\n\n');
      }
    }, 15000);
    keepAlive.unref?.();

    const unsubscribe = subscribeToGroupEvents(groupOrderId, (event) => {
      sendEvent(event);
    });

    const cleanup = () => {
      clearInterval(keepAlive);
      unsubscribe();
    };
    req.on('close', cleanup);
  },
);
