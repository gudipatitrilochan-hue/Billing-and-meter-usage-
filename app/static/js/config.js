// Frontend phase: API_MODE "mock" runs the whole PRD Section 9 contract in the browser
// (js/mock/server.js). Backend phase: set API_MODE to "live" and FastAPI serves /api.
// You can also force a mode per tab with ?api=live or ?api=mock.

// Read this tab's query string so a developer can force a backend mode with ?api=live or ?api=mock.
const params = new URLSearchParams(location.search);
// Value of the ?api= parameter, or null when absent.
const forced = params.get("api");
// Accept only the two known modes; ignore any other value.
if (forced === "live" || forced === "mock") {
  // Remember the choice for this tab only; sessionStorage can throw (private mode), so failures are ignored.
  try { sessionStorage.setItem("ml_api_mode", forced); } catch (e) {}
}
// Mode remembered from an earlier page load in this tab (null if none).
let saved = null;
// Same guarded read: storage access may throw, in which case we fall back to the default.
try { saved = sessionStorage.getItem("ml_api_mode"); } catch (e) {}

// Single runtime config object imported by api.js, the mock server and the pages.
export const CONFIG = {
  // Forced/remembered mode wins; otherwise default to the in-browser mock API.
  API_MODE: saved || "mock",
  // URL prefix under which the live FastAPI server exposes the PRD Section 9 endpoints.
  API_BASE: "/api",
  // Mock-only: simulated network latency per request (ms) so loading states are visible.
  // Random per-request delay range [min, max] in ms used by the mock API.
  MOCK_LATENCY: [80, 240],
  // Mock-only stand-in for ADMIN_KEY from .env. Never used in live mode.
  // Fake admin key accepted only by the mock API; real deployments use ADMIN_KEY from .env.
  MOCK_ADMIN_KEY: "ml_admin_demo_key",
  // Display currency; all amounts are integer paise (100 paise = Rs 1).
  CURRENCY: "INR",
};

// Metered products billed per 1,000 units through graduated price tiers; id matches the usage event 'meter' field.
export const METERS = [
  // API calls meter: id sent on usage events, display name, singular unit and a short chart label.
  { id: "api_calls", name: "API calls", unit: "call", short: "Calls" },
  // Emails sent meter, same shape as above.
  { id: "emails_sent", name: "Emails sent", unit: "email", short: "Emails" },
];

// Meters billed per item rather than per 1,000 units. They appear on estimates and invoices,
// but not in the usage charts. PDF links: ₹20 per PDF uploaded (POST /pdfs).
// Per-item meters: a flat price per item instead of per-1,000 graduated tiers.
export const ITEM_METERS = [
  // PDF links meter: Rs 20 per uploaded PDF; 'icon' names the glyph used in tables.
  { id: "pdf_links", name: "PDF links", unit: "PDF", short: "PDFs", icon: "file" },
];
