import { Router } from 'express';
import { resolveGeminiModel } from '../agent/geminiClient.ts';
import { env } from '../config/env.ts';
import { checkDatabaseConnection } from '../db/client.ts';
import { REQUIRED_MCP_TOOLS } from '../types/domain.ts';

export const healthRouter = Router();

healthRouter.get('/', async (_req, res) => {
  const db = await checkDatabaseConnection();
  const statusCode = db.connected ? 200 : 503;

  res.status(statusCode).json({
    service: 'twiggy-genie',
    phase: 'phase-10c-production',
    database: {
      configured: db.configured,
      connected: db.connected,
      provider: db.provider,
      orm: db.orm,
      ...(db.tableCount !== undefined ? { tableCount: db.tableCount } : {}),
      ...(db.dataset ? { dataset: db.dataset } : {}),
      message: db.message,
    },
    auth: {
      jwtConfigured: env.isJwtConfigured,
      status: env.isJwtConfigured ? 'ready' : 'missing_jwt_secret',
    },
    layers: {
      commerceApi: {
        status: db.connected ? 'ready' : 'database_unavailable',
        database: db,
      },
      mcpServer: {
        status: db.connected && env.isJwtConfigured ? 'ready' : 'requires_jwt_secret_and_db',
        endpoint: '/mcp',
        transport: 'streamable-http',
        auth: 'bearer-jwt',
        tools: REQUIRED_MCP_TOOLS,
      },
      genieAgent: {
        status:
          db.connected && env.isJwtConfigured && env.isGeminiConfigured
            ? 'ready'
            : !env.isGeminiConfigured
              ? 'missing_gemini_key'
              : 'requires_jwt_secret_and_db',
        geminiConfigured: env.isGeminiConfigured,
        model: resolveGeminiModel(),
        routesThroughMcpOnly: true,
      },
    },
    evalTokenEndpoint: {
      endpoint: 'POST /api/eval/token',
      status: env.isJwtConfigured && db.connected ? 'ready' : 'requires_jwt_secret_and_db',
    },
  });
});
