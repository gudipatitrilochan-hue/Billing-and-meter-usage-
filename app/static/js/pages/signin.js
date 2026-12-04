// S1 Sign in — paste a tenant API key or the admin key; role comes from GET /me.
// Sign-in helpers and session reading.
import { signIn, getSession, homeFor } from "../auth.js";
// Demo keys, available only in mock mode.
import { getDemoKeys } from "../api.js";
// UI helpers shared by all pages.
import { mountBare, el, qs, toast, icon, param } from "../ui.js";
// Motion helpers (no-ops here).
import { splitWords, reveal, shake, navigate, reduced } from "../motion.js";

// Optional ?next= page to return to after sign-in.
const next = param("next");
// Existing session from this tab, if any.
const existing = getSession();
// Already signed in and no explicit target: skip this page and go home.
if (existing && !next) location.replace(homeFor(existing));

// Render the bare layout (no sidebar).
mountBare();
// Heading animation hook (plain text in this build).
splitWords(qs("#hero-title"), 0.35);
// Reveal hook for the hero, chips and card children (no-op in this build).
reveal([qs(".ml-auth__pitch"), ...document.querySelectorAll(".ml-auth__chips > *"), ...document.querySelectorAll(".ml-auth__card > *")], { delay: 0.25, stagger: 0.06 });

// ---- a still picture of the idea: one event, a retry that is skipped, a new event ----
// Block scope keeps the demo ticket variables local.
{
  // Container for the illustrative idempotency tickets.
  const stage = qs(".ml-auth__stage");
  // Three sample events showing idempotency: accepted, then a duplicate retry of the same event_id, then a new event.
  [
    // First delivery of event 0042 is accepted (201).
    { cls: "ok", code: "201 accepted", text: "shk-2026-09-14-0042 · 500 calls" },
    // Retry of the same event_id is acknowledged as a duplicate (200) and not stored again.
    { cls: "dup", code: "200 duplicate", text: "shk-2026-09-14-0042 · retry" },
    // A new event_id is accepted (201).
    { cls: "ok", code: "201 accepted", text: "shk-2026-09-14-0043 · 120 calls" },
  // Render each as a stacked ticket 52 px apart, with the status code in bold.
  ].forEach((s, i) => stage.append(el("div", { class: `ml-ticket ml-ticket--${s.cls}`, style: { top: `${i * 52}px` } }, el("b", { text: s.code }), s.text)));
}

// ---- form ----
// Form element.
const form = qs("#signin-form");
// Key input field.
const input = qs("#key");
// Inline error message area.
const errorEl = qs("#key-error");
// Submit button.
const submit = qs("#signin-submit");

// Show/hide toggle for the key field.
qs("#toggle-key").addEventListener("click", (e) => {
  // Currently masked.
  const show = input.type === "password";
  // Flip between password and text.
  input.type = show ? "text" : "password";
  // Update the accessible label.
  e.currentTarget.setAttribute("aria-label", show ? "Hide key" : "Show key");
  // Swap the eye icon.
  e.currentTarget.replaceChildren(icon(show ? "eyeOff" : "eye", 17));
});

// Handle form submission.
form.addEventListener("submit", async (e) => {
  // Stop the browser's normal form post.
  e.preventDefault();
  // Clear the previous error.
  errorEl.textContent = "";
  // Clear invalid styling.
  input.classList.remove("is-invalid");
  // Disable the button to prevent double submits.
  submit.disabled = true;
  // Remember the button's original content.
  const label = submit.innerHTML;
  // Show a spinner and busy text.
  submit.replaceChildren(el("span", { class: "spinner-border spinner-border-sm", "aria-hidden": "true" }), "Checking key…");
  // Attempt sign-in.
  try {
    // Detect role via GET /me.
    const s = await signIn(input.value);
    // Confirmation toast naming the admin or tenant.
    toast(s.role === "admin" ? "Signed in as billing admin" : `Signed in as ${s.tenant.name}`, { type: "success", timeout: 1500 });
    // Honour ?next= only if it looks like a same-site page name (open-redirect protection); else go home.
    const dest = next && /^[a-z]+\.html(\?[\w=&%.-]*)?$/.test(next) ? next : homeFor(s);
    // Short delay so the toast is seen, then navigate.
    setTimeout(() => navigate(dest), 350);
  // Sign-in failed.
  } catch (err) {
    // Re-enable the button.
    submit.disabled = false;
    // Restore its original content.
    submit.innerHTML = label;
    // Mark the field invalid.
    input.classList.add("is-invalid");
    // Message: server unreachable, a specific 403 reason, or a generic message that does not reveal key details.
    errorEl.textContent = err.status === 0 ? "Can't reach the billing server" : err.status === 403 ? err.detail : "Key not recognised";
    // Shake hook (no-op in this build).
    shake(qs(".ml-auth__card form"));
    // Return focus to the field.
    input.focus();
  }
});

// ---- demo keys (mock mode only, like the output of scripts/seed.py) ----
// Fetch seeded demo keys (null in live mode).
const keys = await getDemoKeys();
// Only in mock mode.
if (keys) {
  // Demo panel container.
  const box = qs("#demo");
  // Container for the demo buttons.
  const list = qs("#demo-list");
  // Fill the form with a chosen key.
  const fill = (k) => {
    // Put the key in the field.
    input.value = k;
    // Keep it masked.
    input.type = "password";
    // Move focus to the submit button.
    submit.focus();
  };
  // Add a demo button for the admin key.
  list.append(el("button", { class: "ml-demo__key ml-demo__key--admin", type: "button", onclick: () => fill(keys.admin) }, icon("shield", 16), "Billing admin (Kavya)", el("small", { text: "admin key" })));
  // One button for each demo tenant.
  for (const t of keys.tenants) {
    // Add a demo button for this tenant key.
    list.append(el("button", { class: "ml-demo__key", type: "button", onclick: () => fill(t.key) }, icon("key", 15), t.name, el("small", { text: "tenant" })));
  }
  // Show the demo panel.
  box.hidden = false;
  // Reveal hook for the buttons (no-op in this build).
  reveal(list.children, { stagger: 0.03, delay: 0.6, y: 10 });
}
