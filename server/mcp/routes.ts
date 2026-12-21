import { Router, type NextFunction, type Request, type Response } from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { extractBearerToken } from '../auth/middleware.ts';
import { verifyAccessToken } from '../auth/jwt.ts';
import { createRateLimiter } from '../auth/rateLimit.ts';
import { env, MissingJwtSecretError } from '../config/env.ts';
import { getPrismaClient } from '../db/client.ts';
import { createTwiggyMcpServer } from './server.ts';

export const mcpRouter = Router();

const mcpRateLimit = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 180,
  keyPrefix: 'mcp',
  message: 'Too many MCP requests. Please slow down and try again.',
});

function buildAllowedOrigins(req: Request): Set<string> {
  const allowed = new Set<string>(env.allowedOrigins);
  const host = req.headers.host;
  if (host) {
    allowed.add(`https://${host}`);
    allowed.add(`http://${host}`);
  }
  for (const candidate of [env.APP_URL, env.MCP_ENDPOINT_URL]) {
    if (!candidate) continue;
    try {
      allowed.add(new URL(candidate).origin);
    } catch {
      // Ignore malformed env URL
    }
  }
  return allowed;
}

function isOriginAllowed(req: Request, origin: string | undefined): boolean {
  // Non-browser MCP clients (SDK, curl, evaluators) typically omit Origin.
  if (!origin) return true;
  if (buildAllowedOrigins(req).has(origin)) return true;

  // Permit local MCP Inspector browser origins during development/test only.
  if (env.NODE_ENV !== 'production') {
    try {
      const parsed = new URL(origin);
      if (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') {
        return true;
      }
    } catch {
      return false;
    }
  }

  return false;
}

function applyMcpCors(req: Request, res: Response, next: NextFunction): void {
  const origin = req.headers.origin;
  if (!isOriginAllowed(req, origin)) {
    res.status(403).json({
      error: {
        code: 'FORBIDDEN',
        message: 'Origin is not permitted to access /mcp.',
      },
    });
    return;
  }

  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'POST, GET, DELETE, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Authorization, Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version, Last-Event-ID',
    );
    res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id, MCP-Protocol-Version');
  }

  if (req.method === 'OPTIONS') {
    res.sendStatus(204);
    return;
  }

  next();
}

/**
 * Authenticated remote MCP endpoint using official Streamable HTTP transport.
 *
 * Security model:
 * - Stateless mode (`sessionIdGenerator: undefined`): zero shared session state
 *   across requests or users, eliminating cross-user session reuse.
 * - Every request requires `Authorization: Bearer <jwt>` verified for
 *   signature, expiration, issuer, audience, and existing user record.
 * - Per-request `McpServer` binds all 8 tools exclusively to the verified token `sub`.
 */
mcpRouter.use(applyMcpCors);
mcpRouter.use(mcpRateLimit);

mcpRouter.all('/', async (req: Request, res: Response) => {
  const token = extractBearerToken(req);
  if (!token) {
    res.setHeader('WWW-Authenticate', 'Bearer realm="twiggy-mcp"');
    res.status(401).json({
      error: {
        code: 'UNAUTHORIZED',
        message: 'Bearer authentication is required to access /mcp.',
      },
    });
    return;
  }

  let authenticatedUserId: string;
  try {
    const payload = verifyAccessToken(token);
    authenticatedUserId = payload.sub;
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
    res.setHeader('WWW-Authenticate', 'Bearer realm="twiggy-mcp", error="invalid_token"');
    res.status(401).json({
      error: {
        code: 'UNAUTHORIZED',
        message: 'Invalid or expired Bearer token.',
      },
    });
    return;
  }

  // Ensure the authenticated user still exists in PostgreSQL (rejects deleted accounts)
  try {
    const prisma = getPrismaClient();
    const userExists = await prisma.user.findUnique({
      where: { id: authenticatedUserId },
      select: { id: true },
    });
    if (!userExists) {
      res.setHeader('WWW-Authenticate', 'Bearer realm="twiggy-mcp", error="invalid_token"');
      res.status(401).json({
        error: {
          code: 'UNAUTHORIZED',
          message: 'Authenticated account no longer exists.',
        },
      });
      return;
    }
  } catch (err: unknown) {
    console.error('[mcp] Auth user lookup failed:', err instanceof Error ? err.message : 'unknown');
    res.status(500).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Could not verify MCP authentication state.',
      },
    });
    return;
  }

  // Stateless Streamable HTTP rejects GET/DELETE session streams explicitly
  if (req.method === 'GET' || req.method === 'DELETE') {
    res.setHeader('Allow', 'POST, OPTIONS');
    res.status(405).json({
      jsonrpc: '2.0',
      error: {
        code: -32000,
        message: 'Method not allowed. Twiggy Genie MCP runs in stateless Streamable HTTP mode; send JSON-RPC requests via POST /mcp.',
      },
      id: null,
    });
    return;
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST, OPTIONS');
    res.status(405).json({
      jsonrpc: '2.0',
      error: {
        code: -32000,
        message: `HTTP method ${req.method} is not allowed on /mcp.`,
      },
      id: null,
    });
    return;
  }

  const server = createTwiggyMcpServer(authenticatedUserId);
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });

  res.on('close', () => {
    void transport.close().catch(() => {});
    void server.close().catch(() => {});
  });

  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (err: unknown) {
    console.error('[mcp] Transport error:', err instanceof Error ? err.message : 'unknown');
    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: '2.0',
        error: {
          code: -32603,
          message: 'Internal MCP server error.',
        },
        id: null,
      });
    }
  }
});
