// Header: sign-in, sign-out and role guard helpers used by every page; built on api.js and auth-store.js.
import { api, ApiError } from "./api.js";
// Raw session storage helpers.
import { getSession, setSession, clearSession } from "./auth-store.js";

// Re-export the storage helpers so pages import everything auth-related from one module.
export { getSession, clearSession };

/** Detect the role from GET /me (PRD S1) and store the session. */
// Probe the key with GET /me and store the detected role (admin or tenant).
export async function signIn(key) {
  // Trim whitespace left over from copy and paste.
  key = key.trim();
  // Reject an empty key before making a request.
  if (!key) throw new ApiError(401, "missing_key", "Paste an API key or the admin key");
  // Send the key as both admin and tenant credentials; the server answers with whichever role it matches.
  const me = await api("/me", { session: { kind: "both", key } });
  // Build the session from the role the server reported.
  const session = me.role === "admin"
    // Admin session: no tenant attached.
    ? { kind: "admin", key, role: "admin" }
    // Tenant session: keep the tenant record (name, plan, masked key) for display.
    : { kind: "tenant", key, role: "tenant", tenant: me.tenant };
  // Persist for this tab.
  setSession(session);
  // Return the session to the caller.
  return session;
}

// Sign out: drop the stored key and return to the sign-in page.
export function signOut() {
  // Forget the key.
  clearSession();
  // Navigate to the sign-in page.
  location.href = "index.html";
}

/**
 * Page guard. Redirects to sign in when there is no session, or to the
 * right home page when the role doesn't match.
 * @param {("admin"|"tenant"|"public")[]} roles
 */
// Call at the top of a page module; returns the session or redirects when access is not allowed.
export function requireRole(roles) {
  // Current session, if any.
  const s = getSession();
  // Not signed in.
  if (!s) {
    // Public pages are allowed without a session.
    if (roles.includes("public")) return null;
    // Remember the page (file name + query) so sign-in can return the user here; URL-encoded for safety.
    const next = encodeURIComponent(location.pathname.split("/").pop() + location.search);
    // replace() keeps the guarded page out of the back-button history.
    location.replace(`index.html?next=${next}`);
    // Throw to stop the rest of the page module from running during the redirect.
    throw redirecting();
  }
  // Signed in but the role is not allowed on this page (e.g. tenant opening an admin page).
  if (!roles.includes(s.role)) {
    // Send the user to their own home page.
    location.replace(s.role === "admin" ? "overview.html" : "portal.html");
    // Stop the page script as above.
    throw redirecting();
  }
  // Role is allowed: return the session to the page.
  return s;
}

// Throwing stops the rest of the page module from running while the redirect happens;
// this keeps that intentional stop out of the console.
// Create the intentionally thrown 'redirecting' error, tagged so the handler below can recognise it.
function redirecting() {
  // Attach an mlRedirect flag to the Error.
  return Object.assign(new Error("redirecting"), { mlRedirect: true });
}
// Swallow only the tagged redirect error so it does not appear as a console error; real errors still show.
window.addEventListener("error", (e) => { if (e.error && e.error.mlRedirect) e.preventDefault(); });

// Home page for a session: admin overview for admins, portal for tenants.
export const homeFor = (s) => (s && s.role === "admin" ? "overview.html" : "portal.html");
