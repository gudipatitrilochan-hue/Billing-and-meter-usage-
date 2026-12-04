// In-browser implementation of the PRD Section 9 API contract, used during the frontend phase.
// It enforces the same rules the FastAPI backend will: tenant from key, idempotency on
// (tenant_id, event_id), validation codes, closed periods, invoice state machine, 404 isolation.
// Responses are {status, body} with errors shaped {error, detail}.

// Shared frontend config (mock admin key, currency).
import { CONFIG } from "../config.js";
// Pricing engine: graduated-tier invoice builder, tier validation and tier label formatter.
import { buildInvoice, validateTiers, tierLabel } from "../pricing.js";
// Seed data builder plus date/period and crypto helpers shared with the mock.
import { buildSeed, periodOf, periodStart, daysIn, sha256, tokenUrlSafe } from "./seed.js";

// localStorage key under which the whole mock database is persisted (v1 = storage layout).
const STORE_KEY = "ml_mock_db_v1";
// Valid event_id: 1 to 64 letters, digits, '-' or '_' (PRD ingestion rule).
const EVENT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
// Valid billing period 'YYYY-MM' with month 01 to 12.
const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
// Meters that clients may send events for; pdf_links is written only by the PDF route.
const METER_IDS = ["api_calls", "emails_sent"];

// In-memory copy of the database; null until load() has run.
let db = null;
let index = null; // Map "tenant|event_id" -> row
// Pending load() promise so concurrent first calls share one seed/parse.
let loading = null;
// Ensures the 'storage full' browser event fires only once.
let storageWarned = false;

// ---------------- persistence ----------------

// Lazily loads the database from localStorage, or seeds it, exactly once.
async function load() {
  // Already loaded: reuse it.
  if (db) return db;
  // Load in progress: await the same promise.
  if (loading) return loading;
  // Wrap the load in a promise so concurrent callers wait on it.
  loading = (async () => {
    // Raw JSON string from storage, if any.
    let raw = null;
    // Reading storage can throw (private mode); treat that as 'nothing stored'.
    try { raw = localStorage.getItem(STORE_KEY); } catch (e) {}
    // If something was stored, try to parse it.
    if (raw) {
      // A corrupt blob is discarded so the seed is rebuilt.
      try { db = JSON.parse(raw); } catch (e) { db = null; }
    }
    // Missing or older-schema data is replaced by fresh seed data.
    if (!db || db.version !== 2) {
      // Build the deterministic demo dataset (plans, tenants, events, invoices).
      db = await buildSeed();
      // Save the new seed so a reload keeps the same data.
      persist();
    }
    // Build the (tenant|event_id) lookup used for idempotency checks.
    rebuildIndex();
    // Resolve the loaded database to the caller.
    return db;
  })();
  // Return the promise so callers can await it.
  return loading;
}

// Rebuild the idempotency index: one entry per stored (tenant_id, event_id).
function rebuildIndex() {
  // Fresh Map keyed 'tenant|event_id' -> event row.
  index = new Map();
  // Index every stored event row by tenant id and event id.
  for (const e of db.events) index.set(e[0] + "|" + e[1], e);
}

// Handle of the pending debounced save.
let persistTimer = null;
// Debounced save: coalesces bursts of writes into one localStorage write.
function persist() {
  // Cancel any earlier pending save.
  clearTimeout(persistTimer);
  // Schedule the write 60 ms out.
  persistTimer = setTimeout(() => {
    // Writes can fail when storage is full.
    try {
      // Serialise the whole database to localStorage.
      localStorage.setItem(STORE_KEY, JSON.stringify(db));
    // Quota exceeded or storage blocked.
    } catch (e) {
      // Warn only the first time.
      if (!storageWarned) {
        // Remember that the warning was sent.
        storageWarned = true;
        // Tell the UI (ml:mock-storage-full) so it can show a banner; data stays in memory.
        window.dispatchEvent(new CustomEvent("ml:mock-storage-full"));
      }
    }
  // Save delay in milliseconds.
  }, 60);
}

// Wipe saved demo data and reseed (the 'reset demo' action).
export async function resetMock() {
  // Remove the stored blob; ignore storage errors.
  try { localStorage.removeItem(STORE_KEY); } catch (e) {}
  // Drop in-memory state so load() reseeds.
  db = null; loading = null;
  // Reload: builds a fresh seed.
  await load();
  // Write immediately so a quick page reload does not lose the reset.
  persistNow();
}
// Synchronous save without the debounce delay.
function persistNow() {
  // Cancel any pending debounced save.
  clearTimeout(persistTimer);
  // Best-effort write; failures are ignored.
  try { localStorage.setItem(STORE_KEY, JSON.stringify(db)); } catch (e) {}
}

// Returns the demo credentials shown on the login screen (admin key plus one key per tenant).
export async function demoKeys() {
  // Make sure the database exists.
  await load();
  // Only tenants that have a stored demo key are listed (tenants created later have none).
  return { admin: CONFIG.MOCK_ADMIN_KEY, tenants: db.tenants.map((t) => ({ id: t.id, name: t.name, key: db.demoKeys[t.id] })).filter((t) => t.key) };
}

// ---------------- helpers ----------------

// Error carrying an HTTP status and the {error, detail} body of the API contract.
class HttpError extends Error {
  // Store the status code, machine error code and human detail.
  constructor(status, error, detail) { super(detail); this.status = status; this.error = error; this.detail = detail; }
}
// Helper that aborts the current route with an HttpError (caught in handle()).
const fail = (status, error, detail) => { throw new HttpError(status, error, detail); };
// Current time as an ISO 8601 UTC string for created_at/paid_at style fields.
const nowIso = () => new Date().toISOString();

