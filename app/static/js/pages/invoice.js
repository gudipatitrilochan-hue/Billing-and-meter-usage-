// S7 Invoice detail — printable layout, line items, totals, status, timeline, lifecycle actions.
// Page guard: admins and tenant users may view an invoice.
import { requireRole } from "../auth.js";
// api() wraps fetch for the mock or live FastAPI server.
import { api } from "../api.js";
// Shared UI helpers: shell, DOM builder, pills, toasts, error/skeleton states, confirm dialog, URL params.
import { mountShell, el, qs, icon, statusPill, periodLabel, toast, errorToast, errorState, skeleton, confirmModal, param } from "../ui.js";
// Motion helpers: count-up, reveal, pop and confetti.
import { countUp, reveal, pop, confetti, enhance, reduced } from "../motion.js";
// Shared renderer for invoice line items with tier breakdown.
import { renderLines } from "./shared.js";
// Money formatter (paise to INR).
import { formatINR } from "../pricing.js";

// Guard returns the session so the page can tell admins from tenant users.
const session = requireRole(["admin", "tenant"]);
// Only admins get lifecycle actions.
const isAdmin = session.role === "admin";
// Invoice id from ?id=.
const id = param("id");
// Print button; the layout has print styles.
const printBtn = el("button", { class: "btn ml-btn ml-btn--ghost", type: "button", onclick: () => window.print() }, icon("printer", 16), "Print");
// Render the chrome; nav highlights Invoices for admins or Portal for tenants.
mountShell({ page: isAdmin ? "invoices" : "portal", title: "Invoice", subtitle: " ", actions: [printBtn] });
// Breadcrumb back to the right list for the role.
qs(".ml-pagehead").before(el("a", { class: "ml-crumb", href: isAdmin ? "invoices.html" : "portal.html#invoices" }, icon("back", 15), isAdmin ? "All invoices" : "My invoices"));

// Format an ISO timestamp as a short date and time.
const fmtDate = (iso) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
// Current invoice, set after loading.
let inv = null;

// Fetch the invoice and render.
async function loadInvoice() {
  // GET /invoices/{id}, URL-encoded (the API enforces tenant ownership).
  inv = await api(`/invoices/${encodeURIComponent(id || "")}`);
  // Draw with the intro animation.
  render(true);
}

// Draw the invoice sheet and side cards.
function render(first = false) {
  // Browser tab title.
  document.title = `${inv.number || "Draft invoice"} · MeterLedger`;
  // Heading shows the invoice number, or Draft before finalization.
  qs(".ml-h1").textContent = inv.number || "Draft invoice";
  // Subheading: tenant and billing month.
  qs(".ml-pagehead__sub").textContent = `${inv.tenant_name} · ${periodLabel(inv.period)}`;
  // Amount element; starts at 0 on first render for the count-up.
  const amount = el("strong", { class: "ml-num", text: formatINR(first ? 0 : inv.total_paise) });
  // Sum of usage line amounts in paise.
  const usedLines = inv.lines.reduce((s, l) => s + l.amount_paise, 0);
  // Printable invoice sheet.
  const sheet = el("article", { class: "ml-invoice__sheet", "aria-label": "Invoice" },
    // Sheet header with logo and number.
    el("header", { class: "ml-panel ml-invoice__head" },
      // Left block: logo and number.
      el("div", {},
        // Logo mark and wordmark.
        el("span", { class: "ml-logo" }, el("span", { class: "ml-logo__mark", "aria-hidden": "true" }, el("i"), el("i"), el("i")), el("span", { class: "ml-logo__word" }, "Meter", el("b", {}, "Ledger"))),
        // Invoice number, or a note that it is assigned on finalize.
        el("div", { class: "ml-invoice__no", text: inv.number || "DRAFT — number assigned on finalize" })),
      // Right block: amount due or paid, with status.
      el("div", { class: "ml-invoice__amount" }, el("span", { class: "ml-muted", text: inv.status === "paid" ? "Amount paid" : "Amount due" }), amount, el("div", { class: "mt-2" }, statusPill(inv.status)))),
    // Metadata list.
    el("dl", { class: "ml-invoice__meta" },
      // Tenant billed.
      el("div", {}, el("dt", { text: "Billed to" }), el("dd", { text: inv.tenant_name })),
      // Billing period.
      el("div", {}, el("dt", { text: "Period" }), el("dd", { text: periodLabel(inv.period) })),
      // Plan name.
      el("div", {}, el("dt", { text: "Plan" }), el("dd", { text: inv.plan_name })),
      // Currency: INR, no tax applied.
      el("div", {}, el("dt", { text: "Currency" }), el("dd", { text: "INR · no tax" }))),
    // Line-item table.
    el("div", { class: "ml-invoice__body" }, renderLines(inv)),
    // Totals block.
    el("div", { class: "ml-invoice__total" },
      // Base fee in paise as INR.
      el("div", {}, el("span", { text: "Base fee" }), el("strong", { class: "ml-num", text: formatINR(inv.base_fee_paise) })),
      // Usage charges (graduated tiers) as INR.
      el("div", {}, el("span", { text: "Usage" }), el("strong", { class: "ml-num", text: formatINR(usedLines) })),
      // Invoice total as INR.
      el("div", {}, el("span", { text: "Total" }), el("strong", { class: "ml-num", text: formatINR(inv.total_paise) }))));

  // Side column: actions and timeline.
  const side = el("aside", { class: "ml-invoice__side" }, actionsCard(), timelineCard());
  // Mount the sheet and side column.
  qs("#invoice").replaceChildren(el("div", { class: "ml-split" }, el("div", { class: "ml-invoice" }, sheet), side));
  // Add hover effects.
  enhance(qs("#invoice"));
  // First render only.
  if (first) {
    // Count the amount up to the total.
    countUp(amount, inv.total_paise, formatINR, { from: 0, duration: 1.4, delay: 0.2 });
    // Reveal the sheet and cards.
    reveal([sheet, ...side.children], { stagger: 0.1 });
    // Reveal the line rows.
    reveal(sheet.querySelectorAll("tbody tr"), { stagger: 0.05, delay: 0.3, y: 8 });
  }
  // For drafts, admins get a check that the draft still matches live usage.
  if (isAdmin && inv.status === "draft") checkStale();
  // Draw the timeline progress line.
  animateTimeline();
}

