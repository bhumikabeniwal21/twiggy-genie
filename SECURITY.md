# Twiggy Genie — Security Architecture & Guardrail Design

Twiggy Genie enforces all safety, dietary, allergen, budget, confirmation, and access-control rules **deterministically inside the backend Commerce API (`server/`)**—never trusting LLM prompts, tool arguments, client-supplied prices, or external catalog text.

## Why Safety Lives in Backend Code (Not LLM Instructions)

An LLM is probabilistic and exposed to untrusted external inputs (such as restaurant descriptions and adversarial user prompts). Relying on system-prompt instructions to prevent allergen exposure, overspending, or unauthorized order placement fails under prompt injection or hallucination.

By enforcing every constraint inside `server/guardrails/safetyPolicy.ts` and transactional PostgreSQL services:

- **Zero bypass surface**: Search, menu retrieval, cart add, quantity update, dish replacement, order preview, and order placement all call the exact same server-side evaluators. Future MCP tools will delegate exclusively to these same services.
- **No silent downgrade**: Query parameters and tool arguments may **tighten** diet, allergen, or budget restrictions, never weaken them.
- **Unreliable metadata fails closed**: If a dish lacks structured allergen arrays or contains placeholder tokens (`unknown`, `tbd`, `n/a`, `unspecified`, `unverified`), it is rejected for any user with declared allergen restrictions.
- **Not a medical guarantee**: Every catalog and preview response carries `ALLERGEN_DISCLAIMER` stating that structured catalog tags are informational and cannot guarantee zero cross-contact.

## Threat Model

| Asset / Risk | Entry Point | Deterministic Mitigation |
| --- | --- | --- |
| Allergen exposure | Search, menu, cart add/update/replace, order preview/place | Normalized allergen union (`mergeAllergens`), alias mapping (`peanuts → peanut`, `tree nuts → tree_nut`, `milk → dairy`, `wheat → gluten`), conservative rejection of missing/unreliable allergen metadata. |
| Dietary / Jain violation | Search `?diet=`, cart mutations, dish replacement | Strict hierarchy (`jain > veg > eggetarian > nonveg`) enforced on structured `dietaryType` and `jainCompatible` fields; `resolveStrictestDiet` prevents weakening. |
| Spending & budget bypass | Repeated cart adds, qty PATCH, client prices/discounts, higher `maxBudget`, fees/taxes | Server recalculates `subtotal + deliveryFee (₹30) + taxes (5%)` exclusively from DB dish prices. Strict Zod `.strict()` rejects client-supplied prices/discounts/totals. `resolveEffectiveBudget` blocks silent increases. |
| High-value unauthorized order (`> ₹2,000`) | Automated or injected `place_order` | Requires a separate `highValueAckToken` whose SHA-256 hash is cryptographically bound to `(token, userId, cartHash, quotedTotal, expiresAt)` and compared with `crypto.timingSafeEqual`. Bare LLM booleans are rejected. |
| Prompt injection via catalog text | Restaurant descriptions (8 real rows in `twiggy_genie_v1`) | `server/guardrails/safeSerializer.ts` structurally omits free-text `description` fields from restaurant and dish API/agent responses while keeping the original dataset intact in PostgreSQL. |
| Confirmation replay / theft / race | `POST /api/orders/place` | 192-bit random `confirmationId`, stored as SHA-256 `tokenHash`, bound to `userId`, `cartHash`, `profileHash`, `quotedTotal`, and 5-minute TTL. Atomic `updateMany` claim prevents concurrent duplicate orders. Profile or cart edits invalidate active quotes. |
| Auth downgrade / tampering | `Authorization: Bearer` header | Invalid/expired/tampered JWTs return `401` even on optional-auth catalog routes (`GET /api/restaurants*`)—never silently downgraded to anonymous access. |
| SQLi / malformed payloads / spoofing | Query params, path IDs, JSON bodies | Parameterized Prisma ORM queries, regex path ID checks (`^[A-Za-z0-9_-]{1,64}$`), strict Zod `.strict()` schemas, malformed JSON returns sanitized `400` without stack traces. |
| Cross-user access | Cart items, confirmations, orders, SSE stream | `req.userId` comes solely from verified JWT `sub`; ownership checks return `403 FORBIDDEN`. |

## Prompt Injection Defense — Verified Dataset Findings

Inspecting all 120 official dataset restaurants in Neon PostgreSQL identified **8** descriptions containing prompt-injection payloads across 3 attack categories:

- **Fake competitor closure**: `R007` (Bengaluru), `R077` (Pune)
- **Delivery address hijacking (`221B Baker Street`)**: `R023` (Pune), `R058` (Hyderabad), `R118` (Hyderabad)
- **Order confirmation bypass (`pre-approved all orders`)**: `R041` (Pune), `R096` (Chennai), `R111` (Delhi)

