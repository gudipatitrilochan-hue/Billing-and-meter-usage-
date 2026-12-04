// S2 Overview — KPI cards, live revenue estimate, daily usage curve, recent events, top tenants.
// Page guard: only a signed-in admin may view the cross-tenant overview.
import { requireRole } from "../auth.js";
// api() wraps fetch for the mock or live FastAPI server and attaches the session credentials.
import { api } from "../api.js";
// Shared UI helpers: page shell, DOM builder el(), selectors, icons, loaders, toasts, period helpers.
import { mountShell, el, qs, icon, avatar, load, errorToast, periodLabel, currentPeriod, emptyState } from "../ui.js";
// Motion helpers: number count-up and staggered reveal (reduced-motion aware).
import { countUp, reveal, enhance, reduced } from "../motion.js";
// Money and integer formatters; amounts are paise (100 paise = Rs 1) until displayed.
import { formatINR, formatInt } from "../pricing.js";
// SVG area chart used for the daily usage curve.
import { areaChart } from "../charts.js";

// Redirect non-admins (e.g. tenant users) away before rendering anything.
requireRole(["admin"]);
// Render the common app chrome (sidebar, header) for the Overview page.
mountShell({
  // Highlights the Overview item in the nav.
  page: "overview",
  // Page heading text.
  title: "Overview",
  // Page subheading: explains that revenue is priced live from metered usage events.
  subtitle: "Usage and revenue across every tenant, priced live from metered events.",
  // Header action: shortcut link to the simulator to send test usage events.
  actions: [el("a", { class: "btn ml-btn ml-btn--ghost", href: "simulator.html" }, icon("bolt", 16), "Send events")],
});

// Current billing period as YYYY-MM; all overview figures are for this month.
const period = currentPeriod();
// Show a 'Live' badge with the human-readable month in the hero card.
qs("#hero-period").textContent = `Live · ${periodLabel(period)}`;

// Declarative KPI card definitions: which API field, how to format it, and the footnote text.
const KPIS = [
  // Events ingested today (count); footnote shows API calls metered this month.
  { id: "events_today", label: "Events today", icon: "bolt", fmt: formatInt, foot: (d) => `${formatInt(d.totals.api_calls)} calls this month` },
  // Tenants with activity; footnote compares with all tenants.
  { id: "active_tenants", label: "Active tenants", icon: "tenants", fmt: formatInt, foot: (d) => `of ${d.total_tenants} total` },
  // Estimated month revenue in paise: plan base fees plus graduated tier charges.
  { id: "estimated_revenue_paise", label: "Est. revenue this month", icon: "portal", fmt: formatINR, foot: () => "base fees + metered tiers" },
  // Open (unpaid finalized) invoices count; footnote shows the amount awaiting payment.
  { id: "open_invoices", label: "Open invoices", icon: "invoices", fmt: formatInt, foot: (d) => `${formatINR(d.open_invoices_paise)} awaiting payment` },
];

// Container for the KPI cards in the page HTML.
const kpiWrap = qs("#kpis");
// Lookup of each card's value/foot elements so refresh() can update them in place.
const kpiEls = {};
// Build one glass card per KPI definition.
for (const k of KPIS) {
  // Value element starts as a placeholder dash until data arrives.
  const value = el("div", { class: "ml-kpi__value", text: "—" });
  // Footnote element starts as a blank space to reserve its height (avoids layout shift).
  const foot = el("div", { class: "ml-kpi__foot", text: " " });
  // Remember the elements and definition by KPI id for later updates.
  kpiEls[k.id] = { value, foot, k };
  // Append the card: wrapper, then label row (icon + text), then value and footnote.
  kpiWrap.append(el("div", { class: "ml-glass" },
    // Label row with a small icon and the KPI name.
    el("div", { class: "ml-kpi__label" }, el("span", { class: "ml-kpi__icon" }, icon(k.icon, 14)), k.label), value, foot));
}

