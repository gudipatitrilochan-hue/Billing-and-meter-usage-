// Pure pricing functions — a line-for-line mirror of app/pricing.py (PRD Section 10).
// All money is integer paise. Rounding: (units * price_per_1000 + 500) // 1000, per line.

// Number formatter with thousands separators (e.g. 1,000,000).
const intFmt = new Intl.NumberFormat("en-US");

// Human label for a tier: 'from to to' or 'from+' when open-ended.
export function tierLabel(t) {
  // to == null means open-ended; also catches undefined.
  return t.to == null ? `${intFmt.format(t.from)}+` : `${intFmt.format(t.from)} to ${intFmt.format(t.to)}`;
}

/** @returns {{tier:string, units:number, per_1000:number, amount:number}[]} */
// Graduated tier pricing: each unit is charged at the rate of the tier it falls in.
export function priceTiers(units, tiers) {
  // Order tiers by start so the walk goes from the first tier upward (copy keeps the input unchanged).
  const sorted = [...tiers].sort((a, b) => a.from - b.from);
  // Output rows, one per tier that has usage.
  const lines = [];
  // Units not yet assigned to a tier.
  let remaining = units;
  // Walk the tiers in order.
  for (const t of sorted) {
    // Stop once all units are priced.
    if (remaining <= 0) break;
    // Size of this tier; the open-ended last tier absorbs everything left.
    const size = t.to == null ? remaining : t.to - t.from + 1;
    // Units that land in this tier.
    const inTier = Math.min(remaining, size);
    // Amount in paise: round half up per line, (units * price_per_1000 + 500) // 1000, same as pricing.py.
    const amount = Math.floor((inTier * t.per_1000 + 500) / 1000);
    // Record one invoice line for this tier.
    lines.push({ tier: tierLabel(t), units: inTier, per_1000: t.per_1000, amount });
    // Subtract the priced units.
    remaining -= inTier;
  }
  // Return the per-tier lines.
  return lines;
}

// Build a full invoice (base fee + usage lines) for a plan and a usage map {meter: units}.
export function buildInvoice(plan, usage) {
  // Lines for all meters.
  const lines = [];
  // Price each meter that has usage data.
  for (const meter of Object.keys(usage)) {
    // Plan's tiers for this meter.
    const tiers = plan.tiers[meter];
    // Skip meters the plan has no tiers for.
    if (!tiers) continue;
    // Add the meter's tier lines, tagged with the meter id; missing usage counts as 0.
    for (const l of priceTiers(usage[meter] || 0, tiers)) lines.push({ ...l, meter });
  }
  // Total = monthly base fee + sum of line amounts, all in paise.
  const total = plan.base_fee_paise + lines.reduce((s, l) => s + l.amount, 0);
  // Return the invoice breakdown.
  return { base_fee: plan.base_fee_paise, lines, total };
}

/** Units included free for a meter (first tier priced 0), or 0 if none. */
// How many units are free: the first tier, if it has price 0 and an upper bound.
export function freeAllowance(tiers) {
  // No tiers: no allowance.
  if (!tiers || !tiers.length) return 0;
  // Find the first tier by start value.
  const first = [...tiers].sort((a, b) => a.from - b.from)[0];
  // Allowance is the first tier's upper bound when it is free; otherwise 0.
  return first.per_1000 === 0 && first.to != null ? first.to : 0;
}

/** Validate tiers per PRD rule 11. Returns null or {row, message}. */
// Check a tier table against the PRD rules; the first problem is reported with its row index.
export function validateTiers(tiers) {
  // Must be a non-empty array.
  if (!Array.isArray(tiers) || tiers.length === 0) return { row: 0, message: "At least one tier is required" };
  // Each tier must start exactly where the previous one ended + 1 (first starts at 1).
  let expectedFrom = 1;
  // Check each tier in order.
  for (let i = 0; i < tiers.length; i++) {
    // Current tier.
    const t = tiers[i];
    // Is this the final tier.
    const last = i === tiers.length - 1;
    // Start must equal the expected value (a gap or overlap otherwise); the return on the next line reports it.
    if (!Number.isInteger(t.from) || t.from !== expectedFrom)
      return { row: i, message: `Tier ${i + 1} must start at ${intFmt.format(expectedFrom)} (no gaps or overlaps)` };
    // Price must be a non-negative whole number of paise.
    if (!Number.isInteger(t.per_1000) || t.per_1000 < 0)
      return { row: i, message: `Tier ${i + 1} price must be a whole number of paise ≥ 0` };
    // The last tier must be open-ended (no upper bound).
    if (last) {
      // Error when the last tier has an upper bound.
      if (t.to != null) return { row: i, message: `Tier ${i + 1} is the last tier, so it must be open-ended` };
    // Non-final tiers need bounds.
    } else {
      // Only the last tier can be open-ended.
      if (t.to == null) return { row: i, message: `Only the last tier can be open-ended (tier ${i + 1})` };
      // Upper bound must be an integer not below the start.
      if (!Number.isInteger(t.to) || t.to < t.from)
        return { row: i, message: `Tier ${i + 1} must end at or after ${intFmt.format(t.from)}` };
      // Next tier must start right after this one ends.
      expectedFrom = t.to + 1;
    }
  }
  // No problems found.
  return null;
}

// ---------- Money formatting (UI only) ----------

/** 306500 -> "₹3,065.00" */
// Format paise as rupees, e.g. 306500 gives the rupee symbol, thousands separators and two decimals.
export function formatINR(paise) {
  // Remember the sign; format the magnitude.
  const neg = paise < 0;
  // Round to a whole number of paise and drop the sign.
  const abs = Math.abs(Math.round(paise));
  // Whole rupees (100 paise = Rs 1).
  const rupees = Math.floor(abs / 100);
  // Remaining paise padded to 2 digits.
  const p = String(abs % 100).padStart(2, "0");
  // Assemble sign (true minus), rupee symbol, rupees and paise.
  return `${neg ? "−" : ""}₹${intFmt.format(rupees)}.${p}`;
}

/** Rate per 1,000 in paise -> "₹20 / 1,000" (drops .00) */
// Format a per-1,000 rate, e.g. Rs 20 / 1,000.
export function formatRate(per1000) {
  // Format the paise amount as rupees.
  const s = formatINR(per1000);
  // Drop a trailing .00 for whole-rupee rates.
  return `${s.endsWith(".00") ? s.slice(0, -3) : s} / 1,000`;
}

/** "499.5" | "499" | "₹1,999.00" -> paise integer, using string math (no floats). */
// Parse user-typed rupees into integer paise without floating-point error.
export function rupeesToPaise(input) {
  // Strip the rupee sign, commas and spaces.
  const s = String(input).replace(/[₹,\s]/g, "");
  // Accept only digits with at most 2 decimal places; otherwise invalid (null).
  if (!/^\d+(\.\d{0,2})?$/.test(s)) return null;
  // Split into rupees and optional fraction.
  const [r, f = ""] = s.split(".");
  // rupees * 100 + paise, padding the fraction to 2 digits so '.5' means 50 paise.
  return parseInt(r, 10) * 100 + parseInt((f + "00").slice(0, 2), 10);
}

// Shorthand export for formatting counts with thousands separators.
export const formatInt = (n) => intFmt.format(n);