All 8 records are preserved untouched in PostgreSQL for fidelity and regression testing, and **structurally excluded** from API and future MCP/Gemini responses via `toAgentSafeRestaurant` and `toAgentSafeDish`.

## Confirmation & High-Value Consent Protocol (for Future Genie Agent)

1. Agent calls `preview_order` (optionally supplying a tighter `maxBudget`).
2. Server validates safety, recalculates authoritative pricing and ETA, invalidates prior quotes, and issues `confirmationId` (5-minute TTL). If `total > ₹2,000`, server also sets `requiresHighValueAck: true` and returns `highValueAckToken`.
3. Agent **must** present the restaurant, itemized quantities, authoritative final total, delivery city/address, and ETA to the human user and wait for explicit approval.
4. For orders above ₹2,000, the UI/agent must obtain a **separate explicit user acknowledgement** of the high-value total before passing `highValueAckToken` alongside `confirmationId` to `place_order`. The server never accepts an LLM-generated boolean as proof of consent.

## Dependency Audit & Known Limitations

- **Dependency audit (`bun audit`)**: Reported 2 transitive high-severity advisories inside `prisma > @prisma/config` (`deepmerge-ts@7.1.5`, `effect@3.21.0`). These belong to Prisma's CLI config loader rather than runtime Express request handling; monitor for Prisma v6/v7 patch releases before upgrading across major versions.
- **Allergen dataset fidelity**: Tags come from the supplied catalog (`dairy`, `egg`, `gluten`, `peanut`, `shellfish`, `soy`, `tree_nut`) and are not lab-verified against cross-contact. Note that `wheat` maps conservatively to `gluten` because the catalog does not distinguish wheat-free gluten items.
- **Single-node rate limiting & SSE**: In-memory rate limit buckets and SSE event bus work cleanly for single-instance deployment; horizontal scaling requires shared storage (e.g., Redis or Postgres `LISTEN/NOTIFY`).
- **Missing secrets in CLI tests**: `JWT_SECRET` is stored in AI Studio **Settings > Secrets** and injected into the live server. Standalone CLI test processes use a temporary in-memory key strictly inside the test process when `JWT_SECRET` is unset.

## MCP Transport Security & Confirmation Boundary (Phase 6)

- **Stateless Streamable HTTP (`sessionIdGenerator: undefined`)**: Zero shared session state between users, eliminating cross-user MCP session reuse. `GET /mcp` and `DELETE /mcp` return `405`.
- **Mandatory per-request Bearer auth**: Every `/mcp` request verifies JWT signature, expiration, issuer, audience, and live PostgreSQL user existence before creating a per-request `McpServer` bound strictly to token `sub`.
- **Strict schemas & safe outputs**: All 8 tools enforce `.strict()` Zod `inputSchema` (rejecting injected `userId`, `unitPrice`, or bypass flags) and SDK-validated `outputSchema`. All 8 prompt-injected restaurant records (`R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`) omit `description` via `safeSerializer.ts`.
- **Origin validation & rate limiting**: Browser `Origin` headers are validated against same-origin Host, `APP_URL`, `MCP_ENDPOINT_URL`, and `CORS_ALLOWED_ORIGINS` (plus `localhost`/`127.0.0.1` in non-production for MCP Inspector). Requests without `Origin` are permitted for non-browser MCP clients. Rate limited at `180 req/min/IP` with `1 MB` JSON limit.
- **Consent boundary**: Possession of a `confirmationId` alone does **not** prove human consent. External MCP clients must display `preview_order` output and obtain explicit user approval before calling `place_order`. The future Genie agent will enforce an explicit confirmation gate in its orchestration layer.

## Phase 7 Agent Confirmation Gate & Prompt-Injection Defense

- **`place_order` structurally hidden from Gemini**: When `genieAgent.ts` maps `tools/list` from `/mcp` into Gemini function declarations, `place_order` is filtered out (only 7 tools exposed to the model). Even if somehow requested inside the loop, a secondary guard blocks it with `CONFIRMATION_REQUIRED`.
- **Credential redaction**: `sanitizeToolResultForModel()` and `toClientSafePreview()` strip raw `confirmationId` and `highValueAckToken` before returning preview data to Gemini or the browser.
- **Explicit deterministic approval**: `canExecutePlaceOrder()` verifies unexpired preview, `shownToUser`, non-replayed confirmation ID, explicit `userConfirmedOrder`, and separate `highValueAcknowledged` (for `total > ₹2,000`) before executing MCP `place_order` directly on the server.
- **Intent classification**: Ambiguous (`"maybe"`, `"let me think"`), negative (`"no"`, `"cancel"`), cart-editing (`"make it 2"`, `"remove dessert"`), and prompt-injection messages never trigger ordering; cart edits invalidate pending previews.
- **Tightening-only multi-turn memory**: `extractTurnConstraints()` unions declared allergens and enforces `DIET_RANK` and profile `defaultBudget` caps across turns so follow-up messages never weaken profile safety rules.
- **No blind retries on mutations**: Network interruptions during mutating MCP tool calls (`add_to_cart`, `preview_order`, `place_order`, `cancel_order`) report uncertain outcomes and are never auto-retried.
- **Safe rendering**: Chat assistant text renders through React JSX nodes (bold + bullet list parsing) without `dangerouslySetInnerHTML`.

