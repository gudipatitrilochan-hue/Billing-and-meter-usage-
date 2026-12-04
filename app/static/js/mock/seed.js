// Deterministic demo data, mirroring what scripts/seed.py will create in the backend phase:
// 3 plans, 8 tenants, 3 months of events (two months ago, last month, this month to date).
// ShopKart's month from two months back equals PRD case C1 exactly (135,400 calls, 2,350 emails),
// and TinyBot's equals C2 (8,200 calls).

// Pricing engine used to compute each seeded invoice from plan and usage.
import { buildInvoice, tierLabel } from "../pricing.js";
// Shared config: currency code for the plans.
import { CONFIG } from "../config.js";

// Seeded PRNG (mulberry32) so every build produces identical demo data; returns floats in [0, 1).
export function mulberry32(seed) {
  // Coerce the seed to an unsigned 32-bit state.
  let a = seed >>> 0;
  // Each call to the returned function yields the next pseudo-random number.
  return function () {
    // Advance the state by the generator's constant, kept to 32 bits.
    a = (a + 0x6d2b79f5) >>> 0;
    // Work on a copy of the state.
    let t = a;
    // Mix the bits (first scrambling round).
    t = Math.imul(t ^ (t >>> 15), t | 1);
    // Mix the bits (second scrambling round).
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    // Fold to an unsigned 32-bit integer and scale into [0, 1).
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Billing period 'YYYY-MM' (UTC) that an epoch-millisecond timestamp belongs to.
export const periodOf = (ms) => new Date(ms).toISOString().slice(0, 7);
// Move a period forward or back by delta months, e.g. ('2026-01', -1) -> '2025-12'.
export function shiftPeriod(period, delta) {
  // Split 'YYYY-MM' into numeric year and month.
  const [y, m] = period.split("-").map(Number);
  // Date.UTC rolls over year boundaries; month index is zero-based, day 1.
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  // Format back to 'YYYY-MM'.
  return d.toISOString().slice(0, 7);
}
// Epoch milliseconds of 00:00 UTC on the first day of a period.
export function periodStart(period) {
  // Split the period into year and month.
  const [y, m] = period.split("-").map(Number);
  // UTC midnight on day 1 (month index is zero-based).
  return Date.UTC(y, m - 1, 1);
}
// Number of days in a period.
export function daysIn(period) {
  // Split the period into year and month.
  const [y, m] = period.split("-").map(Number);
  // Day 0 of the next month is the last day of this one; read its day number.
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

// SHA-256 hex digest; API keys are stored hashed, never in clear text.
export async function sha256(text) {
  // Hash the UTF-8 bytes with the browser's Web Crypto API.
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  // Convert bytes to a lowercase hex string, two digits per byte.
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// The 64 characters of the URL-safe alphabet used in tokens (A-Z, a-z, 0-9, '-', '_').
const URLSAFE = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
// Random URL-safe token like Python's secrets.token_urlsafe; a custom rnd gives reproducible tokens.
export function tokenUrlSafe(nBytes, rnd = Math.random) {
  // token_urlsafe(24) -> 32 chars
  // Base64 length: 4 characters per 3 bytes, so 24 bytes -> 32 characters.
  const len = Math.ceil((nBytes * 4) / 3);
  // Accumulates the token.
  let s = "";
  // Default path: use the browser's cryptographically secure generator when available.
  if (rnd === Math.random && crypto.getRandomValues) {
    // Fetch len random bytes.
    const arr = crypto.getRandomValues(new Uint8Array(len));
    // Keep 6 bits of each byte (0 to 63) to pick an alphabet character.
    for (const b of arr) s += URLSAFE[b & 63];
  // Seeded path (used for deterministic demo keys).
  } else {
    // Pick each character from the supplied random function.
    for (let i = 0; i < len; i++) s += URLSAFE[Math.floor(rnd() * 64)];
  }
  // Return the token.
  return s;
}

// The three price plans seeded into the demo (amounts in paise; 100 paise = Rs 1).
const PLANS = [
  {
    // Free plan: no base fee.
    id: "free", name: "Free", base_fee_paise: 0,
    // Graduated price tiers per meter; per_1000 is the price per 1,000 units in paise.
    tiers: {
      // First 10,000 calls free, then 2,500 paise per 1,000 calls.
      api_calls: [{ from: 1, to: 10000, per_1000: 0 }, { from: 10001, to: null, per_1000: 2500 }],
      // Every email costs 10,000 paise per 1,000 (flat single tier).
      emails_sent: [{ from: 1, to: null, per_1000: 10000 }],
      pdf_links: [{ from: 1, to: null, per_1000: 2000000 }], // ₹20 per PDF
    },
  },
  {
    // Starter plan: 49,900 paise base fee.
    id: "starter", name: "Starter", base_fee_paise: 49900,
    // Tiers per meter.
    tiers: {
      // Three graduated tiers for API calls.
      api_calls: [
        // Up to 10,000 calls: free.
        { from: 1, to: 10000, per_1000: 0 },
        // 10,001 to 100,000 calls: 2,000 paise per 1,000.
        { from: 10001, to: 100000, per_1000: 2000 },
        // Above 100,000 calls: 1,500 paise per 1,000.
        { from: 100001, to: null, per_1000: 1500 },
      ],
      // Flat 10,000 paise per 1,000 emails.
      emails_sent: [{ from: 1, to: null, per_1000: 10000 }],
      pdf_links: [{ from: 1, to: null, per_1000: 2000000 }], // ₹20 per PDF
    },
  },
  {
    // Growth plan: 199,900 paise base fee.
    id: "growth", name: "Growth", base_fee_paise: 199900,
    // Tiers per meter.
    tiers: {
      // Three graduated tiers for API calls.
      api_calls: [
        // Up to 50,000 calls: free.
        { from: 1, to: 50000, per_1000: 0 },
        // 50,001 to 500,000 calls: 1,200 paise per 1,000.
        { from: 50001, to: 500000, per_1000: 1200 },
        // Above 500,000 calls: 800 paise per 1,000.
        { from: 500001, to: null, per_1000: 800 },
      ],
      // First 5,000 emails free, then 8,000 paise per 1,000.
      emails_sent: [{ from: 1, to: 5000, per_1000: 0 }, { from: 5001, to: null, per_1000: 8000 }],
      pdf_links: [{ from: 1, to: null, per_1000: 2000000 }], // ₹20 per PDF
    },
  },
];

// [id, name, plan, eventPrefix, monthly api_calls, monthly emails]
const TENANTS = [
  // ShopKart on Starter; its two-months-ago totals are overridden by FIXED.
  ["t_shopkart", "ShopKart", "starter", "shk", 151200, 2900],
  // TinyBot on Free; no emails.
  ["t_tinybot", "TinyBot", "free", "tnb", 9600, 0],
  // PayNest on Growth: the heaviest API user.
  ["t_paynest", "PayNest", "growth", "pnt", 620000, 18400],
  // QuickCab on Starter.
  ["t_quickcab", "QuickCab", "starter", "qcb", 64000, 900],
  // MediMinder on Free, slightly over the free API allowance.
  ["t_mediminder", "MediMinder", "free", "mdm", 14500, 1200],
  // Lumen Labs on Growth.
  ["t_lumenlabs", "Lumen Labs", "growth", "lml", 410000, 7600],
  // Chaiwala Co on Starter.
  ["t_chaiwala", "Chaiwala Co", "starter", "chw", 98500, 4100],
  // FarmLink on Free, under the free API allowance.
  ["t_farmlink", "FarmLink", "free", "fml", 3100, 300],
];

// Fixed month totals that must match the PRD worked cases.
// Exact monthly usage for two tenants, keyed 'tenant|month offset'.
const FIXED = {
  // ShopKart two months ago: PRD case C1.
  "t_shopkart|-2": { api_calls: 135400, emails_sent: 2350 },
  // TinyBot two months ago: PRD case C2.
  "t_tinybot|-2": { api_calls: 8200, emails_sent: 0 },
};

/** Split `total` into `parts` integers that sum exactly, weighted. */
// Largest-remainder allocation: split total by weights into integers that sum exactly to total.
function allocate(total, weights) {
  // Sum of weights (1 if all zero, to avoid dividing by zero).
  const sum = weights.reduce((a, b) => a + b, 0) || 1;
  // Ideal fractional share for each weight.
  const raw = weights.map((w) => (total * w) / sum);
  // Round each share down.
  const out = raw.map(Math.floor);
  // Units lost to rounding down that must be handed back.
  let rest = total - out.reduce((a, b) => a + b, 0);
  // Indexes sorted by largest fractional part first.
  const order = raw.map((r, i) => [r - Math.floor(r), i]).sort((a, b) => b[0] - a[0]);
  // Give one extra unit to each of the largest remainders until none are left.
  for (let k = 0; rest > 0; k = (k + 1) % order.length, rest--) out[order[k][1]]++;
  // Return the integer allocation.
  return out;
}

// Build the full demo database, relative to 'now' so the current month is always populated.
export async function buildSeed(now = Date.now()) {
  // Fixed-seed random source for repeatable data.
  const rnd = mulberry32(20260901);
  // Current billing period.
  const current = periodOf(now);
  // Three months: two ago, last month and the current one.
  const months = [-2, -1, 0].map((d) => ({ delta: d, period: shiftPeriod(current, d) }));
  // Plans and tenants are dated 6 days before the oldest month starts.
  const created = periodStart(months[0].period) - 6 * 86400000;

  // Copy each plan with the configured currency, active flag and creation time.
  const plans = PLANS.map((p) => ({ ...p, currency: CONFIG.CURRENCY, active: 1, created_at: new Date(created).toISOString() }));
  // Tenant records.
  const tenants = [];
  // Plaintext demo keys by tenant id (only for the demo login screen).
  const demoKeys = {};
  // Create one tenant per row of TENANTS.
  for (const [id, name, plan_id] of TENANTS) {
    // Deterministic secret key built from the seeded random source.
    const raw = "ml_" + tokenUrlSafe(24, rnd);
    // Remember the plaintext key for the demo.
    demoKeys[id] = raw;
    // Store the tenant with key hash and display parts only.
    tenants.push({
      // Identity and plan.
      id, name, plan_id,
      // Only the SHA-256 hash of the key is stored.
      api_key_hash: await sha256(raw),
      // First 8 characters, for display.
      key_prefix: raw.slice(0, 8),
      // Last 4 characters, for display.
      key_last4: raw.slice(-4),
      // All tenants start active.
      status: "active",
      // Created within 3 days after the plan creation date.
      created_at: new Date(created + rnd() * 3 * 86400000).toISOString(),
    });
  }

  // events: [tenant_id, event_id, meter_id, quantity, occurred_ms, received_ms]
  // List of event rows.
  const events = [];
  // For every tenant, take the event prefix and monthly volumes.
  for (const [id, , , prefix, calls, emails] of TENANTS) {
    // Generate each of the three months.
    for (const { delta, period } of months) {
      // Days in the month.
      const days = daysIn(period);
      // Month start in ms.
      const start = periodStart(period);
      // True for the month in progress.
      const isCurrent = delta === 0;
      // Last day to generate: today for the current month, else the month's last day.
      const lastDay = isCurrent ? new Date(now).getUTCDate() : days;
      // Exact totals if this tenant/month is pinned by FIXED.
      const fixed = FIXED[`${id}|${delta}`];
      // Month-over-month growth of 6% per step plus about plus or minus 6% noise.
      const growth = 1 + delta * 0.06 + (rnd() - 0.5) * 0.12;
      // Fraction of the month elapsed; 1 for completed months.
      const progress = isCurrent ? (now - start) / (days * 86400000) : 1;
      // Monthly totals to produce per meter.
      const target = {
        // Pinned or scaled API calls.
        api_calls: fixed ? fixed.api_calls : Math.round(calls * growth * progress),
        // Pinned or scaled emails.
        emails_sent: fixed ? fixed.emails_sent : Math.round(emails * growth * progress),
      };
      // Per-tenant, per-month counter for unique event ids.
      let seq = 0;
      // Generate events for each billable meter.
      for (const meter of ["api_calls", "emails_sent"]) {
        // Nothing to generate when the target is zero.
        if (target[meter] <= 0) continue;
        // Relative daily weights.
        const weights = [];
        // One weight per day up to the last day.
        for (let d = 1; d <= lastDay; d++) {
          // Day of week (0 = Sunday).
          const dow = new Date(start + (d - 1) * 86400000).getUTCDay();
          // Weekends carry 62% of weekday traffic.
          const weekday = dow === 0 || dow === 6 ? 0.62 : 1;
          // Add 25% random variation per day.
          const w = weekday * (0.75 + rnd() * 0.5);
          // today only partially elapsed
          // Shrink today's weight by the elapsed fraction of the day (minimum 5%).
          weights.push(isCurrent && d === lastDay ? w * (((now - start) / 86400000) % 1 || 0.05) : w);
        }
        // Split the monthly target over days, exact in total.
        const daily = allocate(target[meter], weights);
        // Go through each day's quantity.
        daily.forEach((qty, i) => {
          // Skip days with no usage.
          if (qty <= 0) return;
          // Start of this day in ms.
          const dayStart = start + i * 86400000;
          // End of the window for event times; for today, one minute before now so nothing is in the future.
          const dayEnd = isCurrent && i === lastDay - 1 ? now - 60000 : dayStart + 86400000 - 1000;
          // Number of events that day: 1 to 4 by size, plus 0 or 1 extra.
          const pieces = Math.max(1, Math.min(4, Math.ceil(qty / 900)) + Math.floor(rnd() * 2));
          // Split the day's quantity across those events with random weights.
          const split = allocate(qty, Array.from({ length: pieces }, () => 0.4 + rnd()));
          // Random, sorted occurrence times within the day.
          const times = split.map(() => dayStart + rnd() * Math.max(1000, dayEnd - dayStart)).sort((a, b) => a - b);
          // Create one event per piece.
          split.forEach((q, k) => {
            // Skip empty pieces.
            if (q <= 0) return;
            // Next sequence number for the id.
            seq++;
            // Day as YYYY-MM-DD for the id.
            const day = new Date(dayStart).toISOString().slice(0, 10);
            // Occurrence time as whole ms.
            const occurred = Math.floor(times[k]);
            // Row: tenant, id 'prefix-date-seq', meter, quantity, occurred ms, received a little later.
            events.push([id, `${prefix}-${day}-${String(seq).padStart(4, "0")}`, meter, q, occurred, occurred + 200 + Math.floor(rnd() * 1800)]);
          });
        });
      }
    }
  }
  // Order events by received time, like an append-only ingest log.
  events.sort((a, b) => a[5] - b[5]);

  // Invoices for the two closed months.
  // Invoice records.
  const invoices = [];
  // Invoice counter per period for numbering.
  const numbers = {};
  // Running invoice id.
  let invoiceId = 0;
  // Only the two completed months get invoices; the current month stays open.
  for (const { delta, period } of months.slice(0, 2)) {
    // Generated at 03:00 UTC on the first day after the month ends.
    const genAt = periodStart(shiftPeriod(period, 1)) + 3600000 * 3;
    // Tenant order, used to stagger finalize times.
    const order = tenants.map((t) => t.id);
    // One invoice per tenant.
    for (const t of tenants) {
      // The tenant's plan.
      const plan = plans.find((p) => p.id === t.plan_id);
      // Usage totals to price (pdf_links is not seeded).
      const usage = { api_calls: 0, emails_sent: 0 };
      // Add the tenant's events that occurred in this period.
      for (const e of events) if (e[0] === t.id && periodOf(e[4]) === period) usage[e[2]] += e[3];
      // Price the usage with graduated tiers.
      const inv = buildInvoice(plan, usage);
      // Period key like 202607 for the invoice number.
      const key = period.replace("-", "");
      // Next sequence number within the period.
      numbers[key] = (numbers[key] || 0) + 1;
      // Finalized one day after generation, 10 minutes apart per tenant.
      const finalizedAt = genAt + 86400000 + order.indexOf(t.id) * 600000;
      // Last month's invoices for three tenants stay unpaid (finalized).
      const unpaid = delta === -1 && ["t_quickcab", "t_lumenlabs", "t_chaiwala"].includes(t.id);
      // Add the invoice.
      invoices.push({
        // Sequential id.
        id: ++invoiceId,
        // Number format INV-YYYYMM-NNNN.
        number: `INV-${key}-${String(numbers[key]).padStart(4, "0")}`,
        // Owner tenant.
        tenant_id: t.id,
        // Billing month.
        period,
        // Plan snapshot id.
        plan_id: plan.id,
        // Plan snapshot name.
        plan_name: plan.name,
        // Unpaid ones are finalized, the rest paid.
        status: unpaid ? "finalized" : "paid",
        // Base fee in paise.
        base_fee_paise: inv.base_fee,
        // Total in paise.
        total_paise: inv.total,
        // Draft creation time.
        created_at: new Date(genAt).toISOString(),
        // Finalization time.
        finalized_at: new Date(finalizedAt).toISOString(),
        // Paid 2 to 8 days after finalizing, or null if unpaid.
        paid_at: unpaid ? null : new Date(finalizedAt + (2 + rnd() * 6) * 86400000).toISOString(),
        // Not voided.
        voided_at: null,
        // No void reason.
        void_reason: null,
        // Mock payment method for paid ones.
        payment_method: unpaid ? null : "mock",
        // Line items, renamed to API field names.
        lines: inv.lines.map((l) => ({
          // Meter, tier label, units, price per 1,000 and amount in paise.
          meter_id: l.meter, tier_label: l.tier, units: l.units, price_per_1000_paise: l.per_1000, amount_paise: l.amount,
        })),
      });
    }
  }

  // The database object that is stored and served by the mock API.
  return {
    // Schema version; the loader reseeds if it differs.
    version: 2,
    // When the seed was built.
    seeded_at: new Date(now).toISOString(),
    // Meter catalogue: id, name, unit and aggregation.
    meters: [
      // API calls, summed.
      { id: "api_calls", name: "API calls", unit: "call", aggregation: "sum" },
      // Emails sent, summed.
      { id: "emails_sent", name: "Emails sent", unit: "email", aggregation: "sum" },
      // PDF links, summed.
      { id: "pdf_links", name: "PDF links", unit: "pdf", aggregation: "sum" },
    ],
    // Plans.
    plans,
    // Tenants.
    tenants,
    // Usage events.
    events,
    // Invoices.
    invoices,
    // No PDF uploads yet.
    pdfs: [],
    // Counters for new invoice ids and per-month invoice numbers.
    seq: { invoice: invoiceId, numbers },
    // Demo keys for the login screen.
    demoKeys,
  };
}

// Re-export tierLabel for modules that import it via the seed.
export { tierLabel };
