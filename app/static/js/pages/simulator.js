// S8 Event simulator — single events (201 / 200 duplicate / 409 / 400), the FR-03 batch,
// and the retry storm: N unique events × up to R repeats, shuffled, through batch calls from
// 4 concurrent workers, with a live particle view and the final "usage total = expected" check.
// Route guard: only admins may use the simulator
import { requireRole } from "../auth.js";
// HTTP wrapper over the mock API or the live FastAPI server
import { api } from "../api.js";
// UI toolkit: shell, DOM builder, selector, icons, toasts, current billing period helpers
import { mountShell, el, qs, icon, toast, errorToast, currentPeriod, periodLabel } from "../ui.js";
// Animation helpers for counters, reveal, success confetti, error shake and reduced-motion flag
import { countUp, reveal, pop, confetti, shake, reduced } from "../motion.js";
// Runtime config; API_MODE selects mock vs live server
import { CONFIG } from "../config.js";
// Integer formatter with thousands separators
import { formatInt } from "../pricing.js";

// Redirect non-admins away before anything else runs
requireRole(["admin"]);

// Tenant picker: events are sent on behalf of the chosen tenant
const tenantSel = el("select", { class: "form-select ml-input", id: "sim-tenant", "aria-label": "Send as tenant" });
// Render the page shell and put the 'Send as' tenant picker in its header actions
mountShell({ page: "simulator", title: "Event simulator", subtitle: "Prove that sending the same event many times never charges twice.", actions: [el("label", { class: "ml-label mb-0 me-1", for: "sim-tenant", text: "Send as" }), tenantSel] });

// Tenant list, filled at boot
let tenants = [];
// Short random id (6 base-36 chars) used to make event ids unique
const rid = () => Math.random().toString(36).slice(2, 8);
// Current time as ISO-8601 UTC without milliseconds, e.g. 2026-12-04T10:00:00Z
const nowIso = () => new Date().toISOString().replace(/\.\d{3}Z$/, "Z");

// ---------------- terminal log ----------------
// Terminal-style log panel
const term = qs("#term");
// Append one log line with an HTTP-like status code and message
function log(code, msg) {
  // Clear the 'waiting' placeholder on the first real line
  if (term.querySelector(".ml-term__empty")) term.replaceChildren();
  // Colour class: 201 accepted, 200 duplicate, anything else treated as an error
  const cls = code === 201 ? "c2" : code === 200 ? "c200" : "c4";
  // Build the line element
  const line = el("div", { class: "ml-term__line" },
    // Local timestamp column
    el("time", { text: new Date().toLocaleTimeString("en-GB") }),
    // Status code column
    el("span", { class: `ml-term__code ${cls}`, text: String(code) }),
    // Message column
    el("span", { class: "ml-term__msg", text: msg }));
  // Add the line at the bottom
  term.append(line);
  // Cap the log at 200 lines so long storms do not bloat the DOM
  while (term.children.length > 200) term.firstChild.remove();
  // Auto-scroll to the newest line
  term.scrollTop = term.scrollHeight;
}
// Clear button restores the empty placeholder
qs("#term-clear").addEventListener("click", () => term.replaceChildren(el("div", { class: "ml-term__empty", text: "$ waiting for requests…" })));

/** Call the API and turn the outcome into (status, body) without throwing. */
async function send(path, body) {
  // Tenant the request is sent as
  const tenant = tenantSel.value;
  // Never throw: map every outcome to a (status, body) pair
  try {
    // POST with the tenant id as query parameter
    const res = await api(path, { method: "POST", body, query: { tenant_id: tenant } });
    // Map the API result: newly stored event is 201, already seen (idempotent replay) is 200
    return { status: res.status === "accepted" ? 201 : 200, body: res };
  // HTTP error from the API (409 conflict, 400 validation, 401 ...)
  } catch (e) {
    // Surface the error code and detail; status 0 means a network failure
    return { status: e.status || 0, body: { error: e.error, detail: e.detail } };
  }
}