// Look up a plan by id; undefined if missing.
function planById(id) { return db.plans.find((p) => p.id === id); }
// Look up a tenant by id; undefined if missing.
function tenantById(id) { return db.tenants.find((t) => t.id === id); }

// Shape a plan for API output.
function planOut(p) {
  // A plan is locked once any non-draft invoice used it, so its prices cannot be edited.
  const locked = db.invoices.some((i) => i.plan_id === p.id && i.status !== "draft");
  // Expose the public plan fields plus the locked flag and the price tiers.
  return { id: p.id, name: p.name, base_fee_paise: p.base_fee_paise, currency: p.currency, active: !!p.active, created_at: p.created_at, locked, tiers: p.tiers };
}

function tenantOut(t) {
  // Shape a tenant for API output; the full key and its hash are never returned.
  return {
    // Identity, plan and status fields.
    // Partial key display: first 7 chars of the prefix, an ellipsis, last 4 chars.
    id: t.id, name: t.name, plan_id: t.plan_id, status: t.status, created_at: t.created_at,
    key_prefix: t.key_prefix, key_masked: `${t.key_prefix.slice(0, 7)}…${t.key_last4}`,
  };
}

// Total usage per meter for one tenant in one period (e.g. '2026-09').
function usageFor(tenantId, period) {
  // Start every meter at zero so absent meters still appear.
  const out = { api_calls: 0, emails_sent: 0, pdf_links: 0 };
  // Sum quantity for this tenant's events whose occurred-at month matches the period.
  for (const e of db.events) if (e[0] === tenantId && periodOf(e[4]) === period) out[e[2]] += e[3];
  // Return the per-meter totals.
  return out;
}

// Usage per meter for every tenant in one period (admin overview).
function usageAll(period) {
  // Map tenant_id -> meter totals.
  const out = {};
  // Pre-fill zeros so tenants with no events still appear.
  for (const t of db.tenants) out[t.id] = { api_calls: 0, emails_sent: 0, pdf_links: 0 };
  // One pass over events, adding each into its tenant and meter bucket.
  for (const e of db.events) if (periodOf(e[4]) === period && out[e[0]]) out[e[0]][e[2]] += e[3];
  // Return the map.
  return out;
}

// Compute an unsaved invoice estimate; usage can be passed in to avoid recomputing.
function estimate(tenant, period, usage = usageFor(tenant.id, period)) {
  // The tenant's current plan.
  const plan = planById(tenant.plan_id);
  // Apply graduated tiers and the base fee (amounts in paise).
  const inv = buildInvoice(plan, usage);
  // Build the estimate body.
  return {
    // Identity of tenant, period and plan, plus the usage that was priced.
    tenant_id: tenant.id, period, plan_id: plan.id, plan_name: plan.name, usage,
    // Base fee and grand total in paise; saved:false marks it as not an invoice yet.
    base_fee_paise: inv.base_fee, total_paise: inv.total, saved: false,
    // One line per meter tier, renamed to the API field names.
    lines: inv.lines.map((l) => ({ meter_id: l.meter, tier_label: l.tier, units: l.units, price_per_1000_paise: l.per_1000, amount_paise: l.amount })),
  };
}

// A period is closed once the tenant's invoice for it is finalized or paid.
function isClosed(tenantId, period) {
  // True if such an invoice exists; closed periods reject new events.
  return db.invoices.some((i) => i.tenant_id === tenantId && i.period === period && (i.status === "finalized" || i.status === "paid"));
}

// Read and validate the ?period= query parameter.
function checkPeriod(q, required = true) {
  // Raw period text.
  const p = q.get("period");
  // Missing: error if required, otherwise default to the current month.
  if (!p) { if (required) fail(400, "bad_period", "period is required, format YYYY-MM"); return periodOf(Date.now()); }
  // Malformed period is a 400.
  if (!PERIOD_RE.test(p)) fail(400, "bad_period", "period must look like 2026-09");
  // Valid period.
  return p;
}

// Shape an invoice for API output, with or without line items.
function invoiceOut(inv, withLines = true) {
  // Find the tenant to attach its display name.
  const t = tenantById(inv.tenant_id);
  // Copy the invoice and add tenant_name (falls back to the id).
  const o = { ...inv, tenant_name: t ? t.name : inv.tenant_id };
  // List views omit line items.
  if (!withLines) delete o.lines;
  // Detail views get copies of the lines so callers cannot mutate stored data.
  else o.lines = inv.lines.map((l) => ({ ...l }));
  // Return the shaped copy.
  return o;
}

// ---------------- auth ----------------

// Work out who is calling from the request headers.
async function resolveAuth(headers) {
  // Admin credential header.
  const adminKey = headers["X-Admin-Key"];
  // Tenant API key header.
  const apiKey = headers["X-Api-Key"];
  // An admin key was sent.
  if (adminKey) {
    // Correct admin key: full admin access.
    if (adminKey === CONFIG.MOCK_ADMIN_KEY) return { role: "admin" };
    // Wrong admin key and no tenant key to fall back on: 401.
    if (!apiKey) fail(401, "bad_key", "Key not recognised");
  }
  // A tenant key was sent.
  if (apiKey) {
    // Keys are stored only as SHA-256 hashes, so hash the presented key to compare.
    const h = await sha256(apiKey);
    // Tenant is derived from the key, never from the request body.
    const t = db.tenants.find((x) => x.api_key_hash === h);
    // No tenant matches: 401 bad_key.
    if (!t) fail(401, "bad_key", "Key not recognised");
    // Suspended tenants are refused with 403.
    if (t.status === "suspended") fail(403, "tenant_suspended", "This tenant is suspended");
    // Authenticated as that tenant.
    return { role: "tenant", tenant: t };
  }
  // No credentials sent; routes decide whether that is allowed.
  return { role: null };
}

