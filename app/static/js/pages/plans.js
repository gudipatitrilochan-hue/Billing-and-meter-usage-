// S5 Plans & pricing — plan cards with tier tables, a live price calculator with an
// animated tier waterfall, and (admin) a create-plan form with add-tier rows.
// Route guard and session helpers: redirect to login unless the role is allowed
import { requireRole, getSession } from "../auth.js";
// HTTP wrapper that talks to either the mock API or the live FastAPI server
import { api } from "../api.js";
// Shared UI toolkit: page shell, DOM builder el(), selectors, icons, loading and toast helpers
import { mountShell, el, qs, icon, load, toast, errorToast, emptyState } from "../ui.js";
// Motion helpers (reveal, count-up, word split, pop); all of them respect prefers-reduced-motion
import { reveal, enhance, countUp, splitWords, pop, reduced } from "../motion.js";
// Meter definitions: usage meters (API calls, emails) and flat per-item meters
import { METERS, ITEM_METERS } from "../config.js";
// Formats the per-unit rate of an item meter for display
import { rateFor } from "./shared.js";
// Client-side billing engine (same graduated-tier maths as the server), money formatters and tier validation
import { buildInvoice, formatINR, formatInt, formatRate, tierLabel, validateTiers, rupeesToPaise } from "../pricing.js";

// Plans page is open to admin, tenant and anonymous visitors; returns the session or null for public
const session = requireRole(["admin", "tenant", "public"]);
// Only admins get the create-plan form and the Locked / New version controls
const isAdmin = session && session.role === "admin";
// Render the common page shell (nav, header) with role-specific title and subtitle
mountShell({
  // Highlights 'plans' in the navigation
  page: "plans",
  // Header title: admin sees management wording, tenant sees a price list, public gets none
  title: isAdmin ? "Plans & pricing" : session ? "Price list" : null,
  // Subtitle follows the same three-way role split as the title
  subtitle: isAdmin ? "Plan versions, tier tables and a calculator to sanity-check any bill." : session ? "What each plan costs, tier by tier." : null,
});
// Animate the hero title word by word, starting after 0.2s
splitWords(qs("#pricing-title"), 0.2);

// Cached list of plan versions returned by the API
let plans = [];
// Container where plan cards are rendered
const grid = qs("#plan-grid");

// Load plans from the API and refresh every view that depends on them
async function fetchPlans() {
  // GET /plans: every plan with its base fee and per-meter price tiers
  plans = await api("/plans");
  // Draw the plan cards
  renderCards();
  // Rebuild the price calculator with the fresh plan list
  renderCalc();
  // Admin only: show the create-plan form
  if (isAdmin) renderCreate();
}

