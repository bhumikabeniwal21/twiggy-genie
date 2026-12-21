import 'dotenv/config';
import express, { type Request, type Response, type NextFunction } from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { env } from './server/config/env.ts';
import { healthRouter } from './server/health/routes.ts';
import { authRouter } from './server/auth/routes.ts';
import { profileRouter } from './server/profiles/routes.ts';
import { restaurantsRouter } from './server/restaurants/routes.ts';
import { cartRouter } from './server/cart/routes.ts';
import { ordersRouter } from './server/orders/routes.ts';
import { chatRouter } from './server/chat/routes.ts';
import { evalRouter } from './server/eval/routes.ts';
import { mcpRouter } from './server/mcp/routes.ts';
import { recommendationsRouter } from './server/recommendations/routes.ts';
import { groupsRouter } from './server/groups/routes.ts';
import { ensureGroupOrderSchema } from './server/groups/schemaInit.ts';
import { disconnectDatabase } from './server/db/client.ts';
import { startOrderSimulator, stopOrderSimulator } from './server/simulator/orderStatusSimulator.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function bootstrap(): Promise<void> {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(self), geolocation=()');
    next();
  });
  app.use(express.json({ limit: '1mb' }));

  // Restricted CORS only for explicitly allowlisted origins (no wildcard on auth endpoints)
  if (env.allowedOrigins.length > 0) {
    app.use((req: Request, res: Response, next: NextFunction) => {
      if (req.path === '/mcp' || req.path.startsWith('/mcp/')) {
        next();
        return;
      }
      const origin = req.headers.origin;
      if (origin && env.allowedOrigins.includes(origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, x-eval-secret');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      }
      if (req.method === 'OPTIONS') {
        res.sendStatus(204);
        return;
      }
      next();
    });
  }

  // Layer 1: Twiggy Commerce API & system routes
  app.use('/api/health', healthRouter);
  app.use('/api/auth', authRouter);
  app.use('/api/profile', profileRouter);
  app.use('/api/restaurants', restaurantsRouter);
  app.use('/api/cart', cartRouter);
  app.use('/api/orders', ordersRouter);
  app.use('/api/chat', chatRouter);
  app.use('/api/recommendations', recommendationsRouter);
  app.use('/api/groups', groupsRouter);
  app.use('/api/eval', evalRouter);

  // Layer 2: Authenticated remote MCP Server (Streamable HTTP reserved)
  app.use('/mcp', mcpRouter);

  // Return clean JSON 404 for unknown API paths
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({
      error: {
        code: 'NOT_FOUND',
        message: 'API route not found.',
      },
    });
  });

  // Layer 3: Genie Web App (Vite middleware in dev, static dist in production)
  if (env.NODE_ENV === 'production') {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  // Centralized error handler (handles malformed JSON as 400 and sanitizes internal stack traces)
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (
      err instanceof SyntaxError &&
      'status' in err &&
      (err as { status?: number }).status === 400 &&
      'body' in err
    ) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Malformed JSON request body.',
        },
      });
      return;
    }

    if (
      typeof err === 'object' &&
      err !== null &&
      'type' in err &&
      (err as { type?: string }).type === 'entity.too.large'
    ) {
      res.status(413).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Request body exceeds the 1 MB limit.',
        },
      });
      return;
    }

    console.error('[server] Unhandled error:', err instanceof Error ? err.message : 'unknown');
    res.status(500).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'An unexpected server error occurred.',
      },
    });
  });

  const server = app.listen(env.PORT, '0.0.0.0', () => {
    console.log(`Twiggy Genie server listening on http://localhost:${env.PORT}`);
    if (!env.isJwtConfigured) {
      console.warn(
        'Notice: JWT_SECRET is not configured yet. Set a persistent JWT_SECRET in Settings > Secrets to enable signup, login, and /api/eval/token.',
      );
    }
    if (env.isDatabaseConfigured) {
      ensureGroupOrderSchema()
        .then(() => {
          console.log('[groups] Group ordering schema verified.');
        })
        .catch((err: unknown) => {
          console.error(
            '[groups] Failed to initialize group ordering schema:',
            err instanceof Error ? err.message : 'unknown',
          );
        });
      startOrderSimulator(2000);
    }
  });

  const shutdown = () => {
    stopOrderSimulator();
    const forceTimer = setTimeout(() => {
      process.exit(0);
    }, 8000);
    forceTimer.unref?.();

    server.close(() => {
      void disconnectDatabase().finally(() => {
        process.exit(0);
      });
    });
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

bootstrap().catch((err: unknown) => {
  console.error('[server] Failed to start:', err);
  process.exit(1);
});