// Guard: any valid credential (admin or tenant) is required, else 401.
const requireAny = (a) => { if (!a.role) fail(401, "missing_key", "Send X-Api-Key or X-Admin-Key"); };
// Guard: only the admin key is allowed, else 403 admin_only.
const requireAdmin = (a) => { requireAny(a); if (a.role !== "admin") fail(403, "admin_only", "This route needs the admin key"); };

/** Tenant for a tenant-scoped route: from the key, or ?tenant_id= for admin. */
// Pick the tenant a route acts on; optional makes admin's tenant_id optional.
function scopeTenant(a, q, { optional = false } = {}) {
  // Must be authenticated.
  requireAny(a);
  // Tenant callers are always scoped to their own tenant, ignoring any tenant_id they send.
  if (a.role === "tenant") return a.tenant;
  // Admins choose the tenant via ?tenant_id=.
  const id = q.get("tenant_id");
  // No id: return null when optional, otherwise 400.
  if (!id) { if (optional) return null; fail(400, "tenant_required", "Admin must pass ?tenant_id="); }
  // Look the tenant up.
  const t = tenantById(id);
  // Unknown tenant: 404.
  if (!t) fail(404, "not_found", "Tenant not found");
  // Return the chosen tenant.
  return t;
}

// ---------------- ingestion ----------------

// Validate one usage event; returns [status, code, detail] on error or {ms, period} on success.
function validateEvent(ev, tenant) {
  // Body must be a JSON object.
  if (!ev || typeof ev !== "object") return [400, "invalid_event", "Event must be a JSON object"];
  // Pull out the four client-supplied fields.
  const { event_id, meter, quantity, timestamp } = ev;
  // event_id must match the allowed pattern.
  // Otherwise reject with invalid_event_id.
  if (typeof event_id !== "string" || !EVENT_ID_RE.test(event_id))
    return [400, "invalid_event_id", "event_id must be 1 to 64 letters, digits, - or _"];
  // Unknown meters are rejected.
  if (!METER_IDS.includes(meter)) return [400, "unknown_meter", `meter must be one of ${METER_IDS.join(", ")}`];
  // quantity must be an integer from 1 to 1,000,000.
  // Otherwise reject with invalid_quantity.
  if (typeof quantity !== "number" || !Number.isInteger(quantity) || quantity < 1 || quantity > 1000000)
    return [400, "invalid_quantity", "quantity must be an integer from 1 to 1,000,000"];
  // Accept only ISO 8601 timestamps with a zone and parse them to epoch ms; anything else gives NaN.
  const ms = typeof timestamp === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(timestamp) ? Date.parse(timestamp) : NaN;
  // Unparseable timestamp: 400.
  if (Number.isNaN(ms)) return [400, "bad_timestamp", "timestamp must be ISO 8601, e.g. 2026-09-14T10:21:05Z"];
  // Allow at most 5 minutes of clock skew into the future.
  if (ms > Date.now() + 5 * 60000) return [400, "bad_timestamp", "timestamp is more than 5 minutes in the future"];
  // The billing period is derived from when the usage occurred.
  const period = periodOf(ms);
  // Return parsed time and period for the caller.
  return { ms, period };
}

/** Returns {code, status, body} for one event; inserts if new. */
// Store one event idempotently; returns {code, body} using 201/200/409/400 semantics.
function ingestOne(ev, tenant) {
  // Validate first.
  const v = validateEvent(ev, tenant);
  // Validation errors are returned as the standard {error, detail} body.
  if (Array.isArray(v)) return { code: v[0], body: { error: v[1], detail: v[2] } };
  // Idempotency key: one event per (tenant_id, event_id).
  const key = tenant.id + "|" + ev.event_id;
  // Look for a previously stored event with that key.
  const existing = index.get(key);
  // "INSERT ... ON CONFLICT DO NOTHING" then compare with the stored row.
  // Event_id already seen: duplicate or conflict.
  if (existing) {
    // Same meter, quantity and timestamp means an exact replay.
    const same = existing[2] === ev.meter && existing[3] === ev.quantity && existing[4] === v.ms;
    // Exact replay: 200 'duplicate', nothing stored again.
    if (same) return { code: 200, body: { status: "duplicate", event_id: ev.event_id } };
    // Same id with different data: 409 conflict.
    return { code: 409, body: { error: "event_id_reused", detail: "event_id was already used with different data" } };
  }
  // New event for a closed period is rejected so finalized invoices never change.
  if (isClosed(tenant.id, v.period))
    return { code: 409, body: { error: "period_closed", detail: `The ${v.period} invoice is finalized; new events for it are rejected` } };
  // Stored row: tenant, event_id, meter, quantity, occurred ms, received ms.
  const row = [tenant.id, ev.event_id, ev.meter, ev.quantity, v.ms, Date.now()];
  // Append to the event list.
  db.events.push(row);
  // Register in the index so later replays are detected.
  index.set(key, row);
  // 201 accepted, echoing the billing period it falls in.
  return { code: 201, body: { status: "accepted", event_id: ev.event_id, period: v.period } };
}

// ---------------- invoices ----------------