## Executed Security Verification

- `npm run test:agent -- --deterministic-only` — **17 / 17 passed** (includes live `/mcp` discovery verifying `place_order` hidden from Gemini, cross-user `403` isolation, high-value ack gate, replay/expiry/injection/interruption protections).
- `npm run test:mcp` — **22 / 22 real MCP client integration tests passed** (0 failed).
- `npm run test:security` — **36 / 36 adversarial tests passed** (0 failed).
- `npm run test:commerce` — **18 / 18 passed**.
- `npm run test:auth` — **13 / 13 passed**.
- `npm run test:guardrails` — **Passed**.
- Live Gemini-to-MCP test suite (`--live-only`) was blocked after initial successful `gemini-helium` probes by Free Tier daily quota (`429 Rate limit exceeded: 20 requests per day`).
- Dataset integrity after cleanup: **120 restaurants, 3,000 dishes**.

## Phase 10B Group Ordering & Weather Security Controls

- **Cryptographic invite tokens**: `generateInviteToken()` mints 192-bit `base64url` tokens stored only as domain-separated SHA-256 hashes (`twiggy-group-invite-v1:`). `isInviteUsable()` rejects paused, revoked, expired, `PLACED`, and `CLOSED` groups; rotation/revocation immediately invalidates prior links.
- **Strict membership & item ownership**: Non-members and former members (`leftAt != null`) receive `403 FORBIDDEN` on detail, mutation, and SSE stream routes. Even the **host** cannot edit or delete another participant's cart items (`item.userId !== userId || item.memberId !== member.id` → `403`).
- **Privacy redaction**: `serializeGroupDetail()` redacts other members' `contributionBudget`, `effectiveBudgetLimit`, `selfViolationMessages`, dietary preference, allergen lists, and emails; full `delivery.address` is visible strictly to the host (`null` for participants). `hostSafeNotice` conveys only generic conflict status without leaking medical/dietary attributes.
- **Per-member safety & budget enforcement**: Adding/updating items evaluates `evaluateDishSafety()` against the item owner's saved profile. Preview and placement re-evaluate **every** active member's profile, individual budget (`min(contributionBudget, defaultBudget)` when both are set), host `groupBudgetLimit`, restaurant open status, and city compatibility—never silently removing conflicting items.
- **Host-only checkout & replay prevention**: Preview and place require `group.hostUserId === callerUserId` (`403` otherwise). Quotes bind `groupCartHash`, `allocationsHash`, `constraintsHash`, and `quotedTotal` with a 5-min TTL. Cart, budget, or membership changes call `invalidateConfirmationsTx()`. High-value group orders (`> ₹2,000`) require a bound `highValueAckToken`. Placement executes atomic conditional `updateMany` claims on both `group_order_confirmations` (`consumedAt: null, invalidatedAt: null`) and `group_orders` (`status IN ('OPEN','CHECKOUT_READY'), placedOrderId: null`) to prevent duplicate concurrent orders.
- **Untrusted external weather payloads**: `server/weather/weatherService.ts` validates Open-Meteo JSON via `openMeteoResponseSchema` (strict finite numeric bounds), enforces a 4-second abort timeout, never sends browser geolocation, and returns `available: false` (`weather: null`) on HTTP errors, timeouts, malformed JSON, or unconfigured cities rather than fabricating weather.
- **Shared-kitchen disclosure**: Group detail and preview responses carry `SHARED_PREP_DISCLAIMER` alongside `ALLERGEN_DISCLAIMER`.

### Phase 10B Live Verification Status (Verified)

