// Run: node --test meterledger/frontend-tests/
// PRD Section 15 cases C1–C6 against the JS pricing mirror.
// node:test is Node's built-in test runner; no test framework dependency.
import { test } from "node:test";
// Strict assertion mode (strict equality and deep equality).
import assert from "node:assert/strict";
// The browser-side pricing mirror under test, in the same ES module form the pages load.
import { buildInvoice, priceTiers, formatINR, rupeesToPaise, validateTiers } from "../app/static/js/pricing.js";

// Starter plan fixture: Rs 499 base fee (49,900 paise) and its per-meter graduated tiers.
const starter = {
  base_fee_paise: 49900,
  tiers: {
    // API calls: first 10,000 free, then 2,000 paise per 1,000 up to 100,000, then 1,500 paise per 1,000 (to: null = no upper limit).
    api_calls: [{ from: 1, to: 10000, per_1000: 0 }, { from: 10001, to: 100000, per_1000: 2000 }, { from: 100001, to: null, per_1000: 1500 }],
    // Emails: a single open-ended tier at 10,000 paise (Rs 100) per 1,000.
    emails_sent: [{ from: 1, to: null, per_1000: 10000 }],
  },
};
// Free plan fixture: no base fee, and a flat 2,500 paise per 1,000 calls after the first 10,000.
const free = {
  base_fee_paise: 0,
  tiers: {
    // Free-plan API-call tiers.
    api_calls: [{ from: 1, to: 10000, per_1000: 0 }, { from: 10001, to: null, per_1000: 2500 }],
    // Same email tier as Starter.
    emails_sent: [{ from: 1, to: null, per_1000: 10000 }],
  },
};

// C1: ShopKart on Starter must total 306,500 paise.
test("C1 ShopKart Starter 135,400 calls + 2,350 emails = ₹3,065.00", () => {
  // Build the invoice from the plan and usage per meter.
  const inv = buildInvoice(starter, { api_calls: 135400, emails_sent: 2350 });
  // Total in paise.
  assert.equal(inv.total, 306500);
  // Formatted as rupees.
  assert.equal(formatINR(inv.total), "₹3,065.00");
  // Per-line amounts in paise: free tier, tier 2, tier 3, emails.
  assert.deepEqual(inv.lines.map((l) => l.amount), [0, 180000, 53100, 23500]);
  // Tier labels shown on the invoice, in order.
  assert.deepEqual(inv.lines.map((l) => l.tier), ["1 to 10,000", "10,001 to 100,000", "100,001+", "1+"]);
});
// C2: TinyBot on Free with 8,200 calls owes nothing.
test("C2 TinyBot Free 8,200 calls = ₹0.00", () => {
  // All usage is in the free tier, so the total is 0.
  assert.equal(buildInvoice(free, { api_calls: 8200, emails_sent: 0 }).total, 0);
});
// C3: usage exactly at 10,000 does not spill into tier 2.
test("C3 boundary exactly 10,000 → ₹499.00, no tier-2 line", () => {
  // Usage exactly on the tier boundary.
  const inv = buildInvoice(starter, { api_calls: 10000, emails_sent: 0 });
  // Only the base fee is charged.
  assert.equal(inv.total, 49900);
  // One line only, no tier-2 line.
  assert.equal(inv.lines.length, 1);
});
// C4: one unit into tier 3 rounds half up to 2 paise.
test("C4 100,001 calls → ₹2,299.02 (round half up)", () => {
  // Base fee plus tier 2 plus 2 paise for the single tier-3 unit.
  assert.equal(buildInvoice(starter, { api_calls: 100001, emails_sent: 0 }).total, 229902);
});
// C5: Free plan rounding, once per line.
test("C5 Free 12,345 calls → ₹58.63", () => {
  // 12,345 calls: 2,345 paid units.
  const inv = buildInvoice(free, { api_calls: 12345, emails_sent: 0 });
  // Total in paise.
  assert.equal(inv.total, 5863);
  // Rs 58.63 when formatted.
  assert.equal(formatINR(inv.total), "₹58.63");
});
// C6: after deduplication the usage is 500 + 300 = 800 calls, which stays within the free tier.
test("C6 dedupe 500+300 = 800 calls → ₹499.00", () => {
  // Only the Rs 499 base fee is charged.
  assert.equal(buildInvoice(starter, { api_calls: 800, emails_sent: 0 }).total, 49900);
});
// Helper functions: rupee parsing, tier pricing and tier validation.
test("helpers", () => {
  // A plain number of rupees becomes paise.
  assert.equal(rupeesToPaise("499"), 49900);
  // The rupee sign and thousands separators are accepted; decimals are converted to paise.
  assert.equal(rupeesToPaise("₹1,999.5"), 199950);
  // 0.1 rupees is 10 paise (checks floating-point safety).
  assert.equal(rupeesToPaise("0.1"), 10);
  // Non-numeric text yields null, not NaN.
  assert.equal(rupeesToPaise("abc"), null);
  // Zero usage produces no tier lines.
  assert.equal(priceTiers(0, starter.tiers.api_calls).length, 0);
  // A valid tier table returns null (no error).
  assert.equal(validateTiers(starter.tiers.api_calls), null);
  // A gap between tiers returns an error whose message says the next tier should start at 101.
  assert.match(validateTiers([{ from: 1, to: 100, per_1000: 0 }, { from: 102, to: null, per_1000: 5 }]).message, /start at 101/);
});