// ---------------- single event ----------------
// References to the single-event form fields
const f = {
  // Event id, meter, quantity and timestamp inputs
  id: qs("#ev-id"), meter: qs("#ev-meter"), qty: qs("#ev-qty"), ts: qs("#ev-ts"),
};
// Generate a fresh unique event id
const newId = () => {
  // Find the selected tenant record
  const t = tenants.find((x) => x.id === tenantSel.value);
  // Prefix from the tenant id without 't_' (3 chars), or 'evt' as fallback
  const prefix = t ? t.id.replace(/^t_/, "").slice(0, 3) : "evt";
  // Format: prefix-date-random, unique per (tenant_id, event_id)
  f.id.value = `${prefix}-${new Date().toISOString().slice(0, 10)}-${rid()}`;
};
// Generate button creates a new event id
qs("#ev-gen").addEventListener("click", newId);
// Now button fills the timestamp with the current time
qs("#ev-now").addEventListener("click", () => (f.ts.value = nowIso()));

// Build an event payload from the form, with optional field overrides for the preset scenarios
const eventFromForm = (over = {}) => ({
  // Idempotency key, trimmed
  event_id: f.id.value.trim(),
  // Meter name
  meter: f.meter.value,
  // Quantity as a number
  quantity: Number(f.qty.value),
  // Event timestamp (UTC ISO string)
  timestamp: f.ts.value.trim(),
  // Overrides win, e.g. a different quantity for the conflict case
  ...over,
});

// Send one event and log the outcome
async function sendSingle(ev, note) {
  // POST /events
  const r = await send("/events", ev);
  // Human-readable summary of the event
  const label = `${ev.event_id} · ${ev.meter} × ${ev.quantity}`;
  // 201: stored as a new event, with an optional scenario note
  if (r.status === 201) log(201, `accepted  ${label}${note ? "  (" + note + ")" : ""}`);
  // 200: duplicate (same tenant, event id and payload), ignored so usage does not change
  else if (r.status === 200) log(200, `duplicate ${label} — ignored, usage unchanged`);
  // Anything else: log the error code and detail (409 conflict, 400 invalid, ...)
  else log(r.status, `${r.body.error}: ${r.body.detail}`);
  // Return the result to callers
  return r;
}

// Submit sends the form event
qs("#single-form").addEventListener("submit", async (e) => {
  // Stop page reload
  e.preventDefault();
  // Auto-generate an id when the field is empty
  if (!f.id.value.trim()) newId();
  // Send the event as entered
  const r = await sendSingle(eventFromForm());
  // Shake the form on any 4xx/5xx result
  if (r.status >= 400) shake(qs("#single-form"));
});
// Retry: resend the identical event, expecting a 200 duplicate
qs("#ev-retry").addEventListener("click", () => sendSingle(eventFromForm(), "retry"));
// Same id, new quantity: expect 409 conflict, because an event id may not change payload
qs("#ev-change").addEventListener("click", () => sendSingle(eventFromForm({ quantity: Number(f.qty.value) + 200 }), "same id, new quantity"));
// Unknown meter 'sms_sent': expect a 400 validation error
qs("#ev-bad").addEventListener("click", () => sendSingle(eventFromForm({ event_id: `bad-${rid()}`, meter: "sms_sent" })));
// Timestamp one hour in the future: expect rejection
qs("#ev-future").addEventListener("click", () => sendSingle(eventFromForm({ event_id: `fut-${rid()}`, timestamp: new Date(Date.now() + 3600000).toISOString() })));
// Event dated in a closed (previous) month
qs("#ev-closed").addEventListener("click", () => {
  // Today
  const d = new Date();
  // Build a date in the previous month (day 10, 09:00 UTC) as ISO string
  const lastMonth = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 10, 9)).toISOString();
  // Send it and expect 409 period_closed
  return sendSingle(eventFromForm({ event_id: `old-${rid()}`, timestamp: lastMonth }));
});

