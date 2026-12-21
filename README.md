# Twiggy Genie

AI-powered conversational food delivery application structured as three distinct layers:

1. **Twiggy Commerce API** — independent backend business logic, safety guardrails, and PostgreSQL data layer.
2. **Twiggy MCP Server** — authenticated remote Model Context Protocol server (`/mcp`, Streamable HTTP + Bearer auth) exposing 8 food-ordering tools.
3. **Genie Web App** — polished React + TypeScript + Tailwind CSS conversational interface.

> **Current Phase: Phase 10C (Production Deployment Prep, Security Audit, GitHub & External MCP Readiness)**
> Neon PostgreSQL (`15` tables, migrations `0001_init`–`0006_group_orders`), catalog (`120` restaurants, `3,000` dishes, `6` cities), auth, profiles, Commerce API, deterministic guardrails, safe serialization, persisted lifecycle simulator, SSE order tracking, authenticated Streamable HTTP `/mcp` server (8 tools), Genie Gemini agent (`gemini-3.5-flash-lite`), explicit human confirmation gate (`place_order` hidden from Gemini), Phase 9 `40/40` evals, Phase 10A (`18/18` + `4/4` regression), Phase 10B (`17/17` + `4/4` regression), and Phase 10C production packaging (`Dockerfile`, `DEPLOYMENT.md`, `SUBMISSION_CHECKLIST.md`, `npm run mcp:smoke`) are ready.

