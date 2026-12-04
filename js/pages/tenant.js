// S4 Tenant detail — plan + change plan, month picker, meter totals, free-tier bars,
// daily usage chart, and the "estimate so far" invoice preview.
// Page guard: only admins reach the tenant detail page.
import { requireRole } from "../auth.js";
// api() wraps fetch for the mock or live FastAPI server.
import { api } from "../api.js";
// Shared UI helpers: shell, DOM builder, pills, month picker, toasts, error/skeleton states, URL params, confirm dialog.
import { mountShell, el, qs, icon, avatar, statusPill, monthPicker, currentPeriod, periodLabel, toast, errorToast, errorState, skeleton, param, confirmModal } from "../ui.js";
// Motion helpers: count-up numbers, staggered reveal, pop.
import { countUp, reveal, pop } from "../motion.js";
// METERS lists the billable meters (api_calls, emails) with display names.
import { METERS } from "../config.js";
// Shared renderers for per-meter free-tier bars and invoice/estimate line items.
import { renderMeterBars, renderLines } from "./shared.js";
// Money and integer formatters (amounts in paise).
import { formatINR, formatInt } from "../pricing.js";
// Bar chart for daily usage.
import { barChart } from "../charts.js";

// Redirect non-admins.
requireRole(["admin"]);
// Tenant id from the ?id= URL parameter.
const id = param("id");
// Month picker; changing month reloads the usage and estimate for that period.
const picker = monthPicker(currentPeriod(), (p) => loadMonth(p));
// Render the app chrome; the heading is filled in after the tenant loads.
mountShell({ page: "tenants", title: "Tenant", subtitle: " ", actions: [picker.el] });
// Add a 'back to all tenants' breadcrumb before the page heading.
qs(".ml-pagehead").before(el("a", { class: "ml-crumb", href: "tenants.html" }, icon("back", 15), "All tenants"));

// Loaded state: the tenant, all plans, and the tenant's current plan.
let tenant, plans, plan;
// Meter shown in the daily chart (toggled by chips).
let meter = "api_calls";
// Chart instance, created lazily.
let chart = null;
// Selected billing period (YYYY-MM).
let period = picker.value;

// Load the tenant and set up the header.
async function init() {
  // Missing ?id= is a user error; throw an Error carrying a readable detail.
  if (!id) throw Object.assign(new Error("No tenant id"), { detail: "No tenant id in the URL" });
  // Fetch the tenant and the plans in parallel (id is URL-encoded).
  [tenant, plans] = await Promise.all([api(`/tenants/${encodeURIComponent(id)}`), api("/plans")]);
  // Resolve the tenant's current plan object.
  plan = plans.find((p) => p.id === tenant.plan_id);
  // Set the browser tab title.
  document.title = `${tenant.name} · MeterLedger`;
  // Page heading element.
  const h1 = qs(".ml-h1");
  // Heading: avatar and tenant name.
  h1.replaceChildren(avatar(tenant.name), " ", tenant.name);
  // Lay the heading out as a flex row.
  h1.classList.add("d-flex", "align-items-center", "gap-2");
  // Subheading shows tenant id and the masked API key (the raw key is never retrievable).
  qs(".ml-pagehead__sub").textContent = `${tenant.id} · key ${tenant.key_masked}`;
  // Draw the plan/status controls.
  renderHead();
}

