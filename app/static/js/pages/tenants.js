// S3 Tenants — table with plan, this month's usage and estimate; search; New tenant (key shown once).
// Page guard: tenant management is admin-only.
import { requireRole } from "../auth.js";
// api() wraps fetch for the mock or live FastAPI server.
import { api } from "../api.js";
// Shared UI helpers: shell, DOM builder, avatars, status/plan badges, modal, clipboard, toasts.
import { mountShell, el, qs, icon, avatar, load, statusPill, planBadge, openModal, copyText, errorToast, emptyState, currentPeriod, periodLabel } from "../ui.js";
// Animation helpers: reveal, pop, enhance and confetti for the one-time key moment.
import { reveal, pop, enhance, confetti, reduced } from "../motion.js";
// Formatters and the free-allowance helper derived from the first (free) price tier.
import { formatINR, formatInt, freeAllowance } from "../pricing.js";

// Redirect anyone who is not an admin.
requireRole(["admin"]);

// Search box; aria-label gives it an accessible name since it has no visible label.
const search = el("input", { class: "form-control ml-input", type: "search", placeholder: "Search tenants…", "aria-label": "Search tenants", id: "tenant-search" });
// Primary action button that opens the New tenant modal.
const newBtn = el("button", { class: "btn ml-btn ml-btn--ink", type: "button" }, icon("plus", 16), "New tenant");
// Render the app chrome for the Tenants page.
mountShell({
  // Highlights Tenants in the nav.
  page: "tenants",
  // Page heading.
  title: "Tenants",
  // Subheading names the current billing month.
  subtitle: `Every customer company and what they've used in ${periodLabel(currentPeriod())}.`,
  // Header actions: search field and the New tenant button.
  actions: [el("label", { class: "ml-search" }, icon("search", 16), search), newBtn],
});

// Container the table is rendered into.
const box = qs("#tenants");
// All tenants with this month's usage, as returned by the API.
let tenants = [];
// Pricing plans, used for badges, allowances and the new-tenant plan menu.
let plans = [];

// Load tenants and plans together, then draw the table.
async function fetchAll() {
  // Parallel GET /tenants (with this month's usage and estimate) and GET /plans.
  [tenants, plans] = await Promise.all([api("/tenants", { query: { period: currentPeriod() } }), api("/plans")]);
  // Draw with the intro animation.
  render(true);
}

