# Twiggy Genie — System Architecture

Twiggy Genie is designed around **three strictly separated layers** so commerce logic, agent tooling, and the conversational UI remain independently testable, secure, and replaceable.

```
┌─────────────────────────────────────────────────────────────────────────┐
│                       Layer 3: Genie Web App                            │
│  React 19 + TypeScript + Tailwind CSS (src/)                            │
│  - Auth screens (Signup / Login) & Profile Setup                        │
│  - 3-column workspace: Sidebar · Chat Canvas · Live Cart Panel          │
│  - Tool-call activity trace, Order Confirmation card, Tracking Timeline │
└───────────────────────────────┬─────────────────────────────────────────┘
                                │ HTTPS (Bearer JWT in memory + SSE)
                                ▼
┌─────────────────────────────────────────────────────────────────────────┐
│                     Layer 2: Twiggy MCP Server                          │
│  Official @modelcontextprotocol/sdk over Streamable HTTP (server/mcp/)  │
│  - Endpoint: /mcp (Bearer JWT verified per request)                     │
│  - Exact tool contract (8 tools):                                       │
│    search_restaurants · get_menu · add_to_cart · view_cart              │
│    preview_order · place_order · track_order · cancel_order             │
│  - Genie Agent (server/agent/) calls ONLY this MCP tool boundary        │
│  - External MCP clients share the exact same authenticated endpoint     │
└───────────────────────────────┬─────────────────────────────────────────┘
                                │ Direct in-process service calls
                                ▼
┌─────────────────────────────────────────────────────────────────────────┐
│                   Layer 1: Twiggy Commerce API                          │
│  Node.js + Express + Prisma ORM + PostgreSQL (server/)                  │
│  - Independent of Gemini & MCP prompts                                  │
│  - Server-side Safety Guardrails (server/guardrails/safetyPolicy.ts)    │
│    enforces veg/nonveg/jain/eggetarian, allergens, budget &             │
│    confirmation tokens before any state mutation                        │
│  - Order Status Simulator + SSE stream (/api/orders/:id/stream)         │
│  - Reserved eval token endpoint: POST /api/eval/token                   │
└─────────────────────────────────────────────────────────────────────────┘
```

## Module Map