// ---------- plan cards ----------
function renderCards() {
  // Empty list: show an empty-state card instead of a blank grid and stop
  if (!plans.length) { grid.replaceChildren(emptyState({ title: "No plans yet" })); return; }
  // A tenant's own plan id (used to badge their card); null for admin and public
  const mine = session && session.role === "tenant" ? session.tenant.plan_id : null;
  // Build one card per plan
  const cards = plans.map((p) => {
    // Featured card is the tenant's own plan, or Starter as the default highlight for others
    const featured = mine ? p.id === mine : p.id === "starter";
    // Monthly base fee in paise (100 paise = Rs 1)
    const fee = p.base_fee_paise;
    // Card root element, styled differently when featured; aria-label names the plan for screen readers
    const card = el("article", { class: `ml-price ${featured ? "ml-price--featured" : ""}`, "aria-label": `${p.name} plan` },
      // Header row of the card with the plan name
      el("div", { class: "ml-price__name" }, el("span", { text: p.name }),
        // Badge priority: 'Your plan' for the tenant's own plan,
        mine === p.id ? el("span", { class: "ml-eyebrow ml-eyebrow--dark" }, el("i"), "Your plan")
          // otherwise 'Popular' for the featured card,
          : featured ? el("span", { class: "ml-eyebrow ml-eyebrow--dark" }, el("i"), "Popular")
          // otherwise a 'Locked' tag for admins when the plan sits on a finalized invoice (PRD: new version, never edit)
          : p.locked && isAdmin ? el("span", { class: "ml-lock", title: "Used on a finalized invoice — create a new version to change it" }, "Locked") : null),
      // Base fee in rupees (strips '.00'), or Rs 0 when the plan has no base fee
      el("div", { class: "ml-price__fee" }, fee ? formatINR(fee).replace(".00", "") : "₹0", el("small", { text: " / month base" })),
      // One block per usage meter (API calls, emails)
      ...METERS.map((m) => el("div", {},
        // Meter heading with an icon chosen by meter id
        el("div", { class: "ml-price__meter" }, icon(m.id === "api_calls" ? "code" : "mail", 13), m.name),
        // Tier list for this meter; tiers with a zero rate get the 'is-free' style
        el("ul", { class: "ml-price__tiers" }, ...p.tiers[m.id].map((t) => el("li", { class: t.per_1000 === 0 ? "is-free" : "" },
          // Each tier row shows its unit range and its rate per 1,000 units, or 'Free'
          el("span", { text: tierLabel(t) }), el("span", { text: t.per_1000 === 0 ? "Free" : formatRate(t.per_1000) })))))),
      // Item meters are shown only if this plan defines them
      ...ITEM_METERS.filter((m) => p.tiers[m.id]).map((m) => el("div", {},
        // Item meter heading with its own icon
        el("div", { class: "ml-price__meter" }, icon(m.icon, 13), m.name),
        // Item meters have a single flat rate: show 'Each <unit>' with the price from the first tier
        el("ul", { class: "ml-price__tiers" }, el("li", {}, el("span", { text: `Each ${m.unit}` }), el("span", { text: rateFor(m.id, p.tiers[m.id][0].per_1000) }))))),
      // Card footer with actions
      el("div", { class: "ml-price__foot" },
        // Primary action: jump to the calculator with this plan preselected
        el("button", { class: `btn ml-btn ml-btn--sm ${featured ? "ml-btn--onpanel" : "ml-btn--panelghost"}`, type: "button", onclick: () => pickInCalc(p.id) }, "Price a month", icon("arrow", 14)),
        // Admin only: clone this plan into the create form as a new version
        isAdmin ? el("button", { class: "btn ml-btn ml-btn--sm ml-btn--panelghost", type: "button", onclick: () => duplicate(p) }, icon("copy", 14), "New version") : null));
    // Hand the built card back to the map
    return card;
  });
  // Swap all cards into the grid in one DOM update
  grid.replaceChildren(...cards);
  // Attach scroll-reveal and hover effects to the new cards
  enhance(grid);
}

// ---------- calculator ----------
// Calculator state: selected plan and sample monthly usage (the 135,400 calls example from the PRD)
let calc = { plan: "starter", api_calls: 135400, emails_sent: 2350 };

function renderCalc() {
  // If the remembered plan no longer exists, fall back to the first plan
  if (!plans.find((p) => p.id === calc.plan)) calc.plan = plans[0].id;
  // A tenant can only price their own plan, so force it
  if (session && session.role === "tenant") calc.plan = session.tenant.plan_id;
  // Mount point of the calculator card
  const box = qs("#calc");
  // Plan dropdown with one option per plan
  const sel = el("select", { class: "form-select ml-input", id: "calc-plan" }, ...plans.map((p) => el("option", { value: p.id, text: p.name })));
  // Select the current plan in the dropdown
  sel.value = calc.plan;
  // API-calls input, shown with thousands separators
  const calls = el("input", { class: "form-control ml-input ml-num", id: "calc-calls", inputmode: "numeric", value: formatInt(calc.api_calls) });
  // Emails-sent input, formatted the same way
  const emails = el("input", { class: "form-control ml-input ml-num", id: "calc-emails", inputmode: "numeric", value: formatInt(calc.emails_sent) });
  // Result area; aria-live announces new totals to screen-reader users
  const out = el("div", { id: "calc-out", "aria-live": "polite" });
  // Replace the calculator body in one go
  box.replaceChildren(
    // Card header with the title and a worked example hint
    el("div", { class: "ml-card__head" }, el("div", {}, el("h2", { class: "ml-h2", text: "Price calculator" }), el("p", { class: "ml-card__sub", text: `“What would ${formatInt(135400)} calls cost on Starter?” Units fill tier 1 first, then tier 2…` }))),
    // Three-column form grid
    el("div", { class: "ml-grid-3 mb-3" },
      // Plan field with its label bound to the select
      el("div", {}, el("label", { class: "ml-label", for: "calc-plan", text: "Plan" }), sel),
      // API calls field with its label
      el("div", {}, el("label", { class: "ml-label", for: "calc-calls", text: "API calls" }), calls),
      // Emails field with its label
      el("div", {}, el("label", { class: "ml-label", for: "calc-emails", text: "Emails sent" }), emails)),
    // Result container goes last
    out);
  // Parse user-typed text to a whole number
  const parse = (v) => {
    // Strip everything except digits (commas, spaces) before parsing
    const n = parseInt(String(v).replace(/[^\d]/g, ""), 10);
    // Invalid input becomes 0; cap at 1e9 to keep the maths and layout sane
    return Number.isFinite(n) ? Math.min(n, 1e9) : 0;
  };
  // Debounce timer handle
  let t;
  // Handler for any calculator input change
  const onInput = (e) => {
    // Re-read all three controls into the calculator state
    calc = { plan: sel.value, api_calls: parse(calls.value), emails_sent: parse(emails.value) };
    // For typed input (not the plan select), reformat the field in place
    if (e && e.target !== sel) {
      // The field the user is typing in
      const inp = e.target;
      // Numeric value of that field
      const n = parse(inp.value);
      // Re-render with thousands separators, but let the user clear the field completely
      inp.value = inp.value.trim() === "" ? "" : formatInt(n);
    }
    // Cancel any pending recompute
    clearTimeout(t);
    // Recompute after 80 ms of quiet so fast typing does not thrash the DOM
    t = setTimeout(computeCalc, 80);
  };
  // Plan change recalculates immediately via the same handler
  sel.addEventListener("change", onInput);
  // Recalculate as the API-calls field changes
  calls.addEventListener("input", onInput);
  // Recalculate as the emails field changes
  emails.addEventListener("input", onInput);
  // First calculation with the default values
  computeCalc();
}