// Create or refresh the invoice for one tenant and period; returns what happened.
function generateFor(tenant, period) {
  // Find a non-void invoice for this tenant and period.
  const existing = db.invoices.find((i) => i.tenant_id === tenant.id && i.period === period && i.status !== "void");
  // Finalized or paid invoices are immutable, so skip them.
  if (existing && existing.status !== "draft") return "skipped_finalized";
  // Price current usage.
  const est = estimate(tenant, period);
  // Keep the line items for storing.
  const lines = est.lines;
  // A draft exists: regenerate it in place.
  if (existing) {
    // Overwrite price-related fields with the new estimate.
    Object.assign(existing, {
      // Plan snapshot and base fee.
      plan_id: est.plan_id, plan_name: est.plan_name, base_fee_paise: est.base_fee_paise,
      // Total, lines and a refreshed timestamp.
      total_paise: est.total_paise, lines, created_at: nowIso(),
    });
    // Report 'updated'.
    return "updated";
  }
  // No invoice yet: create a draft.
  db.invoices.push({
    // Next sequential id; number stays null until finalization.
    // Owner, period and plan snapshot.
    id: ++db.seq.invoice, number: null, tenant_id: tenant.id, period,
    // Plan name and the draft status.
    plan_id: est.plan_id, plan_name: est.plan_name, status: "draft",
    // Fee and total in paise.
    base_fee_paise: est.base_fee_paise, total_paise: est.total_paise,
    // Lifecycle timestamps and payment fields start empty.
    // Timestamps and payment fields.
    created_at: nowIso(), finalized_at: null, paid_at: null, voided_at: null, void_reason: null, payment_method: null,
    // Line items from the estimate.
    lines,
  });
  // Report 'created'.
  return "created";
}

// Fetch an invoice the caller is allowed to see.
function findInvoiceFor(a, id) {
  // Find by id, comparing as strings (path ids arrive as text).
  const inv = db.invoices.find((i) => String(i.id) === String(id));
  // Another tenant's invoice is 404, not 403, so ids cannot be probed.
  // Missing or another tenant's invoice: same 404.
  if (!inv || (a.role === "tenant" && inv.tenant_id !== a.tenant.id)) fail(404, "not_found", "Invoice not found");
  // Return the invoice.
  return inv;
}

// ---------------- router ----------------

// Registered routes: method, compiled path regex and handler.
const routes = [];
// Register a route; '{name}' segments become named regex groups matching one path segment.
const route = (method, pattern, fn) => routes.push({ method, re: new RegExp("^" + pattern.replace(/\{(\w+)\}/g, "(?<$1>[^/]+)") + "$"), fn });

// GET /me: who am I.
route("GET", "/me", async (a) => {
  // Any valid key may call it.
  requireAny(a);
  // Admin gets just the role; tenants get their profile and plan.
  return { body: a.role === "admin" ? { role: "admin" } : { role: "tenant", tenant: { ...tenantOut(a.tenant), plan: planOut(planById(a.tenant.plan_id)) } } };
});

// POST /events: ingest a single event.
route("POST", "/events", async (a, q, body) => {
  // Resolve the tenant (own key, or ?tenant_id= for admin).
  const t = scopeTenant(a, q);
  // Validate and store.
  const r = ingestOne(body, t);
  // Save only when something was stored or recognised.
  if (r.code >= 201 || r.code === 200) persist();
  // Return the ingest status and body.
  return { status: r.code, body: r.body };
});

// POST /events/batch: ingest up to 1,000 events, each judged independently.
route("POST", "/events/batch", async (a, q, body) => {
  // Resolve the tenant.
  const t = scopeTenant(a, q);
  // Pull the events array from the body.
  const list = body && body.events;
  // Body must contain an events array.
  if (!Array.isArray(list)) fail(400, "invalid_batch", "Body must be {events: [...]}");
  // Batch size cap; rejected before storing anything.
  if (list.length > 1000) fail(400, "batch_too_large", "A batch can hold at most 1,000 events; nothing was stored");
  // Counters for the summary.
  let accepted = 0, duplicates = 0;
  // Per-event errors with their position.
  const rejected = [];
  // Process events in order.
  list.forEach((ev, i) => {
    // Ingest one event.
    const r = ingestOne(ev, t);
    // 201: count it as newly accepted.
    if (r.code === 201) accepted++;
    // 200: count it as an idempotent duplicate.
    else if (r.code === 200) duplicates++;
    // Anything else is a rejection with its index and reason.
    else rejected.push({ index: i, error: r.body.error, detail: r.body.detail });
  });
  // Persist once if anything new was stored.
  if (accepted) persist();
  // Summary of accepted, duplicate and rejected events.
  return { body: { accepted, duplicates, rejected } };
});

// GET /events/recent: latest events, newest first.
route("GET", "/events/recent", async (a, q) => {
  // Tenant filter; admin may omit it to see all tenants.
  const t = scopeTenant(a, q, { optional: true });
  // Limit defaults to 20 and is capped at 100.
  const limit = Math.min(100, parseInt(q.get("limit") || "20", 10) || 20);
  // Result list.
  const out = [];
  // Walk backwards from the newest stored event until enough rows are found.
  for (let i = db.events.length - 1; i >= 0 && out.length < limit; i--) {
    // Current event row.
    const e = db.events[i];
    // Skip other tenants' events.
    if (t && e[0] !== t.id) continue;
    // Hide events whose received time is still in the future (seed data for the current day).
    if (e[5] > Date.now()) continue;
    // Add the event with readable tenant name and ISO timestamps.
    out.push({ tenant_id: e[0], tenant_name: tenantById(e[0])?.name, event_id: e[1], meter: e[2], quantity: e[3], occurred_at: new Date(e[4]).toISOString(), received_at: new Date(e[5]).toISOString() });
  }
  // Return the list.
  return { body: out };
});

// GET /usage: per-meter totals for one tenant and month.
route("GET", "/usage", async (a, q) => {
  // Resolve the tenant.
  const t = scopeTenant(a, q);
  // Period is required.
  const period = checkPeriod(q);
  // Return totals for that tenant and period.
  return { body: { tenant_id: t.id, period, meters: usageFor(t.id, period) } };
});

