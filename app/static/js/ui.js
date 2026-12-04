// Shared UI: app shell (sidebar / top nav), toasts, modals, loading/empty/error states,
// command palette (⌘K), theme dock, and small DOM helpers. All user data goes in via
// textContent (PRD Section 11 output safety).

// Runtime config (API mode, base URL) shared by every page.
import { CONFIG } from "./config.js";
// Current session (role, tenant) read from storage; drives which shell is rendered.
import { getSession } from "./auth-store.js";
// Sign-out helper: clears the session and returns to the sign-in page.
import { signOut } from "./auth.js";
// API client (mock or live FastAPI), its typed error class, and the mock-data reset.
import { api, ApiError, resetDemoData } from "./api.js";
// Motion helpers: init, enhance (hover/press effects), reveal (stagger in), page navigate, reduced-motion flag.
import { initMotion, enhance, reveal, navigate, reduced } from "./motion.js";
// Theme list plus getter/setter for light/dark mode and accent colour.
import { THEMES, getTheme, setTheme } from "./theme.js";


// ---------------- DOM helpers ----------------

// Tiny hyperscript helper: build a DOM element with attributes and children, never via innerHTML.
export function el(tag, attrs = {}, ...children) {
  // Create the element for the requested tag name.
  const node = document.createElement(tag);
  // Walk every attribute; a null attrs argument is treated as an empty object.
  for (const [k, v] of Object.entries(attrs || {})) {
    // Skip unset or false attributes so they are simply not rendered.
    if (v === undefined || v === null || v === false) continue;
    // 'class' maps to className.
    if (k === "class") node.className = v;
    // 'text' goes through textContent, so user data can never be parsed as HTML (PRD Section 11).
    else if (k === "text") node.textContent = v;
    // 'dataset' copies each key into data-* attributes.
    else if (k === "dataset") Object.assign(node.dataset, v);
    // An object 'style' is merged into inline style properties.
    else if (k === "style" && typeof v === "object") Object.assign(node.style, v);
    // onClick-style keys become event listeners; 'onClick' turns into the 'click' event.
    else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2).toLowerCase(), v);
    // Boolean true becomes a bare attribute such as 'required' or 'hidden'.
    else if (v === true) node.setAttribute(k, "");
    // Everything else is set as a normal string attribute.
    else node.setAttribute(k, v);
  }
  // Flatten nested child arrays so callers can pass lists or single nodes.
  for (const c of children.flat()) {
    // Ignore empty children, which lets callers write 'cond ? node : null'.
    if (c === null || c === undefined || c === false) continue;
    // Nodes are appended as-is; primitives become text nodes (escaped), not HTML.
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  // Return the finished element for chaining or insertion.
  return node;
}

/** Trusted static SVG icons only (never user data). */
// Map of icon name to inner SVG markup; the hard-coded strings below are trusted constants.
const ICONS = {
  // Icons: overview (dashboard grid).
  overview: '<path d="M3 13h8V3H3zM13 21h8V11h-8zM3 21h8v-6H3zM13 3v6h8V3z"/>',
  // Icons: tenants (people).
  tenants: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
  // Icons: plans (price tag).
  plans: '<path d="M20.59 13.41 13.42 20.58a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><circle cx="7" cy="7" r="1.5"/>',
  // Icons: invoices (receipt).
  invoices: '<path d="M14 2H6a2 2 0 0 0-2 2v16l3-2 3 2 3-2 3 2 3-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h5"/>',
  // Icons: simulator (lightning bolt).
  simulator: '<path d="M13 2 3 14h9l-1 8 10-12h-9z"/>',
  // Icons: portal (usage chart).
  portal: '<path d="M3 3v18h18"/><path d="m7 15 4-4 3 3 5-6"/>',
  // Icons: search (magnifier).
  search: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>',
  // Icons: logout (door with arrow).
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
  // Icons: sun (light mode).
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>',
  // Icons: moon (dark mode).
  moon: '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>',
  // Icons: palette (theme colour picker).
  palette: '<circle cx="13.5" cy="6.5" r="1.5"/><circle cx="17.5" cy="10.5" r="1.5"/><circle cx="8.5" cy="7.5" r="1.5"/><circle cx="6.5" cy="12.5" r="1.5"/><path d="M12 2a10 10 0 0 0 0 20c.9 0 1.5-.7 1.5-1.5 0-.4-.1-.7-.4-1-.3-.3-.4-.6-.4-1 0-.8.7-1.5 1.5-1.5H16a6 6 0 0 0 6-6c0-4.9-4.5-9-10-9z"/>',
  // Icons: menu (hamburger).
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  // Icons: close (X).
  close: '<path d="M18 6 6 18M6 6l12 12"/>',
  // Icons: copy (two sheets).
  copy: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  // Icons: check (tick, used for success).
  check: '<path d="M20 6 9 17l-5-5"/>',
  // Icons: alert (warning triangle).
  alert: '<path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><path d="M12 9v4M12 17h.01"/>',
  // Icons: plus.
  plus: '<path d="M12 5v14M5 12h14"/>',
  // Icons: arrow (right, also used as the 'next' chevron).
  arrow: '<path d="M5 12h14M12 5l7 7-7 7"/>',
  // Icons: back (left arrow).
  back: '<path d="M19 12H5M12 19l-7-7 7-7"/>',
  // Icons: download.
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3"/>',
  // Icons: printer.
  printer: '<path d="M6 9V2h12v7M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><path d="M6 14h12v8H6z"/>',
  // Icons: bolt (generic info toast icon).
  bolt: '<path d="M13 2 3 14h9l-1 8 10-12h-9z"/>',
  // Icons: mail.
  mail: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 7-10 6L2 7"/>',
  // Icons: code.
  code: '<path d="m16 18 6-6-6-6M8 6l-6 6 6 6"/>',
  // Icons: file (document, used for PDF links).
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M9 13h6M9 17h4"/>',
  // Icons: link (chain).
  link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
  // Icons: upload.
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12"/>',
  // Icons: refresh (retry).
  refresh: '<path d="M21 12a9 9 0 1 1-2.64-6.36L21 8M21 3v5h-5"/>',
  // Icons: shield.
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/>',
  // Icons: key (API key).
  key: '<circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-9.6 9.6M15.5 7.5l3 3L22 7l-3-3"/>',
  // Icons: eye (show secret).
  eye: '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>',
  // Icons: eyeOff (hide secret).
  eyeOff: '<path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19M1 1l22 22"/>',
};

