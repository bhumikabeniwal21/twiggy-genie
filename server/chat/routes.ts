import { Router, type Response } from 'express';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { extractBearerToken, requireAuth, type AuthenticatedRequest } from '../auth/middleware.ts';
import { createRateLimiter } from '../auth/rateLimit.ts';
import { getPrismaClient } from '../db/client.ts';
import { env } from '../config/env.ts';
import { GeminiProviderError } from '../agent/geminiClient.ts';
import {
  MAX_HISTORY_MESSAGES,
  runGenieAgentTurn,
  type AgentHistoryMessage,
  type AgentStreamEvent,
} from '../agent/genieAgent.ts';
import {
  createInitialAgentState,
  hydrateAgentState,
  toClientSafeAgentState,
  type ConversationAgentState,
} from '../agent/stateMachine.ts';
import { loadAuthenticatedOrderHistoryContext } from '../recommendations/orderHistoryService.ts';
import type { UserProfileRecord } from '../types/domain.ts';

export const chatRouter = Router();

const chatRateLimit = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 60,
  keyPrefix: 'chat',
  message: 'Too many chat requests. Please wait a moment and try again.',
});

const createSessionSchema = z
  .object({
    title: z.string().trim().min(1).max(120).optional(),
  })
  .strict();

const chatActionSchema = z.enum([
  'confirm_order',
  'ack_high_value',
  'cancel_confirmation',
  'edit_cart',
]);

const chatTurnSchema = z
  .object({
    sessionId: z.string().trim().min(1).max(128).optional(),
    prompt: z.string().trim().min(1, 'Enter a message to send.').max(2000).optional(),
    action: chatActionSchema.optional(),
    personalizationEnabled: z.boolean().optional(),
  })
  .strict()
  .refine((data) => Boolean(data.prompt || data.action), {
    message: 'Either a message prompt or an explicit confirmation action is required.',
  });

function buildSessionTitle(prompt: string): string {
  const cleaned = prompt.replace(/\s+/g, ' ').trim();
  if (cleaned.length <= 56) return cleaned;
  return `${cleaned.slice(0, 53).trimEnd()}...`;
}

function actionLabel(action: z.infer<typeof chatActionSchema>): string {
  switch (action) {
    case 'confirm_order':
      return 'Confirmed order placement';
    case 'ack_high_value':
      return 'Acknowledged high-value order total';
    case 'cancel_confirmation':
      return 'Cancelled order confirmation';
    case 'edit_cart':
      return 'Requested cart edit (quote invalidated)';
  }
}

async function loadUserProfileForAgent(userId: string): Promise<UserProfileRecord | null> {
  const prisma = getPrismaClient();
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      profile: {
        select: {
          city: true,
          address: true,
          latitude: true,
          longitude: true,
          dietaryPreference: true,
          allergens: true,
          defaultBudget: true,
        },
      },
    },
  });

  if (!user) return null;
  if (!user.profile) {
    return {
      userId: user.id,
      city: 'Bengaluru',
      address: null,
      latitude: null,
      longitude: null,
      dietaryPreference: 'veg',
      allergens: [],
      defaultBudget: 600,
    };
  }

  return {
    userId: user.id,
    city: user.profile.city,
    address: user.profile.address,
    latitude: user.profile.latitude != null ? Number(user.profile.latitude) : null,
    longitude: user.profile.longitude != null ? Number(user.profile.longitude) : null,
    dietaryPreference: user.profile.dietaryPreference,
    allergens: user.profile.allergens,
    defaultBudget: user.profile.defaultBudget,
  };
}

async function loadLatestUserOrderForAgent(userId: string): Promise<{
  id: string;
  orderNumber: string;
  status: string;
  canCancel: boolean;
} | null> {
  const prisma = getPrismaClient();
  // Prefer the most recent active (non-terminal) order; fall back to latest overall
  const active = await prisma.order.findFirst({
    where: {
      userId,
      status: { in: ['PLACED', 'ACCEPTED', 'CONFIRMED', 'PREPARING', 'OUT_FOR_DELIVERY'] },
    },
    orderBy: [{ placedAt: 'desc' }, { id: 'desc' }],
    select: { id: true, orderNumber: true, status: true },
  });
  const latest =
    active ??
    (await prisma.order.findFirst({
      where: { userId },
      orderBy: [{ placedAt: 'desc' }, { id: 'desc' }],
      select: { id: true, orderNumber: true, status: true },
    }));
  if (!latest) return null;
  return {
    id: latest.id,
    orderNumber: latest.orderNumber,
    status: latest.status,
    canCancel: latest.status === 'PLACED' || latest.status === 'ACCEPTED',
  };
}

