// S6 Invoices — month picker, one-click "Generate drafts", status filter, lifecycle actions,
// totals row and CSV export.
// Page guard: invoice management is admin-only.
import { requireRole } from "../auth.js";
// api() wraps fetch for the mock or live FastAPI server.
import { api } from "../api.js";
// Shared UI helpers: shell, DOM builder, chips, month picker, period math, toasts, modals, CSV download, URL params.
import { mountShell, el, qs, qsa, icon, avatar, load, statusPill, monthPicker, shiftPeriod, currentPeriod, periodLabel, toast, errorToast, emptyState, confirmModal, downloadText, param } from "../ui.js";
// Motion helpers: reveal, pop and confetti for lifecycle feedback.
import { reveal, pop, confetti, enhance, reduced } from "../motion.js";
// Money formatter (paise to INR).
import { formatINR } from "../pricing.js";

// Redirect non-admins.
requireRole(["admin"]);

// Start on ?period= if it is a valid YYYY-MM, otherwise the previous month (the one normally being billed).
const initial = /^\d{4}-\d{2}$/.test(param("period") || "") ? param("period") : shiftPeriod(currentPeriod(), -1);
// Month picker; changing it updates the URL (no history entry) and reloads.
const picker = monthPicker(initial, (p) => { period = p; history.replaceState(null, "", `?period=${p}`); refresh(true); });
// Generates draft invoices for the whole month.
const genBtn = el("button", { class: "btn ml-btn ml-btn--ink", type: "button" }, icon("refresh", 16), "Generate drafts");
// Exports the visible month as CSV.
const exportBtn = el("button", { class: "btn ml-btn ml-btn--ghost", type: "button" }, icon("download", 16), "Export CSV");
// Render the app chrome with the lifecycle description in the subheading.
mountShell({ page: "invoices", title: "Invoices", subtitle: "Draft → finalized → paid. Finalized invoices are locked and numbered.", actions: [picker.el, exportBtn, genBtn] });

// Current period.
let period = initial;
// Status filter chip: all, draft, finalized, paid, void.
let filter = "all";
// Invoices loaded for the period.
let invoices = [];
// Container the table is drawn into.
const box = qs("#invoices");

// Fetch the period's invoices and draw.
async function refresh(animate = false) {
  // GET /invoices for the period.
  invoices = await api("/invoices", { query: { period } });
  // Draw the table.
  render(animate);
}

// Count invoices per status for the chips.
function counts() {
  // Initialise counters for every status.
  const c = { all: invoices.length, draft: 0, finalized: 0, paid: 0, void: 0 };
  // Tally each invoice into its status bucket.
  for (const i of invoices) c[i.status]++;
  // Return the counts.
  return c;
}

// Draw the status filter chips with counts.
function renderChips() {
  // Current counts.
  const c = counts();
  // Chip container.
  const chips = qs("#status-chips");
  // One chip for each status.
  chips.replaceChildren(...["all", "draft", "finalized", "paid", "void"].map((s) =>
    // Chip button; aria-pressed exposes the selected state, click sets the filter.
    el("button", { class: `ml-chip ${filter === s ? "is-on" : ""}`, type: "button", "aria-pressed": String(filter === s), onclick: () => { filter = s; render(true); } },
      // Label (capitalised) and the count badge.
      s === "all" ? "All" : s[0].toUpperCase() + s.slice(1), el("span", { class: "ml-chip__n", text: String(c[s]) }))));
}

