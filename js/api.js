// One door to the backend. Pages call api("/usage", {query:{period}}) and never care
// whether the mock or the real FastAPI server answered.

// Mode switch and API base URL.
import { CONFIG } from "./config.js";
// Session reader, used to attach the right auth header to every request.
import { getSession } from "./auth-store.js";

// Error type thrown for every failed call so pages can branch on HTTP status and error code.
export class ApiError extends Error {
  // Takes the HTTP status, a short machine code and an optional human message.
  constructor(status, error, detail) {
    // Error.message becomes the human detail, falling back to the code.
    super(detail || error);
    // HTTP status (0 means the server could not be reached).
    this.status = status;
    // Machine-readable error code, e.g. 'unauthorized' or 'validation_error'.
    this.error = error;
    // Human-readable text shown in toasts and inline errors.
    this.detail = detail || error;
  }
}

// Cache for the lazily loaded mock server module.
let mockModule = null;
// Load the mock API only when needed so live mode never downloads it.
async function mock() {
  // Dynamic import on first use; later calls reuse the cached module.
  if (!mockModule) mockModule = await import("./mock/server.js");
  // Hand the module back to the caller.
  return mockModule;
}

// Promise-based delay used to simulate network latency in mock mode.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Build auth headers from an explicit session (sign-in probe) or the stored one.
function authHeaders(override) {
  // An explicit session argument takes precedence over the stored session.
  const s = override || getSession();
  // Not signed in: send no credentials (public endpoints still work).
  if (!s) return {};
  // Admin session: the admin key goes in X-Admin-Key.
  if (s.kind === "admin") return { "X-Admin-Key": s.key };
  // Sign-in probe with an unknown role: send the key both ways so GET /me can detect which one it is.
  if (s.kind === "both") return { "X-Admin-Key": s.key, "X-Api-Key": s.key };
  // Tenant session: the tenant API key goes in X-Api-Key.
  return { "X-Api-Key": s.key };
}

/**
 * @param {string} path  e.g. "/invoices/12/finalize"
 * @param {{method?:string, body?:any, query?:Record<string,any>, session?:object, text?:boolean, latency?:boolean}} opts
 */