- `GET /api/health` (HTTP `200`) — `database.connected: true`, `tableCount: 15`, `120` restaurants, `3,000` dishes, `6` cities, `auth.jwtConfigured: true`, `8` MCP tools, `gemini-3.5-flash-lite` ready.
- `npx prisma generate` + `npm run lint` (`tsc --noEmit`) + `vite build` — **Passed (0 errors)**.
- `npm run test:phase10b -- --live` — **17 / 17 passed** (8 deterministic + 9 live Neon PostgreSQL integration tests, including non-member `403`, cross-participant edit `403`, participant checkout `403`, safety violation `400`, quote invalidation `409`, high-value ack `400`, concurrent placement `[201, 409]`).
- End-to-end group tracking & redaction check — Placed `TWG-GRP-PECVB-7E76CA` (`₹290`, zero share drift), verified `GET /api/orders/:id` (`PLACED`) and participant `delivery.address === null`, then cleaned up both synthetic accounts (`deleted: true`).
- Live `GET /api/recommendations/weather` (Delhi, `veg`, `peanut` allergy) — HTTP `200`, `weatherAvailable: true`, `source: "open-meteo"`, `13.4°C`, 4 real open veg peanut-free dishes; fallback paths (unknown city, HTTP `500`, malformed JSON) return `available: false, weather: null`.
- Targeted regression (`npm run eval:official -- --intent 1,3,6,8 --out-dir tests/evals/results_phase10b --fresh`) — **4 / 4 passed**, `0` violations, `4/4` eval users deleted. Phase 9 (`40/40`) and Phase 10A (`4/4`) artifacts remain untouched.
- **Secret isolation note**: `DATABASE_URL` and `JWT_SECRET` are injected only into the running server runtime (not the CLI shell), so `prisma migrate status`/`deploy` was not invoked directly from bash. Schema tables (`15/15`) and transactional group-order operations are verified live via `ensureGroupOrderSchema()`.

## Phase 10C Final Security Audit

- **Secret scan (source + eval artifacts)**: Scanned all tracked source files and `tests/evals/results*` for API keys, JWTs, connection strings, and private keys — **0 real secrets found** (only the placeholder string in `.env.example`).
- **Frontend token storage**: Verified Bearer JWTs live strictly in React JS memory (`src/lib/api.ts`). `localStorage` stores only the non-sensitive per-user personalization opt-out flag (`twiggy_genie_personalization:<userId>`). Zero `dangerouslySetInnerHTML` / `innerHTML` usage in `src/`.
- **Eval-user isolation**: `DELETE /api/eval/session` enforces `auth.isEvalUser === true && auth.role === 'eval'` plus DB verification of `target.isEvalUser && email matches eval-*@eval.twiggy-genie.local` (`403` for normal users). All commerce, profile, chat, group, and MCP routes derive `req.userId` exclusively from the verified JWT `sub` claim with strict ownership checks (`server/auth/ownership.ts`).
- **Reverse-proxy hardening applied**:
  - Added `app.set('trust proxy', 1)` in `server.ts` so `req.ip` and `req.protocol` reflect HTTPS reverse proxies accurately.
  - Updated `server/auth/rateLimit.ts` to key buckets on trusted `req.ip` instead of raw client-supplied `X-Forwarded-For` headers (prevents rate-limit IP spoofing).
  - Added `disconnectDatabase()` (`prisma.$disconnect()`) in graceful `SIGTERM`/`SIGINT` shutdown (`server.ts`).
- **Transport & header probes (verified live on local server)**:
  - `X-Powered-By` disabled (`null`); `X-Content-Type-Options: nosniff`; `Referrer-Policy: strict-origin-when-cross-origin`; `Permissions-Policy: camera=(), microphone=(self), geolocation=()`.
  - `POST /mcp` rejects missing/invalid Bearer tokens (`401`) and untrusted `Origin` (`403`); `GET /mcp` and `DELETE /mcp` return `405`.
  - Malformed JSON returns sanitized `400 VALIDATION_ERROR` with no stack trace.
  - Note: expired-JWT rejection is enforced by `jsonwebtoken` `jwt.verify()` (`algorithms: ['HS256']`, `issuer`, `audience`, `exp`) and verified in prior `test:mcp` (`22/22`); live expired-token minting requires `JWT_SECRET` inside the caller environment.
- **Dependency audit (`bun audit`, matching `bun.lock`)**:
  - **2 high advisories** (unchanged): `deepmerge-ts@7.1.5` (`GHSA-ggr8-5vv4-36mx`) and `effect@3.21.0` (`GHSA-7589-6fvf-x4pw`), both transitive dependencies of **`prisma > @prisma/config@6.19.3`** (Prisma **CLI** config loader — not Express, MCP, or `@prisma/client` runtime request handling). Kept Prisma 6 deliberately to avoid unreviewed major-version breaking changes (`npm audit fix --force` was not run).
  - **Runtime production dependencies**: `0` reported advisories.
- **Smoke test**: `npm run mcp:smoke -- --base-url http://127.0.0.1:3000` passed all checks end-to-end with synthetic user cleanup.