// Card with actions and an explanation for the invoice's state.
function actionsCard() {
  // Card shell; hidden when printing.
  const card = el("section", { class: "ml-card ml-noprint" }, el("h2", { class: "ml-h3 mb-2", text: "Actions" }));
  // Explanation text per status.
  const explain = {
    // Draft: can be regenerated; finalizing locks it, numbers it and closes the period to new events.
    draft: "Drafts can be regenerated any time. Finalizing locks the lines, assigns a number and closes the period for new events.",
    // Finalized: locked; pay or void.
    finalized: "Locked and numbered. Mark it paid when the money arrives, or void it to cancel.",
    // Paid: immutable.
    paid: "Paid — this invoice can no longer change.",
    // Void: shows the reason if given.
    void: `Voided${inv.void_reason ? `: “${inv.void_reason}”` : ""}. Generate a new draft for this period from the Invoices page.`,
  // Pick the text for the current status.
  }[inv.status];
  // Add the explanation.
  card.append(el("p", { class: "ml-hint mb-3", text: explain }));
  // Tenant users are read-only.
  if (!isAdmin) {
    // Tell tenants how to check their bill.
    card.append(el("p", { class: "ml-hint mb-0", text: "Questions about this bill? Each line shows the tier, units and rate so you can check it yourself." }));
    // No actions for tenants.
    return card;
  }
  // Row for buttons, with the slot id for the stale banner.
  const row = el("div", { class: "d-flex gap-2 flex-wrap", id: "stale-slot" });
  // Button factory calling act() with the action name.
  const b = (label, cls, action) => el("button", { class: `btn ml-btn ${cls}`, type: "button", onclick: (e) => act(action, e) }, label);
  // Drafts can be finalized.
  if (inv.status === "draft") row.append(b("Finalize invoice", "ml-btn--ink", "finalize"));
  // Finalized invoices can be marked paid or voided.
  if (inv.status === "finalized") row.append(b("Mark paid (mock)", "ml-btn--accent", "pay"), b("Void", "ml-btn--ghost", "void"));
  // Add the buttons.
  card.append(row);
  // Return the card.
  return card;
}

// Draw the timeline: drafted, finalized, then paid or voided.
function timelineCard() {
  // Steps with their time and completion state.
  const steps = [
    // Drafted: always done.
    { label: "Drafted", at: inv.created_at, done: true },
    // Finalized: done once finalized_at is set.
    { label: "Finalized", at: inv.finalized_at, done: !!inv.finalized_at },
    // Last step is Voided for void invoices, otherwise Paid.
    inv.status === "void" ? { label: "Voided", at: inv.voided_at, done: true, void: true } : { label: "Paid", at: inv.paid_at, done: !!inv.paid_at },
  ];
  // Progress bar line.
  const fill = el("span", { class: "ml-timeline__fill", "aria-hidden": "true" });
  // One list item per step with done/void classes.
  const list = el("ol", { class: "ml-timeline" }, fill, ...steps.map((s) => el("li", { class: `${s.done ? "is-done" : ""} ${s.void ? "is-void" : ""}` },
    // Dot, label and time (or Pending).
    el("span", { class: "ml-timeline__dot", "aria-hidden": "true" }), el("strong", { text: s.label }), el("span", { text: s.at ? fmtDate(s.at) : "Pending" }))));
  // Return the timeline card.
  return el("section", { class: "ml-card" }, el("h2", { class: "ml-h3 mb-3", text: "Timeline" }), list);
}