// Draw the table, filtered by the search text.
function render(animate = false) {
  // Normalised search term.
  const q = search.value.trim().toLowerCase();
  // Match on name, tenant id or plan id; an empty term matches all.
  const list = tenants.filter((t) => !q || t.name.toLowerCase().includes(q) || t.id.includes(q) || t.plan_id.includes(q));
  // Show 'x of y' while filtering, otherwise the total count.
  qs("#tenant-count").textContent = q ? `${list.length} of ${tenants.length}` : `${tenants.length} tenants`;
  // No tenants exist at all.
  if (!tenants.length) {
    // Empty state that offers to create the first tenant.
    box.replaceChildren(emptyState({ title: "No tenants yet", body: "Create the first customer company to issue it an API key.", action: { label: "New tenant", onClick: openNew } }));
    // Nothing more to draw.
    return;
  }
  // Tenants exist but the search filtered them all out.
  if (!list.length) {
    // Tell the user what was searched for.
    box.replaceChildren(emptyState({ title: "No matches", body: `Nothing matches "${search.value}".` }));
    // Stop.
    return;
  }
  // Build a row per visible tenant.
  const rows = list.map((t) => {
    // Find the tenant's plan to get its tier table.
    const plan = plans.find((p) => p.id === t.plan_id);
    // Free allowance = size of the free first tier of the API-calls meter (0 if unknown).
    const allowance = plan ? freeAllowance(plan.tiers.api_calls) : 0;
    // Flag tenants that have used 80% or more of the free calls, a heads-up before paid tiers start.
    const near = allowance && t.usage.api_calls >= allowance * 0.8;
    // Link target for the tenant detail page.
    const href = `tenant.html?id=${encodeURIComponent(t.id)}`;
    // Whole row is clickable, but clicks on the link itself are left to the browser.
    const tr = el("tr", { class: "is-link", onclick: (e) => { if (!e.target.closest("a")) qs("a", tr).click(); } },
      // Tenant cell: avatar, name link, id underneath.
      el("td", { "data-label": "" }, el("div", { class: "ml-cell-name" }, avatar(t.name),
        // Name link (also the keyboard-accessible target) and tenant id.
        el("div", {}, el("a", { class: "ml-rowlink", href, text: t.name }), el("small", { text: t.id })))),
      // Plan badge.
      el("td", { "data-label": "Plan" }, planBadge(t.plan_id, plans)),
      // API calls used this month, followed by an optional warning chip.
      el("td", { class: "r ml-num", "data-label": "API calls" }, formatInt(t.usage.api_calls),
        // Chip says 'over free' once past the allowance, otherwise '80%+'.
        near ? el("span", { class: "ms-2 ml-status ml-status--draft", title: `Past 80% of the ${formatInt(allowance)} free calls` }, el("i"), t.usage.api_calls > allowance ? "over free" : "80%+") : null),
      // Emails sent this month.
      el("td", { class: "r ml-num", "data-label": "Emails" }, formatInt(t.usage.emails_sent)),
      // Estimated charge so far, in paise formatted as INR.
      el("td", { class: "r ml-num", "data-label": "Estimate" }, el("strong", { text: formatINR(t.estimate_paise) })),
      // Tenant status pill (active or suspended).
      el("td", { "data-label": "Status" }, statusPill(t.status)));
    // Return the row.
    return tr;
  });
  // Sum of estimates for the visible tenants (paise).
  const total = list.reduce((s, t) => s + t.estimate_paise, 0);
  // Table; also stacks into cards on small screens.
  const table = el("table", { class: "ml-table ml-table--cards" },
    // Visually hidden caption for screen readers.
    el("caption", { class: "visually-hidden", text: "Tenants with usage this month" }),
    // Headers; numeric columns (indexes 2-4) are right-aligned.
    el("thead", {}, el("tr", {}, ...["Tenant", "Plan", "API calls", "Emails", "Estimate", "Status"].map((h, i) => el("th", { scope: "col", class: [2, 3, 4].includes(i) ? "r" : "", text: h })))),
    // Body with the tenant rows.
    el("tbody", {}, ...rows),
    // Footer row with the total estimate for visible tenants.
    el("tfoot", {}, el("tr", {}, el("td", { colspan: "4", "data-label": "", text: "Total estimate" }), el("td", { class: "r ml-num", "data-label": "Total", text: formatINR(total) }), el("td", { "data-label": "" }))));
  // Swap the table into the page inside a scroll wrapper.
  box.replaceChildren(el("div", { class: "ml-tablewrap" }, table));
  // Animate rows only when asked (initial load and search).
  if (animate) reveal(rows, { stagger: 0.035, y: 12 });
}

// Debounce timer id for the search box.
let t;
// Re-render 120 ms after typing stops to avoid redrawing on every keystroke.
search.addEventListener("input", () => { clearTimeout(t); t = setTimeout(() => render(true), 120); });

// ---------- New tenant ----------
// Derive a suggested tenant id from the company name.
function slug(name) {
  // Prefix t_, strip everything except a-z0-9, cap at 30 chars (ids are 3-40 chars of a-z0-9_).
  return "t_" + name.toLowerCase().replace(/[^a-z0-9]+/g, "").slice(0, 30);
}

