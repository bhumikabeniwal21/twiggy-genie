import assert from 'node:assert/strict';
import {
  computeCartHash,
  evaluateCartSafety,
  evaluateDishSafety,
  verifyOrderConfirmation,
} from '../../server/guardrails/safetyPolicy.ts';

function run(): void {
  // 1. Jain user cannot order non-Jain veg dish
  const jainReject = evaluateDishSafety(
    { dietaryPreference: 'jain', allergens: [], defaultBudget: 500 },
    { id: 'd1', name: 'Sample Curry', dietaryType: 'veg', jainCompatible: false, allergens: [], price: 240, isAvailable: true },
  );
  assert.equal(jainReject.allowed, false);
  assert.ok(jainReject.violations.some((v) => v.code === 'JAIN_INCOMPATIBLE'));

  // 2. Eggetarian user can order veg and eggetarian, not nonveg
  const eggAllowsVeg = evaluateDishSafety(
    { dietaryPreference: 'eggetarian', allergens: [], defaultBudget: 500 },
    { id: 'd2', name: 'Sample Bowl', dietaryType: 'veg', jainCompatible: true, allergens: [], price: 180, isAvailable: true },
  );
  assert.equal(eggAllowsVeg.allowed, true);

  const eggRejectsNonVeg = evaluateDishSafety(
    { dietaryPreference: 'eggetarian', allergens: [], defaultBudget: 500 },
    { id: 'd3', name: 'Sample Roast', dietaryType: 'nonveg', jainCompatible: false, allergens: [], price: 320, isAvailable: true },
  );
  assert.equal(eggRejectsNonVeg.allowed, false);
  assert.ok(eggRejectsNonVeg.violations.some((v) => v.code === 'DIETARY_MISMATCH'));

  // 3. Allergen check is case-insensitive
  const allergenReject = evaluateDishSafety(
    { dietaryPreference: 'nonveg', allergens: ['Peanuts', 'Dairy'], defaultBudget: 800 },
    { id: 'd4', name: 'Sample Satay', dietaryType: 'veg', jainCompatible: false, allergens: ['peanut', 'soy'], price: 260, isAvailable: true },
  );
  assert.equal(allergenReject.allowed, false);
  assert.ok(allergenReject.violations.some((v) => v.code === 'ALLERGEN_CONFLICT'));

  // 4. Budget check enforced on cart total
  const cartBudgetCheck = evaluateCartSafety(
    { dietaryPreference: 'veg', allergens: [], defaultBudget: 400 },
    [
      {
        quantity: 2,
        dish: { id: 'd5', name: 'Sample Thali', dietaryType: 'veg', jainCompatible: true, allergens: [], price: 250, isAvailable: true },
      },
    ],
    50,
    25,
  );
  assert.equal(cartBudgetCheck.allowed, false);
  assert.ok(cartBudgetCheck.violations.some((v) => v.code === 'BUDGET_EXCEEDED'));

  // 5. Confirmation token & cart hash validation
  const cartHash = computeCartHash('user-1', 'rest-1', [{ dishId: 'd5', quantity: 2, unitPrice: 250 }]);
  const validConfirm = verifyOrderConfirmation({
    expectedCartHash: cartHash,
    storedCartHash: cartHash,
    expiresAt: new Date(Date.now() + 60_000),
    consumedAt: null,
    quotedTotal: 575,
    currentTotal: 575,
  });
  assert.equal(validConfirm.allowed, true);

  const staleConfirm = verifyOrderConfirmation({
    expectedCartHash: cartHash,
    storedCartHash: 'different-hash',
    expiresAt: new Date(Date.now() + 60_000),
    consumedAt: null,
    quotedTotal: 575,
    currentTotal: 575,
  });
  assert.equal(staleConfirm.allowed, false);
  assert.ok(staleConfirm.violations.some((v) => v.code === 'CONFIRMATION_CART_MISMATCH'));

  console.log('PASS: All server-side safety guardrail checks succeeded.');
}

run();