// Size the timeline's progress line to the last completed step.
function animateTimeline() {
  // Timeline list.
  const list = qs(".ml-timeline");
  // Nothing to do if it is not on the page.
  if (!list) return;
  // Completed steps.
  const done = [...list.querySelectorAll("li.is-done")];
  // The last completed step.
  const last = done[done.length - 1];
  // Line height reaches that step's dot (0 if none).
  const h = last ? last.offsetTop + 8 : 0;
  // Fill element.
  const fill = qs(".ml-timeline__fill", list);
  // Apply the computed height.
  fill.style.height = h + "px";
}

// Warn if a draft is out of date against live usage.
async function checkStale() {
  // Handle errors silently below.
  try {
    // GET the live estimate for this tenant and period.
    const est = await api("/usage/estimate", { query: { period: inv.period, tenant_id: inv.tenant_id } });
    // If the live total differs, usage changed after the draft was made.
    if (est.total_paise !== inv.total_paise) {
      // Slot for the buttons.
      const slot = qs("#stale-slot");
      // Insert a warning banner before the buttons.
      slot.before(el("div", { class: "ml-banner" }, icon("alert", 18), el("div", {}, el("strong", { text: "Usage changed since this draft. " }), `Live estimate is ${formatINR(est.total_paise)}. Regenerate before finalizing.`)));
      // Offer a Regenerate button.
      slot.append(el("button", { class: "btn ml-btn ml-btn--ghost", type: "button", onclick: regenerate }, icon("refresh", 15), "Regenerate draft"));
    }
  // The check is only advisory.
  } catch (e) { /* non-critical */ }
}

// Regenerate this tenant's draft from current usage.
async function regenerate() {
  // Handle errors below.
  try {
    // POST /invoices/generate for this period and tenant only.
    await api("/invoices/generate", { method: "POST", body: { period: inv.period, tenant_id: inv.tenant_id } });
    // Confirm with a toast.
    toast("Draft regenerated from current usage", { type: "success" });
    // Reload to show the new draft.
    await loadInvoice();
  // Show errors.
  } catch (e) { errorToast(e); }
}

// Run a lifecycle action: finalize, pay or void.
async function act(action, e) {
  // Request body for actions that need one.
  let body;
  // Voiding is permanent, so confirm.
  if (action === "void") {
    // Dialog explaining voiding is the only way to cancel a finalized invoice, capturing a reason.
    const reason = await confirmModal({ title: `Void ${inv.number}?`, message: "This cancels the invoice. Finalized invoices are never deleted; void is the only way to cancel one.", confirmLabel: "Void invoice", danger: true, input: { label: "Reason", placeholder: "e.g. wrong plan applied" } });
    // Cancelled or no reason: stop.
    if (!reason) return;
    // Send the reason.
    body = { reason };
  }
  // Payment uses a mock method (no real gateway).
  if (action === "pay") body = { method: "mock" };
  // Click position for the confetti origin.
  const x = e.clientX, y = e.clientY;
  // Handle errors below.
  try {
    // POST the transition; the response is the updated invoice.
    inv = await api(`/invoices/${inv.id}/${action}`, { method: "POST", body });
    // Redraw without the intro animation.
    render(false);
    // Pop the status pill.
    pop(qs(".ml-invoice__amount .ml-status"));
    // Paid: confetti and toast.
    if (action === "pay") { confetti(x, y, 48); toast(`${inv.number} marked paid`, { type: "success" }); }
    // Finalized: toast.
    else if (action === "finalize") toast(`Finalized as ${inv.number}`, { type: "success" });
    // Otherwise it was voided: toast.
    else toast(`${inv.number} voided`, { type: "info" });
  // Show errors.
  } catch (err) { errorToast(err); }
}

// Startup.
try {
  // Skeleton while loading.
  qs("#invoice").replaceChildren(skeleton(8));
  // Load and draw the invoice.
  await loadInvoice();
// Failure (404 or not your invoice, network).
} catch (e) {
  // Show an error state with reload.
  qs("#invoice").replaceChildren(errorState(e, () => location.reload()));
}