// GET /usage/daily: one meter's quantity per day of a month.
route("GET", "/usage/daily", async (a, q) => {
  // Resolve the tenant.
  const t = scopeTenant(a, q);
  // Period is required.
  const period = checkPeriod(q);
  // Meter defaults to api_calls.
  const meter = q.get("meter") || "api_calls";
  // Only known meters are allowed.
  if (!METER_IDS.includes(meter)) fail(400, "unknown_meter", "Unknown meter");
  // Number of days in the month.
  const days = daysIn(period);
  // Epoch ms of the first of the month.
  const start = periodStart(period);
  // One zeroed bucket per day, labelled YYYY-MM-DD.
  const arr = Array.from({ length: days }, (_, i) => ({ day: new Date(start + i * 86400000).toISOString().slice(0, 10), quantity: 0 }));
  // Add up this tenant's events.
  for (const e of db.events) {
    // Skip other tenants, other meters and other months.
    if (e[0] !== t.id || e[2] !== meter || periodOf(e[4]) !== period) continue;
    // Add into the bucket for the event's UTC day.
    arr[new Date(e[4]).getUTCDate() - 1].quantity += e[3];
  }
  // Return the daily series.
  return { body: arr };
});

// GET /usage/estimate: unsaved bill estimate (defaults to the current month).
route("GET", "/usage/estimate", async (a, q) => {
  // Resolve the tenant.
  const t = scopeTenant(a, q);
  // Period optional here.
  const period = checkPeriod(q, false);
  // Return the estimate.
  return { body: estimate(t, period) };
});

// GET /usage/history: totals for each month with data.
route("GET", "/usage/history", async (a, q) => {
  // Resolve the tenant.
  const t = scopeTenant(a, q);
  // Distinct periods that have events for this tenant, sorted ascending.
  const periods = [...new Set(db.events.filter((e) => e[0] === t.id).map((e) => periodOf(e[4])))].sort();
  // Totals per period.
  return { body: periods.map((p) => ({ period: p, meters: usageFor(t.id, p) })) };
});

// GET /overview: admin dashboard numbers for a month.
route("GET", "/overview", async (a, q) => {
  // Admin only.
  requireAdmin(a);
  // Period optional (current month default).
  const period = checkPeriod(q, false);
  // Usage per tenant.
  const usage = usageAll(period);
  // Today's UTC date, for the events-today counter.
  const today = new Date().toISOString().slice(0, 10);
  // Count of events received today.
  let eventsToday = 0;
  // Days in the month.
  const days = daysIn(period);
  // Month start in epoch ms.
  const start = periodStart(period);
  // Daily series with a bucket per meter.
  const daily = Array.from({ length: days }, (_, i) => ({ day: new Date(start + i * 86400000).toISOString().slice(0, 10), api_calls: 0, emails_sent: 0 }));
  // One pass over all events.
  for (const e of db.events) {
    // Count events received today.
    if (new Date(e[5]).toISOString().slice(0, 10) === today) eventsToday++;
    // Add usage to its day if it falls in this period.
    if (periodOf(e[4]) === period) daily[new Date(e[4]).getUTCDate() - 1][e[2]] += e[3];
  }
  // Per-tenant estimate in paise, plan and usage.
  const perTenant = db.tenants.map((t) => ({ tenant_id: t.id, name: t.name, plan_id: t.plan_id, estimate_paise: estimate(t, period, usage[t.id]).total_paise, usage: usage[t.id] }));
  // Finalized (unpaid) invoices count as open.
  const open = db.invoices.filter((i) => i.status === "finalized");
  // Build the overview response.
  return {
    // Response body.
    body: {
      // Period reported.
      period,
      // Events received today.
      events_today: eventsToday,
      // Active tenants that actually used a meter this period.
      active_tenants: db.tenants.filter((t) => t.status === "active" && (usage[t.id].api_calls + usage[t.id].emails_sent) > 0).length,
      // All tenants.
      total_tenants: db.tenants.length,
      // Sum of per-tenant estimates, in paise.
      estimated_revenue_paise: perTenant.reduce((s, x) => s + x.estimate_paise, 0),
      // Number of unpaid finalized invoices.
      open_invoices: open.length,
      // Their combined total in paise.
      open_invoices_paise: open.reduce((s, i) => s + i.total_paise, 0),
      // Grand totals per meter across tenants.
      totals: Object.values(usage).reduce((acc, u) => ({ api_calls: acc.api_calls + u.api_calls, emails_sent: acc.emails_sent + u.emails_sent }), { api_calls: 0, emails_sent: 0 }),
      // Day-by-day series.
      daily,
      // Tenants sorted by highest estimate first.
      tenants: perTenant.sort((x, y) => y.estimate_paise - x.estimate_paise),
    },
  };
});

