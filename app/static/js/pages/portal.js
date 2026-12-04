// S9 Tenant portal — my usage this month (meters, free-tier bars, daily chart), my invoices,
// my API key (masked) and a sample curl.
// Role guard: only tenants may open the portal.
import { requireRole } from "../auth.js";
// API client.
import { api } from "../api.js";
// UI helpers.
import { mountShell, el, qs, icon, statusPill, load, errorToast, emptyState, periodLabel, currentPeriod, copyText } from "../ui.js";
// Motion helpers.
import { countUp, reveal, splitWords } from "../motion.js";
// Meter definitions.
import { METERS } from "../config.js";
// Free-tier bars and invoice table renderers.
import { renderMeterBars, renderLines } from "./shared.js";
// Money and count formatting.
import { formatINR, formatInt } from "../pricing.js";
// Daily usage bar chart.
import { barChart } from "../charts.js";

// Redirects away (and throws) unless signed in as a tenant; returns the session.
const session = requireRole(["tenant"]);
// Render the page shell with portal navigation.
mountShell({ page: "portal" });
// Current billing month.
const period = currentPeriod();
// Page state: tenant profile, plan, chart handle and selected meter.
let me, plan, chart = null, meter = "api_calls";

// Show the period label.
qs("#p-period").textContent = `Live · ${periodLabel(period)}`;

// Load and render the main content.
async function boot() {
  // Fetch the signed-in tenant (the key identifies the tenant).
  me = await api("/me");
  // The tenant's plan with price tiers.
  plan = me.tenant.plan;
  // Greeting.
  qs("#p-name").textContent = `Hi, ${me.tenant.name}`;
  // Heading animation hook.
  splitWords(qs("#p-name"), 0.15);
  // Explain the estimate: priced from received events, each counted once (idempotency).
  qs("#p-plan").textContent = `Estimate so far on the ${plan.name} plan — priced from every event we've received, each counted once.`;
  // Fetch usage and the running estimate in parallel.
  const [usage, estimate] = await Promise.all([api("/usage", { query: { period } }), api("/usage/estimate", { query: { period } })]);
  // Show estimated total in rupees from paise.
  countUp(qs("#p-total"), estimate.total_paise, formatINR, { from: 0, duration: 1.8 });

  // Alert banners collected while rendering meters.
  const banners = [];
  // Build a card per meter.
  qs("#p-meters").replaceChildren(...METERS.map((m) => {
    // Placeholder number.
    const v = el("strong", { class: "ml-num", text: "0" });
    // Set the usage figure.
    countUp(v, usage.meters[m.id], formatInt, { from: 0, delay: 0.2 });
    // Card with meter label and icon, the value and a free-tier bar.
    return el("div", { class: "ml-glass" },
      el("div", { class: "ml-kpi__label" }, el("span", { class: "ml-kpi__icon" }, icon(m.id === "api_calls" ? "code" : "mail", 14)), m.name),
      el("div", { class: "ml-kpi__value" }, v),
      el("div", { class: "mt-2" }, renderMeterBars(m.id, usage.meters[m.id], plan, banners, "tenant")));
  }));
  // Show any alert banners.
  qs("#p-banners").replaceChildren(...banners);
  // Reveal hook for cards.
  reveal([...banners, ...qs("#p-meters").children], { stagger: 0.1, delay: 0.2 });

  // Estimate table container.
  const lines = qs("#p-lines");
  // Insert the lines table and the total.
  lines.replaceChildren(renderLines(estimate), el("div", { class: "ml-estimate__total" }, el("span", { class: "ml-muted", text: "Total so far" }), el("strong", { class: "ml-num", text: formatINR(estimate.total_paise) })));

  // Show the masked key and curl example.
  renderKey();
  // Load the chart.
  await loadChart();
}

async function loadChart() {
  // Daily usage for the selected meter, trimmed to days up to today.
  const daily = (await api("/usage/daily", { query: { period, meter } })).slice(0, new Date().getUTCDate());
  // Chart labels: day of month without leading zeros.
  const labels = daily.map((d) => String(Number(d.day.slice(8))));
  // Chart values.
  const data = daily.map((d) => d.quantity);
  // Create the chart on first load.
  if (!chart) chart = barChart(qs("#p-chart"), labels, data, { highlight: data.length - 1 });
  // Otherwise update the existing chart.
  else chart.update(labels, data, data.length - 1);
}
// Meter chips switch the chart meter.
document.querySelectorAll("#p-chips .ml-chip").forEach((b) => b.addEventListener("click", () => {
  // Remember the clicked meter.
  meter = b.dataset.meter;
  // Mark the clicked chip as on (selected) and update aria-pressed.
  document.querySelectorAll("#p-chips .ml-chip").forEach((x) => { x.classList.toggle("is-on", x === b); x.setAttribute("aria-pressed", String(x === b)); });
  // Reload the chart, showing errors as toasts.
  loadChart().catch(errorToast);
}));

// Render the tenant's invoices into box.
async function loadInvoices(box) {
  // Fetch invoices (tenant scoped).
  const list = await api("/invoices");
  // Empty state when there are none.
  if (!list.length) { box.replaceChildren(emptyState({ title: "No invoices yet", body: "Your first invoice appears after the month closes." })); return; }
  // Link card per invoice.
  const cards = list.map((i) => el("a", { class: "ml-invcard", href: `invoice.html?id=${i.id}` },
    // Icon.
    el("span", { class: "ml-invcard__icon" }, icon("invoices", 18)),
    // Billing period and invoice number (or Draft).
    el("div", {}, el("span", { class: "fw-semibold", text: periodLabel(i.period) }), el("small", { text: i.number || "Draft" })),
    // Status pill.
    statusPill(i.status),
    // Total in rupees.
    el("strong", { text: formatINR(i.total_paise) })));
  // Put the cards in the container.
  box.replaceChildren(el("div", { class: "ml-invcards" }, ...cards));
  // Reveal hook for cards.
  reveal(cards, { stagger: 0.06 });
}

// Render the masked key and sample curl.
function renderKey() {
  // Masked key from the API (the full key never leaves the session).
  const masked = me.tenant.key_masked;
  // Show it.
  qs("#p-key").textContent = masked;
  // Copy button copies the real key from the session.
  qs("#p-copy-key").addEventListener("click", () => copyText(session.key, "API key copied"));
  // Base API URL.
  const base = location.origin + "/api";
  // Build a sample POST /events curl with a masked key, a sample event_id, today's date and the current time.
  const curl = `curl -X POST ${base}/events \\\n  -H "X-Api-Key: ${masked}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"event_id": "${me.tenant.id.replace(/^t_/, "").slice(0, 3)}-${new Date().toISOString().slice(0, 10)}-0001",\n       "meter": "api_calls", "quantity": 500,\n       "timestamp": "${new Date().toISOString().replace(/\.\d{3}Z$/, "Z")}"}'`;
  // The code block.
  const pre = qs("#p-curl");
  // Show it.
  pre.textContent = curl;
  // Copy button swaps in the full key.
  qs("#p-copy-curl").addEventListener("click", () => copyText(curl.replace(masked, session.key), "curl copied with your full key"));
}

// Top-level await: load the page before continuing.
try {
  // Load main content.
  await boot();
// A 401 means the session expired and is handled elsewhere.
} catch (e) {
  // Other errors: toast with a reload retry.
  if (e.status !== 401) errorToast(e, () => location.reload());
}
// Load invoices with a skeleton; errors are handled inside.
load(qs("#p-invoices"), () => loadInvoices(qs("#p-invoices")), { rows: 3 }).catch(() => {});