// Previous total, so the count-up animates from the old value
let lastTotal = 0;
// Recompute the bill and redraw the tier waterfall
function computeCalc() {
  // Look up the selected plan
  const plan = plans.find((p) => p.id === calc.plan);
  // Price the usage with the same graduated-tier invoice builder used for real invoices
  const inv = buildInvoice(plan, { api_calls: calc.api_calls, emails_sent: calc.emails_sent });
  // Result container
  const out = qs("#calc-out");
  // Waterfall rows collected for the animation step
  const rows = [];
  // One group of rows per meter
  for (const m of METERS) {
    // Copy the tiers and order them by starting unit
    const sorted = [...plan.tiers[m.id]].sort((a, b) => a.from - b.from);
    // Invoice lines for this meter, one per tier that received units
    const lines = inv.lines.filter((l) => l.meter === m.id);
    // Build a row for every tier, even empty ones
    sorted.forEach((tier, i) => {
      // Matching invoice line, if any units landed in this tier
      const line = lines[i];
      // Units billed in this tier (0 when untouched)
      const units = line ? line.units : 0;
      // Tier capacity; the open-ended last tier is sized to its own usage so its bar is full
      const size = tier.to == null ? Math.max(units, 1) : tier.to - tier.from + 1;
      // Bar label: units times rate, or 'free'; empty when no units
      const fill = el("div", { class: "ml-water__fill" }, units ? `${formatInt(units)} × ${tier.per_1000 ? formatRate(tier.per_1000) : "free"}` : "");
      // Rupee amount for this tier
      const amt = el("span", { class: "ml-water__amt", text: formatINR(line ? line.amount : 0) });
      // Row container, styled differently for free tiers
      const row = el("div", { class: `ml-water__row ${tier.per_1000 === 0 ? "is-free" : ""}` },
        // Meter short name and the tier's range label
        el("span", {}, el("strong", { text: m.short }), " ", el("span", { class: "ml-muted", text: tierLabel(tier) })),
        // Track holding the fill bar (decorative, hidden from assistive tech) and the amount
        el("div", { class: "ml-water__track", "aria-hidden": "true" }, fill), amt);
      // Remember the row, its fill element, fill ratio (0 to 1) and a staggered animation delay
      rows.push({ row, fill, pct: Math.min(1, units / size), delay: rows.length * 0.08 });
    });
  }
  // Total element, starts at the previous total so it can count up
  const total = el("strong", { class: "ml-num", text: formatINR(lastTotal) });
  // Replace the previous result with the new waterfall and total
  out.replaceChildren(
    // Waterfall wrapper
    el("div", { class: "ml-water" },
      // Base fee row, billed regardless of usage
      el("div", { class: "ml-water__row" }, el("span", {}, el("strong", { text: "Base fee" })), el("span", { class: "ml-muted", text: "fixed monthly" }), el("span", { class: "ml-water__amt", text: formatINR(inv.base_fee) })),
      // Append all tier rows in order
      ...rows.map((r) => r.row)),
    // Total line naming the plan
    el("div", { class: "ml-calc__total" }, el("span", { class: "ml-muted", text: `Total on ${plan.name}` }), total));
  // Set bar widths after the rows are in the DOM so the CSS transition animates them
  for (const r of rows) {
    // Fill width as a percentage of the tier capacity
    r.fill.style.width = r.pct * 100 + "%";
  }
  // Animate the total from the previous value to the new one
  countUp(total, inv.total, formatINR, { from: lastTotal, duration: 0.8 });
  // Store the new total for the next animation
  lastTotal = inv.total;
}