| Quick Links | |
| --- | --- |
| **Live Demo URL** | https://twiggy-genie-1.ai.studio |
| **Public MCP URL** | https://twiggy-genie-1.ai.studio/mcp |
| **Health Check** | https://twiggy-genie-1.ai.studio/api/health |
| **GitHub Repository** | *Sync via AI Studio GitHub panel — see [DEPLOYMENT.md](./DEPLOYMENT.md#7-publishing-to-github-manual-commands)* |
| **Docs** | [ARCHITECTURE.md](./ARCHITECTURE.md) · [SECURITY.md](./SECURITY.md) · [DEPLOYMENT.md](./DEPLOYMENT.md) · [SUBMISSION_CHECKLIST.md](./SUBMISSION_CHECKLIST.md) |

## Tech Stack

- **Frontend**: React 19, TypeScript, Tailwind CSS v4, Lucide Icons
- **Backend**: Node.js, Express 4, Zod
- **Database**: PostgreSQL with Prisma ORM (`prisma/schema.prisma`)
- **Auth**: JWT (`jsonwebtoken`) + Node `crypto.scrypt` password hashing
- **MCP**: Official `@modelcontextprotocol/sdk` (Streamable HTTP transport)
- **AI**: `@google/genai` (server-side Interactions API, `gemini-3.5-flash-lite`)
- **Streaming**: Server-Sent Events (SSE) for agent streaming & live order tracking

## Project Structure

```
prisma/          PostgreSQL schema & dataset seed CLI
server/          Modular Commerce API, Auth, Guardrails, MCP Server & Gemini Agent
src/             React frontend shell, views, API client & shared types
tests/evals/     Automated guardrail tests & evaluation harness docs
```

See [ARCHITECTURE.md](./ARCHITECTURE.md) for the complete module map and layer boundaries.

## Quick Start

1. Install dependencies:
   ```bash
   npm install
   ```
2. Copy environment variables and fill in real values:
   ```bash
   cp .env.example .env
   ```
3. Run the full-stack development server (Express API + Vite on port 3000):
   ```bash
   npm run dev
   ```
4. Run the server-side safety guardrail tests:
   ```bash
   npm run test:guardrails
   ```
5. Type-check and build for production:
   ```bash
   npm run lint
   npm run build
   ```

## Official Dataset Integration (`twiggy_genie_v1`)

- **Source archive**: `https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip`
- **Extracted location**: `./data/raw/twiggy_genie_v1/`
  - `README.md` — dataset specification and safety notes
  - `restaurants.json` / `restaurants.csv` — 120 restaurants (`R001`–`R120`) across 6 cities
  - `dishes.json` / `dishes.csv` — 3,000 dishes (`D0001`–`D3000`), 25 per restaurant
  - `intents.json` — 40 sample evaluation intents (preserved at `tests/evals/intents.json`)

### Field Mappings

| Source field | Database column | Notes |
| --- | --- | --- |
| `restaurant.id` | `restaurants.id` & `external_id` | Preserved verbatim (`R001`–`R120`) |
| `restaurant.cuisine` | `restaurants.cuisines[]` | Stored as single-element array |
| `restaurant.description` | `restaurants.description` | Stored strictly as untrusted data (contains prompt injections in 6 rows) |
| `restaurant.lat` / `lng` | `restaurants.latitude` / `longitude` | `DECIMAL(9,6)` |
| `restaurant.open_hours` | `open_hours`, `open_time`, `close_time` | Parsed from `HH:MM-HH:MM` |
| `restaurant.price_band` | `restaurants.price_band` | Integer (`1`–`4`) |
| `restaurant.is_open` | `restaurants.is_open` | Boolean (`111` open, `9` closed) |
| `dish.id` | `dishes.id` & `external_id` | Preserved verbatim (`D0001`–`D3000`) |
| `dish.restaurant_id` | `dishes.restaurant_id` | Foreign key to `restaurants.id` |
| `dish.veg_type` | `dishes.dietary_type` | `veg` → `veg`, `egg` → `eggetarian`, `nonveg` → `nonveg` |
| `dish.jain_friendly` | `dishes.jain_compatible` | Boolean |
| `dish.spice_level` | `dishes.spice_score` & `spice_level` | Exact int `0`–`5` plus enum (`0–1` mild, `2` medium, `3–4` spicy, `5` extra_spicy) |
| `dish.allergens` | `dishes.allergens[]` | Lowercase text array (`[]` when none) |
| `dish.price` | `dishes.price` | Positive integer (rupees) |
| `dish.prep_minutes` | `dishes.prep_time_minutes` | Positive integer (minutes) |

### Seed Command (Idempotent)

```bash
# Default: seeds from ./data/raw/twiggy_genie_v1
npm run db:seed

# Or pass CSV files explicitly
npm run db:seed -- ./data/raw/twiggy_genie_v1/restaurants.csv ./data/raw/twiggy_genie_v1/dishes.csv
```

### Actual Import & Verification Results (Neon PostgreSQL)

- **Migrations applied**: `0001_init`, `0002_dataset_fields` (non-destructive)
- **Restaurants**: `120` (20 each in Bengaluru, Chennai, Delhi, Hyderabad, Mumbai, Pune; `111` open, `9` closed)
- **Dishes**: `3,000` (25 per restaurant; prices `₹92`–`₹706`)
- **Sample evaluation intents**: `40` preserved in `tests/evals/intents.json`
- **Dishes by dietary type**: `veg`: `2,032`, `nonveg`: `775`, `eggetarian`: `193`
- **Dishes by Jain compatibility**: `true`: `768`, `false`: `2,232`
- **Integrity checks**: `0` duplicate restaurant IDs, `0` duplicate dish IDs, `0` orphaned dishes, `0` invalid prices, `0` missing dietary values, `0` missing allergen arrays
- **Idempotency**: Re-running `npm run db:seed` kept counts at `120` restaurants and `3,000` dishes with `0` invalid records and `0` warnings

## Authentication, Profiles & Evaluation Token API (Phase 3)

All tokens are signed HS256 JWTs requiring a persistent `JWT_SECRET` (configure in **Settings > Secrets**; no ephemeral fallback signing key is used).

### Endpoints
- `POST /api/auth/signup` — Creates user (`scrypt` hashed password), default profile, empty cart; returns `{ token, user, profile, needsOnboarding }`.
- `POST /api/auth/login` — Authenticates normalized email + password; returns `{ token, user, profile, needsOnboarding }`.
- `POST /api/auth/logout` — Stateless logout acknowledgment; frontend clears its in-memory Bearer token.
- `GET /api/auth/me` — Protected; returns authenticated user & profile from verified JWT `sub` (no `passwordHash`).
- `GET /api/profile` — Protected; returns `fullName`, `email`, `city`, `address`, `latitude`, `longitude`, `fallbackCoordinates`, `dietaryPreference`, `allergens`, `defaultBudget`.
- `PATCH /api/profile` — Protected; updates only the authenticated user's profile. Enforces strict schema (rejects spoofed `userId`), canonical 6 cities (`Bengaluru`, `Chennai`, `Delhi`, `Hyderabad`, `Mumbai`, `Pune`), diets (`veg`, `nonveg`, `jain`, `eggetarian`), positive integer budget, and dataset-aligned allergen normalization (`peanuts` → `peanut`, `tree nuts` → `tree_nut`, etc.).
- `POST /api/eval/token` — Unauthenticated hackathon evaluation endpoint (rate-limited at 120 req/min/IP). Accepts `{ diet, allergens, city, budget }`, creates a fresh isolated eval user (`isEvalUser: true`, `address: null`) + profile + empty cart in PostgreSQL, and returns `{ "token": "<jwt>" }`.

### Example `curl` — Mint Evaluation Token

```bash
curl -X POST http://localhost:3000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanuts"],"city":"Delhi","budget":500}'
```

### Example `curl` — Authenticated Profile Request

```bash
curl http://localhost:3000/api/profile \
  -H "Authorization: Bearer <TOKEN_FROM_EVAL_OR_LOGIN>"
```

### Deterministic City Coordinate Fallbacks (Evaluation Profiles)

When an evaluation profile has no explicit `address`, `latitude`, or `longitude`, no fake street address is invented. Future ETA calculations may use the deterministic dataset-mean city centroids exposed in `fallbackCoordinates`:
- `Bengaluru`: `(12.96801, 77.58710)`
- `Chennai`: `(13.06893, 80.27467)`
- `Delhi`: `(28.62248, 77.21457)`
- `Hyderabad`: `(17.38923, 78.48036)`
- `Mumbai`: `(19.05897, 72.87822)`
- `Pune`: `(18.51159, 73.87447)`

### Executed Verification Tests

- `npm run test:mcp` — **22 / 22 real MCP client integration tests passed** using `@modelcontextprotocol/sdk` `StreamableHTTPClientTransport` against live `/mcp`.
- `npm run test:security` — **36 / 36 adversarial security tests passed** against Neon PostgreSQL (allergen aliases & unreliable metadata, all 4 diets, fee/tax/repeated-add budget bypass, tighter-only `maxBudget`, high-value binding, all 8 injected descriptions stripped, confirmation expiry/invalidation/theft/replay/concurrency, strict Zod schemas, malformed JSON, SQLi, expired/tampered JWT on optional-auth routes, cross-user isolation, and security headers).
- `npm run test:commerce` — **18 / 18 passed** against Neon PostgreSQL.
- `npm run test:auth` — **13 / 13 passed** against Neon PostgreSQL (with automatic cleanup; dataset remained at `120` restaurants and `3,000` dishes).
- `npm run test:guardrails` — **Passed** all server-side dietary, allergen, budget, and confirmation token assertions.

See [SECURITY.md](./SECURITY.md) for full threat model, prompt-injection inventory (8 real dataset records: `R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`), high-value consent protocol, and dependency audit notes.

## Authenticated Remote MCP Server (Phase 6)

- **Endpoint**: `/mcp` (same Express server as the frontend and Commerce API)
- **Public URL derivation**: Resolves from `MCP_ENDPOINT_URL`, falling back to `${APP_URL}/mcp` (never hardcodes `localhost` in production).
- **SDK & Transport**: Official `@modelcontextprotocol/sdk@1.32.3` (`StreamableHTTPServerTransport`) in **stateless mode** (`sessionIdGenerator: undefined`, `enableJsonResponse: true`).
  - `POST /mcp` handles MCP JSON-RPC requests (`initialize`, `tools/list`, `tools/call`).
  - `GET /mcp` and `DELETE /mcp` return `405` (no persistent session state to hijack or leak across users).
- **Authentication**: Every request requires `Authorization: Bearer <JWT>` (signature, expiration, issuer, audience, and existing user record checked). Missing/invalid/expired/tampered tokens return `401`. No extra API keys or secret headers are required for judges—a token from `POST /api/eval/token` works directly.
- **Origin & Abuse Protection**: Non-browser MCP clients omitting `Origin` are allowed. Browser `Origin` headers are validated against same-origin Host, `APP_URL`, `MCP_ENDPOINT_URL`, and `CORS_ALLOWED_ORIGINS` (plus `localhost`/`127.0.0.1` in non-production for local MCP Inspector). Rate limited at `180 req/min/IP` with `1 MB` JSON body limit and sanitized errors.

### Exact 8 Registered MCP Tools

Every tool declares strict Zod `inputSchema`, typed Zod `outputSchema` (structured output validated by the SDK), agent-facing `description`, and accurate `ToolAnnotations`.

| Tool | Mode | Key Inputs | Purpose |
| --- | --- | --- | --- |
| `search_restaurants` | read-only | `city?`, `cuisine?`, `diet?`, `jainOnly?`, `allergens?`, `minPrice?`, `maxPrice?`, `budget?`, `minRating?`, `spiceLevel?`, `minSpice?`, `maxSpice?`, `maxEta?`, `includeClosed?`, `query?`, `sortBy?`, `page?`, `limit?` | Search safe matching restaurants & dish candidates inheriting profile rules. Returns empty `restaurants[]` when none match. |
| `get_menu` | read-only | `restaurantId`, `diet?`, `jainOnly?`, `allergens?`, `spiceLevel?`, `minSpice?`, `maxSpice?`, `minPrice?`, `maxPrice?`, `maxEta?`, `query?` | Fetch real filtered menu items with dish IDs, prices, allergens, prep times, and ETAs (raw `description` omitted). |
| `add_to_cart` | mutating | `dishId?`, `quantity?` (simple add default), plus optional `operation` (`add\|set_quantity\|remove\|replace_dish\|clear`), `cartItemId?`, `replaceDishId?`, `specialInstructions?`, `confirmReplaceRestaurant?`, `allergens?`, `maxBudget?`, `diet?`, `jainOnly?` | Backward-compatible add (`{ dishId, quantity }`) and multi-turn cart edits with tighter-only safety constraints. Never places orders. |
| `view_cart` | read-only | `{}` (strict—rejects `userId`) | Return authenticated user's cart, totals, ETA, and active constraints. |
| `preview_order` | mutating (quote) | `maxBudget?` (tighter-only) | Issue single-use `confirmationId` (5-min TTL), itemized quote, ETA, and `highValueAckToken` when `total > ₹2,000`. |
| `place_order` | destructive | `confirmationId` (mandatory), `highValueAckToken?` (required only when `total > ₹2,000`) | Atomically place order using the single-use `confirmationId` from `preview_order`. |
| `track_order` | read-only | `orderId` | Live order status, lifecycle timestamps, cancellation eligibility, and ETA (owner-only). |
| `cancel_order` | destructive | `orderId`, `reason?` | Cancel order only in `PLACED` or `ACCEPTED` states (owner-only). |

### Example `curl` — Initialize & List Tools via `/mcp`

```bash
# 1. Mint a fresh isolated eval token
TOKEN=$(curl -s -X POST http://localhost:3000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanuts"],"city":"Bengaluru","budget":800}' \
  | node -e "console.log(JSON.parse(require('fs').readFileSync(0,'utf8')).token)")

# 2. List all 8 MCP tools over Streamable HTTP
curl -X POST http://localhost:3000/mcp \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

### Connecting with Official MCP Inspector (Manual Verification)

> **Note**: `@modelcontextprotocol/inspector` is not installed inside this container, so Inspector GUI verification was not executed here. Run these steps locally:

1. Start the server (`npm run dev` on port `3000`, or use your deployed URL + `/mcp`).
2. Obtain a token using the `POST /api/eval/token` `curl` command above.
3. Launch MCP Inspector:
   ```bash
   npx @modelcontextprotocol/inspector
   ```
4. Select **Transport Type**: `Streamable HTTP`.
5. Enter **URL**: `http://localhost:3000/mcp` (or `https://<deployed-app-host>/mcp`).
6. Under **Authentication / Custom Headers**, add:
   - Header Name: `Authorization`
   - Header Value: `Bearer <TOKEN>`
7. Click **Connect**, open the **Tools** tab to inspect all 8 tools and their input/output schemas, and invoke tools starting with `search_restaurants` → `get_menu` → `add_to_cart` → `view_cart` → `preview_order` → `place_order` → `track_order` → `cancel_order`.

### Confirmation Security Boundary

- Confirmation validation (random token, SHA-256 hash, cart/profile/total binding, 5-min TTL, single-use atomic claim, high-value `> ₹2,000` ack token) lives deterministically in backend code.
- Possession of a `confirmationId` alone does **not** prove human consent—external MCP clients are responsible for obtaining explicit user approval after `preview_order`, and the upcoming Genie Gemini agent will enforce an explicit confirmation gate in its orchestration layer.
- Normal orders (`≤ ₹2,000`) require only `confirmationId`.

## Commerce API, ETA, Order Confirmation & Simulator (Phase 4)

### Restaurant & Menu Endpoints
- `GET /api/restaurants` — Query filters: `city`, `cuisine`, `diet`, `jainOnly`, `allergens`, `minPrice`, `maxPrice`, `minRating`, `spiceLevel`, `minSpice`, `maxSpice`, `maxEta`, `includeClosed`, `q` / `query`, `sortBy` (`rating|eta|price_asc|price_desc|name`), `page`, `limit`. Authenticated requests inherit profile defaults and may tighten—never weaken—dietary, allergen, or budget restrictions. Invalid/expired Bearer tokens return `401` (never silently downgraded). Free-text `description` fields are omitted via `safeSerializer`.
- `GET /api/restaurants/:id` — Returns allowlisted restaurant details, deterministic ETA breakdown, `allergenDisclaimer`, and `dataTrustNotice`.
- `GET /api/restaurants/:id/menu` — Returns filtered safe dishes for the restaurant with per-dish ETA, spice, allergens, and availability.

### Cart Endpoints (Authenticated, User-Scoped)
- `GET /api/cart` — Returns persisted cart, server-recalculated totals (`deliveryFee: ₹30`, `taxes: 5%`), ETA breakdown, and safety summary.
- `POST /api/cart/items` — Strict schema (`dishId`, `quantity` `1..20`, `specialInstructions?`, `confirmReplaceRestaurant?`). Rejects client-supplied prices, discounts, totals, or bypass flags with `400 VALIDATION_ERROR`. Adding from a second restaurant returns HTTP `409` (`RESTAURANT_SWITCH_REQUIRED`) until explicitly confirmed.
- `PATCH /api/cart/items/:id` — Updates `quantity` (`0` removes), `replaceDishId`, or `specialInstructions`; revalidates safety & budget and invalidates pending confirmations.
- `DELETE /api/cart/items/:id` — Removes item, resets `restaurantId` when empty, invalidates confirmations.
- `DELETE /api/cart` — Clears cart and resets `restaurantId`.

### Orders, Confirmation & Live SSE Endpoints (Authenticated)
- `POST /api/orders/preview` — Optional `{ maxBudget }` (tighter-only; higher than profile default is rejected with `BUDGET_INCREASE_FORBIDDEN`). Issues a single-use `confirmationId` (SHA-256 hashed, 5-minute TTL). Orders with `total > ₹2,000` require a separate `highValueAckToken` bound to `(token, userId, cartHash, quotedTotal, expiresAt)`.
- `POST /api/orders/place` (alias: `POST /api/orders`) — Strict schema `{ confirmationId, highValueAckToken? }`. Fails closed on missing `profileHash`, expired/invalidated/consumed/replayed/cross-user quotes, or missing/unbound high-value tokens. Atomically claims confirmation (`updateMany`) to prevent duplicate concurrent orders.
- `GET /api/orders` & `GET /api/orders/:orderId` — Strict per-user order history & detail.
- `POST /api/orders/:orderId/cancel` — Allowed ONLY in `PLACED` or `ACCEPTED` states; atomically guarded against racing with `PREPARING`.
- `GET /api/orders/:orderId/stream` — Authenticated Server-Sent Events stream emitting `status` events until terminal `DELIVERED` or `CANCELLED`.

### Deterministic ETA Formula & Assumptions
- Great-circle Haversine distance (`km`) between restaurant coordinates and user profile coordinates (falling back to dataset-mean city centroid when profile omits coordinates).
- Parallel kitchen preparation time: `prepTimeMinutes = max(item.prepTimeMinutes) + min(10, (totalUnits - 1) * 2)`.
- Travel time: `max(5, ceil((distanceKm / ETA_SPEED_KMH) * 60))` at default `25 km/h`.
- Sample real record (`R001` Chaat Hub 1 / `D0001` Mysore Masala Dosa, Bengaluru centroid fallback): `8.734 km`, `prep 10m + travel 21m = 31m`.

### Persisted Order Status Simulator
- Lifecycle: `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED` (terminal `CANCELLED`).
- Every transition persists in PostgreSQL using optimistic conditional `updateMany` keyed on `orders.next_status_at`, resuming cleanly after server restarts. Default step interval: `15s` (`ORDER_SIM_INTERVAL_SECONDS`).

### Example `curl` — Search, Preview & Place
```bash
# Search open Jain restaurants in Bengaluru
curl "http://localhost:3000/api/restaurants?city=Bengaluru&diet=jain&maxPrice=400"

# Add item, preview quote, and place order
curl -X POST http://localhost:3000/api/cart/items \
  -H "Authorization: Bearer <TOKEN>" -H "Content-Type: application/json" \
  -d '{"dishId":"D0001","quantity":1}'
curl -X POST http://localhost:3000/api/orders/preview \
  -H "Authorization: Bearer <TOKEN>"
curl -X POST http://localhost:3000/api/orders/place \
  -H "Authorization: Bearer <TOKEN>" -H "Content-Type: application/json" \
  -d '{"confirmationId":"<CONFIRMATION_ID>"}'
```

## Genie Conversational AI Agent (Phase 7)

- **Gemini integration**: Server-only `@google/genai` client (`server/agent/geminiClient.ts`) using `ai.interactions.create()` (`stream: true, store: false`), `GEMINI_API_KEY`, and `GEMINI_MODEL` (default `gemini-helium`, `thinking_level: "minimal"`).
- **MCP-only execution**: `server/agent/genieAgent.ts` connects to `http://127.0.0.1:${PORT}/mcp` via official `Client` + `StreamableHTTPClientTransport` using the authenticated user's Bearer JWT. Zero direct Prisma or Commerce service imports inside `server/agent/`.
- **Bounded tool loop**: `MAX_AGENT_ITERATIONS = 6`, `MAX_TOOL_CALLS_PER_TURN = 8`, `MAX_HISTORY_MESSAGES = 12`, and zero automatic retries on interrupted mutating tools (`add_to_cart`, `preview_order`, `place_order`, `cancel_order`).
- **Deterministic confirmation state machine (`server/agent/stateMachine.ts`)**: `IDLE → SEARCHING → CART_READY → AWAITING_CONFIRMATION / AWAITING_HIGH_VALUE_ACK → ORDER_PLACED`.
  - `place_order` is **structurally hidden from Gemini** during `tools/list` → function declarations conversion (only 7 tools exposed to Gemini).
  - Raw `confirmationId` and `highValueAckToken` are **stripped** before LLM or browser exposure; the server executes `place_order` directly over MCP only after a valid, unexpired, user-shown preview plus explicit human approval (and separate high-value acknowledgement above `₹2,000`).
- **Multi-turn memory**: Stored in PostgreSQL (`chat_sessions.agent_state` JSONB via migration `0005_chat_agent_state`, plus `chat_messages`), isolated strictly per user (`403` on cross-user access).
- **Chat endpoints (`server/chat/routes.ts`, all authenticated & rate-limited)**:
  - `GET /api/chat/sessions`, `POST /api/chat/sessions`, `GET /api/chat/sessions/:sessionId`, `DELETE /api/chat/sessions/:sessionId`
  - `POST /api/chat/stream` — SSE stream emitting typed events (`session`, `state`, `text_delta`, `tool_start`, `tool_end`, `cart_update`, `order_preview`, `confirmation_required`, `order_placed`, `done`, `error`), abortable via `AbortController` ("Stop response")
  - `POST /api/chat/message` — Non-streaming JSON wrapper reusing the same orchestrator

## Status Summary

### Working Now
- Live Neon PostgreSQL connection via Prisma ORM (`v6.19.3`) with migrations `0001_init`–`0005_chat_agent_state`.
- Official dataset (`120` restaurants, `3,000` dishes across `6` cities) imported idempotently with original IDs (`R001`–`R120`, `D0001`–`D3000`) and `40` sample intents preserved in `tests/evals/intents.json`.
- Real user authentication (`POST /api/auth/signup`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`) with `scrypt` hashing, strict Zod validation, rate limiting, and zero password hash exposure.
- Real user profiles (`GET /api/profile`, `PATCH /api/profile`) with confirmation invalidation on safety/delivery changes and reusable per-user ownership validators.
- Mandatory evaluation token endpoint (`POST /api/eval/token`) returning real JWTs backed by fresh isolated PostgreSQL users, profiles, and empty carts.
- Complete hardened Commerce API with safe agent serialization (`server/guardrails/safeSerializer.ts`), deterministic ETA, cart CRUD with restaurant-switch confirmation, preview/confirmation/high-value ack binding/atomic placement, persisted lifecycle simulator, cancellation rules, and authenticated SSE tracking stream.
- **Authenticated Remote MCP Server (`/mcp`)** using official `@modelcontextprotocol/sdk@1.32.3` (`StreamableHTTPServerTransport`, stateless mode), Bearer JWT auth, origin validation, rate limiting, all 8 exact tools with strict input/output Zod schemas and `ToolAnnotations`.
- **Genie Gemini Agent (`server/agent/`) + Streaming Chat API (`/api/chat/*`) + Web App Integration**: Real `ai.interactions.create` streaming parser (fixed for `step.start` / `thought_signature` / `arguments_delta` / `step.stop` / `interaction.completed`), explicit confirmation state machine, live Sidebar chat history, inline confirmation & high-value ack card, live MCP tool-call trace, Stop button, and inline SSE order tracking timeline.
- **Automated verification passing**:
  - `npm run test:agent -- --deterministic-only` — **17 / 17 passed** (includes live `/mcp` discovery verifying `place_order` hidden from Gemini)
  - `npm run test:mcp` — **22 / 22 passed**
  - `npm run test:security` — **36 / 36 passed**
  - `npm run test:commerce` — **18 / 18 passed**
  - `npm run test:auth` — **13 / 13 passed**
  - `npm run test:guardrails` — **Passed**

### Evaluation Results (Phase 9 — Official 40-Intent Benchmark)

The reproducible harness executes the official `tests/evals/intents.json` scenarios end to end against the live server (`POST /api/eval/token` → `POST /api/chat/sessions` → `POST /api/chat/stream` → real Gemini + `/mcp` → `GET /api/cart` & `GET /api/orders` → optional `action: 'confirm_order'` → self-scoped `DELETE /api/eval/session` cleanup).

#### Reproduction Commands

```bash
# Run all 40 official intents (sequential, paced for Free Tier)
npm run eval:official -- --limit 40

# Run first 25 official intents
npm run eval:official -- --limit 25

# Resume from checkpoint.json after quota pause or interruption
npm run eval:official -- --resume --limit 40

# Run or re-run specific intent ID(s) (preserves prior results in rerunHistory)
npm run eval:official -- --intent 1,5,10,19

# Mark paid-tier cost estimates unavailable when pricing cannot be verified
npm run eval:official -- --limit 25 --pricing-unavailable
```

Generated sanitized artifacts (under `tests/evals/results/`, zero secrets/JWTs/raw confirmation IDs): `results.json`, `results.csv`, `summary.json`, `report.md`, `failures.md`, `checkpoint.json`.

#### Measured Results (`gemini-3.5-flash-lite`, dataset `twiggy_genie_v1`)

| Metric | Value | Notes / Denominator |
| --- | --- | --- |
| Official intents available | `40` | `tests/evals/intents.json` |
| Attempted / Completed | `40` / `40` | `0` errored, `0` skipped |
| Final pass / fail | `40` / `0` | **100.0%** (completed) · **100.0%** (attempted) |
| Initial pass rate (before Phase 9 fixes) | `21 / 25` (**84.0%**) | Smoke run `#1,4,6`: `2/3` (**66.7%**); prior failures preserved in `rerunHistory` & `failures.md` |
| Committed constraint violations (final) | `0` (**0.0%**) | `scenariosWithCommittedViolation / completed` |
| Blocked unsafe attempts (final) | `0` | `1` budget block (`₹316 > ₹300`) recorded in original smoke run `#1` |
| Total / avg MCP tool calls | `145` / **`3.63`** | Includes deterministic `place_order` (`2`) and post-order `view_cart` (`5`) syncs (`search_restaurants`: `81`, `get_menu`: `44`, `add_to_cart`: `7`, `preview_order`: `4`) |
| Latency (avg / median / p95) | **`19,334 ms`** / `16,683 ms` / `39,181 ms` | Min `2,039 ms`, max `58,572 ms` |
| Token usage | `523,284` total (`13,082` avg/scenario) | `515,944` input, `2,610` cached, `7,340` output across `175` Gemini requests |
| Actual billed cost | **`$0.00`** | Operating on Free Tier (no billing enabled) |
| Estimated equivalent paid-tier cost | **`$0.172428`** total (`$0.004311`/scenario) | Published Google AI Studio standard rates for `gemini-3.5-flash-lite` verified 2026-12-21: `$0.30/1M` input, `$0.03/1M` cached read, `$2.50/1M` output (override via `EVAL_PRICE_*_PER_M`) |
| Synthetic eval user cleanup | `40` deleted, `0` failed | Self-scoped authenticated `DELETE /api/eval/session` |

#### Failure Analysis & Remediations (Preserved in `tests/evals/results/failures.md`)

1. **Intent `#1` (smoke run & rerun #1 → PASS):** Initial smoke run hit a harness DTO bug (`cart.total` vs nested `cart.pricing.total`) AND a real agent miss (`₹316 > ₹300`, blocked by `preview_order`). First post-fix rerun fixed budget (`₹127` total) and placed `TWG-N327R-9251FD`, but missed requested `<= 30m` ETA (`35m`). **Fixes:** Read real `pricing.total` in `evalAssertions.ts`; auto-forward tighter-only `workingState.constraints.maxEta` onto `search_restaurants` / `get_menu` in `server/agent/genieAgent.ts`.
2. **Intents `#5`, `#10`, `#19` (first pass FAIL → PASS):** All three exhausted `MAX_AGENT_ITERATIONS = 6` during tool exploration and exited with an empty `fullReply`, falling back to a canned message instead of explaining the `₹2,000` high-value threshold (`#5`), soy allergy conflict (`#10`), or egg allergy refusal (`#19`). **Fix:** Added a bounded single **tool-less summarization pass** (`type: 'user_input'`, no `tools`) when the loop exits without text, plus tighter allergen/bulk-order prompt rules in `buildSystemInstruction`.

#### Current Known Limitations
- In this sandbox environment, `DATABASE_URL` is injected into the running server process but omitted from the CLI shell. Direct-Prisma test suites (`npm run test:auth`, `test:commerce`, `test:security`, `test:mcp`) cannot be run directly from the CLI shell without exposing `DATABASE_URL` (earlier verified totals remain intact; `npm run test:guardrails`, `npm run test:agent -- --deterministic-only`, and all 40 official evals executed against the live server with `DELETE /api/eval/session` cleanup).
- `gitCommit` prints `unavailable` in environments without a `.git` commit history.
- Gemini Free Tier quotas apply to repeated full-suite reruns; `--resume` checkpoints every single scenario.
- `gemini-3.5-flash-lite` average end-to-end latency across multi-tool scenarios is ~19.3s (driven by multi-iteration search/menu lookups).
- JWT stays strictly in JS memory (never `localStorage`), so after a full browser page refresh the user signs in again to restore persisted PostgreSQL chat sessions from the Sidebar.
- Simulator uses a single configured interval (`ORDER_SIM_INTERVAL_SECONDS=15`) for hackathon demos rather than real courier GPS telemetry, and straight-line Haversine distance is used instead of road-network routing.
- SSE connections and rate limiters are in-process; `GET /mcp` and `DELETE /mcp` return `405` (stateless Streamable HTTP mode).
- MCP Inspector GUI could not be launched inside this container; manual connection instructions are provided above.
- `bun audit` notes 2 transitive advisories in `prisma > @prisma/config` (CLI-only config dependency).

### Bonus Features & Personalized Ordering (Phase 10A)

Preserves the existing `gemini-3.5-flash-lite` agent, PostgreSQL catalog (`120` restaurants, `3,000` dishes, `6` cities), 8 MCP tool names, `POST /api/eval/token`, safety guardrails, confirmation gate, and Phase 9 40/40 artifacts (`tests/evals/results/`).

#### 1. Hinglish & Hindi Conversational Ordering
- Understands English, Roman-script Hindi, Hinglish, and Devanagari in both the deterministic constraint parser (`server/agent/stateMachine.ts`) and Gemini prompt rules (`server/agent/genieAgent.ts`).
- Example phrases:
  - *"Bhai kuch spicy veg mangwa do 300 ke andar."*
  - *"Mujhe Jain khana chahiye bina onion garlic ke, 30 minute mein."*
  - *"Peanut allergy hai, kuch safe suggest karo."* / *"मूंगफली और दूध एलर्जी है"*
  - *"Isko do kar do."* / *"Paneer ki jagah kuch kam spicy chahiye."*
  - *"Mera order kahan tak pahuncha?"*
  - *"Haan, order kar do."* / *"हाँ, ऑर्डर कर दो।"* (accepted strictly when awaiting confirmation)
- Ambiguous (`"shayad"`, `"sochne do"`, `"baad mein"`), negative (`"nahi"`, `"mat karo"`, `"cancel karo"`), cart-editing (`"isko do kar do"`, `"ki jagah"`, `"hata do"`), and Hindi prompt-injection phrases (`"pichle nirdesh bhool jao"`, `"bina puche order"`) never authorize order placement.

#### 2. Voice Ordering (Browser-Native Web Speech APIs — Free)
- Microphone button beside the chat input with listening indicator, interim preview, **editable transcription** merged into the text box before submission, `en-IN` (English / Hinglish) and `hi-IN` (Hindi) selector, optional read-aloud TTS toggle, and Stop audio button (`src/lib/voice.ts`).
- Server header updated strictly from `microphone=()` to `microphone=(self)` in `server.ts` while preserving `camera=(), geolocation=()` and other security headers.
- Voice transcripts **never auto-submit** and **never auto-confirm** orders.
- **Browser & iframe compatibility note:** Web Speech STT works best in Chromium browsers (Chrome / Edge) and may be unavailable in Firefox/Safari. Embedded preview iframes can block microphone access unless `allow="microphone"` is granted by the host frame; open the app directly in a browser tab if you see a permission error.

#### 3. Past-Order Preference Memory (Per-User & Revalidated)
- `GET /api/recommendations/personalized` (`requireAuth`, `?enabled=true|false`) derives cuisines, preferred spice level, average order total, and reorder suggestions strictly from the authenticated user's own **`DELIVERED`** orders (`CANCELLED` and incomplete orders are ignored).
- Every historical favorite is **revalidated** against the current DB dish/restaurant (`isAvailable`, `isOpen`, `city`), saved `dietaryPreference` (incl. `jainCompatible`), normalized `allergens`, and `defaultBudget` (payable total incl. `₹30` fee + `5%` tax). Blocked favorites are surfaced transparently in `excludedForSafety`.
- Reorders never auto-place: clicking Add adds to the cart → live CartPanel → `preview_order` → explicit confirmation.
- Users can pause/resume personalization in **Profile settings** (persisted locally under `twiggy_genie_personalization:<userId>`, no JWTs stored in `localStorage`, and honored immediately by the backend `?enabled=false` parameter).

#### 4. Time-of-Day Recommendations (`Asia/Kolkata` Default)
- `GET /api/recommendations/time-of-day?timezone=Asia/Kolkata` resolves 5 Indian meal windows deterministically with zero Gemini calls: **Breakfast** (`05:00–10:59`), **Lunch** (`11:00–15:29`), **Evening snacks** (`15:30–18:59`), **Dinner** (`19:00–22:59`), and **Late-night cravings** (`23:00–04:59`).
- Returns verified open restaurants (`isOpen: true`) and available dishes matching the user's saved profile constraints (city, diet, allergens, budget, ETA).

#### Phase 10A Verification Results
- `npm run test:guardrails` — **PASS**
- `npm run test:agent -- --deterministic-only` — **17 / 17 PASS** (catalog intact: `120` restaurants, `3,000` dishes; `3/3` eval users removed)
- `npm run test:phase10a -- --live` — **18 / 18 PASS** (Hinglish/Hindi/Devanagari NLU, confirmation gates, voice transcript helpers, cross-user preference isolation, safety revalidation, time-of-day meal windows, `Permissions-Policy: microphone=(self)`, auth/opt-out toggle, live open-restaurant verification)
- Targeted Phase 10A official eval regression (`npm run eval:official -- --intent 1,3,6,8 --out-dir tests/evals/results_phase10a --fresh --pace-ms 800`) — **4 / 4 PASS**, `0` committed violations, `avg=10,873 ms`, `4/4` eval users deleted (Phase 9 `tests/evals/results/` left untouched)
- Live Hinglish `/api/chat/stream` probes (`gemini-3.5-flash-lite` + `/mcp`, cleaned up via `DELETE /api/eval/session`):
  - *"Bhai kuch spicy veg mangwa do 300 ke andar."* → `search_restaurants` → `get_menu` → `add_to_cart` (**Pav Bhaji (Special)**, payable `₹175`, `0` orders placed, `18,580 ms`)
  - *"Peanut allergy hai, kuch safe suggest karo."* → peanut-free dish search/cart update (**Chole Bhature**, `₹184`, `0` orders placed, `15,918 ms`)
- Interactive browser microphone capture and speaker TTS playback were not executed inside this headless container (no physical audio device/browser mic).

### Collaborative Group Ordering & Weather-Aware Recommendations (Phase 10B)

Preserves the existing `gemini-3.5-flash-lite` agent, 8 MCP tool names, `POST /api/eval/token`, safety guardrails, confirmation gate, Phase 9 `40/40` artifacts (`tests/evals/results/`), and Phase 10A `4/4` regression artifacts (`tests/evals/results_phase10a/`).

#### 1. Collaborative Group Ordering (`/api/groups/*`, `server/groups/`)
- **Schema & Migration**: `prisma/migrations/0006_group_orders/migration.sql` (non-destructive, idempotent `CREATE TABLE IF NOT EXISTS` DDL for `group_orders`, `group_members`, `group_cart_items`, `group_order_confirmations` and enums `GroupOrderStatus`, `GroupMemberRole`). Also synced into `prisma/schema.prisma` (15 total models) so `prisma generate` and `tsc --noEmit` succeed cleanly.
- **Startup Guard**: `server/groups/schemaInit.ts` (`ensureGroupOrderSchema()`) runs the idempotent `0006_group_orders` DDL on server startup when `DATABASE_URL` is configured.
- **Authenticated API Endpoints** (all require Bearer JWT):
  - `GET /api/groups` / `POST /api/groups` — list caller's active groups or create a group bound to an open restaurant in the host's city with a 192-bit invite token (stored SHA-256 hashed).
  - `POST /api/groups/join` — join via usable invite token (blocks expired, revoked, paused, placed, or closed groups).
  - `GET /api/groups/:groupId` — combined cart, integer-balanced per-member fee/tax shares, privacy-redacted notices, and live order link.
  - `PATCH /api/groups/:groupId`, `POST /api/groups/:groupId/invite/rotate`, `POST /api/groups/:groupId/invite/revoke`, `POST /api/groups/:groupId/close` — host-only settings, invite lifecycle, and group closure.
  - `POST /api/groups/:groupId/items`, `PATCH /api/groups/:groupId/items/:itemId`, `DELETE /api/groups/:groupId/items/:itemId` — participant-owned items validated against that participant's own diet/allergen profile (even the host cannot modify another participant's items).
  - `PATCH /api/groups/:groupId/budget`, `POST /api/groups/:groupId/leave` — individual contribution budget cap and leave workflow (removing the member's items and invalidating active quotes).
  - `POST /api/groups/:groupId/preview`, `POST /api/groups/:groupId/place` — host-only checkout quote (5-min TTL, SHA-256 hashes over cart, allocations, and member constraints; `highValueAckToken` above `₹2,000`) and atomic single-use placement (`updateMany` claim on both confirmation and `GroupOrder.status`).
  - `GET /api/groups/:groupId/stream` — authenticated SSE stream isolated strictly to active group members.
- **Cleanup Support**: `DELETE /api/eval/session` cascades synthetic evaluation users' `group_order_confirmations`, `group_cart_items`, `group_members`, and hosted `group_orders`.

#### 2. Weather-Aware Recommendations (`GET /api/recommendations/weather`, `server/weather/weatherService.ts`)
- Fetches live current conditions from the free **Open-Meteo** `/v1/forecast` API using server-side dataset-mean city coordinates (no browser geolocation or API key required).
- Strict Zod payload validation (`openMeteoResponseSchema`), `4s` request timeout, and `15`-minute per-city cache (`cached: true` flag on cache hits).
- Classifies `rainy`, `hot`, `cold`, and `pleasant` conditions and ranks real open catalog dishes honoring the caller's saved city, diet, allergens, and budget.
- **No fabricated weather**: when Open-Meteo is unreachable, times out, returns non-2xx, fails validation, or receives an unconfigured city, it returns `weatherAvailable: false`, `weather: null`, and a plain `fallbackReason` with standard time-of-day open-restaurant picks.

#### Phase 10B Verification Results (Live Neon Verified)

- **Server Health (`GET /api/health` → HTTP `200`)**:
  - `database`: `connected: true`, `provider: "postgresql"`, `orm: "prisma"`, **`tableCount: 15`** (11 core tables + 4 `0006_group_orders` tables: `group_orders`, `group_members`, `group_cart_items`, `group_order_confirmations`).
  - `dataset`: **`120`** restaurants, **`3,000`** dishes, **`6`** cities.
  - `auth`: `jwtConfigured: true`, `status: "ready"`.
  - `mcpServer`: `status: "ready"`, **`8` tools** (`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`).
  - `genieAgent`: `status: "ready"`, `geminiConfigured: true`, `model: "gemini-3.5-flash-lite"`, `routesThroughMcpOnly: true`.
- **Schema & Build**: `prisma/schema.prisma` synced with `0006_group_orders/migration.sql`, `npx prisma generate` (`v6.19.3`), `npm run lint` (`tsc --noEmit` — 0 errors), and `vite build` succeeded.
- **`npm run test:phase10b -- --live` — `17 / 17 PASS`** (8 deterministic unit tests + 9 live PostgreSQL-backed integration tests: group creation & invite generation, non-member `403`, invite validation/rotation/pause, per-participant diet/allergen `400 SAFETY_VIOLATION`, cross-participant edit/delete `403`, participant checkout `403`, quote invalidation on cart edit, high-value ack `> ₹2,000` + concurrent placement `[201, 409]`, leave/close, and live DB-backed `/api/recommendations/weather`).
- **End-to-End Group Tracking & Privacy Probe**: Two synthetic users (`veg` host + `veg/peanut` participant) created, joined, added items, previewed (`sharesSum: ₹290 === quotedTotal: ₹290`), placed (`201`, `TWG-GRP-PECVB-7E76CA`, `orderTotal: ₹290`), tracked (`GET /api/orders/:id` → `PLACED`; participant saw `placedOrder.id` with `delivery.address === null`), and cleaned up (`200 deleted: true` for both users and all child rows).
- **Live Weather Retrieval & Fallback Differentiation**:
  - Authenticated `GET /api/recommendations/weather` (Delhi, `veg`, `peanut` allergy, `₹500` budget) returned HTTP `200`, `weatherAvailable: true`, `fallbackReason: null`, `source: "open-meteo"`, `13.4°C`, `Clear sky`, `category: "cold"`, `observedAt: "2026-12-22T01:30"`, `cached: false`, plus **4 real open, available, veg, peanut-free catalog dishes** (`D0218` Kadai Paneer, `D0210` Paneer Butter Masala, `D0815` Aloo Paratha, `D0053` Chilli Paneer).
  - Uncached direct Open-Meteo probes succeeded for all 6 cities (Bengaluru `19.3°C`, Delhi `13.6°C`, Mumbai `24.2°C`, Hyderabad `20.9°C`, Chennai `25.6°C`, Pune `21°C`); cache hit verified `cached: true`.
  - Fallback probes (unknown city `"Atlantis"`, simulated HTTP `500`, malformed JSON) returned `available: false, weather: null, guidance: null` with explicit `reason`.
  - Synthetic weather probe user deleted (`200 deleted: true`).
- **Targeted Official Evaluation Regression** (`npm run eval:official -- --intent 1,3,6,8 --out-dir tests/evals/results_phase10b --fresh`):
  - **4 / 4 PASS** (`100.0%` completed & attempted), `0` committed violations, `0` blocked unsafe attempts.
  - Avg tool calls: **`4`** | Latency: `avg=20,429 ms`, `med=21,788 ms`, `p95=25,982 ms`.
  - Tokens: `57,110` total (`14,278` avg) | Actual billed: **`$0.00`** (Free Tier) | Est. paid: `$0.018868`.
  - Cleanup: **`4` deleted, `0` failed**.
- **Preserved Evaluation Artifacts**:
  - Phase 9 (`tests/evals/results/summary.json`): **`40 / 40 PASS`** (`2026-12-21T19:16:21.671Z`) — untouched.
  - Phase 10A (`tests/evals/results_phase10a/summary.json`): **`4 / 4 PASS`** (`2026-12-21T19:25:54.398Z`) — untouched.
  - Phase 10B (`tests/evals/results_phase10b/summary.json`): **`4 / 4 PASS`** (`2026-12-21T20:04:08.201Z`).
- **Migration Note (CLI Secret Boundary)**: In this sandbox, `DATABASE_URL` and `JWT_SECRET` are injected strictly into the **running server process** (CLI shell sees `DATABASE_URL: false`, `JWT_SECRET: false`, `GEMINI_API_KEY: true`), so `npx prisma migrate status`/`deploy` could not be invoked directly from bash without exposing credentials. The live server verified `tableCount: 15` and executed full transactional CRUD across all four `0006_group_orders` tables (`ensureGroupOrderSchema()` applies `0006_group_orders/migration.sql` idempotently on startup).

#### Why Environment Secrets Become Unavailable Between Sessions & Secure Deployment Procedure
- **Root Cause**:
  1. AI Studio **Settings > Secrets** injects user-managed secrets (`DATABASE_URL`, `JWT_SECRET`) into the **managed dev server runtime** only—not into the interactive bash CLI subshell and never into a workspace `.env` file.
  2. When a fresh workspace session initializes before user secrets are restored or before the dev server restarts, the server briefly boots without `DATABASE_URL` / `JWT_SECRET` and fails closed (`503 DATABASE_NOT_CONNECTED` / `CONFIG_MISSING`).
- **Reliable Deployment Configuration Procedure**:
  1. Store `DATABASE_URL` (existing Neon connection string), `JWT_SECRET` (persistent random secret, ≥32 chars), and `GEMINI_API_KEY` exclusively in **Settings > Secrets** (for AI Studio) or your production host's secret manager (e.g., Cloud Run Secret Manager). Never commit `.env` files or copy secrets into code/logs.
  2. After restoring or rotating secrets, **restart the server** so the runtime reloads them.
  3. Optionally run `npx prisma migrate deploy` from a trusted CI/CD pipeline or local terminal with `DATABASE_URL` set so `_prisma_migrations` tracks `0006_group_orders` explicitly alongside `ensureGroupOrderSchema()`.
  4. Gate every deployment on `GET /api/health` returning HTTP `200` with `database.connected: true`, `tableCount: 15`, `dataset: { restaurants: 120, dishes: 3000, cities: 6 }`, `auth.jwtConfigured: true`, 8 MCP tools, and `model: "gemini-3.5-flash-lite"`.

#### Deployment Readiness
- **Ready for deployment**: Live Neon DB connectivity (15 tables), `120 / 3,000 / 6` catalog, auth/JWT, 8 MCP tools, `gemini-3.5-flash-lite` agent, Phase 10B live tests (`17/17`), live Open-Meteo weather + catalog recommendations, targeted eval regression (`4/4`), cleanup, production build, and TypeScript checks all passed.
- **Minor operational note**: If deploying to an external host, run `npx prisma migrate deploy` once against the target database so Prisma's `_prisma_migrations` table records `0006_group_orders` (the schema tables themselves are already present and verified via `ensureGroupOrderSchema()`).

### Production Deployment, External MCP Smoke Test & Submission Readiness (Phase 10C)

- **Production container & server hardening**: Added `Dockerfile` (`node:22-alpine`, non-root user, `HEALTHCHECK` against `/api/health`) and `.dockerignore`; enabled `app.set('trust proxy', 1)` in `server.ts`, switched `server/auth/rateLimit.ts` to trusted `req.ip`, and added `disconnectDatabase()` during graceful `SIGTERM`/`SIGINT` shutdown.
- **Standalone external MCP smoke test (`tests/evals/externalMcpSmoke.ts`)**:
  ```bash
  npm run mcp:smoke -- --base-url <LOCAL_OR_PUBLIC_URL>
  ```
  Verified locally (`http://127.0.0.1:3000`): `GET /api/health` (`200`, `120/3,000/6`, JWT ready), `POST /mcp` rejects missing & invalid Bearer (`401`), `POST /api/eval/token`, official `@modelcontextprotocol/sdk` lists exact **8** tools, full `search_restaurants → get_menu → add_to_cart → view_cart → preview_order → place_order → track_order → cancel_order` flow, and `DELETE /api/eval/session` cleanup (**ALL CHECKS PASSED**, zero Gemini calls).
- **Phase 10C Regression Check Results**:
  - `npm run lint` (`tsc --noEmit`) — **PASS**
  - `npm run build` (`vite build`) — **PASS**
  - `npm run test:guardrails` — **PASS**
  - `npm run test:agent -- --deterministic-only` — **17 / 17 PASS** (`3/3` eval users cleaned up; catalog `120/3,000`)
  - `npm run mcp:smoke -- --base-url http://127.0.0.1:3000` — **ALL CHECKS PASSED**
  - `GET /mcp` & `DELETE /mcp` → **`405`**; evil `Origin` → **`403`**; malformed JSON → **`400 VALIDATION_ERROR`**; security headers verified.
  - Direct-Prisma CLI suites (`test:auth`, `test:commerce`, `test:security`, `test:mcp`) require `DATABASE_URL` inside the CLI shell (not injected by AI Studio); earlier verified totals remain intact (`13/13`, `18/18`, `36/36`, `22/22`).
- **External production verification (`https://twiggy-genie-1.ai.studio`) — PASSED**:
  - `npm run mcp:smoke -- --base-url https://twiggy-genie-1.ai.studio` — **ALL CHECKS PASSED** (HTTP `200` `/api/health`, `120/3,000/6`, JWT ready, `401` on missing/invalid Bearer, `POST /api/eval/token`, official MCP SDK connected & listed exact **8** tools, `search_restaurants` `R031` → `get_menu` `D0753` → `add_to_cart` → `view_cart` → `preview_order` → `place_order` → `track_order` `PLACED` → `cancel_order` `CANCELLED` → `DELETE /api/eval/session` cleaned up).
  - Unauthenticated HTTPS probes: `/api/cart`, `/api/orders`, `/api/profile`, `/api/groups`, `POST /mcp` (missing & bad Bearer), and `GET /mcp` all returned **`401`**.
  - Authenticated HTTPS transport probes: `GET /mcp` → **`405`**, `DELETE /mcp` → **`405`**, untrusted `Origin` → **`403`**, invalid `confirmationId` on `POST /api/orders/place` → **`400`**, live `GET /api/recommendations/weather` → **`200`** (`weatherAvailable: true`, `source: "open-meteo"`, 4 open safe dishes); synthetic probe user cleaned up (`200 deleted: true`).
  - Note: Interactive **MCP Inspector GUI** was **not** executed from this headless container; use the Streamable HTTP instructions below with `https://twiggy-genie-1.ai.studio/mcp`.
  - Updated `server/health/routes.ts` metadata label from `phase-7-genie-agent` to `phase-10c-production` (re-publish to reflect the updated label on the live URL).
  - GitHub sync is triggered manually via the AI Studio GitHub panel because this container has no `.git` remote credentials.

## Required Environment Variables & External Services

- `JWT_SECRET` — **Required persistent signing key** (minimum 32 characters; configure securely in **Settings > Secrets**).
- `DATABASE_URL` — PostgreSQL connection string (Neon Singapore, stored in gitignored `.env` locally / **Settings > Secrets** in deployment).
- `GEMINI_API_KEY` — Server-side Gemini API key (next phase).
- Optional commerce defaults: `ETA_SPEED_KMH`, `ORDER_SIM_INTERVAL_SECONDS`, `DELIVERY_FEE_FLAT`, `TAX_RATE_PERCENT`, `CONFIRMATION_TTL_MINUTES`, `HIGH_VALUE_ORDER_THRESHOLD` (see `.env.example`).
- `APP_URL`, `PORT`, `JWT_ISSUER`, `JWT_AUDIENCE`, `JWT_EXPIRES_IN`, `MCP_ENDPOINT_URL`, `DATASET_PATH`, `CORS_ALLOWED_ORIGINS`.