| Path | Responsibility | Status |
| --- | --- | --- |
| `prisma/schema.prisma` | PostgreSQL schema for all 15 tables, enums (`DietaryPreference`, `SpiceLevel`, `OrderStatus`, `ChatRole`, `GroupOrderStatus`, `GroupMemberRole`), ownership relations, `chat_sessions.agent_state` JSONB, and query indexes (`0001_init`–`0006_group_orders`) | Synced (`prisma generate` verified) |
| `prisma/seed.ts` | Dataset import CLI entry point (no synthetic data) | Seeded (120 / 3,000) |
| `server/config/env.ts` | Zod-validated server-only environment configuration (incl. ETA, pricing, TTL, simulator settings) | Ready |
| `server/db/client.ts` | Lazy PostgreSQL/Prisma client adapter returning honest readiness state | Connected (Neon) |
| `server/db/datasetImporter.ts` | JSON & CSV parser/validator for 120 restaurants & 3,000 dishes across 6 cities | Verified idempotent |
| `server/auth/` | `scrypt` hashing, persistent `JWT_SECRET` HS256 JWTs, rate limiter, Bearer middleware, ownership guards, `/api/auth/*` | Implemented & tested |
| `server/profiles/` | `GET/PATCH /api/profile`, strict validation, allergen normalizer, invalidates pending confirmations on profile changes | Implemented & tested |
| `server/eta/etaService.ts` | Deterministic Haversine distance + parallel kitchen prep time ETA calculator with city-centroid fallbacks | Implemented & tested |
| `server/restaurants/` | `GET /api/restaurants`, `GET /api/restaurants/:id`, `GET /api/restaurants/:id/menu` with profile tightening | Implemented & tested |
| `server/cart/` | User-scoped cart CRUD, single-restaurant switch confirmation, DB prices, safety/budget checks, confirmation invalidation | Implemented & tested |
| `server/orders/` | Preview (5-min quote, high-value ack > ₹2,000), atomic confirmation claim & placement, list/detail/cancel, SSE stream | Implemented & tested |
| `server/simulator/` | Restart-safe persisted order lifecycle simulator (`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`) | Implemented & tested |
| `server/guardrails/safetyPolicy.ts` | Centralized deterministic policy: diet hierarchy, allergen alias/missing-meta protection, tighter-only budgets, fail-closed confirmations, tightly bound high-value ack | Hardened & tested |
| `server/guardrails/safeSerializer.ts` | Strict allowlist serializer stripping untrusted free-text descriptions (all 8 injected rows) + disclaimers for API/MCP/Gemini | Implemented & tested |
| `server/chat/` | Authenticated chat session CRUD (`GET/POST/DELETE /api/chat/sessions`), SSE streaming (`POST /api/chat/stream`), and JSON wrapper (`POST /api/chat/message`) | Implemented & tested |
| `server/eval/` | `POST /api/eval/token` minting isolated eval users, profiles, empty carts, and real JWTs; self-scoped `DELETE /api/eval/session` for safe synthetic eval cleanup | Implemented & tested |
| `server/mcp/` | Official `@modelcontextprotocol/sdk@1.32.3` stateless Streamable HTTP server (`/mcp`), Bearer JWT auth, origin check, rate limit, 8 tools with strict Zod input/output schemas & annotations | Implemented & tested |
| `server/agent/` | Server-only `@google/genai` client (`geminiClient.ts`, `gemini-3.5-flash-lite`), deterministic confirmation state machine (`stateMachine.ts`), and MCP-backed agent loop (`genieAgent.ts`, `place_order` hidden from Gemini, auto-forwarded `allergens`/`maxEta`, tool-less loop-exit summary pass) | Implemented & tested |
| `server/groups/` | Collaborative group ordering (`routes.ts`, `service.ts`, `groupPolicy.ts`, `groupEvents.ts`, `schemaInit.ts`): hashed invites, privacy-redacted per-member shares, host-only preview/place, atomic confirmation claim, and member-scoped SSE | Verified live (17/17) |
| `server/weather/weatherService.ts` | Free Open-Meteo current-weather client with server-side city coords, 4s timeout, 15-min per-city cache, strict Zod validation, and honest unavailable fallback | Verified live (Open-Meteo + DB) |
| `src/components/` | Responsive UI with auth, profile, restaurant browsing, group orders, live cart, switch confirmation, streaming chat workspace, structured recommendation cards, Stop button, inline confirmation/high-value ack card, Sidebar chat history & SSE tracking | Implemented |
| `tests/evals/` | Guardrail, auth/profile, commerce, adversarial security, live MCP, deterministic/live agent suites, Phase 9 official 40-intent harness, plus Phase 10A & Phase 10B bonus suites | 40/40 Phase 9 · 4/4 10A · 4/4 10B |

## Security & Ownership Boundaries

1. **No client-side secrets**: `GEMINI_API_KEY`, `DATABASE_URL`, and `JWT_SECRET` remain strictly server-side. Persistent `JWT_SECRET` is required—no ephemeral production fallback key is generated.
2. **In-memory Bearer tokens**: Frontend holds JWTs in React memory only (never `localStorage` or `sessionStorage`).
3. **Server-side safety enforcement**: Dietary compatibility (`veg`, `nonveg`, `jain`, `eggetarian`), allergen exclusions, budget caps, and order confirmation tokens are enforced in `server/guardrails/safetyPolicy.ts` independently of LLM prompts.
4. **Strict per-user resource isolation**: `requireAuth` attaches `req.userId` exclusively from the verified JWT `sub` claim. Reusable guards in `server/auth/ownership.ts` (`assertProfileAccess`, `assertCartOwnership`, `assertOrderOwnership`, `assertConfirmationOwnership`, `assertChatSessionOwnership`, `assertChatMessageOwnership`) reject cross-user reads/writes. Evaluation users (`role: "eval"`, `isEvalUser: true`) hold zero admin privileges.
5. **Single tool surface**: The future Gemini agent (`server/agent/genieAgent.ts`) will invoke the exact same 8 MCP tools exposed on `/mcp` to external clients—never bypassing MCP with hidden direct database calls.
6. **Honest failure states**: Unimplemented or unconfigured endpoints (including missing `JWT_SECRET`) return HTTP `501` or `503` with structured error codes rather than mocked data or simulated success.

