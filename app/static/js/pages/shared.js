// Pieces shared by tenant detail, portal and invoice pages.
// DOM builder and icon helper.
import { el, icon } from "../ui.js";
// Reduced-motion flag (imported but unused here).
import { reduced } from "../motion.js";
// Money and tier formatting helpers.
import { formatINR, formatInt, formatRate, freeAllowance, tierLabel } from "../pricing.js";
// Meter definitions: metered (per 1,000) and per-item.
import { METERS, ITEM_METERS } from "../config.js";

// Display name for a meter id, falling back to the raw id.
const meterName = (id) => ([...METERS, ...ITEM_METERS].find((m) => m.id === id) || { name: id }).name;
// Look up a per-item meter (e.g. pdf_links) by id; undefined for metered ones.
const item = (id) => ITEM_METERS.find((m) => m.id === id);
// Icon name for a meter: its own icon, or code for API calls, mail otherwise.
export const meterIcon = (id) => (item(id) ? item(id).icon : id === "api_calls" ? "code" : "mail");
/** "₹20 / 1,000" for metered usage, "₹20 / PDF" for per-item meters. */
// Format a rate: per-item meters show paise as rupees per unit; metered show rupees per 1,000.
export const rateFor = (meterId, per1000) => (item(meterId) ? `${formatINR(per1000 / 1000).replace(".00", "")} / ${item(meterId).unit}` : formatRate(per1000));

/**
 * Free-tier progress bar for one meter. Pushes an 80% alert banner into `banners` when due.
 * @param {"admin"|"tenant"} voice
 */
// Render the free-tier usage bar for one meter; voice and tenantName shape the alert wording.
export function renderMeterBars(meterId, used, plan, banners = [], voice = "admin", tenantName = "This tenant") {
  // Price tiers for this meter (empty if none).
  const tiers = plan.tiers[meterId] || [];
  // Free units included, from the first zero-priced tier.
  const allowance = freeAllowance(tiers);
  // Tier the current usage falls in (open-ended last tier included), defaulting to the first tier.
  const current = [...tiers].sort((a, b) => a.from - b.from).find((t) => used >= t.from && (t.to == null || used <= t.to)) || tiers[0];
  // No free tier: skip the progress bar.
  if (!allowance) {
    // Show a hint that billing starts at the first unit, with the first tier's rate.
    return el("p", { class: "ml-hint mb-0" }, "No free tier on this meter — billed from the first unit at ", el("strong", { text: formatRate(tiers[0]?.per_1000 || 0) }), ".");
  }
  // Percentage of the free allowance used; may exceed 100.
  const pct = (used / allowance) * 100;
  // Inner fill element of the bar.
  const bar = el("div", { class: "ml-progress__bar" });
  // Progress bar wrapper: state class (over, warn at 80%+) and ARIA attributes for screen readers.
  const wrap = el("div", { class: `ml-progress ${pct > 100 ? "is-over" : pct >= 80 ? "is-warn" : ""}`, role: "progressbar", "aria-valuemin": "0", "aria-valuemax": String(allowance), "aria-valuenow": String(Math.min(used, allowance)), "aria-label": `${meterName(meterId)} free tier used` }, bar);
  // Fill width capped at 100%.
  bar.style.width = Math.min(100, pct) + "%";
  // Alert threshold: raise a banner from 80% of the free tier (PRD alert rule).
  if (pct >= 80) {
    // Wording: 'You have' for tenants, '<name> has' for admins.
    const who = voice === "tenant" ? "You have" : `${tenantName} has`;
    // Noun for the meter in the banner text.
    const noun = meterId === "api_calls" ? "API calls" : "emails";
    // Add a status banner with an alert icon and message to the shared banners list.
    banners.push(el("div", { class: "ml-banner", role: "status" }, icon("alert", 18),
      el("div", {}, el("strong", { text: pct > 100 ? `${who} used up the free ${noun}. ` : `${who} used ${Math.floor(pct)}% of the free ${noun}. ` }),
        pct > 100 ? `Extra units are billed at ${formatRate(current?.per_1000 || 0)} (${tierLabel(current)}).` : `${formatInt(allowance - used)} free units left this month.`)));
  }
  // Return the meter row: label, used/allowance figures, the bar and a footer line (tier info or percent).
  return el("div", { class: "ml-meterrow" },
    el("div", { class: "ml-meterrow__top" }, el("span", {}, "Free tier"), el("span", {}, el("strong", { text: formatInt(Math.min(used, allowance)) }), ` / ${formatInt(allowance)}`)),
    wrap,
    el("div", { class: "ml-hint mt-0" }, pct > 100 ? `Now in tier ${tierLabel(current)} at ${formatRate(current.per_1000)}` : `${Math.floor(pct)}% used`));
}

/** Invoice / estimate line table: base fee row + one row per tier (PRD S7). */
// Render the invoice or estimate lines table with the base fee row first.
export function renderLines({ lines, base_fee_paise }) {
  // Row list: base fee row, then one row per tier line; data-label drives the mobile card layout.
  const rows = [
    // Base fee row: no tier, units or rate; amount in rupees from paise.
    el("tr", {}, el("td", { "data-label": "Item" }, el("strong", { text: "Base fee" })), el("td", { "data-label": "Tier", class: "ml-muted", text: "—" }), el("td", { class: "r ml-num ml-muted", "data-label": "Units", text: "—" }), el("td", { class: "r ml-muted", "data-label": "Rate", text: "—" }), el("td", { class: "r ml-num", "data-label": "Amount", text: formatINR(base_fee_paise) })),
    // One row per usage line (meter, tier, units, rate, amount).
    ...lines.map((l) => el("tr", {},
      el("td", { "data-label": "Item" }, el("span", { class: "ml-meter-tag" }, icon(meterIcon(l.meter_id), 14), meterName(l.meter_id))),
      el("td", { "data-label": "Tier", text: l.tier_label }),
      el("td", { class: "r ml-num", "data-label": "Units", text: formatInt(l.units) }),
      el("td", { class: "r ml-num", "data-label": "Rate", text: rateFor(l.meter_id, l.price_per_1000_paise) }),
      el("td", { class: "r ml-num", "data-label": "Amount" }, el("strong", { text: formatINR(l.amount_paise) })))),
  ];
  // With no usage, add a single row explaining that only the base fee applies.
  if (!lines.length) rows.push(el("tr", {}, el("td", { colspan: "5", class: "ml-muted", "data-label": "", text: "No usage in this period — base fee only." })));
  // Wrap the table in a scroll container and build header, caption and body.
  return el("div", { class: "ml-tablewrap" }, el("table", { class: "ml-table ml-table--cards ml-lines" },
    el("caption", { class: "visually-hidden", text: "Invoice lines" }),
    el("thead", {}, el("tr", {}, el("th", { scope: "col", text: "Item" }), el("th", { scope: "col", text: "Tier" }), el("th", { scope: "col", class: "r", text: "Units" }), el("th", { scope: "col", class: "r", text: "Rate" }), el("th", { scope: "col", class: "r", text: "Amount" }))),
    el("tbody", {}, ...rows)));
}