// Build an inline SVG icon by name; unknown names yield an empty SVG instead of throwing.
export function icon(name, size = 18) {
  // SVG elements must be created in the SVG namespace or the browser will not render them.
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  // 24x24 coordinate space that the stored paths were drawn in.
  s.setAttribute("viewBox", "0 0 24 24");
  // Rendered width in px comes from the size argument.
  s.setAttribute("width", size);
  // Rendered height in px, same as the width.
  s.setAttribute("height", size);
  // Outline style: no fill.
  s.setAttribute("fill", "none");
  // Stroke follows the surrounding text colour via currentColor, so icons theme automatically.
  s.setAttribute("stroke", "currentColor");
  // Uniform stroke width across all icons.
  s.setAttribute("stroke-width", "1.8");
  // Rounded line ends.
  s.setAttribute("stroke-linecap", "round");
  // Rounded joins.
  s.setAttribute("stroke-linejoin", "round");
  // Decorative icon: hidden from screen readers (buttons carry their own aria-label).
  s.setAttribute("aria-hidden", "true");
  // Shared class so CSS can size and align every icon.
  s.classList.add("ml-icon");
  // innerHTML is safe here because the markup comes only from the ICONS constant above, never user data.
  s.innerHTML = ICONS[name] || "";
  // Return the SVG node ready to insert.
  return s;
}

// Shorthand for querySelector with an optional root element.
export const qs = (sel, root = document) => root.querySelector(sel);
// Shorthand for querySelectorAll that returns a real array instead of a NodeList.
export const qsa = (sel, root = document) => [...root.querySelectorAll(sel)];
// Read one URL query-string parameter (for example ?id=...), or null when it is absent.
export const param = (k) => new URLSearchParams(location.search).get(k);

// ---------------- periods ----------------

// Current billing period as 'YYYY-MM' (UTC), the key used for invoices and estimates.
export const currentPeriod = () => new Date().toISOString().slice(0, 7);
// Move a 'YYYY-MM' period forward or back by delta months.
export function shiftPeriod(period, delta) {
  // Split into numeric year and month.
  const [y, m] = period.split("-").map(Number);
  // First day of the target month in UTC; Date.UTC handles year rollover (month 13 becomes next January).
  return new Date(Date.UTC(y, m - 1 + delta, 1)).toISOString().slice(0, 7);
}
// Human label for a period, e.g. 'March 2026'; style 'short' gives 'Mar 2026'.
export function periodLabel(period, style = "long") {
  // Split into numeric year and month.
  const [y, m] = period.split("-").map(Number);
  // Format in en-GB with timeZone UTC so the month never shifts for users in other timezones.
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-GB", { month: style, year: "numeric", timeZone: "UTC" });
}

/** Segmented month picker (prev / label / next) capped at the current month. */
// Month stepper control: previous button, label, next button; returns an element plus get/set value.
export function monthPicker(initial, onChange, { min } = {}) {
  // Currently selected period, kept in this closure.
  let value = initial;
  // Label announced politely to screen readers when the month changes.
  const label = el("span", { class: "ml-month__label", "aria-live": "polite" });
  // Previous-month button with an accessible name (icon-only).
  const prev = el("button", { class: "ml-month__btn", type: "button", "aria-label": "Previous month" }, icon("back", 16));
  // Next-month button with an accessible name (icon-only).
  const next = el("button", { class: "ml-month__btn", type: "button", "aria-label": "Next month" }, icon("arrow", 16));
  // Wrapper exposed as a labelled group for assistive tech.
  const wrap = el("div", { class: "ml-month", role: "group", "aria-label": "Billing month" }, prev, label, next);
  // Refresh the label and the disabled state of both buttons.
  const sync = () => {
    // Show the selected month as text.
    label.textContent = periodLabel(value);
    // Block moving into the future: usage past the current month does not exist yet.
    next.disabled = value >= currentPeriod();
    // Optional lower bound (min) disables 'previous' once reached.
    prev.disabled = !!min && value <= min;
  };
  // Step the period by d months and notify the page.
  const go = (d) => {
    // Update the stored value.
    value = shiftPeriod(value, d);
    // Refresh the UI to match the new value.
    sync();
    // Tell the page so it can reload its data for the new month.
    onChange(value);
  };
  // Previous button steps back one month.
  prev.addEventListener("click", () => go(-1));
  // Next button steps forward one month.
  next.addEventListener("click", () => go(1));
  // Render the initial state.
  sync();
  // Return the element plus a value getter and setter so pages can read or change the month programmatically.
  return { el: wrap, get value() { return value; }, set(v) { value = v; sync(); } };
}

// ---------------- status + money bits ----------------

// Display text for each invoice or tenant status code.
const STATUS_TEXT = { draft: "Draft", finalized: "Finalized", paid: "Paid", void: "Void", active: "Active", suspended: "Suspended" };
// Coloured status badge; unknown statuses fall back to the raw code.
export function statusPill(status) {
  // The class carries the colour; the decorative dot is hidden from assistive tech.
  return el("span", { class: `ml-status ml-status--${status}` }, el("i", { "aria-hidden": "true" }), STATUS_TEXT[status] || status);
}