// Draw the chips and the invoices table.
function render(animate = false) {
  // Refresh the chips.
  renderChips();
  // Show the month name.
  qs("#period-label").textContent = periodLabel(period);
  // Filter the list by status.
  const list = invoices.filter((i) => filter === "all" || i.status === filter);
  // No invoices for the period.
  if (!invoices.length) {
    // Empty state explaining drafts can be regenerated until finalized.
    box.replaceChildren(emptyState({ title: `No invoices for ${periodLabel(period)}`, body: "Generate drafts to price every tenant's usage for this month. You can regenerate drafts as often as you like until you finalize.", action: { label: "Generate drafts", onClick: generate } }));
    // Fade in the empty state.
    reveal(box.children);
    // Done.
    return;
  }
  // Invoices exist, but none match the filter.
  if (!list.length) {
    // Tell the user to try another filter.
    box.replaceChildren(emptyState({ title: `No ${filter} invoices`, body: "Try another status filter." }));
    // Done.
    return;
  }
  // Build a row per invoice.
  const rows = list.map(row);
  // Total in paise for the listed invoices, optionally limited to some statuses.
  const sum = (st) => list.filter((i) => !st || st.includes(i.status)).reduce((s, i) => s + i.total_paise, 0);
  // Table, which becomes stacked cards on small screens.
  const table = el("table", { class: "ml-table ml-table--cards" },
    // Hidden caption for screen readers.
    el("caption", { class: "visually-hidden", text: `Invoices for ${periodLabel(period)}` }),
    // Headers; Total and action columns are right-aligned, Plan is hidden on medium screens.
    el("thead", {}, el("tr", {}, ...["Number", "Tenant", "Plan", "Total", "Status", ""].map((h, i) => el("th", { scope: "col", class: i === 3 || i === 5 ? "r" : i === 2 ? "ml-hide-md" : "", text: h })))),
    // Body rows.
    el("tbody", {}, ...rows),
    // Totals row.
    el("tfoot", {}, el("tr", {},
      // Label with invoice count, plus paid and open (finalized) totals.
      el("td", { colspan: "2", "data-label": "" }, `Totals · ${list.length} invoice${list.length === 1 ? "" : "s"}`, el("span", { class: "ms-2 ml-muted fw-normal", text: `(paid ${formatINR(sum(["paid"]))} · open ${formatINR(sum(["finalized"]))})` })),
      // Spacer cell for the Plan column.
      el("td", { class: "ml-hide-md", "data-label": "" }),
      // Grand total excluding void invoices (void ones are cancelled).
      el("td", { class: "r ml-num", "data-label": "Total (excl. void)", text: formatINR(list.filter((i) => i.status !== "void").reduce((s, i) => s + i.total_paise, 0)) }),
      // Spacer for status and actions.
      el("td", { colspan: "2", "data-label": "" }))));
  // Put the table in the page.
  box.replaceChildren(el("div", { class: "ml-tablewrap" }, table));
  // Animate rows when requested.
  if (animate) reveal(rows, { stagger: 0.03, y: 10 });
  // Apply hover effects.
  enhance(box);
}

// Build one table row for an invoice.
function row(inv) {
  // Link to the invoice detail page.
  const href = `invoice.html?id=${inv.id}`;
  // Cell that holds the lifecycle buttons.
  const actions = el("div", { class: "ml-actions" });
  // Button factory; stopPropagation keeps the row click from also navigating.
  const btn = (label, variant, fn) => el("button", { class: `btn ml-btn ml-btn--sm ${variant}`, type: "button", onclick: (e) => { e.stopPropagation(); fn(e); } }, label);
  // Drafts can be finalized.
  if (inv.status === "draft") actions.append(btn("Finalize", "ml-btn--ink", (e) => act(inv, "finalize", e)));
  // Finalized invoices can be marked paid or voided.
  if (inv.status === "finalized") actions.append(btn("Mark paid", "ml-btn--accent", (e) => act(inv, "pay", e)), btn("Void", "ml-btn--ghost", (e) => act(inv, "void", e)));
  // Paid or void invoices have no actions, so show an Open link.
  if (!actions.children.length) actions.append(el("a", { class: "btn ml-btn ml-btn--sm ml-btn--ghost", href, "aria-label": `Open invoice for ${inv.tenant_name}` }, "Open"));
  // Row; clicking anywhere except a link or button follows the invoice link.
  const tr = el("tr", { "data-id": inv.id, class: "is-link", onclick: (e) => { if (!e.target.closest("a,button")) qs("a.ml-rowlink", tr).click(); } },
    // Invoice number (or 'Draft' before one is assigned on finalize).
    el("td", { "data-label": "Number" }, el("a", { class: "ml-rowlink ml-mono", href, text: inv.number || "Draft" })),
    // Tenant with avatar.
    el("td", { "data-label": "Tenant" }, el("div", { class: "ml-cell-name" }, avatar(inv.tenant_name), el("span", { text: inv.tenant_name }))),
    // Plan name.
    el("td", { "data-label": "Plan", class: "ml-muted ml-hide-md", text: inv.plan_name }),
    // Total in INR from paise.
    el("td", { class: "r ml-num", "data-label": "Total" }, el("strong", { text: formatINR(inv.total_paise) })),
    // Status pill.
    el("td", { "data-label": "Status" }, statusPill(inv.status)),
    // Action buttons.
    el("td", { class: "r", "data-label": "" }, actions));
  // Return the row.
  return tr;
}