// GET /plans: active plans, public.
route("GET", "/plans", async () => ({ body: db.plans.filter((p) => p.active).map(planOut) }));
// GET /plans/{id}: one plan, public.
route("GET", "/plans/{id}", async (a, q, b, p) => {
  // Look the plan up.
  const plan = planById(p.id);
  // Unknown plan: 404.
  if (!plan) fail(404, "not_found", "Plan not found");
  // Return the plan.
  return { body: planOut(plan) };
});
// POST /plans: create a plan (admin).
route("POST", "/plans", async (a, q, body) => {
  // Admin only.
  requireAdmin(a);
  // Read fields from the body, tolerating a missing body.
  const { id, name, base_fee_paise, tiers } = body || {};
  // Plan id: 2 to 32 chars of lowercase letters, digits, '-' or '_'.
  if (typeof id !== "string" || !/^[a-z0-9_-]{2,32}$/.test(id)) fail(400, "invalid_plan", "id must be 2–32 lowercase letters, digits, - or _");
  // Name is required.
  if (typeof name !== "string" || !name.trim()) fail(400, "invalid_plan", "name is required");
  // Base fee must be a non-negative integer in paise.
  if (!Number.isInteger(base_fee_paise) || base_fee_paise < 0) fail(400, "invalid_plan", "base_fee_paise must be an integer ≥ 0");
  // Duplicate id: 409.
  if (planById(id)) fail(409, "plan_exists", `A plan with id "${id}" already exists`);
  // Every billable meter needs valid price tiers.
  for (const m of METER_IDS) {
    // Check tiers (contiguous, start at 1, last open-ended).
    const err = validateTiers(tiers && tiers[m]);
    // Report the first tier error as 400.
    if (err) fail(400, "invalid_tiers", `${m}: ${err.message}`);
  }
  // Build the plan; pdf_links defaults to Rs 20 (2,000,000 paise per 1000) per PDF.
  const plan = { id, name: name.trim(), base_fee_paise, currency: "INR", active: 1, created_at: nowIso(), tiers: { api_calls: tiers.api_calls, emails_sent: tiers.emails_sent, pdf_links: tiers.pdf_links || [{ from: 1, to: null, per_1000: 2000000 }] } };
  // Add to the database.
  db.plans.push(plan);
  // Save.
  persist();
  // 201 with the created plan.
  return { status: 201, body: planOut(plan) };
});

// GET /tenants: admin list with usage and estimate.
route("GET", "/tenants", async (a, q) => {
  // Admin only.
  requireAdmin(a);
  // Period optional.
  const period = checkPeriod(q, false);
  // Usage for all tenants.
  const usage = usageAll(period);
  // Return a list.
  return {
    // Each tenant plus its period usage and estimated total in paise.
    body: db.tenants.map((t) => ({ ...tenantOut(t), period, usage: usage[t.id], estimate_paise: estimate(t, period, usage[t.id]).total_paise })),
  };
});
// GET /tenants/{id}: one tenant (admin).
route("GET", "/tenants/{id}", async (a, q, b, p) => {
  // Admin only.
  requireAdmin(a);
  // Look the tenant up.
  const t = tenantById(p.id);
  // Unknown: 404.
  if (!t) fail(404, "not_found", "Tenant not found");
  // Return the tenant.
  return { body: tenantOut(t) };
});
// POST /tenants: create a tenant and its API key (admin).
route("POST", "/tenants", async (a, q, body) => {
  // Admin only.
  requireAdmin(a);
  // Read fields from the body.
  const { id, name, plan_id } = body || {};
  // Tenant id: 3 to 40 chars of lowercase letters, digits or '_'.
  if (typeof id !== "string" || !/^[a-z0-9_]{3,40}$/.test(id)) fail(400, "invalid_tenant", "id must be 3–40 lowercase letters, digits or _");
  // Name is required.
  if (typeof name !== "string" || !name.trim()) fail(400, "invalid_tenant", "name is required");
  // Duplicate id: 409.
  if (tenantById(id)) fail(409, "tenant_exists", `Tenant "${id}" already exists`);
  // Plan must exist.
  if (!planById(plan_id)) fail(404, "plan_not_found", "Plan not found");
  // Generate the secret key; it is shown only once in the response.
  const raw = "ml_" + tokenUrlSafe(24);
  // Store only the key's hash, a display prefix and the last 4 characters.
  const t = { id, name: name.trim(), plan_id, api_key_hash: await sha256(raw), key_prefix: raw.slice(0, 8), key_last4: raw.slice(-4), status: "active", created_at: nowIso() };
  // Add the tenant.
  db.tenants.push(t);
  // Save.
  persist();
  // 201 with the one-time plaintext api_key.
  return { status: 201, body: { ...tenantOut(t), api_key: raw } };
});
// PATCH /tenants/{id}: change plan or status (admin).
route("PATCH", "/tenants/{id}", async (a, q, body, p) => {
  // Admin only.
  requireAdmin(a);
  // Look the tenant up.
  const t = tenantById(p.id);
  // Unknown: 404.
  if (!t) fail(404, "not_found", "Tenant not found");
  // Plan change requested.
  if (body && body.plan_id !== undefined) {
    // New plan must exist.
    if (!planById(body.plan_id)) fail(404, "plan_not_found", "Plan not found");
    // Apply it.
    t.plan_id = body.plan_id;
  }
  // Status change requested.
  if (body && body.status !== undefined) {
    // Only active or suspended allowed.
    if (!["active", "suspended"].includes(body.status)) fail(400, "invalid_status", "status must be active or suspended");
    // Apply it.
    t.status = body.status;
  }
  // Save.
  persist();
  // Return the updated tenant.
  return { body: tenantOut(t) };
});

// POST /invoices/generate: build draft invoices for a month (admin).
route("POST", "/invoices/generate", async (a, q, body) => {
  // Admin only.
  requireAdmin(a);
  // Requested period.
  const period = body && body.period;
  // Period must be YYYY-MM.
  if (!PERIOD_RE.test(period || "")) fail(400, "bad_period", "period must look like 2026-09");
  // Future months cannot be invoiced.
  if (periodStart(period) > Date.now()) fail(400, "future_period", "Cannot generate invoices for a future month");
  // Default: all tenants.
  let list = db.tenants;
  // Optionally limit to one tenant.
  if (body.tenant_id) {
    // Look it up.
    const t = tenantById(body.tenant_id);
    // Unknown: 404.
    if (!t) fail(404, "not_found", "Tenant not found");
    // Only this tenant.
    list = [t];
  }
  // Counters by outcome.
  const res = { created: 0, updated: 0, skipped_finalized: 0 };
  // Generate each and count its outcome.
  for (const t of list) res[generateFor(t, period)]++;
  // Save.
  persist();
  // Return the counts.
  return { body: res };
});