// Draw the status, plan and change-plan controls.
function renderHead() {
  // Plan menu with each plan's monthly base fee.
  const sel = el("select", { class: "form-select ml-input", id: "plan-select", "aria-label": "Plan" }, ...plans.map((p) => el("option", { value: p.id, text: `${p.name} · ${formatINR(p.base_fee_paise)}` })));
  // Preselect the current plan.
  sel.value = tenant.plan_id;
  // Change plan button, disabled until a different plan is chosen.
  const save = el("button", { class: "btn ml-btn ml-btn--ink ml-btn--sm", type: "button", disabled: true }, "Change plan");
  // Enable the button only when the selection differs from the current plan.
  sel.addEventListener("change", () => (save.disabled = sel.value === tenant.plan_id));
  // Save the plan change.
  save.addEventListener("click", async () => {
    // Disable while saving to prevent double submits.
    save.disabled = true;
    // Handle API errors below.
    try {
      // PATCH the tenant with the new plan_id; the response is the updated tenant.
      tenant = await api(`/tenants/${encodeURIComponent(tenant.id)}`, { method: "PATCH", body: { plan_id: sel.value } });
      // Refresh the cached plan object.
      plan = plans.find((p) => p.id === tenant.plan_id);
      // Tell the user the change applies to the next draft invoice, with no proration.
      toast(`${tenant.name} moved to ${plan.name}. The next draft uses it (no proration).`, { type: "success" });
      // Redraw the header with the new plan.
      renderHead();
      // Reload the usage and estimate under the new plan.
      loadMonth(period);
    // On error show a toast and re-enable the button.
    } catch (e) { errorToast(e); save.disabled = false; }
  });
  // Whether the tenant is currently suspended.
  const suspended = tenant.status === "suspended";
  // Toggle button: Suspend or Reactivate with matching style.
  const toggle = el("button", { class: `btn ml-btn ml-btn--sm ${suspended ? "ml-btn--accent" : "ml-btn--ghost"}`, type: "button" }, suspended ? "Reactivate" : "Suspend");
  // Handle suspend/reactivate.
  toggle.addEventListener("click", async () => {
    // Suspending is disruptive, so confirm first; reactivating needs no confirmation.
    if (!suspended) {
      // Explain the consequence: the tenant's API key gets 403 tenant_suspended.
      const ok = await confirmModal({ title: `Suspend ${tenant.name}?`, message: "Their API key will get 403 tenant_suspended on every request until you reactivate them.", confirmLabel: "Suspend", danger: true });
      // User cancelled.
      if (!ok) return;
    }
    // Apply the status change.
    try {
      // PATCH status to the opposite of the current value.
      tenant = await api(`/tenants/${encodeURIComponent(tenant.id)}`, { method: "PATCH", body: { status: suspended ? "active" : "suspended" } });
      // Confirm with a toast.
      toast(`${tenant.name} is now ${tenant.status}`, { type: "success" });
      // Redraw the header with the new status.
      renderHead();
    // Show the error, if any.
    } catch (e) { errorToast(e); }
  });
  // Header container.
  const head = qs("#tenant-head");
  // Rebuild the header with the stats and controls.
  head.replaceChildren(
    // Status stat.
    el("div", { class: "ml-stat" }, el("span", { class: "ml-stat__label", text: "Status" }), el("div", {}, statusPill(tenant.status))),
    // Current plan stat with base fee in INR per month.
    el("div", { class: "ml-stat" }, el("span", { class: "ml-stat__label", text: "Current plan" }), el("strong", { text: `${plan.name} — ${formatINR(plan.base_fee_paise)} / month` })),
    // Customer-since stat from the created_at date.
    el("div", { class: "ml-stat" }, el("span", { class: "ml-stat__label", text: "Customer since" }), el("strong", { text: new Date(tenant.created_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) })),
    // Controls: hidden label for accessibility, plan menu, save and suspend buttons.
    el("div", { class: "ml-planrow ms-auto" }, el("label", { class: "visually-hidden", for: "plan-select", text: "Plan" }), sel, save, toggle));
}

// Load usage, estimate and invoice for one month.
async function loadMonth(p) {
  // Record the selected period.
  period = p;
  // Whether the month is the current (in-progress) month.
  const isCurrent = p === currentPeriod();
  // Meter cards container.
  const meters = qs("#meters");
  // Estimate card container.
  const est = qs("#estimate");
  // Show skeleton placeholders while loading.
  meters.replaceChildren(skeleton(3));
  // Skeleton for the estimate card.
  est.replaceChildren(skeleton(5));
  // Handle load errors below.
  try {
    // Fetch usage, live estimate and invoices in parallel.
    const [usage, estimate, invoices] = await Promise.all([
      // Usage totals per meter for the period.
      api("/usage", { query: { period: p, tenant_id: tenant.id } }),
      // Priced estimate (base fee plus graduated tiers) for the period.
      api("/usage/estimate", { query: { period: p, tenant_id: tenant.id } }),
      // Invoices already generated for this tenant and period.
      api("/invoices", { query: { period: p, tenant_id: tenant.id } }),
    ]);
    // Draw the meter cards (banners only matter for the current month).
    renderMeters(usage.meters, isCurrent);
    // Use the non-void invoice for the month, if any (void ones are superseded).
    const inv = invoices.find((i) => i.status !== "void");
    // Draw the estimate or invoice snapshot.
    renderEstimate(estimate, inv, isCurrent);
    // Draw the daily usage chart.
    loadChart();
  // Show a retryable error state in place of the cards.
  } catch (e) {
    // Retry reloads the same month.
    meters.replaceChildren(errorState(e, () => loadMonth(p)));
    // Clear the estimate card.
    est.replaceChildren();
  }
}

// Draw one card per meter showing the total and the free-tier bars.
function renderMeters(m, isCurrent) {
  // Container for the meter cards.
  const box = qs("#meters");
  // Collects near-limit banners produced by the bar renderer.
  const banners = [];
  // Build a card for each configured meter.
  const cards = METERS.map((mt) => {
    // Big number, animated below.
    const value = el("div", { class: "ml-stat__value", text: "0" });
    // Card with a header and the bars.
    const card = el("div", { class: "ml-card" },
      // Header: meter icon, name and month, plus the value.
      el("div", { class: "ml-stat" }, el("span", { class: "ml-stat__label" }, icon(mt.id === "api_calls" ? "code" : "mail", 15), `${mt.name} · ${periodLabel(period)}`), value),
      // Tier bars for this meter against the tenant's plan.
      el("div", { class: "mt-3" }, renderMeterBars(mt.id, m[mt.id], plan, banners)));
    // Count up from 0 to the meter total.
    countUp(value, m[mt.id], formatInt, { from: 0 });
    // Return the card.
    return card;
  });
  // Two-column grid of cards.
  const wrap = el("div", { class: "ml-grid-2" }, ...cards);
  // Banners show only for the current month, above the grid.
  box.replaceChildren(...(isCurrent ? banners : []), wrap);
  // Animate banners and cards in.
  reveal([...banners, ...cards], { stagger: 0.08 });
}

