# Twiggy Genie — Hackathon Submission Checklist

Last updated: **Phase 10C (Production Deployment Preparation & Security Audit)**

## Core Requirements & Architecture
- [x] Three-layer separation: Commerce API (`server/`) · Authenticated Streamable HTTP MCP Server (`/mcp`) · Genie Web App (`src/`).
- [x] Exact 8 MCP tools: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`.
- [x] Mandatory `POST /api/eval/token` exact request/response contract returning real HS256 JWTs for isolated PostgreSQL users.
- [x] Self-scoped cleanup `DELETE /api/eval/session` restricted strictly to `isEvalUser: true`, `role: "eval"`, and `eval-*@eval.twiggy-genie.local`.
- [x] Original catalog intact: `120` restaurants, `3,000` dishes, `6` cities (`R001`–`R120`, `D0001`–`D3000`).
- [x] 15 database tables live in Neon PostgreSQL (`0001_init`–`0006_group_orders`).
- [x] `gemini-3.5-flash-lite` agent routes exclusively through `/mcp` with `place_order` structurally hidden from Gemini.

## Safety & Security Audit (Phase 10C)
- [x] Secret scan across source files and `tests/evals/results*` — **0 leaked secrets** (only `.env.example` placeholder matched).
- [x] Frontend storage check — Bearer JWT held strictly in JS memory (`localStorage` stores only non-sensitive per-user personalization toggle).
- [x] `trust proxy` enabled in `server.ts` and rate limiter switched to trusted `req.ip` (closes `X-Forwarded-For` spoofing).
- [x] Graceful shutdown stops order simulator and calls `disconnectDatabase()` (`prisma.$disconnect()`).
- [x] `GET /mcp` and `DELETE /mcp` return `405`; evil `Origin` returns `403`; missing/invalid Bearer returns `401`.
- [x] Security headers verified: `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), microphone=(self), geolocation=()`, `X-Powered-By` disabled.
- [x] Malformed JSON returns sanitized `400 VALIDATION_ERROR` with zero stack traces.
- [x] Dependency audit (`bun audit`) documented: 2 high transitive advisories in `prisma > @prisma/config` (`deepmerge-ts@7.1.5`, `effect@3.21.0`) — Prisma CLI-only, **not** `@prisma/client` runtime request handling.

## Evaluation & Verification Results
- [x] `npm run lint` (`tsc --noEmit`) — **Passed (0 errors)**
- [x] `npm run build` (`vite build`) — **Succeeded**
- [x] `npm run test:guardrails` — **Passed**
- [x] `npm run test:agent -- --deterministic-only` — **17 / 17 passed**
- [x] `npm run test:phase10a -- --live` — **18 / 18 passed** *(verified in Phase 10A)*
- [x] `npm run test:phase10b -- --live` — **17 / 17 passed** *(verified live in Phase 10B)*
- [x] `npm run mcp:smoke -- --base-url http://127.0.0.1:3000` — **All checks passed** (local live server)
- [x] Phase 9 official evaluation (`tests/evals/results/summary.json`) — **40 / 40 passed** (`0` violations, preserved untouched)
- [x] Phase 10A regression (`tests/evals/results_phase10a/summary.json`) — **4 / 4 passed** (`0` violations, preserved untouched)
- [x] Phase 10B regression (`tests/evals/results_phase10b/summary.json`) — **4 / 4 passed** (`0` violations, preserved untouched)
- [ ] Direct CLI `test:auth`, `test:commerce`, `test:security`, `test:mcp` re-run — *Skipped in this sandbox (CLI shell lacks `DATABASE_URL`; earlier verified totals intact: 13/13, 18/18, 36/36, 22/22).*

## Documentation & Packaging
- [x] `README.md` complete with architecture, setup, MCP docs, eval results, failure analysis, bonus features, and links.
- [x] `ARCHITECTURE.md` updated with all 15 tables and Phase 10B modules.
- [x] `SECURITY.md` updated with Phase 10C final audit and dependency findings.
- [x] `DEPLOYMENT.md` created with hosting guide, migration reconciliation, GitHub instructions, and cost notes.
- [x] `Dockerfile` and `.dockerignore` created.
- [x] `.gitignore` excludes `.env*` (keeping `.env.example`), `node_modules/`, `dist/`, `build/`.
- [x] Standalone external smoke test (`tests/evals/externalMcpSmoke.ts`, `npm run mcp:smoke`) verified locally.

## Manual Steps Remaining Before Final Submission
- [ ] Confirm hackathon rules permit committing `data/raw/twiggy_genie_v1/` (and `data/twiggy_genie_v1.zip`) before pushing to a **public** GitHub repository; add `data/` to `.gitignore` if redistribution is disallowed.
- [ ] Decide whether to generate/commit `package-lock.json` (`npm install --package-lock-only --legacy-peer-deps`) alongside `bun.lock`.
- [ ] Create the public GitHub repository and push (commands in [DEPLOYMENT.md](./DEPLOYMENT.md#7-publishing-to-github-manual-commands)), then add the repo URL to `README.md`.
- [x] Publish/deploy the app with `DATABASE_URL`, `JWT_SECRET`, and `GEMINI_API_KEY` set in secret manager (**https://twiggy-genie-1.ai.studio**).
- [x] Run `npm run mcp:smoke -- --base-url https://twiggy-genie-1.ai.studio` (**ALL CHECKS PASSED**; unauth probes `401`, `GET`/`DELETE /mcp` `405`, evil `Origin` `403`, weather `200`, synthetic users deleted).
- [x] Record the verified public App URL (`https://twiggy-genie-1.ai.studio`) and public MCP URL (`https://twiggy-genie-1.ai.studio/mcp`) in `README.md`.
- [ ] Sync updated docs and `server/health/routes.ts` (`phase-10c-production`) to your existing GitHub repository via the AI Studio GitHub panel (and re-publish once if you want the updated health label live).
- [ ] Run a manual **MCP Inspector** GUI check against `https://twiggy-genie-1.ai.studio/mcp` (not executed in this headless container).
- [ ] Reconcile `0006_group_orders` in `_prisma_migrations` from a local/CI terminal with `DATABASE_URL` exported (exact read-only verification steps in [DEPLOYMENT.md](./DEPLOYMENT.md#4-safe-database-migration-reconciliation-0006_group_orders)).
- [ ] Run a quick manual browser mic test for Phase 10A voice ordering (cannot be tested in headless sandbox).