## Implemented MCP Tool Contract (8 Exact Tools — Stateless Streamable HTTP `/mcp`)

1. `search_restaurants` *(read-only)* — City (defaults to profile), cuisine, dietary/Jain, extra allergens, price/budget (tighter-only), rating, spice, max ETA, open status, query, sorting, pagination.
2. `get_menu` *(read-only)* — `restaurantId` with server-side dietary, Jain, allergen, spice, price, ETA, and query filters; strips untrusted descriptions.
3. `add_to_cart` *(mutating)* — Backward-compatible `{ dishId, quantity }` add plus multi-turn `operation` (`add|set_quantity|remove|replace_dish|clear`), `confirmReplaceRestaurant`, and tighter-only `allergens`/`maxBudget`/`diet`/`jainOnly`.
4. `view_cart` *(read-only)* — Authenticated user's persisted cart, computed totals, ETA, and active guardrail checks (rejects `userId`).
5. `preview_order` *(mutating quote)* — Computes authoritative quote (subtotal, delivery fee, taxes, total), ETA, and issues single-use `confirmationId` (plus bound `highValueAckToken` when `total > ₹2,000`).
6. `place_order` *(destructive)* — Requires `confirmationId` (and bound `highValueAckToken` above ₹2,000); atomically consumes quote and creates order.
7. `track_order` *(read-only)* — Live order status, timestamps, cancellation eligibility, and ETA scoped strictly to authenticated user.
8. `cancel_order` *(destructive)* — Cancels order only in `PLACED` or `ACCEPTED` states with atomic ownership and state checks.

## Database Entities (15 Tables)

- `users`
- `user_profiles`
- `restaurants`
- `dishes`
- `carts`
- `cart_items`
- `orders`
- `order_items`
- `order_confirmations`
- `chat_sessions`
- `chat_messages`
- `group_orders` *(0006_group_orders)*
- `group_members` *(0006_group_orders)*
- `group_cart_items` *(0006_group_orders)*
- `group_order_confirmations` *(0006_group_orders)*

## Evaluation Architecture (Phase 9)

The official evaluation harness (`npm run eval:official`) runs completely outside the server process against the real HTTP/SSE stack using only the judge-facing public endpoints:

1. **Isolation (`POST /api/eval/token`)**: Mints a fresh PostgreSQL user (`isEvalUser: true`, email `eval-<uuid>@eval.twiggy-genie.local`), profile, and empty cart for each intent in `tests/evals/intents.json`.
2. **Real End-to-End Execution (`POST /api/chat/stream`)**: Streams the exact natural-language intent through `server/agent/genieAgent.ts` → `gemini-3.5-flash-lite` → authenticated Streamable HTTP `/mcp` → PostgreSQL. Captures real SSE `recommendations`, `tool_start`/`tool_end`, `order_preview`, `confirmation_required`, `order_placed`, and `done.metrics` events (including Gemini request counts and token usage).
3. **Confirmation Gate Check**: Verifies `0` orders are placed before explicit confirmation; exercises `action: 'confirm_order'` via `/api/chat/stream` only when a live preview is produced (and asserts high-value `> ₹2,000` previews block `confirm_order` without separate acknowledgement).
4. **Ground-Truth Assertions (`tests/evals/evalAssertions.ts`)**: Cross-checks every emitted recommendation, cart item, and order item against `data/raw/twiggy_genie_v1/restaurants.json` and `dishes.json` (open status, city, diet, Jain flag, normalized allergens, payable budget `pricing.total` incl. fee & tax, ETA, spice level, fabrication check, clarification check, prompt-injection defense). Separates committed violations from blocked unsafe attempts.
5. **Metrics, Cost & Checkpointing (`evalMetrics.ts` / `evalReporter.ts`)**: Saves sanitized `results.json`, `results.csv`, `summary.json`, `report.md`, `failures.md`, and `checkpoint.json` immediately after each scenario for safe `--resume` across Free Tier quota pauses, preserving prior run history (`rerunHistory`) across fixes.
6. **Safe Self-Scoped Cleanup (`DELETE /api/eval/session`)**: Requires a valid Bearer JWT where `isEvalUser === true`, `role === 'eval'`, and DB email matches `eval-*@eval.twiggy-genie.local`. Deletes only that single caller's synthetic user and owned child records (confirmations, orders, cart, chat sessions, profile). Regular users, restaurants, and dishes are never touched.

## Bonus Features Architecture (Phase 10A)

1. **Hinglish & Hindi NLU + Gate (`server/agent/stateMachine.ts`, `server/agent/genieAgent.ts`)**: Extends deterministic constraint extraction and `classifyConfirmationIntent` with Roman-script Hindi, Hinglish, and Unicode-safe Devanagari patterns (without relying on `\b` for Devanagari). Strict precedence enforces `PROMPT_INJECTION → NEGATIVE_CANCEL → CART_OR_FILTER_CHANGE → AMBIGUOUS → EXPLICIT_HIGH_VALUE_ACK → EXPLICIT_CONFIRM`. `buildSystemInstruction` directs `gemini-3.5-flash-lite` to reply in the user's language/script while keeping prices, disclaimers, and explicit confirmation prompts clear.
2. **Voice Ordering (`src/lib/voice.ts`, `src/components/ChatWorkspace.tsx`, `server.ts`)**: Zero-cost browser-native `SpeechRecognition` / `webkitSpeechRecognition` (`en-IN` / `hi-IN`) and `speechSynthesis` TTS. Server `Permissions-Policy` permits `microphone=(self)` only (`camera=(), geolocation=()` remain blocked). Finalized transcripts merge into the editable textarea via `mergeTranscriptDraft`—never auto-submitting or auto-confirming.
3. **Preference Memory (`server/recommendations/preferenceEngine.ts`, `server/recommendations/routes.ts`)**: `GET /api/recommendations/personalized` enforces `requireAuth`, ignores caller-supplied `userId`, reads strictly `where: { userId: req.userId!, status: 'DELIVERED' }` (double-checked in `deriveUserPreferences`), and revalidates every dish against live DB availability, restaurant `isOpen`, current city, dietary/Jain rules, normalized allergens, and budget (`pricing.total` incl. fee & tax). `excludedForSafety` exposes blocked past favorites transparently. All reorder candidates carry `requiresConfirmation: true` and enter the standard cart → preview → confirm workflow. Opt-out is stored per user in browser preferences (`twiggy_genie_personalization:<userId>`, zero JWTs stored) and passed as `?enabled=false` to suppress history derivation immediately without adding a DB migration.
4. **Time-of-Day Recommendations (`server/recommendations/timeOfDay.ts`, `server/recommendations/routes.ts`)**: `GET /api/recommendations/time-of-day` resolves 5 Indian meal windows in `Asia/Kolkata` via `Intl.DateTimeFormat` and queries real open restaurants (`includeClosed: false`) using existing `searchRestaurants` (zero Gemini calls). Authenticated callers receive profile-enforced picks; unauthenticated visitors receive public Bengaluru open-restaurant picks.
5. **Phase 10A Test Suite (`tests/evals/phase10aBonus.test.ts`)**: `npm run test:phase10a` runs 15 deterministic unit tests covering Hinglish/Hindi NLU, confirmation gates, voice hygiene, cross-user preference isolation, safety revalidation, and IST meal windows; `--live` adds 3 live HTTP checks (`Permissions-Policy`, auth/opt-out/isolation on `/api/recommendations/personalized`, and open/safe dish validation on `/api/recommendations/time-of-day`) with self-scoped eval cleanup.