// Open the New tenant modal.
function openNew() {
  // Company name input.
  const name = el("input", { class: "form-control ml-input", id: "nt-name", required: true, maxlength: "60", placeholder: "e.g. Acme SMS", autocomplete: "off" });
  // Tenant id input; pattern mirrors the server-side id rule.
  const id = el("input", { class: "form-control ml-input ml-input--mono", id: "nt-id", required: true, maxlength: "40", placeholder: "t_acmesms", pattern: "[a-z0-9_]{3,40}" });
  // Plan menu listing each plan with its monthly base fee in INR.
  const plan = el("select", { class: "form-select ml-input", id: "nt-plan" }, ...plans.map((p) => el("option", { value: p.id, text: `${p.name} — ${formatINR(p.base_fee_paise)} / month` })));
  // Default to the starter plan.
  plan.value = "starter";
  // Becomes true once the user edits the id by hand, so auto-suggestion stops.
  let idTouched = false;
  // Auto-fill the id from the name until the user touches the id field.
  name.addEventListener("input", () => { if (!idTouched) id.value = slug(name.value); });
  // Mark the id as manually edited.
  id.addEventListener("input", () => (idTouched = true));
  // Inline error area; role=alert makes screen readers announce it.
  const err = el("div", { class: "ml-hint text-danger", role: "alert" });
  // The form (native validation off; we validate in JS).
  const form = el("form", { novalidate: true, id: "nt-form" },
    // Company name field.
    el("div", { class: "ml-field" }, el("label", { class: "ml-label", for: "nt-name", text: "Company name" }), name),
    // Tenant id field with a format hint.
    el("div", { class: "ml-field" }, el("label", { class: "ml-label", for: "nt-id", text: "Tenant id" }), id, el("div", { class: "ml-hint", text: "Lowercase letters, digits and _. Used in URLs and exports." })),
    // Plan field.
    el("div", { class: "ml-field" }, el("label", { class: "ml-label", for: "nt-plan", text: "Pricing plan" }), plan),
    // Error message slot at the bottom of the form.
    err);
  // Submit button lives in the modal footer, linked to the form by id.
  const submit = el("button", { class: "btn ml-btn ml-btn--ink", type: "submit", form: "nt-form" }, "Create tenant");
  // Open the modal with the form and Cancel/Create buttons.
  const m = openModal({ title: "New tenant", body: form, footer: [el("button", { class: "btn ml-btn ml-btn--ghost", type: "button", "data-bs-dismiss": "modal" }, "Cancel"), submit] });
  // Handle form submission.
  form.addEventListener("submit", async (e) => {
    // Stop the browser's own form post.
    e.preventDefault();
    // Clear any previous error.
    err.textContent = "";
    // Require a non-empty name: mark invalid and focus it.
    if (!name.value.trim()) { name.classList.add("is-invalid"); name.focus(); return; }
    // Disable submit to prevent double-creating the tenant.
    submit.disabled = true;
    // Create the tenant.
    try {
      // POST /tenants with id, name and plan_id; the response includes the raw API key once.
      const created = await api("/tenants", { method: "POST", body: { id: id.value.trim(), name: name.value.trim(), plan_id: plan.value } });
      // Switch the modal to the show-key-once view.
      showKey(m, created);
      // Reload the list so the new tenant appears behind the modal.
      await fetchAll();
    // On failure (e.g. duplicate id) re-enable the form.
    } catch (ex) {
      // Allow the user to retry.
      submit.disabled = false;
      // Show the server's message, or a generic one.
      err.textContent = ex.detail || "Could not create tenant";
    }
  });
}

/** The raw key is shown exactly once (PRD FR-09); only its hash is stored. */
// Replace the modal content with the key display.
function showKey(m, created) {
  // Modal body to swap out.
  const body = m.body.querySelector(".modal-body");
  // Modal footer to swap out.
  const footer = m.body.querySelector(".modal-footer");
  // Retitle the modal with the new tenant's name.
  m.body.querySelector(".modal-title").textContent = `${created.name} is ready`;
  // Monospace box showing the raw key.
  const keyBox = el("div", { class: "ml-keybox", id: "new-key" }, created.api_key);
  // Copy button: on success it flips to 'Copied' and allows closing the dialog.
  const copy = el("button", { class: "btn ml-btn ml-btn--accent w-100 mt-3", type: "button", onclick: async () => {
    // Copy to clipboard; copyText returns true if it worked.
    if (await copyText(created.api_key, "API key copied")) { copy.replaceChildren(icon("check", 16), "Copied"); done.disabled = false; }
  // Button label with icon.
  } }, icon("copy", 16), "Copy API key");
  // Close button, disabled until the key has been copied (guards against losing it).
  const done = el("button", { class: "btn ml-btn ml-btn--ink", type: "button", "data-bs-dismiss": "modal", disabled: true }, "I've saved it");
  // Escape hatch for users who saved the key another way.
  const skip = el("button", { class: "btn ml-btn ml-btn--ghost", type: "button", onclick: () => (done.disabled = false) }, "Show done button");
  // Swap the body content.
  body.replaceChildren(
    // Warning banner: the key is not recoverable; the server keeps only its SHA-256 hash.
    el("div", { class: "ml-banner" }, icon("alert", 18), el("div", {}, el("strong", { text: "Copy this key now. " }), "It is shown once and never stored — MeterLedger keeps only its SHA-256 hash.")),
    // Key box and copy button.
    keyBox, copy);
  // Swap the footer buttons.
  footer.replaceChildren(skip, done);
  // Draw attention to the key box.
  pop(keyBox);
  // Position of the key box, used as the confetti origin.
  const r = keyBox.getBoundingClientRect();
  // Celebratory confetti burst from the key box.
  confetti(r.left + r.width / 2, r.top + 10, 30);
}

// Header button opens the New tenant modal.
newBtn.addEventListener("click", openNew);

// Initial load with a skeleton while fetching.
try {
  // load() shows skeleton rows (8) and runs fetchAll.
  await load(box, fetchAll, { rows: 8 });
// The error state is already displayed by load(); nothing more to do.
} catch (e) { /* error state already rendered */ }
// Add hover effects to the page's interactive elements.
enhance(document);