function toJsonValue(value: unknown): Prisma.InputJsonValue {
  return value as Prisma.InputJsonValue;
}

chatRouter.get('/sessions', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const prisma = getPrismaClient();
    const sessions = await prisma.chatSession.findMany({
      where: { userId: req.userId! },
      orderBy: { updatedAt: 'desc' },
      take: 40,
      select: {
        id: true,
        title: true,
        agentState: true,
        createdAt: true,
        updatedAt: true,
        _count: {
          select: { messages: true },
        },
      },
    });

    res.status(200).json({
      sessions: sessions.map((s) => {
        const safeState = toClientSafeAgentState(hydrateAgentState(s.agentState));
        return {
          id: s.id,
          title: s.title,
          state: safeState.state,
          messageCount: s._count.messages,
          createdAt: s.createdAt.toISOString(),
          updatedAt: s.updatedAt.toISOString(),
        };
      }),
    });
  } catch (err: unknown) {
    console.error('[chat] GET /sessions error:', err instanceof Error ? err.message : 'unknown');
    res.status(500).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Could not load chat sessions.',
      },
    });
  }
});

chatRouter.post(
  '/sessions',
  requireAuth,
  chatRateLimit,
  async (req: AuthenticatedRequest, res: Response) => {
    const parsed = createSessionSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid chat session payload.',
        },
      });
      return;
    }

    try {
      const prisma = getPrismaClient();
      const initialState = createInitialAgentState();
      const session = await prisma.chatSession.create({
        data: {
          userId: req.userId!,
          title: parsed.data.title ?? 'New food order',
          agentState: toJsonValue(initialState),
        },
        select: {
          id: true,
          title: true,
          agentState: true,
          createdAt: true,
          updatedAt: true,
        },
      });

      res.status(201).json({
        session: {
          id: session.id,
          title: session.title,
          agentState: toClientSafeAgentState(hydrateAgentState(session.agentState)),
          createdAt: session.createdAt.toISOString(),
          updatedAt: session.updatedAt.toISOString(),
          messages: [],
        },
      });
    } catch (err: unknown) {
      console.error('[chat] POST /sessions error:', err instanceof Error ? err.message : 'unknown');
      res.status(500).json({
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Could not create chat session.',
        },
      });
    }
  },
);

chatRouter.get(
  '/sessions/:sessionId',
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const sessionId = String(req.params.sessionId ?? '').trim();
    if (!sessionId) {
      res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: 'Session ID is required.' },
      });
      return;
    }

    try {
      const prisma = getPrismaClient();
      const session = await prisma.chatSession.findUnique({
        where: { id: sessionId },
        select: {
          id: true,
          userId: true,
          title: true,
          agentState: true,
          createdAt: true,
          updatedAt: true,
          messages: {
            orderBy: { createdAt: 'asc' },
            select: {
              id: true,
              role: true,
              content: true,
              toolCalls: true,
              createdAt: true,
            },
          },
        },
      });

      if (!session) {
        res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Chat session not found.' },
        });
        return;
      }

      if (session.userId !== req.userId!) {
        res.status(403).json({
          error: { code: 'FORBIDDEN', message: 'You do not have access to this chat session.' },
        });
        return;
      }

      res.status(200).json({
        session: {
          id: session.id,
          title: session.title,
          agentState: toClientSafeAgentState(hydrateAgentState(session.agentState)),
          createdAt: session.createdAt.toISOString(),
          updatedAt: session.updatedAt.toISOString(),
          messages: session.messages.map((m) => ({
            id: m.id,
            role: m.role,
            content: m.content,
            toolCalls: Array.isArray(m.toolCalls) ? m.toolCalls : [],
            createdAt: m.createdAt.toISOString(),
          })),
        },
      });
    } catch (err: unknown) {
      console.error('[chat] GET /sessions/:id error:', err instanceof Error ? err.message : 'unknown');
      res.status(500).json({
        error: { code: 'INTERNAL_ERROR', message: 'Could not load chat session.' },
      });
    }
  },
);