// Draw either the finalized invoice snapshot or the live estimate.
function renderEstimate(estimate, inv, isCurrent) {
  // Estimate card container.
  const box = qs("#estimate");
  // Finalized (or paid) invoices are immutable snapshots; drafts are still live.
  const finalized = inv && inv.status !== "draft";
  // Pick the title for the invoice state.
  const title = finalized ? `Invoice ${inv.number}` : isCurrent ? "Estimate so far" : inv ? "Draft invoice" : "Estimate (not invoiced)";
  // Total element animated from 0.
  const total = el("strong", { class: "ml-num", text: formatINR(0) });
  // Card sections.
  const children = [
    // Card header with title and subtitle.
    el("div", { class: "ml-card__head" },
      // Subtitle: locked date for finalized invoices, otherwise a not-saved preview note.
      el("div", {}, el("h2", { class: "ml-h2", text: title }), el("p", { class: "ml-card__sub", text: finalized ? `Locked on ${new Date(inv.finalized_at).toLocaleDateString("en-GB")}. Lines are a snapshot.` : `Priced on ${estimate.plan_name}. Preview only — not saved.` })),
      // If an invoice exists, show its status and a link to the invoice page.
      inv ? el("div", { class: "d-flex align-items-center gap-2" }, statusPill(inv.status), el("a", { class: "btn ml-btn ml-btn--ghost ml-btn--sm", href: `invoice.html?id=${inv.id}` }, "Open", icon("arrow", 14))) : null),
    // Line items: from the invoice snapshot if finalized, else from the live estimate.
    renderLines(finalized ? { lines: inv.lines, base_fee_paise: inv.base_fee_paise } : estimate),
    // Total row.
    el("div", { class: "ml-estimate__total" }, el("span", { class: "ml-muted", text: finalized ? "Invoice total" : "Total so far" }), total),
  ];
  // Replace the card content.
  box.replaceChildren(...children);
  // Count up to the invoice or estimate total in paise.
  countUp(total, finalized ? inv.total_paise : estimate.total_paise, formatINR, { from: 0, duration: 1 });
  // Reveal the line-item rows.
  reveal(box.querySelectorAll("tbody tr"), { stagger: 0.04, y: 8 });
}

// Draw the daily usage chart for the chosen meter and period.
async function loadChart() {
  // GET daily usage per day for this tenant.
  const daily = await api("/usage/daily", { query: { period, meter, tenant_id: tenant.id } });
  // Whether the month is in progress.
  const isCurrent = period === currentPeriod();
  // Day of month in UTC.
  const today = new Date().getUTCDate();
  // For the current month, drop future days.
  const rows = isCurrent ? daily.slice(0, today) : daily;
  // Axis labels: day-of-month numbers.
  const labels = rows.map((d) => String(Number(d.day.slice(8))));
  // Bar values: units per day.
  const data = rows.map((d) => d.quantity);
  // Highlight today's bar (-1 for none).
  const hi = isCurrent ? rows.length - 1 : -1;
  // Create the chart on first call.
  if (!chart) chart = barChart(qs("#daily-chart"), labels, data, { highlight: hi });
  // Otherwise update in place.
  else chart.update(labels, data, hi);
  // Summary text: total units for the period and the busiest day.
  qs("#chart-total").textContent = `${formatInt(data.reduce((a, b) => a + b, 0))} ${meter === "api_calls" ? "calls" : "emails"} · peak ${formatInt(Math.max(0, ...data))}/day`;
}

// Wire the meter chips to switch which meter the chart shows.
document.querySelectorAll("#meter-chips .ml-chip").forEach((b) => b.addEventListener("click", () => {
  // Remember the chosen meter.
  meter = b.dataset.meter;
  // Mark the clicked chip active and set aria-pressed for accessibility.
  document.querySelectorAll("#meter-chips .ml-chip").forEach((x) => { x.classList.toggle("is-on", x === b); x.setAttribute("aria-pressed", String(x === b)); });
  // Redraw the chart; show a toast on failure.
  loadChart().catch(errorToast);
}));

// Startup sequence.
try {
  // Skeleton in the header while loading.
  qs("#tenant-head").replaceChildren(skeleton(2));
  // Load the tenant and plans.
  await init();
  // Load the selected month.
  await loadMonth(period);
// Startup failure (bad id, 404, network).
} catch (e) {
  // Show an error state with a reload button; normalise non-API errors into a detail message.
  qs("#tenant-body").replaceChildren(errorState(e.status ? e : { detail: e.detail || e.message }, () => location.reload()));
}