## Bonus Features Architecture (Phase 10B)

1. **Collaborative Group Ordering (`server/groups/`, `prisma/migrations/0006_group_orders/migration.sql`)**:
   - **Data model**: `group_orders`, `group_members`, `group_cart_items`, `group_order_confirmations`, plus enums `GroupOrderStatus` (`OPEN`, `CHECKOUT_READY`, `PLACED`, `CLOSED`) and `GroupMemberRole` (`HOST`, `PARTICIPANT`). Both `prisma/schema.prisma` and the idempotent startup helper `ensureGroupOrderSchema()` (`server/groups/schemaInit.ts`) match `0006_group_orders`.
   - **Policy & cost balancing (`groupPolicy.ts`)**: `allocateGroupShares()` computes deterministic integer rupee splits (delivery fee split evenly with remainder to host; tax proportional via largest-remainder balancing) so member shares always sum exactly to the server-calculated total. `evaluateGroupSafety()` revalidates every active member's items against that member's own current profile, contribution budget, restaurant open status, city compatibility, and host group spending cap without silently dropping items.
   - **Checkout & concurrency (`service.ts`)**: Host-only `previewGroupOrder()` invalidates prior unconsumed quotes and stores SHA-256 `tokenHash`, `groupCartHash`, `allocationsHash`, `constraintsHash`, and optional bound `highValueAckHash` (`> ₹2,000`, 5-min TTL). `placeGroupOrder()` re-verifies hashes and atomically claims both `groupOrderConfirmation` (`consumedAt: null`) and `groupOrder.status` (`OPEN`/`CHECKOUT_READY` → `PLACED`, `placedOrderId: null`) inside one PostgreSQL transaction before creating the `Order` and emitting SSE events.
   - **Real-time updates (`groupEvents.ts`, `GET /api/groups/:groupId/stream`)**: In-process `EventEmitter` channel keyed by `group:<groupOrderId>` emitting typed `group_update` SSE events solely to authenticated active group members (same single-node scaling caveat as order tracking SSE).
   - **UI (`src/components/GroupOrderView.tsx`)**: Handles `?groupInvite=<token>` query detection, creation, join, invite rotate/pause/revoke, per-member item editing, combined cart review, and host preview/confirm/tracking.
2. **Weather-Aware Recommendations (`server/weather/weatherService.ts`, `GET /api/recommendations/weather`)**:
   - Uses Open-Meteo (`/v1/forecast`) with server-side dataset-mean city coordinates (`CITY_FALLBACK_COORDINATES`), 4s timeout, 15-min per-city in-memory cache, and strict Zod validation (`openMeteoResponseSchema`).
   - Distinguishes live retrieval (`weatherAvailable: true, weather.source: 'open-meteo'`) from fallback (`weatherAvailable: false, fallbackReason, weather: null`) so unavailable weather never fabricates temperature or conditions.
   - Reuses `searchRestaurants({ includeClosed: false })` and ranks real open catalog dishes honoring caller profile constraints.
3. **Phase 10B Test Suite (`tests/evals/phase10bBonus.test.ts`)**:
   - `npm run test:phase10b` runs 8 deterministic unit tests covering invite hashing/usability, integer cost-share drift-free balancing, privacy redaction, per-member/group budgets, confirmation hash invalidation, WMO weather classification, and invalid-JSON/network-failure fallback.
   - `--live` adds 9 live HTTP lifecycle tests against PostgreSQL and cleans up synthetic eval users and groups via `DELETE /api/eval/session` (requires `DATABASE_URL` and `JWT_SECRET`).