chatRouter.delete(
  '/sessions/:sessionId',
  requireAuth,
  chatRateLimit,
  async (req: AuthenticatedRequest, res: Response) => {
    const sessionId = String(req.params.sessionId ?? '').trim();
    if (!sessionId) {
      res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: 'Session ID is required.' },
      });
      return;
    }

    try {
      const prisma = getPrismaClient();
      const existing = await prisma.chatSession.findUnique({
        where: { id: sessionId },
        select: { id: true, userId: true },
      });

      if (!existing) {
        res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Chat session not found.' },
        });
        return;
      }

      if (existing.userId !== req.userId!) {
        res.status(403).json({
          error: { code: 'FORBIDDEN', message: 'You do not have access to this chat session.' },
        });
        return;
      }

      await prisma.chatSession.delete({ where: { id: sessionId } });
      res.status(200).json({ deleted: true, sessionId });
    } catch (err: unknown) {
      console.error('[chat] DELETE /sessions/:id error:', err instanceof Error ? err.message : 'unknown');
      res.status(500).json({
        error: { code: 'INTERNAL_ERROR', message: 'Could not delete chat session.' },
      });
    }
  },
);

async function resolveOrCreateSession(input: {
  userId: string;
  sessionId?: string;
  prompt?: string;
}): Promise<
  | {
      ok: true;
      session: {
        id: string;
        title: string;
        agentState: ConversationAgentState;
        history: AgentHistoryMessage[];
        isFirstUserMessage: boolean;
      };
    }
  | { ok: false; status: number; code: string; message: string }
> {
  const prisma = getPrismaClient();

  if (input.sessionId) {
    const existing = await prisma.chatSession.findUnique({
      where: { id: input.sessionId },
      select: {
        id: true,
        userId: true,
        title: true,
        agentState: true,
        messages: {
          orderBy: { createdAt: 'desc' },
          take: MAX_HISTORY_MESSAGES,
          select: { role: true, content: true },
        },
        _count: { select: { messages: true } },
      },
    });

    if (!existing) {
      return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Chat session not found.' };
    }
    if (existing.userId !== input.userId) {
      return {
        ok: false,
        status: 403,
        code: 'FORBIDDEN',
        message: 'You do not have access to this chat session.',
      };
    }

    return {
      ok: true,
      session: {
        id: existing.id,
        title: existing.title,
        agentState: hydrateAgentState(existing.agentState),
        history: [...existing.messages].reverse().map((m) => ({
          role: m.role,
          content: m.content,
        })),
        isFirstUserMessage: existing._count.messages === 0,
      },
    };
  }

  const initialState = createInitialAgentState();
  const title = input.prompt ? buildSessionTitle(input.prompt) : 'New food order';
  const created = await prisma.chatSession.create({
    data: {
      userId: input.userId,
      title,
      agentState: toJsonValue(initialState),
    },
    select: { id: true, title: true },
  });

  return {
    ok: true,
    session: {
      id: created.id,
      title: created.title,
      agentState: initialState,
      history: [],
      isFirstUserMessage: true,
    },
  };
}

function writeSseEvent(res: Response, event: AgentStreamEvent): void {
  if (res.writableEnded || res.destroyed) return;
  res.write(`data: ${JSON.stringify(event)}\n\n`);
}