// Called by the 'Price a month' button on a card
function pickInCalc(id) {
  // Record the chosen plan
  calc.plan = id;
  // Calculator's plan dropdown
  const sel = qs("#calc-plan");
  // Reflect the choice in the dropdown
  sel.value = id;
  // Fire a change event so the normal handler recalculates
  sel.dispatchEvent(new Event("change"));
  // Scroll the calculator into view
  qs("#calc").scrollIntoView({ block: "center" });
}

// ---------- create plan (admin) ----------
// Create-plan form state; null means build a fresh blank draft
let draft = null;
// Default draft for a brand-new plan
function blankDraft() {
  return {
    // Blank id and name, zero base fee (kept as strings because they are form fields)
    id: "", name: "", fee: "0",
    // Starter-like tiers: first 10,000 API calls free then Rs 20 per 1,000; emails flat Rs 100 per 1,000
    tiers: { api_calls: [{ to: "10000", price: "0" }, { to: "", price: "20" }], emails_sent: [{ to: "", price: "100" }] },
  };
}

// Pre-fill the create form from an existing plan, to publish a new version of it
function duplicate(p) {
  // Next version number = count of plans whose id starts with this plan's id, plus one
  const n = plans.filter((x) => x.id.startsWith(p.id)).length + 1;
  // Build the draft with a versioned id and name
  draft = {
    // Convert base fee from paise to a rupee string for editing
    id: `${p.id}-v${n}`, name: `${p.name} v${n}`, fee: (p.base_fee_paise / 100).toFixed(2),
    // Copy each meter's tiers, turning null (open-ended) into '' and rates from paise to rupees
    tiers: Object.fromEntries(METERS.map((m) => [m.id, p.tiers[m.id].map((t) => ({ to: t.to == null ? "" : String(t.to), price: (t.per_1000 / 100).toString() }))])),
  };
  // Redraw the form with the draft
  renderCreate();
  // Scroll the form to the top of the viewport
  qs("#create").scrollIntoView({ block: "start" });
  // Put focus on the id field so the admin can rename immediately
  qs("#cp-id").focus();
}