// GET /invoices: list invoices with filters.
route("GET", "/invoices", async (a, q) => {
  // Any valid key.
  requireAny(a);
  // Optional period filter.
  const period = q.get("period");
  // Validate period if given.
  if (period && !PERIOD_RE.test(period)) fail(400, "bad_period", "period must look like 2026-09");
  // Optional status filter.
  const status = q.get("status");
  // Start from all invoices.
  let list = db.invoices;
  // Tenants see only their own invoices.
  if (a.role === "tenant") list = list.filter((i) => i.tenant_id === a.tenant.id);
  // Admins may filter by tenant_id.
  else if (q.get("tenant_id")) list = list.filter((i) => i.tenant_id === q.get("tenant_id"));
  // Filter by period.
  if (period) list = list.filter((i) => i.period === period);
  // Filter by status.
  if (status) list = list.filter((i) => i.status === status);
  // Newest period first, then by invoice number (unnumbered drafts last), without lines.
  return { body: list.slice().sort((x, y) => (y.period.localeCompare(x.period)) || ((x.number || "~").localeCompare(y.number || "~"))).map((i) => invoiceOut(i, false)) };
});

// GET /invoices/{id}: one invoice with lines.
route("GET", "/invoices/{id}", async (a, q, b, p) => {
  // Any valid key.
  requireAny(a);
  // 404 for missing or foreign invoices.
  return { body: invoiceOut(findInvoiceFor(a, p.id)) };
});

// POST /invoices/{id}/finalize: draft to finalized, assigns the invoice number (admin).
route("POST", "/invoices/{id}/finalize", async (a, q, b, p) => {
  // Admin only.
  requireAdmin(a);
  // Find the invoice.
  const inv = findInvoiceFor(a, p.id);
  // Only drafts can be finalized.
  if (inv.status !== "draft") fail(409, "invalid_transition", `Only drafts can be finalized; this invoice is ${inv.status}`);
  // Period key like 202609 for the number.
  const key = inv.period.replace("-", "");
  // Next sequence for that month.
  db.seq.numbers[key] = (db.seq.numbers[key] || 0) + 1;
  // Number format INV-YYYYMM-NNNN.
  inv.number = `INV-${key}-${String(db.seq.numbers[key]).padStart(4, "0")}`;
  // Move to finalized.
  inv.status = "finalized";
  // Record when.
  inv.finalized_at = nowIso();
  // Save.
  persist();
  // Return the invoice.
  return { body: invoiceOut(inv) };
});

// POST /invoices/{id}/pay: finalized to paid (admin).
route("POST", "/invoices/{id}/pay", async (a, q, body, p) => {
  // Admin only.
  requireAdmin(a);
  // Find the invoice.
  const inv = findInvoiceFor(a, p.id);
  // Only finalized invoices can be paid.
  if (inv.status !== "finalized") fail(409, "invalid_transition", `Only finalized invoices can be paid; this invoice is ${inv.status}`);
  // Mark paid.
  inv.status = "paid";
  // Record when.
  inv.paid_at = nowIso();
  // Payment method from the body, default 'mock'.
  inv.payment_method = (body && body.method) || "mock";
  // Save.
  persist();
  // Return the invoice.
  return { body: invoiceOut(inv) };
});

// POST /invoices/{id}/void: finalized to void with a reason (admin).
route("POST", "/invoices/{id}/void", async (a, q, body, p) => {
  // Admin only.
  requireAdmin(a);
  // Find the invoice.
  const inv = findInvoiceFor(a, p.id);
  // Only finalized invoices can be voided.
  if (inv.status !== "finalized") fail(409, "invalid_transition", `Only finalized invoices can be voided; this invoice is ${inv.status}`);
  // Trimmed reason text, or empty if absent.
  const reason = body && typeof body.reason === "string" ? body.reason.trim() : "";
  // A reason is mandatory.
  if (!reason) fail(400, "reason_required", "A reason is required to void an invoice");
  // Mark void.
  inv.status = "void";
  // Record when.
  inv.voided_at = nowIso();
  // Store the reason, capped at 200 characters.
  inv.void_reason = reason.slice(0, 200);
  // Save.
  persist();
  // Return the invoice.
  return { body: invoiceOut(inv) };
});

// GET /export/usage.csv: usage totals per tenant, meter and day (admin).
route("GET", "/export/usage.csv", async (a, q) => {
  // Admin only.
  requireAdmin(a);
  // Optional period filter.
  const period = q.get("period");
  // Validate period if given.
  if (period && !PERIOD_RE.test(period)) fail(400, "bad_period", "period must look like 2026-09");
  // Totals keyed by 'tenant,meter,day'.
  const agg = new Map();
  // Visit every event.
  for (const e of db.events) {
    // Billing period of the event.
    const p = periodOf(e[4]);
    // Skip other periods when filtering.
    if (period && p !== period) continue;
    // UTC day of the event.
    const day = new Date(e[4]).toISOString().slice(0, 10);
    // Row key.
    const k = `${e[0]},${e[2]},${day}`;
    // Add the quantity to that key.
    agg.set(k, (agg.get(k) || 0) + e[3]);
  }
  // Sorted CSV rows 'key,total'.
  const rows = [...agg.entries()].sort((x, y) => x[0].localeCompare(y[0])).map(([k, v]) => `${k},${v}`);
  // Header plus rows, served as text/csv.
  return { body: "tenant,meter,day,quantity\n" + rows.join("\n") + "\n", contentType: "text/csv" };
});

