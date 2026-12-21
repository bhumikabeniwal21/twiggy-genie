# Twiggy Genie — Production Deployment Guide

This guide covers deploying **Twiggy Genie** (React 19 + Express 4 + Prisma 6 + Neon PostgreSQL + Streamable HTTP MCP + Gemini Interactions API) cleanly and securely with zero reliance on development-only infrastructure.

## 1. Recommended Hosting Platform

**Preferred: Google AI Studio Deployment (Cloud Run) — Zero New Billing Setup Required**
- Already runs the exact full-stack Node.js Express server (`server.ts`) bound to `0.0.0.0:$PORT`.
- Provides public HTTPS, environment secret injection (**Settings > Secrets**), SSE streaming, Streamable HTTP `POST /mcp`, and external Neon PostgreSQL connectivity.
- Note on scaling/idle: Cloud Run scale-to-zero can pause the in-memory `setInterval` order simulator while no instance is warm. Because `orders.next_status_at` is persisted in PostgreSQL, the simulator automatically catches up on the next startup/request; for uninterrupted real-time simulator ticks during judging, keep `min-instances = 1` (if within your budget/quota — **do not enable paid billing without approving expected costs**).

**Alternatives (External Persistent Node.js Hosts):**
| Platform | Persistent Node + HTTPS + SSE/MCP | External Neon | Notes / Free-Tier Limits |
| --- | --- | --- | --- |
| **Google AI Studio / Cloud Run** *(preferred)* | Yes | Yes | Uses included `Dockerfile` or native build; free tier quotas apply. |
| **Render** (Web Service) | Yes | Yes | Supports `Dockerfile` / `node server.ts`; free tier spins down after ~15m idle (cold start ~30–50s). |
| **Railway** | Yes | Yes | Smooth Docker/Nixpacks deploy; usage-based trial/credits. |
| **Fly.io** | Yes | Yes | Full Docker support, persistent machines, region control (e.g., `sin` near Neon Singapore). |

## 2. Build & Start Commands

- **Install dependencies**:
  - Uses `bun.lock` (`bun install --frozen-lockfile`), or in npm/Docker without `package-lock.json`: `npm install --legacy-peer-deps`.
  - Generate Prisma client: `npx prisma generate`.
- **Type-check**: `npm run lint` (`tsc --noEmit`).
- **Build frontend**: `npm run build` (`vite build` → outputs `dist/`).
- **Start production server**: `NODE_ENV=production node server.ts` (uses Node 22 native TypeScript type-stripping; zero non-erasable TS syntax in `server/`).
- **Health check URL**: `GET /api/health` (returns HTTP `200` when connected to PostgreSQL, `503` otherwise).
- **Included container files**: `Dockerfile` (multi-stage `node:22-alpine`, non-root user `twiggy`, `HEALTHCHECK` against `/api/health`) and `.dockerignore`.

## 3. Required Environment Variables & Secrets

Configure these **strictly in your platform's secret manager** (never commit `.env` files, never put secrets in frontend `VITE_*` vars, never print values in logs):

| Variable | Required | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | **Yes** | Existing Neon PostgreSQL connection string (`?sslmode=require`). |
| `JWT_SECRET` | **Yes** | Persistent random signing secret (**≥ 32 characters**). |
| `GEMINI_API_KEY` | **Yes** | Server-side Gemini API key (free tier supported). |
| `GEMINI_MODEL` | No | Defaults to `gemini-3.5-flash-lite`. |
| `APP_URL` | Recommended | Public HTTPS origin (used for invite URLs and MCP Origin allowlist). |
| `MCP_ENDPOINT_URL` | No | Defaults to `${APP_URL}/mcp`. |
| `NODE_ENV` | **Yes (prod)** | Set to `production` so Express serves `dist/` with SPA fallback. |
| `PORT` | Auto | Provided by host (defaults to `3000`; server binds `0.0.0.0`). |
| `CORS_ALLOWED_ORIGINS` | No | Comma-separated browser origins (blank = same-origin only). |
| `ORDER_SIM_INTERVAL_SECONDS` | No | Default `15` seconds per lifecycle step. |
| `DELIVERY_FEE_FLAT` | No | Default `30` (₹). |
| `TAX_RATE_PERCENT` | No | Default `5` (%). |
| `CONFIRMATION_TTL_MINUTES` | No | Default `5` minutes. |
| `HIGH_VALUE_ORDER_THRESHOLD` | No | Default `2000` (₹). |

## 4. Safe Database Migration Reconciliation (`0006_group_orders`)

The four Phase 10B tables (`group_orders`, `group_members`, `group_cart_items`, `group_order_confirmations`) are verified present and operational in Neon PostgreSQL (`tableCount: 15`, `17/17` live tests passing), created via `ensureGroupOrderSchema()` executing `prisma/migrations/0006_group_orders/migration.sql` idempotently.

Because CLI shells in AI Studio do **not** receive `DATABASE_URL`, `_prisma_migrations` has not yet been inspected directly from bash. **Never blindly mark a migration as applied and never run `prisma migrate reset`.**

Run these steps from a **secure local machine or CI/CD runner** where `DATABASE_URL` is exported privately:

```bash
# 1. Inspect Prisma migration state (read-only)
npx prisma migrate status

# 2. Verify all 4 tables, enums, indexes, and foreign keys match 0006_group_orders
psql "$DATABASE_URL" -c "\dt public.*" \
  -c "\d public.group_orders" \
  -c "\d public.group_members" \
  -c "\d public.group_cart_items" \
  -c "\d public.group_order_confirmations" \
  -c "SELECT typname FROM pg_type WHERE typname IN ('GroupOrderStatus','GroupMemberRole');"

# 3. Check exact diff between live schema and prisma/schema.prisma (read-only; expect empty diff)
npx prisma migrate diff \
  --from-url "$DATABASE_URL" \
  --to-schema-datamodel prisma/schema.prisma

# 4. ONLY if steps 2 & 3 confirm exact match and 0006_group_orders is listed as unapplied:
npx prisma migrate resolve --applied 0006_group_orders

# 5. Confirm zero pending migrations remain (or apply any other safe pending migrations)
npx prisma migrate deploy
npx prisma migrate status
```

If step 3 shows **any** drift, stop and resolve the exact missing index/constraint non-destructively before calling `migrate resolve`.

## 5. Production Notes (Runtime vs. Single-Node)

- **Trust proxy & HTTPS**: `server.ts` sets `app.set('trust proxy', 1)` so `req.ip` (used by rate limiting) and `req.protocol` work correctly behind HTTPS reverse proxies without letting clients spoof `X-Forwarded-For`.
- **Graceful shutdown**: `SIGTERM` / `SIGINT` stops the order simulator, closes the HTTP server, and calls `disconnectDatabase()` (`prisma.$disconnect()`) with an 8-second safety timer.
- **Database seeding**: For a brand-new empty DB, run `npm run db:seed` once (idempotent — inserts `120` restaurants and `3,000` dishes from `data/raw/twiggy_genie_v1/`). **Do not re-seed or reset** the existing Neon database unless intentionally initializing a new environment.
- **Single-node state**: Rate-limit buckets and SSE event emitters (`orders` and `groups`) are in-process. For multi-instance horizontal scaling later, back rate limits and pub/sub with Redis or PostgreSQL `LISTEN/NOTIFY`.

## 6. Post-Deployment Verification (External Judge Readiness)

Replace `<PUBLIC_URL>` with your deployed HTTPS origin (no trailing slash):

```bash
# 1. Verify health endpoint
curl -i <PUBLIC_URL>/api/health

# 2. Run standalone external MCP smoke test (tests health, 401 auth rejects,
#    eval token, exact 8 MCP tools, full order lifecycle, cancel, and cleanup;
#    zero Gemini API calls)
npm run mcp:smoke -- --base-url <PUBLIC_URL>
```

### MCP Inspector Instructions
1. Launch Inspector: `npx @modelcontextprotocol/inspector`
2. Obtain a fresh isolated token:
   ```bash
   curl -s -X POST <PUBLIC_URL>/api/eval/token \
     -H "Content-Type: application/json" \
     -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":800}'
   ```
3. Configure **Transport Type**: `Streamable HTTP`
4. Configure **URL**: `<PUBLIC_URL>/mcp`
5. Add custom header: `Authorization: Bearer <TOKEN_FROM_STEP_2>`
6. Click **Connect** → open **Tools** → verify and invoke all 8 tools (`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`).

## 7. Publishing to GitHub (Manual Commands)

GitHub repository creation is not executed automatically from this sandbox. Review `git status` and confirm zero secrets exist before pushing:

```bash
# 1. Initialize git if needed (skip if already initialized)
git init
git branch -M main

# 2. Review tracked files before committing (confirm no .env or secrets)
git status
git add .
git commit -m "Twiggy Genie: Phase 10C production-ready release"

# 3. Create a public repo on GitHub (via web UI or gh CLI) and push
gh repo create twiggy-genie --public --source=. --remote=origin --push
# OR manually:
# git remote add origin https://github.com/<YOUR_USERNAME>/twiggy-genie.git
# git push -u origin main
```

**Note on `package-lock.json` & `bun.lock`**: This workspace currently tracks `bun.lock`. Running `npm install --package-lock-only` hits a strict peer warning between `vite@8` and `@tailwindcss/vite`/`@vitejs/plugin-react` unless `--legacy-peer-deps` is passed. If you want a committed `package-lock.json` for npm-only CI tools, run `npm install --package-lock-only --legacy-peer-deps` locally and verify CI passes. Otherwise `Dockerfile` handles both `bun.lock` and optional `package-lock.json` automatically.

**Dataset redistribution note**: Check the India AI Open Round 2 hackathon rules before committing `data/raw/twiggy_genie_v1/` and `data/twiggy_genie_v1.zip` to a **public** repository. If raw dataset redistribution is restricted, add `data/` to `.gitignore` and keep a download/seed note in `README.md`.

## 8. Expected Costs & Free-Tier Limits

- **AI Studio / Cloud Run**: Free/included preview quotas apply; monitor before enabling billing.
- **Neon PostgreSQL**: Free tier covers small hackathon databases (120 restaurants, 3,000 dishes, light eval traffic). Scale-to-zero may add brief first-query wake latency.
- **Gemini API (`gemini-3.5-flash-lite`)**: Operating on Free Tier (`$0.00` billed). Reference paid-tier estimate from 40 official evals: **`$0.172428`** total (`~$0.0043`/scenario). Daily Free Tier request limits apply (`--resume` supported in `npm run eval:official`).
- **Open-Meteo weather API**: Free, no API key, no billing required (cached 15 min per city).