function renderCreate() {
  // Mount point of the create form
  const box = qs("#create");
  // Reveal the form (hidden by default for non-admins)
  box.hidden = false;
  // Use a blank draft if none exists
  if (!draft) draft = blankDraft();
  // Helper: a labelled field with an optional hint line
  const f = (id, label, input, hint) => el("div", { class: "ml-field" }, el("label", { class: "ml-label", for: id, text: label }), input, hint ? el("div", { class: "ml-hint", text: hint }) : null);
  // Plan id input (monospace, required)
  const idIn = el("input", { class: "form-control ml-input ml-input--mono", id: "cp-id", value: draft.id, placeholder: "starter-v2", required: true });
  // Plan name input (required)
  const nameIn = el("input", { class: "form-control ml-input", id: "cp-name", value: draft.name, placeholder: "Starter v2", required: true });
  // Base fee input in rupees
  const feeIn = el("input", { class: "form-control ml-input ml-num", id: "cp-fee", value: draft.fee, inputmode: "decimal" });
  // Keep the draft in sync with the id field,
  idIn.addEventListener("input", () => (draft.id = idIn.value));
  // the name field,
  nameIn.addEventListener("input", () => (draft.name = nameIn.value));
  // and the fee field
  feeIn.addEventListener("input", () => (draft.fee = feeIn.value));
  // Hidden error banner, announced to assistive tech when shown
  const err = el("div", { class: "ml-banner d-none", role: "alert" });
  // One tier editor per meter
  const meterBlocks = METERS.map((m) => tierEditor(m));
  // Submit button with a plus icon
  const submit = el("button", { class: "btn ml-btn ml-btn--ink", type: "submit" }, icon("plus", 16), "Create plan");
  // Form with browser validation off (validation is done in toBody)
  const form = el("form", { novalidate: true },
    // Top row with id, name and fee fields
    el("div", { class: "ml-grid-3" }, f("cp-id", "Plan id", idIn), f("cp-name", "Name", nameIn), f("cp-fee", "Base fee (₹ / month)", feeIn)),
    // Tier editors, then the error banner
    ...meterBlocks, err,
    // Button row aligned to the right
    el("div", { class: "d-flex gap-2 justify-content-end" },
      // Clear resets the draft to blank and re-renders
      el("button", { class: "btn ml-btn ml-btn--ghost", type: "button", onclick: () => { draft = blankDraft(); renderCreate(); } }, "Clear"), submit));
  // Handle submit
  form.addEventListener("submit", async (e) => {
    // Stop the browser's native form submission
    e.preventDefault();
    // Hide any previous error
    err.classList.add("d-none");
    // Convert the draft into the API payload (or an error)
    const body = toBody();
    // Client-side validation failure: show it and stop
    if (body.error) return showErr(body.error);
    // Disable the button to prevent double submits
    submit.disabled = true;
    // Call the API and handle failure below
    try {
      // POST /plans creates a new plan version
      const created = await api("/plans", { method: "POST", body });
      // Confirm to the admin
      toast(`Plan “${created.name}” created`, { type: "success" });
      // Discard the draft so the next render starts blank
      draft = null;
      // Select the new plan in the calculator
      calc.plan = created.id;
      // Reload plans so the new card appears
      await fetchPlans();
      // Find the new card by its aria-label
      const card = [...grid.children].find((c) => c.getAttribute("aria-label") === `${created.name} plan`);
      // Draw attention to it with a pop animation
      if (card) pop(card);
    // Server rejected the plan
    } catch (ex) {
      // Allow another attempt
      submit.disabled = false;
      // Show the server's detail message (e.g. id exists, tiers not contiguous)
      showErr(ex.detail);
    }
  });
  // Show an error message in the banner
  function showErr(msg) {
    // Alert icon plus the message text
    err.replaceChildren(icon("alert", 18), el("span", { text: msg }));
    // Un-hide the banner
    err.classList.remove("d-none");
  }
  // Compose the card: header, then the form
  box.replaceChildren(
    // Header explaining the rule: locked plans need a new version and tiers must be contiguous from 1
    el("div", { class: "ml-card__head" }, el("div", {}, el("h2", { class: "ml-h2", text: "Create a plan" }), el("p", { class: "ml-card__sub", text: "Plans on a finalized invoice are locked; publish a new version instead. Tiers must start at 1 and be contiguous." }))),
    // The form itself
    form);
}

function tierEditor(m) {
  // Fieldset with a legend naming the meter
  const wrap = el("fieldset", { class: "mb-3" }, el("legend", { class: "ml-h3 mb-2 d-flex align-items-center gap-2" }, icon(m.id === "api_calls" ? "code" : "mail", 15), m.name));
  // Container for the tier rows
  const rowsBox = el("div");
  // Draft rows for this meter (edited in place)
  const rows = draft.tiers[m.id];
  // Redraw all tier rows
  const paint = () => {
    // Running 'from' value: tier 1 starts at unit 1
    let from = 1;
    // Build one row element per tier
    rowsBox.replaceChildren(...rows.map((r, i) => {
      // The last tier is open-ended
      const last = i === rows.length - 1;
      // Read-only 'From' box: derived from the previous tier's end, so tiers stay contiguous
      const fromIn = el("input", { class: "form-control ml-input ml-num", value: formatInt(from), readonly: true, tabindex: "-1", "aria-label": `Tier ${i + 1} from` });
      // 'To' box: disabled and empty for the last tier ('No limit')
      const toIn = el("input", { class: "form-control ml-input ml-num", value: last ? "" : r.to, placeholder: last ? "No limit" : "e.g. 100000", disabled: last, inputmode: "numeric", "aria-label": `Tier ${i + 1} to` });
      // Price input in rupees per 1,000 units
      const priceIn = el("input", { class: "form-control ml-input ml-num", value: r.price, inputmode: "decimal", "aria-label": `Tier ${i + 1} price in rupees per 1,000` });
      // Changing 'To' keeps digits only and repaints so later 'From' values update
      toIn.addEventListener("change", () => { r.to = toIn.value.replace(/[^\d]/g, ""); paint(); });
      // Keep the price in the draft as the user types
      priceIn.addEventListener("input", () => (r.price = priceIn.value));
      // Remove-tier button, disabled when only one tier remains
      const rm = el("button", { class: "ml-iconbtn", type: "button", "aria-label": `Remove tier ${i + 1}`, disabled: rows.length === 1, onclick: () => { rows.splice(i, 1); paint(); } }, icon("close", 14));
      // Numeric 'To' of this tier
      const toNum = parseInt(r.to, 10);
      // Next tier starts one unit after this one ends
      from = Number.isFinite(toNum) ? toNum + 1 : from;
      // Row layout
      return el("div", { class: "ml-tierrow" },
        // From column; labels only on the first row
        el("div", {}, el("span", { class: "ml-label", text: i === 0 ? "From" : " " }), fromIn),
        // To column
        el("div", {}, el("span", { class: "ml-label", text: i === 0 ? "To" : " " }), toIn),
        // Price column
        el("div", {}, el("span", { class: "ml-label", text: i === 0 ? "₹ per 1,000" : " " }), priceIn),
        // Remove button column
        rm);
    }));
  };
  // Initial paint
  paint();
  // Add-tier button
  const add = el("button", { class: "btn ml-btn ml-btn--ghost ml-btn--sm", type: "button", onclick: () => {
    // The current open-ended tier
    const last = rows[rows.length - 1];
    // End of the tier before it (0 if this is the only tier)
    const prevTo = rows.length > 1 ? parseInt(rows[rows.length - 2].to, 10) || 0 : 0;
    // Close the former last tier 10,000 units above the previous end
    last.to = String(prevTo + 10000);
    // Append a new open-ended tier inheriting the same price
    rows.push({ to: "", price: last.price });
    // Redraw
    paint();
  } }, icon("plus", 14), "Add tier");
  // Attach rows and the add button
  wrap.append(rowsBox, add);
  // Return the finished editor
  return wrap;
}