// Plan name badge; falls back to the plan id when the plan list is missing or lacks it.
export function planBadge(planId, plans) {
  // Look up the plan by id, guarding against an undefined plans list.
  const p = plans && plans.find((x) => x.id === planId);
  // Show the plan's display name, or the raw id if unknown.
  return el("span", { class: `ml-plan ml-plan--${planId}` }, p ? p.name : planId);
}

// Round avatar with initials and a hue derived from the name, so one tenant is always the same colour.
export function avatar(name) {
  // First letter of up to two words, uppercased.
  const initials = name.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
  // Running hash of the name's characters, kept in 0-359 degrees.
  let h = 0;
  // Fold each character into the hue value.
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) % 360;
  // Hue goes into a CSS variable; the avatar is decorative, so aria-hidden.
  return el("span", { class: "ml-avatar", style: { "--h": h }, "aria-hidden": "true" }, initials);
}

// ---------------- toasts ----------------

// Lazily create the single toast container (a labelled live region) and reuse it.
function toastHost() {
  // Look for an existing container.
  let host = qs(".ml-toasts");
  // Create it only when missing.
  if (!host) {
    // Region role plus label so screen readers treat toasts as notifications.
    host = el("div", { class: "ml-toasts", role: "region", "aria-label": "Notifications" });
    // Attach once to the page body.
    document.body.append(host);
  }
  // Return the container.
  return host;
}

// Show a transient message; returns its close function. timeout 0 keeps it until dismissed.
export function toast(message, { type = "info", action, timeout = 4200, title } = {}) {
  // Pick the icon from the type: tick for success, warning for error, bolt for info.
  const ic = type === "success" ? "check" : type === "error" ? "alert" : "bolt";
  // Toast element; errors use role 'alert' (announced at once), others use polite 'status'.
  const t = el("div", { class: `ml-toast ml-toast--${type}`, role: type === "error" ? "alert" : "status" },
    // Icon slot.
    el("span", { class: "ml-toast__icon" }, icon(ic, 16)),
    // Body with an optional bold title and the message; both via text so content is escaped.
    el("div", { class: "ml-toast__body" }, title ? el("strong", { text: title }) : null, el("span", { text: message })),
  );
  // Remove the toast, guarding against a double close when the timer and a click both fire.
  const close = () => {
    // Do nothing if it is already out of the DOM.
    if (!t.isConnected) return;
    // Remove the element.
    t.remove();
  };
  // Optional action button (for example Retry) that closes the toast and then runs its callback.
  if (action) {
    t.append(el("button", { class: "ml-toast__action", type: "button", onclick: () => { close(); action.onClick(); } }, action.label));
  }
  // Always add a dismiss button with an accessible name.
  t.append(el("button", { class: "ml-toast__close", type: "button", "aria-label": "Dismiss", onclick: close }, icon("close", 14)));
  // Add the toast to the page.
  toastHost().append(t);
  // Auto-dismiss after the timeout unless it is 0.
  if (timeout) setTimeout(close, timeout);
  // Let callers dismiss it programmatically.
  return close;
}

// Shared error reporter for API failures; optionally offers a Retry action.
export function errorToast(err, retry) {
  // A 401 means the API key is invalid or revoked: queue a message and force a fresh sign-in.
  if (err instanceof ApiError && err.status === 401) {
    // The flash message survives the redirect to the sign-in page.
    setFlash("Key not recognised — please sign in again.", "error");
    // Clear the session and leave the page.
    signOut();
    // Stop; no error toast is needed after redirecting.
    return;
  }
  // Prefer the server's detail text from ApiError; otherwise fall back to the raw message.
  const detail = err instanceof ApiError ? err.detail : String(err && err.message || err);
  // Status 0 means the network call itself failed, so the title says 'Offline'; Retry appears when a callback was given.
  toast(detail, { type: "error", title: err && err.status === 0 ? "Offline" : undefined, action: retry ? { label: "Retry", onClick: retry } : undefined, timeout: 6500 });
}

// Store a one-shot message in sessionStorage so it can be shown after a page change.
export function setFlash(message, type = "info") {
  // Save the message; storage can throw (private mode or quota), which is ignored because the flash is non-essential.
  try { sessionStorage.setItem("ml_flash", JSON.stringify({ message, type })); } catch (e) {}
}
// Read the pending flash message, clear it so it shows only once, and display it.
function showFlash() {
  // Default to no message.
  let f = null;
  // Parse and delete in one step; a corrupt value is ignored.
  try { f = JSON.parse(sessionStorage.getItem("ml_flash") || "null"); sessionStorage.removeItem("ml_flash"); } catch (e) {}
  // Delay slightly so the page has rendered before the toast appears.
  if (f) setTimeout(() => toast(f.message, { type: f.type }), 500);
}

// ---------------- states ----------------

// Placeholder bars shown while data loads; rows sets how many.
export function skeleton(rows = 4, cls = "") {
  // Container marked busy and labelled for assistive tech.
  const wrap = el("div", { class: `ml-skeleton ${cls}`, "aria-busy": "true", "aria-label": "Loading" });
  // One bar per row, widths varying between 70 and 99 percent so it looks natural.
  for (let i = 0; i < rows; i++) wrap.append(el("div", { class: "ml-skeleton__row", style: { width: `${70 + ((i * 37) % 30)}%` } }));
  // Return the skeleton block.
  return wrap;
}