// Single entry point for all JSON calls; pages never need to know if the mock or live API answers.
export async function api(path, opts = {}) {
  // Default to GET and normalise the verb to upper case.
  const method = (opts.method || "GET").toUpperCase();
  // Build the query string.
  const qs = new URLSearchParams();
  // Skip undefined, null and empty values so optional filters do not appear in the URL.
  for (const [k, v] of Object.entries(opts.query || {})) if (v !== undefined && v !== null && v !== "") qs.set(k, v);
  // Credentials for this request.
  const headers = authHeaders(opts.session);

  // Mock mode: run the PRD Section 9 contract in the browser instead of using the network.
  if (CONFIG.API_MODE === "mock") {
    // Load the mock server module.
    const m = await mock();
    // Pass latency:false to skip the artificial delay (e.g. in tests).
    if (opts.latency !== false) {
      // Latency range configured for the mock.
      const [lo, hi] = CONFIG.MOCK_LATENCY;
      // Wait a random time in [lo, hi] ms so loading states are visible.
      await sleep(lo + Math.random() * (hi - lo));
    }
    // Call the mock router; the body is deep-copied via JSON so the mock cannot mutate caller objects, mirroring a real wire.
    const res = await m.handle(method, path, { headers, body: opts.body ? JSON.parse(JSON.stringify(opts.body)) : undefined, query: qs.toString() });
    // Treat HTTP 4xx/5xx from the mock exactly like live errors.
    if (res.status >= 400) throw new ApiError(res.status, res.body.error, res.body.detail);
    // Success: return the parsed body.
    return res.body;
  }

  // Live mode: the response object, assigned inside the try block below.
  let res;
  // fetch rejects only on network failure, so wrap it.
  try {
    // Request URL is base + path, with the query string appended only when non-empty.
    res = await fetch(CONFIG.API_BASE + path + (qs.toString() ? "?" + qs : ""), {
      // HTTP verb.
      method,
      // Auth headers plus a JSON Content-Type only when a body is sent.
      headers: { ...headers, ...(opts.body ? { "Content-Type": "application/json" } : {}) },
      // Serialise the body as JSON, or send none.
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
  // Network failure (server down, offline): status 0 distinguishes it from HTTP errors.
  } catch (e) {
    // Raise a friendly error for the UI.
    throw new ApiError(0, "unreachable", "Can't reach the billing server");
  }
  // Content type decides how the body is parsed.
  const type = res.headers.get("content-type") || "";
  // Parse JSON (tolerating an empty or invalid body) or fall back to plain text, e.g. for CSV.
  const payload = type.includes("application/json") ? await res.json().catch(() => ({})) : await res.text();
  // Non-2xx response: convert to ApiError.
  if (!res.ok) {
    // Use the error body if it is an object, otherwise an empty one.
    const err = typeof payload === "object" ? payload : {};
    // FastAPI's default validation shape is {detail:[...]}; normalise it.
    // Flatten FastAPI validation errors ({detail:[{msg}]}) into one message string.
    const detail = Array.isArray(err.detail) ? err.detail.map((d) => d.msg).join("; ") : err.detail;
    // Prefer the server's error code, else 'http_<status>'; detail falls back to the status text.
    throw new ApiError(res.status, err.error || "http_" + res.status, detail || res.statusText);
  }
  // Success: return JSON or text payload.
  return payload;
}

/**
 * Upload a PDF (₹20 each). Live mode sends multipart/form-data to POST /api/pdfs; mock mode keeps
 * the file in the browser as a blob: URL and records the same usage event.
 * @param {File} file
 * @param {string} idempotencyKey  same key on a retry = same link, charged once
 */
// Upload one PDF for the per-item pdf_links meter.
export async function uploadPdf(file, idempotencyKey) {
  // Mock mode: no multipart upload; validate locally and post JSON to the mock.
  if (CONFIG.API_MODE === "mock") {
    // Read the first 5 bytes of the file to check its magic number.
    const head = new Uint8Array(await file.slice(0, 5).arrayBuffer());
    // A real PDF starts with '%PDF-'; the extension alone is not trusted.
    const isPdf = String.fromCharCode(...head) === "%PDF-";
    // Make a blob: link only for a valid, non-empty PDF up to 10 MB; otherwise null so the mock can reject it.
    const link = isPdf && file.size && file.size <= 10 * 1024 * 1024 ? URL.createObjectURL(file) : null;
    // Post the metadata; the idempotency key makes a retry return the same link without a second charge.
    return api("/pdfs", { method: "POST", body: { filename: file.name, size_bytes: file.size, is_pdf: isPdf, link, idempotency_key: idempotencyKey } });
  }
  // Live mode: build a multipart/form-data body.
  const form = new FormData();
  // Attach the file under the 'file' field expected by POST /api/pdfs.
  form.append("file", file, file.name);
  // Response holder, as in api().
  let res;
  // Guard the network call.
  try {
    // No explicit Content-Type: the browser adds the multipart boundary. Idempotency-Key header gives exactly-once charging.
    res = await fetch(CONFIG.API_BASE + "/pdfs", { method: "POST", headers: { ...authHeaders(), "Idempotency-Key": idempotencyKey }, body: form });
  // Network failure.
  } catch (e) {
    // Same unreachable error as in api().
    throw new ApiError(0, "unreachable", "Can't reach the billing server");
  }
  // Parse JSON, tolerating an empty body.
  const payload = await res.json().catch(() => ({}));
  // Convert any non-2xx response into an ApiError.
  if (!res.ok) throw new ApiError(res.status, payload.error || "http_" + res.status, payload.detail || res.statusText);
  // Return the created PDF link record.
  return payload;
}

// Reset the mock database to its seed data (demo helper).
export async function resetDemoData() {
  // Nothing to reset when talking to the real server.
  if (CONFIG.API_MODE !== "mock") return;
  // Load the mock server.
  const m = await mock();
  // Ask the mock to rebuild its seed data.
  await m.resetMock();
}

// Return the seeded demo keys so the sign-in page can offer one-click demo logins.
export async function getDemoKeys() {
  // Only the mock has demo keys; null in live mode.
  if (CONFIG.API_MODE !== "mock") return null;
  // Load the mock server.
  const m = await mock();
  // Admin key and tenant keys generated by the mock seed.
  return m.demoKeys();
}