chatRouter.post(
  '/stream',
  requireAuth,
  chatRateLimit,
  async (req: AuthenticatedRequest, res: Response) => {
    const parsed = chatTurnSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid chat payload.',
        },
      });
      return;
    }

    if (!env.isDatabaseConfigured) {
      res.status(503).json({
        error: {
          code: 'DATABASE_NOT_CONNECTED',
          message: 'Database connection is unavailable.',
        },
      });
      return;
    }

    if (!parsed.data.action && !env.isGeminiConfigured) {
      res.status(503).json({
        error: {
          code: 'CONFIG_MISSING',
          message: 'GEMINI_API_KEY is not configured on the server.',
        },
      });
      return;
    }

    const bearerToken = extractBearerToken(req);
    if (!bearerToken) {
      res.status(401).json({
        error: { code: 'UNAUTHORIZED', message: 'Missing Bearer authentication token.' },
      });
      return;
    }

    const userId = req.userId!;
    let profile: UserProfileRecord | null = null;
    let resolvedSession: Awaited<ReturnType<typeof resolveOrCreateSession>> | null = null;

    let latestOrder: Awaited<ReturnType<typeof loadLatestUserOrderForAgent>> = null;
    try {
      [profile, resolvedSession, latestOrder] = await Promise.all([
        loadUserProfileForAgent(userId),
        resolveOrCreateSession({
          userId,
          sessionId: parsed.data.sessionId,
          prompt: parsed.data.prompt,
        }),
        loadLatestUserOrderForAgent(userId),
      ]);
    } catch (err: unknown) {
      console.error('[chat] /stream setup error:', err instanceof Error ? err.message : 'unknown');
      res.status(500).json({
        error: { code: 'INTERNAL_ERROR', message: 'Could not initialize chat turn.' },
      });
      return;
    }

    if (!profile) {
      res.status(404).json({
        error: { code: 'NOT_FOUND', message: 'Authenticated user no longer exists.' },
      });
      return;
    }

    if (!resolvedSession.ok) {
      res.status(resolvedSession.status).json({
        error: { code: resolvedSession.code, message: resolvedSession.message },
      });
      return;
    }

    const session = resolvedSession.session;
    const prisma = getPrismaClient();

    // Persist user message (or explicit UI confirmation note) before running turn
    const persistedUserText = parsed.data.prompt ?? actionLabel(parsed.data.action!);
    try {
      await prisma.chatMessage.create({
        data: {
          sessionId: session.id,
          role: 'user',
          content: persistedUserText,
        },
      });
      if (parsed.data.prompt && session.isFirstUserMessage) {
        await prisma.chatSession.update({
          where: { id: session.id },
          data: { title: buildSessionTitle(parsed.data.prompt) },
        });
      }
    } catch (err: unknown) {
      console.error('[chat] /stream persist user message error:', err instanceof Error ? err.message : 'unknown');
      res.status(500).json({
        error: { code: 'INTERNAL_ERROR', message: 'Could not persist chat message.' },
      });
      return;
    }

    // Begin SSE response
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const abortController = new AbortController();
    const keepaliveTimer = setInterval(() => {
      if (!res.writableEnded && !res.destroyed) {
        res.write(': keepalive\n\n');
      }
    }, 15_000);

    const onClose = () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    };
    res.on('close', onClose);

    const personalizationEnabled = parsed.data.personalizationEnabled ?? true;
    const orderHistoryResult = !parsed.data.action
      ? await loadAuthenticatedOrderHistoryContext(userId, profile, {
          personalizationEnabled,
          maxCandidates: 6,
        }).catch((err: unknown) => {
          console.error(
            '[chat] /stream order history load failed:',
            err instanceof Error ? err.message : 'unknown',
          );
          return null;
        })
      : null;

    try {
      const result = await runGenieAgentTurn({
        sessionId: session.id,
        userId,
        bearerToken,
        profile,
        prompt: parsed.data.prompt,
        action: parsed.data.action,
        history: session.history,
        agentState: session.agentState,
        latestOrder,
        orderHistory: orderHistoryResult?.context ?? null,
        personalizationEnabled,
        signal: abortController.signal,
        emit: (event) => writeSseEvent(res, event),
      });

      await prisma.$transaction([
        prisma.chatMessage.create({
          data: {
            sessionId: session.id,
            role: 'assistant',
            content: result.reply,
            toolCalls: toJsonValue(result.toolTrace),
          },
        }),
        prisma.chatSession.update({
          where: { id: session.id },
          data: {
            agentState: toJsonValue(result.nextState),
          },
        }),
      ]);
    } catch (err: unknown) {
      if (err instanceof GeminiProviderError) {
        if (err.code !== 'CANCELLED') {
          await prisma.chatMessage
            .create({
              data: {
                sessionId: session.id,
                role: 'assistant',
                content: err.message,
              },
            })
            .catch(() => {});
        }
      } else {
        console.error('[chat] /stream turn error:', err instanceof Error ? err.message : 'unknown');
        writeSseEvent(res, {
          type: 'error',
          code: 'INTERNAL_ERROR',
          message: 'Genie hit an unexpected issue while processing your request.',
        });
      }
    } finally {
      clearInterval(keepaliveTimer);
      res.off('close', onClose);
      if (!res.writableEnded) {
        res.end();
      }
    }
  },
);

