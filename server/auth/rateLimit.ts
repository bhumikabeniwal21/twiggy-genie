import type { NextFunction, Request, Response } from 'express';

interface RateLimitOptions {
  windowMs: number;
  maxRequests: number;
  keyPrefix: string;
  message?: string;
}

interface BucketEntry {
  hits: number[];
}

export function createRateLimiter(options: RateLimitOptions) {
  const buckets = new Map<string, BucketEntry>();

  return (req: Request, res: Response, next: NextFunction): void => {
    const now = Date.now();
    const cutoff = now - options.windowMs;
    // With `app.set('trust proxy', 1)`, `req.ip` safely derives the client IP
    // from the trusted reverse proxy hop without allowing header spoofing.
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const key = `${options.keyPrefix}:${clientIp}`;

    const entry = buckets.get(key) ?? { hits: [] };
    entry.hits = entry.hits.filter((ts) => ts > cutoff);

    if (entry.hits.length >= options.maxRequests) {
      const oldestInWindow = entry.hits[0] ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((oldestInWindow + options.windowMs - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({
        error: {
          code: 'RATE_LIMITED',
          message:
            options.message ?? 'Too many requests. Please wait a moment and try again.',
        },
      });
      return;
    }

    entry.hits.push(now);
    buckets.set(key, entry);

    // Opportunistic pruning prevents unbounded memory growth.
    if (buckets.size > 5000) {
      for (const [bucketKey, value] of buckets.entries()) {
        const remaining = value.hits.filter((ts) => ts > cutoff);
        if (remaining.length === 0) {
          buckets.delete(bucketKey);
        } else {
          value.hits = remaining;
        }
      }
    }

    next();
  };
}