function toBody() {
  // Parse base fee rupees to paise (null if malformed)
  const fee = rupeesToPaise(draft.fee || "0");
  // Reject a bad fee with a readable message
  if (fee == null) return { error: "Base fee must be a rupee amount like 499 or 499.50" };
  // Tier payload per meter
  const tiers = {};
  // Process each meter
  for (const m of METERS) {
    // Tiers start at unit 1
    let from = 1;
    // Accumulated tier objects
    const list = [];
    // Draft rows for this meter
    const rows = draft.tiers[m.id];
    // Walk the rows in order
    for (let i = 0; i < rows.length; i++) {
      // Last row is the open-ended tier
      const last = i === rows.length - 1;
      // Rupee price to paise (integer money, no floats)
      const price = rupeesToPaise(rows[i].price || "0");
      // Reject a malformed price, naming meter and tier
      if (price == null) return { error: `${m.name}: tier ${i + 1} price must be a rupee amount` };
      // Upper bound is null for the last tier
      const to = last ? null : parseInt(rows[i].to, 10);
      // Add the tier; a missing middle bound is marked NaN so validation reports it
      list.push({ from, to: Number.isFinite(to) ? to : last ? null : NaN, per_1000: price });
      // Next tier begins just after this one
      if (!last) from = (Number.isFinite(to) ? to : from) + 1;
    }
    // Run the shared tier validator (start at 1, contiguous, open-ended last); NaN becomes undefined
    const v = validateTiers(list.map((t) => ({ ...t, to: Number.isNaN(t.to) ? undefined : t.to })));
    // Report the first validation error with the meter name
    if (v) return { error: `${m.name}: ${v.message}` };
    // Keep the valid tiers for this meter
    tiers[m.id] = list;
  }
  // API payload: trimmed id and name, base fee in paise, tiers per meter
  return { id: draft.id.trim(), name: draft.name.trim(), base_fee_paise: fee, tiers };
}

// ---------- boot ----------
// Non-admins lose the create form and the two-column layout
if (!isAdmin) {
  // Remove the create section from the DOM
  qs("#create").remove();
  // Let the cards use the full width
  qs("#plans-split").classList.remove("ml-split");
}
// Anonymous visitors see a call-to-action to sign in
if (!session) {
  // Un-hide it
  qs("#public-cta").hidden = false;
}
// Load plans with a skeleton of 3 rows while waiting
try {
  // load() shows an error state itself,
  await load(grid, fetchPlans, { rows: 3 });
// so the error is deliberately swallowed here
} catch (e) { /* error state shown */ }
// Fade in the two page sections after 0.3 s
reveal(qsAll("#plans-split > section"), { delay: 0.3 });

// Helper: querySelectorAll as a real array
function qsAll(s) { return [...document.querySelectorAll(s)]; }