// ---------------- FR-03 batch ----------------
// FR-03 batch demo: mixed good, duplicate and invalid events in one call
qs("#batch-fr03").addEventListener("click", async () => {
  // Unique prefix for this run's event ids
  const base = `b-${rid()}`;
  // One shared timestamp
  const ts = nowIso();
  // Three valid api_calls events with quantities 100, 200, 300
  const good = [1, 2, 3].map((i) => ({ event_id: `${base}-${i}`, meter: "api_calls", quantity: 100 * i, timestamp: ts }));
  // seed one event first, then resend it inside the batch as the duplicate
  // Store the first event now so its repeat in the batch counts as a duplicate
  await send("/events", good[0]);
  // Batch of five events:
  const events = [
    // copy of the already stored event (duplicate),
    { ...good[0] },
    // a new valid event,
    { event_id: `${base}-4`, meter: "api_calls", quantity: 50, timestamp: ts },
    // two valid events not yet stored,
    good[1], good[2],
    // and one with an invalid meter (rejected)
    { event_id: `${base}-5`, meter: "sms_sent", quantity: 5, timestamp: ts },
  ];
  // FR-03 example is 3 good / 1 duplicate / 1 bad meter
  // POST /events/batch
  const r = await send("/events/batch", { events });
  // Whole-batch failure (e.g. auth): log the error
  if (r.status >= 400) return log(r.status, `${r.body.error}: ${r.body.detail}`);
  // Log the accepted / duplicate / rejected counts and each rejection's index and error
  log(200, `batch → accepted ${r.body.accepted} · duplicates ${r.body.duplicates} · rejected ${r.body.rejected.length} ${r.body.rejected.map((x) => `[#${x.index} ${x.error}]`).join(" ")}`);
});
// Oversized batch demo: the API limit is 1000 events per call
qs("#batch-big").addEventListener("click", async () => {
  // Build 1001 valid events, one over the limit
  const events = Array.from({ length: 1001 }, (_, i) => ({ event_id: `x-${i}`, meter: "api_calls", quantity: 1, timestamp: nowIso() }));
  // Send the oversized batch
  const r = await send("/events/batch", { events });
  // Expect an error; success would mean the limit is not enforced
  log(r.status, r.status >= 400 ? `${r.body.error}: ${r.body.detail}` : "unexpected success");
});

// ---------------- retry storm ----------------
// Small seeded PRNG (mulberry32): same seed gives the same storm, so runs are reproducible
function rng(seed) {
  // Seed as an unsigned 32-bit integer state
  let a = seed >>> 0;
  // Each call advances the state and returns a float in [0, 1)
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// References to the storm controls, counters, progress bar and result panel
const S = {
  // Inputs: unique events, repeats, workers, seed
  unique: qs("#st-unique"), repeats: qs("#st-repeats"), workers: qs("#st-workers"), seed: qs("#st-seed"),
  // Start button and accepted, duplicate and rejected counters
  start: qs("#st-start"), accepted: qs("#c-accepted"), dup: qs("#c-dup"), rej: qs("#c-rej"),
  // Progress bar, sent counter, verdict panel and 'vault' counter
  bar: qs("#st-bar"), sent: qs("#st-sent"), check: qs("#st-check"), vault: qs("#st-vault"),
};
// The mock API is in-browser and slower, so default to 5,000 unique events
if (CONFIG.API_MODE === "mock") S.unique.value = "5000";

// Particle animation over the storm canvas
const fx = particleField(qs("#st-canvas"));

// Start button runs the retry storm
S.start.addEventListener("click", runStorm);

// Retry storm: send unique events many times and prove usage counts each only once
async function runStorm() {
  // Unique events, clamped to 1..20,000
  const unique = Math.max(1, Math.min(20000, parseInt(S.unique.value, 10) || 0));
  // Max repeats per event, clamped to 1..9
  const maxRep = Math.max(1, Math.min(9, parseInt(S.repeats.value, 10) || 1));
  // Concurrent workers, clamped to 1..8 (default 4)
  const workers = Math.max(1, Math.min(8, parseInt(S.workers.value, 10) || 4));
  // Seed for the PRNG (default 7)
  const seed = parseInt(S.seed.value, 10) || 7;
  // Tenants whose current month is already finalized would (correctly) reject every event
  // with 409 period_closed, so the storm only uses tenants with an open period.
  // Tenants with a closed month are excluded
  let closed = new Set();
  // Load this period's invoices
  try {
    // GET /invoices for the current period
    const inv = await api("/invoices", { query: { period: currentPeriod() } });
    // Tenant ids whose invoice is finalized or paid
    closed = new Set(inv.filter((i) => i.status === "finalized" || i.status === "paid").map((i) => i.tenant_id));
  // If invoices cannot be loaded, fall back to all active tenants
  } catch (e) { /* fall back to all active tenants */ }
  // Use up to 4 active tenants with an open period
  const pool = tenants.filter((t) => t.status === "active" && !closed.has(t.id)).slice(0, 4);
  // Nothing to test: tell the admin and stop
  if (!pool.length) return toast("Every active tenant's month is finalized — nothing can accept events. Void an invoice or reset demo data.", { type: "error" });
  // Show which tenants take part
  qs("#st-pool").textContent = pool.map((t) => t.name).join(", ");

  // Disable the button while running
  S.start.disabled = true;
  // Show a spinner and running label
  S.start.replaceChildren(el("span", { class: "spinner-border spinner-border-sm", "aria-hidden": "true" }), "Storm running…");
  // Reset the verdict panel's state class
  S.check.className = "ml-check";
  // Interim message while the 'before' usage snapshot is taken
  S.check.replaceChildren(el("span", { class: "ml-check__icon" }, icon("refresh", 16)), el("span", { text: "Taking a usage snapshot before the storm…" }));

  // Billing period (YYYY-MM)
  const period = currentPeriod();
  // Seeded random generator
  const r = rng(seed);
  // Unique run token so reruns do not collide on event ids
  const run = Date.now().toString(36);
  // Start of the current UTC month
  const start = Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1);
  // One minute ago, to keep timestamps in the past
  const end = Date.now() - 60000;
  // 1) unique events + expected totals
  // Expected added usage per tenant and meter, starting at zero
  const expected = Object.fromEntries(pool.map((t) => [t.id, { api_calls: 0, emails_sent: 0 }]));
  // Per-tenant list of events to send (including repeats)
  const byTenant = Object.fromEntries(pool.map((t) => [t.id, []]));
  // Generate each unique event
  for (let i = 0; i < unique; i++) {
    // Pick a tenant at random
    const t = pool[Math.floor(r() * pool.length)];
    // 80% API calls, 20% emails
    const meter = r() < 0.8 ? "api_calls" : "emails_sent";
    // Quantity 1 to 50
    const quantity = 1 + Math.floor(r() * 50);
    // Random timestamp between month start and now, as ISO UTC
    const ts = new Date(start + r() * Math.max(1000, end - start)).toISOString().replace(/\.\d{3}Z$/, "Z");
    // Event with a deterministic unique id (idempotency key)
    const ev = { event_id: `storm-${seed}-${run}-${i}`, meter, quantity, timestamp: ts };
    // Count the quantity once toward expected usage, however many times it is sent
    expected[t.id][meter] += quantity;
    // Number of times this event will be sent, 1 to maxRep
    const reps = 1 + Math.floor(r() * maxRep);
    // Queue the same event object that many times (the retries)
    for (let k = 0; k < reps; k++) byTenant[t.id].push(ev);
  }
  // 2) shuffle each tenant's sends, cut into batches of 500, interleave tenants
  // Batches of 500 sends
  const batches = [];
  // For each tenant:
  for (const [tid, sends] of Object.entries(byTenant)) {
    // shuffle its sends (Fisher-Yates) so retries are interleaved,
    for (let i = sends.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [sends[i], sends[j]] = [sends[j], sends[i]]; }
    // then cut them into batches of 500
    for (let i = 0; i < sends.length; i += 500) batches.push({ tid, events: sends.slice(i, i + 500) });
  }
  // Shuffle the batches too, so tenants interleave
  for (let i = batches.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [batches[i], batches[j]] = [batches[j], batches[i]]; }
  // Total number of requests events that will be sent
  const totalSends = batches.reduce((s, b) => s + b.events.length, 0);

  // 3) snapshot before
  // Usage per tenant before the storm
  let before;
  // Fetch all tenants' usage in parallel
  try {
    // GET /usage per tenant, keep the meter totals
    before = Object.fromEntries(await Promise.all(pool.map(async (t) => [t.id, (await api("/usage", { query: { period, tenant_id: t.id } })).meters])));
  // On failure show the error, restore the button and stop
  } catch (e) { errorToast(e); return resetBtn(); }

  // 4) fire with N concurrent workers
  // Counters: accepted, duplicates, rejected, sent
  const c = { accepted: 0, dup: 0, rej: 0, sent: 0 };
  // Reset the three counters on screen
  for (const k of ["accepted", "dup", "rej"]) { S[k].dataset.value = 0; S[k].textContent = "0"; }
  // Reset the vault counter
  S.vault.textContent = "0";
  // Verdict panel: sending progress message
  S.check.replaceChildren(el("span", { class: "ml-check__icon" }, icon("bolt", 16)), el("span", { text: `Sending ${formatInt(totalSends)} requests for ${formatInt(unique)} unique events from ${workers} workers…` }));
  // Log the storm parameters
  log(200, `storm start · ${formatInt(unique)} unique × 1–${maxRep} repeats = ${formatInt(totalSends)} sends · ${batches.length} batches · seed ${seed}`);
  // Start time for the duration
  const t0 = performance.now();
  // Index of the next unsent batch, shared by all workers
  let next = 0;
  // Counter used to repaint the UI every other batch
  let tick = 0;
  // Rejection reasons tally
  const reasons = {};
  // Each worker pulls batches until none are left
  const worker = async () => {
    // Loop while batches remain
    while (next < batches.length) {
      // Take the next batch (single-threaded JS, so this is race-free)
      const b = batches[next++];
      // Send it
      try {
        // POST /events/batch for the batch's tenant
        const res = await api("/events/batch", { method: "POST", body: { events: b.events }, query: { tenant_id: b.tid } });
        // Add this batch's outcome counts to the totals
        c.accepted += res.accepted; c.dup += res.duplicates; c.rej += res.rejected.length;
        // Tally rejection reasons
        for (const x of res.rejected) reasons[x.error] = (reasons[x.error] || 0) + 1;
        // Spawn particles for the outcome
        fx.burst(res.accepted, res.duplicates, res.rejected.length);
      // A failed request counts all its events as rejected
      } catch (e) {
        // Add to rejected total
        c.rej += b.events.length;
        // Show the failure as red particles
        fx.burst(0, 0, b.events.length);
      }
      // Count the events as sent
      c.sent += b.events.length;
      // Repaint every second batch and after the last one
      if (++tick % 2 === 0 || next >= batches.length) paint();
    }
  };
  // Update counters, text and progress bar
  const paint = () => {
    // Animate accepted count
    countUp(S.accepted, c.accepted, formatInt, { duration: 0.4 });
    // duplicates count
    countUp(S.dup, c.dup, formatInt, { duration: 0.4 });
    // rejected count
    countUp(S.rej, c.rej, formatInt, { duration: 0.4 });
    // vault count follows accepted
    countUp(S.vault, c.accepted, formatInt, { duration: 0.4 });
    // Show 'sent / total sends'
    S.sent.textContent = `${formatInt(c.sent)} / ${formatInt(totalSends)} sends`;
    // Progress as a percentage
    const w = (c.sent / totalSends) * 100 + "%";
    // Set bar width
    S.bar.style.width = w;
  };
  // Start the workers and wait for all
  await Promise.all(Array.from({ length: workers }, worker));
  // Final repaint
  paint();
  // Elapsed seconds, one decimal
  const secs = ((performance.now() - t0) / 1000).toFixed(1);

  // 5) snapshot after + compare
  // Usage per tenant after the storm
  const after = Object.fromEntries(await Promise.all(pool.map(async (t) => [t.id, (await api("/usage", { query: { period, tenant_id: t.id } })).meters])));
  // Pass if exactly one acceptance per unique event
  let pass = c.accepted === unique;
  // Per-tenant result lines for the log
  const lines = [];
  // For each tenant and meter
  for (const t of pool) for (const m of ["api_calls", "emails_sent"]) {
    // Growth in usage during the storm
    const delta = after[t.id][m] - before[t.id][m];
    // Must equal the sum of unique quantities
    const ok = delta === expected[t.id][m];
    // Any mismatch fails the whole run
    if (!ok) pass = false;
    // Log line with delta, expected and a check mark or cross
    lines.push(`${t.name} ${m}: +${formatInt(delta)} (expected +${formatInt(expected[t.id][m])}) ${ok ? "✔" : "✘"}`);
  }
  // Total expected units across all tenants
  const expTotal = Object.values(expected).reduce((s, x) => s + x.api_calls + x.emails_sent, 0);
  // Style the verdict panel as pass or fail
  S.check.className = `ml-check ${pass ? "is-pass" : "is-fail"}`;
  // Fill the panel:
  S.check.replaceChildren(
    // icon,
    el("span", { class: "ml-check__icon" }, icon(pass ? "check" : "alert", 18)),
    // text block
    el("div", {},
      // Headline: no double counting, or a mismatch warning
      el("strong", { text: pass ? `Usage total = expected · zero double counting` : "Mismatch — some sends were double counted or lost" }),
      // Details: counts, duration and total growth
      el("div", { class: "ml-hint mt-1", text: `${formatInt(totalSends)} sends in ${secs}s → accepted ${formatInt(c.accepted)} (unique ${formatInt(unique)}), duplicates ${formatInt(c.dup)}, rejected ${formatInt(c.rej)}. Usage grew by exactly ${formatInt(expTotal)} units across ${pool.length} tenants.` })));
  // Small pop animation on the icon
  pop(S.check.querySelector(".ml-check__icon"));
  // Log the summary
  log(pass ? 201 : 409, `storm done in ${secs}s · accepted=${c.accepted} duplicates=${c.dup} rejected=${c.rej} · ${pass ? "PASS" : "FAIL"}`);
  // Log each tenant and meter line
  lines.forEach((l) => log(200, "  " + l));
  // Log rejection reasons
  for (const [err, n] of Object.entries(reasons)) log(409, `  rejected ${formatInt(n)} × ${err}`);
  // Celebrate on success
  if (pass) {
    // Position of the panel
    const rect = S.check.getBoundingClientRect();
    // Confetti near its corner
    confetti(rect.left + 30, rect.top + 20, 40);
  }
  // Restore the button
  resetBtn();
}

// Restore the start button after a run
function resetBtn() {
  // Enable it
  S.start.disabled = false;
  // Put the normal icon and label back
  S.start.replaceChildren(icon("bolt", 16), "Run retry storm");
}

/** Canvas particles: accepted dots fly into the ledger vault, duplicates bounce off the shield. */
// Create a particle animation on the canvas
function particleField(canvas) {
  // 2D drawing context
  const ctx = canvas.getContext("2d");
  // Live particles
  const parts = [];
  // Canvas size and device pixel ratio
  let w = 0, h = 0, dpr = 1;
  // Resize handler
  const resize = () => {
    // Cap pixel ratio at 2
    dpr = Math.min(2, window.devicePixelRatio || 1);
    // CSS size
    w = canvas.clientWidth; h = canvas.clientHeight;
    // Backing store size scaled for sharpness
    canvas.width = w * dpr; canvas.height = h * dpr;
    // Draw in CSS pixels
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };
  // Initial sizing
  resize();
  // Keep sized when the canvas resizes
  new ResizeObserver(resize).observe(canvas);
  // Accent colour from the theme, green by default
  const accent = () => getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "#22c55e";
  // Current colour
  let color = accent();
  // Refresh colour when the theme changes
  window.addEventListener("ml:themechange", () => (color = accent()));

  // Add a particle of a kind (ok, dup or rej)
  const spawn = (kind) => {
    // Random height
    const y = 20 + Math.random() * (h - 60);
    // Particle: start left, move right, drift towards the middle
    parts.push({ kind, x: -6, y, vx: 2.4 + Math.random() * 2.6, vy: (h / 2 - y) * 0.004 + (Math.random() - 0.5) * 0.4, life: 1, r: kind === "ok" ? 2.6 : 2.1, bounced: false });
  };
  // Animation step
  const step = () => {
    // Clear the canvas
    ctx.clearRect(0, 0, w, h);
    // X of the shield line
    const shieldX = w - 130;
    // Draw the dashed shield line
    // shield line
    // Faint line colour
    ctx.strokeStyle = "rgba(255,255,255,.12)";
    // Dashed pattern
    ctx.setLineDash([4, 6]);
    // Draw it
    ctx.beginPath(); ctx.moveTo(shieldX, 16); ctx.lineTo(shieldX, h - 40); ctx.stroke();
    // Reset dashes
    ctx.setLineDash([]);
    // Iterate backwards so removal is safe
    for (let i = parts.length - 1; i >= 0; i--) {
      // Current particle
      const p = parts[i];
      // Move it
      p.x += p.vx; p.y += p.vy;
      // Duplicates and rejects bounce off the shield once
      if (p.kind !== "ok" && !p.bounced && p.x >= shieldX - 4) { p.bounced = true; p.vx = -p.vx * 0.5; p.vy = (Math.random() - 0.5) * 3; }
      // Bounced particles fade out
      if (p.bounced) p.life -= 0.025;
      // Accepted particles pass through, curve towards the vault and fade
      if (p.kind === "ok" && p.x > shieldX) { p.vy += (h / 2 - p.y) * 0.02; p.life -= 0.04; }
      // Remove dead or off-screen particles
      if (p.life <= 0 || p.x > w + 10) { parts.splice(i, 1); continue; }
      // Alpha follows remaining life
      ctx.globalAlpha = Math.max(0, p.life);
      // Colour: accepted accent, duplicates grey, rejected red
      ctx.fillStyle = p.kind === "ok" ? color : p.kind === "dup" ? "rgba(220,224,222,.75)" : "#f87171";
      // Draw the particle
      ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2); ctx.fill();
      // Accepted particles also get a soft glow
      if (p.kind === "ok") { ctx.globalAlpha = Math.max(0, p.life) * 0.25; ctx.beginPath(); ctx.arc(p.x, p.y, p.r * 3, 0, Math.PI * 2); ctx.fill(); }
    }
    // Reset alpha
    ctx.globalAlpha = 1;
  };
  // Public API of the particle field
  return {
    // Spawn particles for one batch result
    burst(ok, dup, rej) {
      // Skip animation when reduced motion is on
      if (reduced) return;
      // Scale down large batches so at most ~40 particles show
      const scale = Math.max(1, (ok + dup + rej) / 40);
      // Particles per kind, capped at 30
      const n = (x) => Math.min(30, Math.ceil(x / scale));
      // Spawn accepted particles at random delays,
      for (let i = 0; i < n(ok); i++) setTimeout(() => spawn("ok"), Math.random() * 400);
      // duplicates,
      for (let i = 0; i < n(dup); i++) setTimeout(() => spawn("dup"), Math.random() * 400);
      // rejected
      for (let i = 0; i < n(rej); i++) setTimeout(() => spawn("rej"), Math.random() * 400);
    },
  };
}

// ---------------- boot ----------------
// Load tenants and set up the page
try {
  // GET /tenants
  tenants = await api("/tenants");
  // Fill the picker, marking suspended tenants
  tenantSel.replaceChildren(...tenants.map((t) => el("option", { value: t.id, text: `${t.name}${t.status === "suspended" ? " (suspended)" : ""}` })));
  // Preview the stress-test tenant pool (first four active tenants) before a run picks the open-month ones
  qs("#st-pool").textContent = tenants.filter((t) => t.status === "active").slice(0, 4).map((t) => t.name).join(", ");
  // Show the period label
  qs("#st-period").textContent = periodLabel(currentPeriod());
  // Pre-fill a new event id
  newId();
  // Pre-fill the timestamp
  f.ts.value = nowIso();
  // Fade in the page cards
  reveal(document.querySelectorAll(".ml-sim-card, .ml-storm"), { stagger: 0.1 });
// On failure
} catch (e) {
  // Show the error with a retry, except for 401 (the route guard redirects)
  if (e.status !== 401) errorToast(e, () => location.reload());
}