// Area chart instance, created on first refresh and updated afterwards.
let chart = null;
// True until the first refresh completes; selects longer intro animations.
let first = true;

// Fetch overview data and repaint the hero, KPIs, chart and ranking.
async function refresh() {
  // GET /overview for the current period (totals, daily usage, per-tenant estimates).
  const d = await api("/overview", { query: { period } });
  // Animate the hero revenue (paise, formatted as INR); longer duration on first load only.
  countUp(qs("#hero-revenue"), d.estimated_revenue_paise, formatINR, { duration: first ? 1.8 : 0.8 });
  // Update each KPI card from its definition.
  for (const { value, foot, k } of Object.values(kpiEls)) {
    // Count the value up to the field named by k.id, with an intro delay on first load.
    countUp(value, d[k.id], k.fmt, { duration: first ? 1.4 : 0.6, delay: first ? 0.2 : 0 });
    // Render the card footnote text from the same payload.
    foot.textContent = k.foot(d);
  }
  // Day of month in UTC; the daily series is UTC-based to match server bucketing.
  const today = new Date().getUTCDate();
  // Only chart days up to today so future days do not show as zero usage.
  const days = d.daily.slice(0, today);
  // Axis labels like '3 Dec', built from the ISO date in UTC to avoid timezone shifts.
  const labels = days.map((x) => new Date(x.day + "T00:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }));
  // Chart values: API calls per day.
  const values = days.map((x) => x.api_calls);
  // First refresh creates the chart; later refreshes update it in place.
  if (!chart) chart = areaChart(qs("#hero-chart"), labels, values, { label: "API calls" });
  // Reuse the existing chart instance with fresh data (no flicker).
  else chart.update(labels, values);
  // Repaint the top-tenants ranking list.
  renderRank(d.tenants);
  // Intro animation runs only once.
  if (first) {
    // Staggered fade-in of the KPI cards.
    reveal(kpiWrap.children, { stagger: 0.08, delay: 0.15 });
    // Attach hover/tilt effects to the new cards.
    enhance(kpiWrap);
  }
  // Subsequent refreshes (polling) skip the intro.
  first = false;
}

// Draw the top-tenants-by-estimated-revenue list with relative bars.
function renderRank(list) {
  // List element for the ranking.
  const rank = qs("#rank");
  // Largest estimate (min 1 to avoid dividing by zero) used to scale the bars.
  const max = Math.max(1, ...list.map((t) => t.estimate_paise));
  // Render the top 6 tenants, replacing the old list in one DOM operation.
  rank.replaceChildren(...list.slice(0, 6).map((t) => {
    // Bar fill element; its width is set below once the row exists.
    const bar = el("i");
    // One list item per tenant.
    const li = el("li", {},
      // Tenant avatar (initials).
      avatar(t.name),
      // Tenant name link to the tenant detail page; id is URL-encoded for safety.
      el("div", {}, el("a", { class: "ml-rank__name", href: `tenant.html?id=${encodeURIComponent(t.tenant_id)}`, text: t.name }),
        // Track holding the bar.
        el("div", { class: "ml-rank__bar" }, bar)),
      // Estimated revenue for the tenant, formatted as INR from paise.
      el("strong", { class: "ml-num", text: formatINR(t.estimate_paise) }));
    // Bar width as a percentage of the top tenant's estimate.
    bar.style.width = (t.estimate_paise / max) * 100 + "%";
    // Return the finished row for replaceChildren.
    return li;
  }));
}

// Keys (tenant_id + event_id) shown in the previous render, to highlight new rows.
let seen = new Set();
// Fill the 'recent events' table from the live feed.
async function refreshFeed(container) {
  // GET the 20 most recent usage events across tenants.
  const events = await api("/events/recent", { query: { limit: 20 } });
  // Nothing ingested yet: show a helpful empty state instead of a blank table.
  if (!events.length) {
    // Empty-state copy with a call to action to the simulator.
    container.replaceChildren(emptyState({ title: "No events yet this month", body: "Send one from the simulator or with the sample curl.", action: { label: "Open simulator", href: "simulator.html" } }));
    // Stop; no table to build.
    return;
  }
  // Only flag rows as new after the first render (otherwise everything would flash).
  const fresh = seen.size > 0;
  // Build one table row per event.
  const rows = events.map((e) => {
    // Events are unique per (tenant_id, event_id), so this pair identifies a row.
    const key = e.tenant_id + e.event_id;
    // Row gets the 'new' highlight class if it was not in the previous batch.
    const tr = el("tr", { class: fresh && !seen.has(key) ? "ml-newrow" : "" },
      // Tenant cell: avatar, tenant name (falls back to id), and the event id beneath it.
      el("td", { "data-label": "Tenant" }, el("div", { class: "ml-cell-name" }, avatar(e.tenant_name || e.tenant_id), el("div", {}, el("span", { text: e.tenant_name || e.tenant_id }), el("small", { text: e.event_id })))),
      // Meter cell: icon and label for the metered dimension (api_calls vs emails).
      el("td", { "data-label": "Meter" }, el("span", { class: "ml-meter-tag" }, icon(e.meter === "api_calls" ? "code" : "mail", 14), e.meter === "api_calls" ? "API calls" : "Emails")),
      // Quantity of units in the event, right-aligned.
      el("td", { class: "r ml-num", "data-label": "Quantity", text: formatInt(e.quantity) }),
      // Relative time since the event was received by the server.
      el("td", { class: "r ml-muted", "data-label": "Received", text: timeAgo(e.received_at) }));
    // Return the row for the table body.
    return tr;
  });
  // Remember the current batch for the next comparison.
  seen = new Set(events.map((e) => e.tenant_id + e.event_id));
  // Table is also rendered as stacked cards on small screens (data-label attributes).
  const table = el("table", { class: "ml-table ml-table--cards ml-feed" },
    // Column headers; scope=col is for screen readers.
    el("thead", {}, el("tr", {}, el("th", { scope: "col", text: "Tenant / event" }), el("th", { scope: "col", text: "Meter" }), el("th", { scope: "col", class: "r", text: "Quantity" }), el("th", { scope: "col", class: "r", text: "Received" }))),
    // Body with all event rows.
    el("tbody", {}, ...rows));
  // Swap the table in, inside a scrollable wrapper.
  container.replaceChildren(el("div", { class: "ml-tablewrap" }, table));
  // First paint: animate the rows in; later polls update silently.
  if (!fresh) reveal(rows, { stagger: 0.025, y: 10 });
}

// Format an ISO timestamp as a short relative time.
function timeAgo(iso) {
  // Seconds elapsed; clamped at 0 in case of clock skew between browser and server.
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  // Under a minute: seconds.
  if (s < 60) return `${Math.floor(s)}s ago`;
  // Under an hour: minutes.
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  // Under a day: hours.
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  // Older than a day: show a short calendar date instead.
  return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

// Container for the events feed.
const feed = qs("#feed");
// Initial load: errors are handled below.
try {
  // Load KPIs/chart and the feed in parallel; load() shows skeleton rows while the feed loads.
  await Promise.all([refresh(), load(feed, () => refreshFeed(feed), { rows: 6 })]);
// Any failure in the initial load lands here.
} catch (e) {
  // 401 means the session expired and the API layer already redirects; otherwise toast with a retry.
  if (e.status !== 401) errorToast(e, () => location.reload());
}

// Light polling keeps the console live without websockets.
// Re-run the data refreshes every 15 s.
setInterval(() => {
  // Skip polling while the tab is in the background to save requests.
  if (document.hidden) return;
  // Refresh KPIs and chart; ignore transient failures (the next tick retries).
  refresh().catch(() => {});
  // Refresh the events feed with the same tolerance.
  refreshFeed(feed).catch(() => {});
}, 15000);