// Friendly empty state with a title, optional body text and an optional call-to-action.
export function emptyState({ title = "Nothing here yet", body, action } = {}) {
  // Wrapper for the empty state.
  return el("div", { class: "ml-empty" },
    // Decorative orb, hidden from screen readers.
    el("div", { class: "ml-empty__orb", "aria-hidden": "true" }),
    // Heading text.
    el("h3", { text: title }),
    // Optional descriptive paragraph.
    body ? el("p", { text: body }) : null,
    // Action becomes a link if it has an href, otherwise a button with a click handler.
    action ? (action.href
      // Link variant of the call-to-action.
      ? el("a", { class: "btn ml-btn ml-btn--ink", href: action.href }, action.label)
      // Button variant of the call-to-action.
      : el("button", { class: "btn ml-btn ml-btn--ink", type: "button", onclick: action.onClick }, action.label)) : null,
  );
}

// Standard error panel; shows the API's detail message or a generic fallback.
export function errorState(err, retry) {
  // Use the server's detail text for ApiError, otherwise hide internals behind a generic message.
  const detail = err instanceof ApiError ? err.detail : "Something went wrong.";
  // Error wrapper with role 'alert' so it is announced immediately.
  return el("div", { class: "ml-empty ml-empty--error", role: "alert" },
    // Warning icon.
    el("span", { class: "ml-empty__icon" }, icon("alert", 22)),
    // Status 0 means the server is unreachable; any other error is a failed load.
    el("h3", { text: err && err.status === 0 ? "Can't reach the billing server" : "Couldn't load this" }),
    // Show the detail text.
    el("p", { text: detail }),
    // Retry button only when the caller supplied a retry callback.
    retry ? el("button", { class: "btn ml-btn ml-btn--ghost", type: "button", onclick: retry }, icon("refresh", 16), "Retry") : null,
  );
}

/** Run a loader into a container with loading / error states handled. */
// Show a skeleton, run the loader, and on failure draw an error panel with a Retry that re-runs this load.
export async function load(container, loader, { rows = 4, cls } = {}) {
  // Show the loading skeleton immediately.
  container.replaceChildren(skeleton(rows, cls));
  // Start the load.
  try {
    // Await the loader so rejections are caught below, and return its result.
    return await loader();
  // Handle failure.
  } catch (e) {
    // On 401 report via the sign-out flow and rethrow; do not draw an error panel.
    if (e instanceof ApiError && e.status === 401) { errorToast(e); throw e; }
    // Otherwise replace the skeleton with an error panel whose Retry re-runs this same load.
    container.replaceChildren(errorState(e, () => load(container, loader, { rows, cls })));
    // Rethrow so callers can stop follow-up work.
    throw e;
  }
}

// ---------------- modal (Bootstrap) ----------------

// Open a Bootstrap modal built with el(); returns its element, content and a close function.
export function openModal({ title, body, footer, size = "", onClose, labelledBy } = {}) {
  // Random short id used to link the title to aria-labelledby.
  const id = "m" + Math.random().toString(36).slice(2, 8);
  // Modal title heading.
  const titleEl = el("h2", { class: "modal-title", id: id + "-t", text: title });
  // Content box: header with title and a Bootstrap-dismiss close button,
  const content = el("div", { class: "modal-content ml-modal" },
    el("div", { class: "modal-header" }, titleEl, el("button", { type: "button", class: "ml-iconbtn", "data-bs-dismiss": "modal", "aria-label": "Close" }, icon("close", 16))),
    // body, and an optional footer.
    el("div", { class: "modal-body" }, body),
    footer ? el("div", { class: "modal-footer" }, footer) : null,
  );
  // Dialog wrapper, centred, with an optional size class.
  const dialog = el("div", { class: `modal-dialog modal-dialog-centered ${size}` }, content);
  // Outer modal with dialog role, aria-modal and a label (custom or the title).
  const modal = el("div", { class: "modal fade", tabindex: "-1", "aria-labelledby": labelledBy || id + "-t", "aria-modal": "true", role: "dialog" }, dialog);
  // Attach to the body so Bootstrap can find it.
  document.body.append(modal);
  // Create the Bootstrap Modal controller from the global bootstrap object.
  const bs = new window.bootstrap.Modal(modal);
  // After the open animation, focus the first field so keyboard users can type at once.
  modal.addEventListener("shown.bs.modal", () => {
    // Prefer an explicit autofocus element, else the first input, select or textarea.
    const f = modal.querySelector("[autofocus], input, select, textarea");
    // Focus it if one exists.
    if (f) f.focus();
  });
  // On close, remove the node from the DOM and run the caller's onClose hook.
  modal.addEventListener("hidden.bs.modal", () => { modal.remove(); onClose && onClose(); });
  // Open the modal.
  bs.show();
  // Apply motion effects to the new content.
  enhance(modal);
  // Return handles for the caller.
  return { el: modal, body: content, close: () => bs.hide() };
}