chatRouter.post(
  '/message',
  requireAuth,
  chatRateLimit,
  async (req: AuthenticatedRequest, res: Response) => {
    const parsed = chatTurnSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid chat payload.',
        },
      });
      return;
    }

    if (!env.isDatabaseConfigured) {
      res.status(503).json({
        error: {
          code: 'DATABASE_NOT_CONNECTED',
          message: 'Database connection is unavailable.',
        },
      });
      return;
    }

    if (!parsed.data.action && !env.isGeminiConfigured) {
      res.status(503).json({
        error: {
          code: 'CONFIG_MISSING',
          message: 'GEMINI_API_KEY is not configured on the server.',
        },
      });
      return;
    }

    const bearerToken = extractBearerToken(req);
    if (!bearerToken) {
      res.status(401).json({
        error: { code: 'UNAUTHORIZED', message: 'Missing Bearer authentication token.' },
      });
      return;
    }

    const userId = req.userId!;
    try {
      const [profile, resolvedSession, latestOrder] = await Promise.all([
        loadUserProfileForAgent(userId),
        resolveOrCreateSession({
          userId,
          sessionId: parsed.data.sessionId,
          prompt: parsed.data.prompt,
        }),
        loadLatestUserOrderForAgent(userId),
      ]);

      if (!profile) {
        res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Authenticated user no longer exists.' },
        });
        return;
      }

      if (!resolvedSession.ok) {
        res.status(resolvedSession.status).json({
          error: { code: resolvedSession.code, message: resolvedSession.message },
        });
        return;
      }

      const session = resolvedSession.session;
      const prisma = getPrismaClient();
      const persistedUserText = parsed.data.prompt ?? actionLabel(parsed.data.action!);

      await prisma.chatMessage.create({
        data: {
          sessionId: session.id,
          role: 'user',
          content: persistedUserText,
        },
      });
      if (parsed.data.prompt && session.isFirstUserMessage) {
        await prisma.chatSession.update({
          where: { id: session.id },
          data: { title: buildSessionTitle(parsed.data.prompt) },
        });
      }

      const personalizationEnabled = parsed.data.personalizationEnabled ?? true;
      const orderHistoryResult = !parsed.data.action
        ? await loadAuthenticatedOrderHistoryContext(userId, profile, {
            personalizationEnabled,
            maxCandidates: 6,
          }).catch((err: unknown) => {
            console.error(
              '[chat] /message order history load failed:',
              err instanceof Error ? err.message : 'unknown',
            );
            return null;
          })
        : null;

      const result = await runGenieAgentTurn({
        sessionId: session.id,
        userId,
        bearerToken,
        profile,
        prompt: parsed.data.prompt,
        action: parsed.data.action,
        history: session.history,
        agentState: session.agentState,
        latestOrder,
        orderHistory: orderHistoryResult?.context ?? null,
        personalizationEnabled,
        emit: () => {},
      });

      await prisma.$transaction([
        prisma.chatMessage.create({
          data: {
            sessionId: session.id,
            role: 'assistant',
            content: result.reply,
            toolCalls: toJsonValue(result.toolTrace),
          },
        }),
        prisma.chatSession.update({
          where: { id: session.id },
          data: { agentState: toJsonValue(result.nextState) },
        }),
      ]);

      res.status(200).json({
        sessionId: session.id,
        reply: result.reply,
        state: toClientSafeAgentState(result.nextState),
        toolTrace: result.toolTrace,
        metrics: result.metrics,
        placedOrder: result.placedOrder,
      });
    } catch (err: unknown) {
      if (err instanceof GeminiProviderError) {
        const status = err.code === 'MISSING_KEY' ? 503 : err.code === 'RATE_LIMITED' ? 429 : 502;
        res.status(status).json({
          error: {
            code: err.code,
            message: err.message,
          },
        });
        return;
      }
      console.error('[chat] /message error:', err instanceof Error ? err.message : 'unknown');
      res.status(500).json({
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Genie hit an unexpected issue while processing your request.',
        },
      });
    }
  },
);
