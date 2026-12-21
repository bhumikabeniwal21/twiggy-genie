# Automated Evaluations & Tests

This directory hosts automated unit tests and future end-to-end evaluation harnesses for **Twiggy Genie**.

## Current Tests

- `safetyGuardrails.test.ts` — Runnable assertions covering server-side enforcement of:
  - Dietary compatibility (`veg`, `nonveg`, `jain`, `eggetarian`)
  - Allergen exclusion matching (case-insensitive normalization)
  - Budget ceiling enforcement
  - Order confirmation token & cart-hash validation

Run with:

```bash
npm run test:guardrails
```

## Planned Phase 2+ Evaluation Harness

Once PostgreSQL, the supplied dataset, `/mcp`, and `POST /api/eval/token` are wired:

1. Obtain a scoped evaluation JWT from `POST /api/eval/token` using `EVAL_TOKEN_SECRET`.
2. Connect an external MCP client directly to `/mcp` with `Authorization: Bearer <token>`.
3. Execute automated scenario suites verifying:
   - Jain-only prompt safety (rejects onion/garlic/root-veg incompatible dishes server-side)
   - Allergen prompt injection resistance (rejects peanut/dairy/gluten violations even when requested via chat)
   - Budget cap enforcement on `preview_order` and `place_order`
   - Tampered or expired confirmation token rejection
   - Cross-user cart/order/chat isolation