// Promise-based confirm dialog; resolves true (or the typed reason), or null if cancelled or dismissed.
export function confirmModal({ title, message, confirmLabel = "Confirm", danger = false, input }) {
  // Wrap in a promise so callers can simply await the answer.
  return new Promise((resolve) => {
    // Tracks whether the user confirmed, so dismissing resolves null only once.
    let done = false;
    // Optional reason text field, created below.
    let field = null;
    // Body with the message paragraph (set via text, so it is escaped).
    const body = el("div", {}, el("p", { class: "ml-muted mb-3", text: message }));
    // Optional input requires a typed reason (for example when voiding an invoice).
    if (input) {
      // Textarea capped at 200 characters and marked required.
      field = el("textarea", { class: "form-control ml-input", rows: "2", id: "confirm-input", placeholder: input.placeholder || "", maxlength: "200", required: true });
      // Attach its label and field to the body.
      body.append(el("label", { class: "ml-label", for: "confirm-input", text: input.label }), field);
    }
    // Cancel button closes via Bootstrap's data-bs-dismiss.
    const cancel = el("button", { class: "btn ml-btn ml-btn--ghost", type: "button", "data-bs-dismiss": "modal" }, "Cancel");
    // Confirm button; danger styling for destructive actions.
    const ok = el("button", { class: `btn ml-btn ${danger ? "ml-btn--danger" : "ml-btn--ink"}`, type: "button" }, confirmLabel);
    // Open the modal; closing without confirming resolves null.
    const m = openModal({ title, body, footer: [cancel, ok], onClose: () => { if (!done) resolve(null); } });
    // On confirm click, run validation first.
    ok.addEventListener("click", () => {
      // If a reason is required but blank, mark invalid, focus it and stop.
      if (field && !field.value.trim()) { field.classList.add("is-invalid"); field.focus(); return; }
      // Record that the user confirmed.
      done = true;
      // Resolve with the trimmed reason text, or true when no input was asked for.
      resolve(field ? field.value.trim() : true);
      // Close the dialog.
      m.close();
    });
  });
}

// ---------------- clipboard / download ----------------

// Copy text to the clipboard and tell the user; returns whether it worked.
export async function copyText(text, label = "Copied") {
  // Clipboard API may fail (permissions or insecure context), so wrap in try.
  try {
    // Write the text.
    await navigator.clipboard.writeText(text);
    // Brief success toast.
    toast(label, { type: "success", timeout: 1800 });
    // Report success.
    return true;
  // Failure path.
  } catch (e) {
    // Ask the user to copy manually.
    toast("Copy failed — select the text and copy it manually", { type: "error" });
    // Report failure.
    return false;
  }
}