// ---------------- PDF links (₹20 per PDF) ----------------
// Mirrors POST /api/pdfs: the page keeps the file as a blob: URL (mock mode stores nothing on a
// server), and the upload is recorded as one pdf_links usage event so it is priced like any other.
// Valid Idempotency-Key: 1 to 60 letters, digits, '-' or '_'.
const IDEM_RE = /^[A-Za-z0-9_-]{1,60}$/;
// Shape a PDF record for API output, including the period it was charged in.
const pdfOut = (r) => ({ token: r.token, link: r.link, filename: r.filename, size_bytes: r.size_bytes, created_at: r.created_at, period: periodOf(Date.parse(r.created_at)) });

// POST /pdfs: record a PDF upload as one billable pdf_links event (tenant only).
route("POST", "/pdfs", async (a, q, body) => {
  // Any valid key first.
  requireAny(a);
  // Admins cannot upload; a tenant key is needed.
  if (a.role !== "tenant") fail(403, "tenant_only", "Upload PDFs with a tenant key");
  // The calling tenant.
  const t = a.tenant;
  // Read the upload metadata from the body.
  const { filename, size_bytes, is_pdf, link, idempotency_key } = body || {};
  // Reject a malformed idempotency key.
  if (idempotency_key != null && !IDEM_RE.test(idempotency_key)) fail(400, "bad_idempotency_key", "Idempotency-Key must be 1 to 60 letters, digits, - or _");
  // Ensure the PDF list exists (older saved data may lack it).
  db.pdfs = db.pdfs || [];
  // Random public token for the link.
  const token = await tokenUrlSafe(18);
  // Event id: from the idempotency key if given, else the token.
  const eventId = "pdf-" + (idempotency_key || token);
  // Look for an earlier upload with the same event id.
  const existing = db.pdfs.find((r) => r.tenant_id === t.id && r.event_id === eventId);
  // Replay: 200 duplicate, charged nothing again.
  if (existing) return { status: 200, body: { ...pdfOut(existing), status: "duplicate", charged_paise: 0 } };
  // Empty files are rejected.
  if (!size_bytes) fail(400, "empty_file", "The file is empty");
  // Files over 10 MB are rejected (413).
  if (size_bytes > 10 * 1024 * 1024) fail(413, "file_too_large", "A PDF can be at most 10 MB");
  // Only PDFs are accepted (415).
  if (!is_pdf) fail(415, "not_a_pdf", "Only PDF files can be uploaded");
  // The tenant's plan.
  const plan = planById(t.plan_id);
  // Plan must price PDF links.
  if (!plan.tiers.pdf_links) fail(409, "pdf_not_priced", `The ${plan.name} plan has no price for PDF links`);
  // Current time.
  const now = Date.now();
  // Billing period is the current month.
  const period = periodOf(now);
  // Closed period: no new charges.
  if (isClosed(t.id, period)) fail(409, "period_closed", `The ${period} invoice is finalized; new charges for it are rejected`);
  // Estimate total before the upload, to compute the charge.
  const before = estimate(t, period).total_paise;
  // Usage event: one pdf_links unit.
  const row = [t.id, eventId, "pdf_links", 1, now, now];
  // Store the event.
  db.events.push(row);
  // Index it for idempotency.
  index.set(t.id + "|" + eventId, row);
  // PDF record with a name truncated to 120 chars and a whole-second timestamp.
  const rec = { token, tenant_id: t.id, event_id: eventId, filename: String(filename || "document.pdf").slice(0, 120), size_bytes, link, created_at: new Date(now).toISOString().replace(/\.\d{3}Z$/, "Z") };
  // Store the record.
  db.pdfs.push(rec);
  // Estimate total after the upload.
  const after = estimate(t, period).total_paise;
  // Save.
  persist();
  // 201 with the charge in paise (after minus before) and the new total.
  return { status: 201, body: { ...pdfOut(rec), status: "accepted", charged_paise: after - before, estimate_total_paise: after } };
});

// GET /pdfs: the tenant's uploads, newest first.
route("GET", "/pdfs", async (a, q) => {
  // Resolve the tenant.
  const t = scopeTenant(a, q);
  // Optional period filter.
  const period = q.get("period");
  // This tenant's PDFs shaped for output, filtered by period.
  const rows = (db.pdfs || []).filter((r) => r.tenant_id === t.id).map(pdfOut).filter((r) => !period || r.period === period);
  // Newest first.
  return { body: rows.reverse() };
});

// ---------------- entry ----------------

// Entry point: dispatch a mock API call and return {status, body, contentType}.
export async function handle(method, path, { headers = {}, body, query = "" } = {}) {
  // Ensure the database is loaded.
  await load();
  // Parse the query string.
  const q = new URLSearchParams(query);
  // Try each registered route.
  for (const r of routes) {
    // Skip other HTTP methods.
    if (r.method !== method) continue;
    // Match the path against the route pattern.
    const m = path.match(r.re);
    // No match: next route.
    if (!m) continue;
    // Errors become API responses.
    try {
      // Authenticate from headers.
      const a = await resolveAuth(headers);
      // Run the handler with auth, query, body and path parameters.
      const res = await r.fn(a, q, body, m.groups || {});
      // Normalise to a response with status 200 and JSON by default.
      return { status: res.status || 200, body: res.body, contentType: res.contentType || "application/json" };
    } catch (e) {
      // Known API errors keep their status and body.
      if (e instanceof HttpError) return { status: e.status, body: { error: e.error, detail: e.detail } };
      // Log unexpected bugs.
      console.error(e);
      // Unexpected errors become 500 server_error.
      return { status: 500, body: { error: "server_error", detail: String(e.message || e) } };
    }
  }
  // No route matched: 404.
  return { status: 404, body: { error: "not_found", detail: `No route for ${method} ${path}` } };
}

// Re-export tierLabel for UI code that imports it from the mock.
export { tierLabel };