// Run a lifecycle action: finalize, pay or void.
async function act(inv, action, e) {
  // Request body, filled only for actions that need one.
  let body;
  // Voiding is permanent, so ask for confirmation and a reason.
  if (action === "void") {
    // Dialog stating the consequence and capturing the reason.
    const reason = await confirmModal({ title: `Void ${inv.number}?`, message: "Voiding cancels the invoice permanently. The period can then be regenerated as a new draft.", confirmLabel: "Void invoice", danger: true, input: { label: "Reason", placeholder: "e.g. billed on the wrong plan" } });
    // No reason or cancelled: do nothing.
    if (!reason) return;
    // Send the reason with the void request.
    body = { reason };
  }
  // Payment is recorded with a mock method (no real gateway).
  if (action === "pay") body = { method: "mock" };
  // Click position, used as the confetti origin after the await.
  const x = e.clientX, y = e.clientY;
  // Handle API errors below.
  try {
    // POST the transition to /invoices/{id}/{action}.
    const updated = await api(`/invoices/${inv.id}/${action}`, { method: "POST", body });
    // Merge the server's updated invoice into the local copy.
    Object.assign(inv, updated);
    // Find the existing row.
    const old = qs(`tr[data-id="${inv.id}"]`);
    // Build a replacement row from the updated data.
    const fresh = row(inv);
    // Swap it in without redrawing the whole table.
    old.replaceWith(fresh);
    // Counts changed, so refresh the chips.
    renderChips();
    // Little pop animation on the new status pill.
    pop(qs(".ml-status", fresh));
    // Finalizing locks the period: new events for it are rejected.
    if (action === "finalize") toast(`Finalized as ${updated.number}. New events for ${periodLabel(inv.period)} are now rejected for ${inv.tenant_name}.`, { type: "success" });
    // Paying shows a toast and confetti.
    if (action === "pay") { toast(`${updated.number} marked paid`, { type: "success" }); confetti(x, y); }
    // Voiding shows an info toast.
    if (action === "void") toast(`${updated.number} voided`, { type: "info" });
  // Show the error from the server.
  } catch (err) { errorToast(err); }
}

// Generate (or regenerate) draft invoices for the period.
async function generate() {
  // Disable the button during the request.
  genBtn.disabled = true;
  // Save the original label nodes to restore later.
  const label = [...genBtn.childNodes];
  // Show a spinner and 'Generating…'.
  genBtn.replaceChildren(el("span", { class: "spinner-border spinner-border-sm", "aria-hidden": "true" }), "Generating…");
  // Handle API errors below.
  try {
    // POST /invoices/generate for the period.
    const r = await api("/invoices/generate", { method: "POST", body: { period } });
    // Summarise: created, updated and skipped (already finalized) counts.
    toast(`${r.created} created · ${r.updated} updated · ${r.skipped_finalized} already finalized`, { type: "success", title: `Drafts for ${periodLabel(period)}` });
    // Reload the list.
    await refresh(true);
  // Show errors.
  } catch (err) { errorToast(err); }
  // Re-enable the button.
  genBtn.disabled = false;
  // Restore the original label.
  genBtn.replaceChildren(...label);
}
// Wire the button to generate().
genBtn.addEventListener("click", generate);

// Export the loaded invoices to CSV.
exportBtn.addEventListener("click", () => {
  // Nothing to export.
  if (!invoices.length) return toast("Nothing to export for this month", { type: "info" });
  // CSV escaper: quote fields containing a comma, quote or newline and double embedded quotes (RFC 4180).
  const esc = (v) => /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v);
  // Header row.
  const lines = ["number,tenant_id,tenant,period,plan,status,total_inr,finalized_at,paid_at"];
  // One CSV row per invoice; total converted from paise to rupees with 2 decimals.
  for (const i of invoices) lines.push([i.number || "", i.tenant_id, i.tenant_name, i.period, i.plan_id, i.status, (i.total_paise / 100).toFixed(2), i.finalized_at || "", i.paid_at || ""].map(esc).join(","));
  // Download as invoices-<period>.csv with a trailing newline.
  downloadText(`invoices-${period}.csv`, lines.join("\n") + "\n");
  // Confirm with a toast.
  toast(`Exported ${invoices.length} invoices`, { type: "success" });
});

// Initial load with skeleton rows.
try {
  // load() shows the skeleton and runs refresh.
  await load(box, () => refresh(true), { rows: 8 });
// Error state already shown by load().
} catch (e) { /* error state shown */ }