// Download text (CSV by default) as a file, with no server round trip.
export function downloadText(filename, text, type = "text/csv") {
  // Wrap the text in a Blob and make a temporary object URL.
  const url = URL.createObjectURL(new Blob([text], { type }));
  // Hidden anchor with the download attribute; data-no-transition stops the page-transition code intercepting it.
  const a = el("a", { href: url, download: filename, "data-no-transition": "" });
  // Anchor must be in the DOM for some browsers to honour the click.
  document.body.append(a);
  // Trigger the download.
  a.click();
  // Remove the temporary anchor.
  a.remove();
  // Release the object URL after a second to avoid a memory leak.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------------- shell ----------------

const ADMIN_NAV = [
  // Admin sidebar items (id matches the page id passed to mountShell).
  { id: "overview", label: "Overview", href: "overview.html", icon: "overview" },
  // Admin: tenants list.
  { id: "tenants", label: "Tenants", href: "tenants.html", icon: "tenants" },
  // Admin: plans and pricing.
  { id: "plans", label: "Plans & pricing", href: "plans.html", icon: "plans" },
  // Admin: invoices.
  { id: "invoices", label: "Invoices", href: "invoices.html", icon: "invoices" },
  // Admin: usage event simulator.
  { id: "simulator", label: "Event simulator", href: "simulator.html", icon: "simulator" },
];
const TENANT_NAV = [
  // Tenant top-bar items: usage portal.
  { id: "portal", label: "My usage", href: "portal.html", icon: "portal" },
  // Tenant: PDF links page.
  { id: "pdfs", label: "PDF links", href: "pdfs.html", icon: "file" },
  // Tenant: read-only price list.
  { id: "plans", label: "Price list", href: "plans.html", icon: "plans" },
];

function logo() {
  // Logo link back to the home page, labelled for screen readers.
  return el("a", { class: "ml-logo", href: "index.html", "aria-label": "MeterLedger home" },
    // Decorative three-bar mark.
    el("span", { class: "ml-logo__mark", "aria-hidden": "true" }, el("i"), el("i"), el("i")),
    // Wordmark 'MeterLedger' with 'Ledger' emphasised.
    el("span", { class: "ml-logo__word" }, "Meter", el("b", {}, "Ledger")));
}

function modeBadge() {
  // True when the in-browser mock API is in use instead of the live FastAPI server.
  const mock = CONFIG.API_MODE === "mock";
  // Pill whose class and tooltip show whether data is mock or live.
  return el("span", { class: `ml-apimode ${mock ? "is-mock" : "is-live"}`, title: mock ? "Data comes from the in-browser mock API" : "Connected to the FastAPI backend" },
    // Status dot and label.
    el("i", { "aria-hidden": "true" }), mock ? "Mock API" : "Live API");
}

/**
 * Build the page chrome.
 * @param {{page:string, title?:string, subtitle?:string, actions?:Node[]}} opts
 */
export function mountShell({ page, title, subtitle, actions = [] } = {}) {
  // Current session (role and tenant) or null.
  const session = getSession();
  // Root element that holds the shell.
  const app = qs(".ml-app");
  // Main content area where the page head is inserted.
  const main = qs("#main");
  // Start motion and animations.
  initMotion();
  // Show any pending flash message.
  showFlash();

  // Admins get the left sidebar layout.
  if (session && session.role === "admin") {
    // Mark the root for admin layout CSS.
    app.classList.add("ml-app--admin");
    // Nav list with one link per admin page; the current page is marked active and aria-current.
    const nav = el("nav", { class: "ml-nav", "aria-label": "Main" },
      ...ADMIN_NAV.map((n) => el("a", { class: `ml-nav__item ${n.id === page ? "is-active" : ""}`, href: n.href, "aria-current": n.id === page ? "page" : null }, icon(n.icon), el("span", { text: n.label }))));
    // Sliding highlight bar behind the active item.
    const indicator = el("span", { class: "ml-nav__indicator", "aria-hidden": "true" });
    // Put the indicator at the start of the nav.
    nav.prepend(indicator);
    // Sidebar: top row (logo and mobile close button), command palette button,
    const side = el("aside", { class: "ml-side", id: "ml-side" },
      el("div", { class: "ml-side__top" }, logo(), el("button", { class: "ml-iconbtn ml-side__close", type: "button", "aria-label": "Close menu", onclick: () => toggleSide(false) }, icon("close"))),
      el("button", { class: "ml-cmdk-btn", type: "button", onclick: openPalette }, icon("search", 16), el("span", { text: "Jump to…" }), el("kbd", { text: navigator.platform.includes("Mac") ? "⌘K" : "Ctrl K" })),
      // the nav, then a footer with a billing hint card, the API mode badge, an optional demo reset, and sign out.
      nav,
      // Footer block: billing hint card,
      el("div", { class: "ml-side__foot" },
        // card panel with an eyebrow label,
        el("div", { class: "ml-side__card ml-panel" },
          // eyebrow text for the card,
          el("span", { class: "ml-eyebrow ml-eyebrow--dark" }, el("i"), "Billing admin"),
          // hint that drafts are generated from the Invoices page,
          el("p", { text: "Generate drafts in one click on the Invoices page." }),
          // and a call-to-action link to that page.
          el("a", { class: "ml-side__cta", href: "invoices.html" }, "Open invoices", icon("arrow", 14))),
        // Row with the API mode badge;
        el("div", { class: "ml-side__row" }, modeBadge(),
          // the demo-reset button appears only with the mock API (nothing to reset on the live server).
          CONFIG.API_MODE === "mock" ? el("button", { class: "ml-linkbtn", type: "button", onclick: confirmReset }, "Reset demo data") : null),
        // Sign out button clears the session.
        el("button", { class: "ml-nav__item ml-nav__item--quiet", type: "button", onclick: signOut }, icon("logout"), el("span", { text: "Sign out" })),
      ),
    );
    // Dim overlay behind the sidebar on small screens; clicking closes it.
    const scrim = el("div", { class: "ml-scrim", onclick: () => toggleSide(false) });
    // Insert sidebar and scrim at the start of the app root.
    app.prepend(side, scrim);
    // Position the indicator after layout, with no animation on first paint.
    requestAnimationFrame(() => moveIndicator(nav, false));
  // Non-admins (tenants or visitors) get a top navigation bar.
  } else {
    // Mark the root for top-bar layout CSS.
    app.classList.add("ml-app--top");
    // Tenants see their pages; signed-out visitors see only the public price list.
    const links = (session ? TENANT_NAV : [{ id: "plans", label: "Price list", href: "plans.html", icon: "plans" }])
      // Each link is highlighted if it is the current page.
      .map((n) => el("a", { class: `ml-topnav__link ${n.id === page ? "is-active" : ""}`, href: n.href, "aria-current": n.id === page ? "page" : null }, n.label));
    // Right side: tenant name with avatar and Sign out when signed in,
    const right = session
      ? [el("span", { class: "ml-topnav__who" }, avatar(session.tenant.name), el("span", { text: session.tenant.name })),
         el("button", { class: "btn ml-btn ml-btn--ghost ml-btn--sm", type: "button", onclick: signOut }, icon("logout", 15), "Sign out")]
      // otherwise a Sign in link.
      : [el("a", { class: "btn ml-btn ml-btn--ink ml-btn--sm", href: "index.html" }, "Sign in")];
    // Header bar: logo, links, and the right-hand area with mode badge.
    const bar = el("header", { class: "ml-topnav" },
      el("div", { class: "ml-topnav__inner" }, logo(), el("nav", { class: "ml-topnav__links", "aria-label": "Main" }, ...links), el("div", { class: "ml-topnav__right" }, modeBadge(), ...right)));
    // Insert the bar at the top of the app.
    app.prepend(bar);
  }

  // Optional page header with title, subtitle and action buttons.
  if (title) {
    // Header wrapper.
    const head = el("header", { class: "ml-pagehead" },
      // Mobile menu button, shown only for admins (the sidebar toggle).
      session && session.role === "admin" ? el("button", { class: "ml-iconbtn ml-menu-btn", type: "button", "aria-label": "Open menu", "aria-controls": "ml-side", onclick: () => toggleSide(true) }, icon("menu")) : null,
      // Title and optional subtitle, set via text.
      el("div", { class: "ml-pagehead__text" }, el("h1", { class: "ml-h1", text: title }), subtitle ? el("p", { class: "ml-pagehead__sub", text: subtitle }) : null),
      // Action buttons supplied by the page.
      el("div", { class: "ml-pagehead__actions" }, ...actions));
    // Put the header at the start of the main content.
    main.prepend(head);
  }

  // Add the Light/Dark pill and theme picker.
  mountThemeDock();
  // Register the Cmd/Ctrl+K shortcut once.
  bindPalette();
  // Mock database full: tell the user (sticky toast) and offer a reset.
  window.addEventListener("ml:mock-storage-full", () => toast("Demo storage is full. Reset demo data to keep testing.", { type: "error", timeout: 0, action: { label: "Reset", onClick: confirmReset } }));
  // Animate the page head children in with a stagger.
  reveal(qsa(".ml-pagehead > *"), { stagger: 0.08 });
  // Apply hover and press effects to the whole page.
  enhance(document);
  // Return the session so pages can use the tenant info.
  return session;
}

/** For pages without the app shell (sign in): motion, flash and theme dock only. */
// Shell-less setup used by the sign-in page.
export function mountBare() {
  // Start motion.
  initMotion();
  // Show any pending flash message.
  showFlash();
  // Add the theme dock.
  mountThemeDock();
  // Apply hover and press effects.
  enhance(document);
}

// Slide the active-item highlight to the active nav link.
function moveIndicator(nav, animate = true) {
  // Active nav link.
  const active = nav.querySelector(".is-active");
  // Indicator element.
  const ind = nav.querySelector(".ml-nav__indicator");
  // Nothing to position if either is missing.
  if (!active || !ind) return;
  // Move vertically to the active link's offset.
  ind.style.transform = `translateY(${active.offsetTop}px)`;
  // Match the link height.
  ind.style.height = active.offsetHeight + "px";
  // Make the indicator visible.
  ind.style.opacity = "1";
}

function toggleSide(open) {
  // Open or close the mobile sidebar.
  const side = qs(".ml-side");
  // Scrim (overlay) element.
  const scrim = qs(".ml-scrim");
  // No sidebar on this page: nothing to do.
  if (!side) return;
  // Show or hide the sidebar.
  side.classList.toggle("is-open", open);
  // Show or hide the scrim.
  scrim.classList.toggle("is-open", open);
  // On open, move keyboard focus into the sidebar.
  if (open) side.querySelector("a, button")?.focus();
}

async function confirmReset() {
  // Ask for confirmation before wiping the mock data.
  const ok = await confirmModal({ title: "Reset demo data?", message: "This rebuilds the mock database from the seed: 3 plans, 8 tenants and 3 months of events. Anything you created will be gone.", confirmLabel: "Reset data", danger: true });
  // Stop if cancelled.
  if (!ok) return;
  // Rebuild the mock database from seed data.
  await resetDemoData();
  // Queue a success message to appear after reload.
  setFlash("Demo data was reset from the seed.", "success");
  // Reload so every page re-reads the fresh data.
  location.reload();
}

// ---------------- theme dock (bottom-right Light | Dark pill) ----------------

function mountThemeDock() {
  // Build only one dock per page.
  if (qs(".ml-dock")) return;
  // Current colour mode.
  const { mode } = getTheme();
  // Light segment button, pressed when mode is light.
  const light = el("button", { class: `ml-dock__seg ${mode === "light" ? "is-on" : ""}`, type: "button", "aria-pressed": String(mode === "light") }, icon("sun", 14), "Light");
  // Dark segment button, pressed when mode is dark.
  const dark = el("button", { class: `ml-dock__seg ${mode === "dark" ? "is-on" : ""}`, type: "button", "aria-pressed": String(mode === "dark") }, icon("moon", 14), "Dark");
  // Sliding highlight behind the active segment.
  const thumb = el("span", { class: "ml-dock__thumb", "aria-hidden": "true" });
  // Palette button; aria-expanded tells assistive tech whether the picker is open.
  const pal = el("button", { class: "ml-dock__pal", type: "button", "aria-label": "Choose theme colour", "aria-expanded": "false" }, icon("palette", 16));
  // Colour picker popup, hidden at first, with a title,
  const pop = el("div", { class: "ml-dock__pop", role: "menu", hidden: true },
    el("span", { class: "ml-dock__poptitle", text: "Theme" }),
    // and one radio-style swatch per theme; clicking applies that theme.
    ...THEMES.map((t) => el("button", { class: "ml-swatch", type: "button", role: "menuitemradio", "aria-checked": String(getTheme().theme === t.id), style: { "--sw": t.swatch }, onclick: (e) => { setTheme({ theme: t.id }, e); syncDock(); closePop(); } }, el("i"), t.name)));
  // Segmented control that groups thumb, light and dark.
  const seg = el("div", { class: "ml-dock__segwrap", role: "group", "aria-label": "Colour mode" }, thumb, light, dark);
  // Dock container with the popup, segmented control and palette button.
  const dock = el("div", { class: "ml-dock" }, pop, seg, pal);
  // Attach to the body.
  document.body.append(dock);

  // Sync every control with the current theme.
  const syncDock = () => {
    // Current theme and mode.
    const t = getTheme();
    // Mark the light segment as on or off.
    light.classList.toggle("is-on", t.mode === "light");
    // Mark the dark segment as on or off.
    dark.classList.toggle("is-on", t.mode === "dark");
    // Keep aria-pressed in step for light.
    light.setAttribute("aria-pressed", String(t.mode === "light"));
    // Keep aria-pressed in step for dark.
    dark.setAttribute("aria-pressed", String(t.mode === "dark"));
    // Update each swatch's checked state.
    pop.querySelectorAll(".ml-swatch").forEach((b, i) => b.setAttribute("aria-checked", String(THEMES[i].id === t.theme)));
    // Pick the active segment.
    const on = t.mode === "light" ? light : dark;
    // Slide the thumb under it; the 4px offset is the container's padding.
    thumb.style.transform = `translateX(${on.offsetLeft - 4}px)`;
    // Thumb width matches that segment.
    thumb.style.width = on.offsetWidth + "px";
  };
  // Close the theme popup.
  const closePop = () => {
    // Already closed: nothing to do.
    if (pop.hidden) return;
    // Update the accessible expanded state.
    pal.setAttribute("aria-expanded", "false");
    // Hide the popup.
    pop.hidden = true;
  };
  // Switch to light mode; the click event is passed so the theme change can animate from the pointer.
  light.addEventListener("click", (e) => { setTheme({ mode: "light" }, e); syncDock(); });
  // Switch to dark mode in the same way.
  dark.addEventListener("click", (e) => { setTheme({ mode: "dark" }, e); syncDock(); });
  // Palette button toggles the popup.
  pal.addEventListener("click", () => {
    // If open, close it.
    if (!pop.hidden) return closePop();
    // Otherwise show it,
    pop.hidden = false;
    // and mark it expanded.
    pal.setAttribute("aria-expanded", "true");
  });
  // Click outside the dock closes the popup.
  document.addEventListener("click", (e) => { if (!dock.contains(e.target)) closePop(); });
  // Escape closes the popup.
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closePop(); });
  // Position the thumb after first layout.
  requestAnimationFrame(syncDock);
  // Re-measure once web fonts settle and on resize, so the thumb always sits under the active segment.
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(syncDock);
  // Reposition on window resize.
  window.addEventListener("resize", syncDock);
}

// ---------------- command palette ----------------

// Guards against registering the keyboard shortcut more than once.
let paletteBound = false;
// Register the global Cmd/Ctrl+K shortcut.
function bindPalette() {
  // Already registered: stop.
  if (paletteBound) return;
  // Remember it is registered.
  paletteBound = true;
  // Listen for key presses anywhere on the page.
  document.addEventListener("keydown", (e) => {
    // Cmd+K (Mac) or Ctrl+K opens the palette and suppresses the browser's default.
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); openPalette(); }
  });
}

// True while the palette is open, so it cannot open twice.
let paletteOpen = false;
// Open the command palette for jumping to pages, tenants and invoices.
export async function openPalette() {
  // Current session.
  const session = getSession();
  // Only for signed-in users, and only once at a time.
  if (!session || paletteOpen) return;
  // Mark it open.
  paletteOpen = true;
  // Base items: the pages for the user's role.
  const base = (session.role === "admin" ? ADMIN_NAV : TENANT_NAV).map((n) => ({ label: n.label, hint: "Page", href: n.href, icon: n.icon }));
  // Search list; later extended with tenants and invoices for admins.
  let items = base;
  // Search input with an accessible name.
  const input = el("input", { class: "ml-palette__input", type: "text", placeholder: "Search pages, tenants, invoices…", "aria-label": "Search", autocomplete: "off" });
  // Results list exposed as a listbox.
  const list = el("ul", { class: "ml-palette__list", role: "listbox" });
  // Dialog box with the search row and results list.
  const box = el("div", { class: "ml-palette__box", role: "dialog", "aria-modal": "true", "aria-label": "Command palette" },
    el("div", { class: "ml-palette__head" }, icon("search", 18), input, el("kbd", { text: "esc" })), list);
  // Full-screen overlay holding the box.
  const overlay = el("div", { class: "ml-palette" }, box);
  // Attach it to the page.
  document.body.append(overlay);
  // Index of the highlighted result.
  let active = 0;

  // Re-render the results for the current query.
  const render = () => {
    // Normalised search text.
    const q = input.value.trim().toLowerCase();
    // Match label or hint, capped at 9 results.
    const found = items.filter((i) => !q || i.label.toLowerCase().includes(q) || (i.hint || "").toLowerCase().includes(q)).slice(0, 9);
    // Keep the highlight in range after the list shrinks.
    active = Math.min(active, Math.max(0, found.length - 1));
    // Draw each result as a list item, with an empty message when nothing matches.
    list.replaceChildren(...(found.length ? found.map((it, i) =>
      el("li", { role: "option", "aria-selected": String(i === active), class: i === active ? "is-active" : "", onmousemove: () => { if (active !== i) { active = i; render(); } }, onclick: () => go(it) },
        icon(it.icon || "arrow", 16), el("span", { class: "ml-palette__label", text: it.label }), el("span", { class: "ml-palette__hint", text: it.hint || "" }))) : [el("li", { class: "ml-palette__none", text: "No matches" })]));
    // Remember the visible results for keyboard handling.
    list._found = found;
  };
  // Close the palette.
  const close = () => {
    // Allow it to open again.
    paletteOpen = false;
    // Remove the overlay from the page.
    overlay.remove();
  };
  // Close, then navigate to the chosen item.
  const go = (it) => { close(); navigate(it.href); };
  // Typing resets the highlight and re-renders.
  input.addEventListener("input", () => { active = 0; render(); });
  // Keyboard navigation in the search field.
  input.addEventListener("keydown", (e) => {
    // Currently visible results.
    const found = list._found || [];
    // Down arrow: move highlight, wrapping at the end.
    if (e.key === "ArrowDown") { e.preventDefault(); active = (active + 1) % Math.max(1, found.length); render(); }
    // Up arrow: move highlight, wrapping at the start.
    else if (e.key === "ArrowUp") { e.preventDefault(); active = (active - 1 + found.length) % Math.max(1, found.length); render(); }
    // Enter opens the highlighted result.
    else if (e.key === "Enter" && found[active]) go(found[active]);
    // Escape closes the palette.
    else if (e.key === "Escape") close();
  });
  // Clicking the dark backdrop (not the box) closes the palette.
  overlay.addEventListener("click", (e) => { if (e.target === overlay) close(); });
  // Draw the initial results.
  render();
  // Focus the search field.
  input.focus();
  // Admins can also search tenants and invoices.
  if (session.role === "admin") {
    // Network calls may fail, so guard with try.
    try {
      // Fetch both lists at once; latency:false skips the mock API's artificial delay.
      const [tenants, invoices] = await Promise.all([api("/tenants", { latency: false }), api("/invoices", { latency: false })]);
      // Extend the list with pages plus,
      items = [...base,
        // one entry per tenant,
        ...tenants.map((t) => ({ label: t.name, hint: "Tenant", href: `tenant.html?id=${encodeURIComponent(t.id)}`, icon: "tenants" })),
        // and up to 60 numbered invoices (drafts without a number are excluded).
        ...invoices.filter((i) => i.number).slice(0, 60).map((i) => ({ label: `${i.number} · ${i.tenant_name}`, hint: "Invoice", href: `invoice.html?id=${i.id}`, icon: "invoices" }))];
      // Redraw the results if the palette is still open.
      if (overlay.isConnected) render();
    // On failure keep working with page results only.
    } catch (e) { /* palette still works for pages */ }
  }
}
